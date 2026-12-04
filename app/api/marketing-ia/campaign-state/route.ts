import { CrmError, crmUuid } from "@/lib/crm-core";
import { assertCrmOrigin, crmJson, readCrmJson } from "@/lib/crm-http";
import { assertMarketingCapability, getMarketingAccess, MarketingError } from "@/lib/marketing-access";
import { MarketingMetaError, type MarketingCampaignStatus, type MarketingCampaignTarget } from "@/lib/marketing-meta";
import { changeMarketingCampaignState, marketingCampaignState, marketingTask } from "@/lib/marketing-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const id = /^\d{5,30}$/;

function target(accountId: unknown, campaignId: unknown): MarketingCampaignTarget {
  if (typeof accountId !== "string" || typeof campaignId !== "string" || !id.test(accountId) || !id.test(campaignId)) {
    throw new MarketingError("Identificador de campaña o cuenta inválido.");
  }
  return { accountId, campaignId };
}

function state(value: unknown): MarketingCampaignStatus {
  if (value !== "ACTIVE" && value !== "PAUSED") throw new MarketingError("El cambio de estado solicitado es inválido.");
  return value;
}

function failure(error: unknown) {
  if (error instanceof MarketingError || error instanceof CrmError) return crmJson({ error: error.message, definitive: true }, error.status);
  if (error instanceof MarketingMetaError) {
    // Provider authorization is distinct from the administrator's app session.
    return crmJson({ error: error.message, definitive: true }, error.status === 401 || error.status === 403 ? 502 : error.status);
  }
  return crmJson({ error: "No se pudo completar la operación. Consulta el estado en Meta antes de volver a intentarlo." }, 500);
}

export async function GET(request: Request) {
  try {
    const actor = await getMarketingAccess();
    assertMarketingCapability(actor, "canManageAccess");
    const params = new URL(request.url).searchParams;
    if (params.size !== 2 || !params.has("accountId") || !params.has("campaignId")) throw new MarketingError("La consulta de campaña es inválida.");
    const input = target(params.get("accountId"), params.get("campaignId"));
    const campaign = await marketingCampaignState(actor, input);
    return crmJson({ accountId: input.accountId, campaign, confirmed: true });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getMarketingAccess();
    assertMarketingCapability(actor, "canManageAccess");
    const body = await readCrmJson(request);
    const fields = ["accountId", "campaignId", "expectedStatus", "status", "requestId"];
    if (Object.keys(body).length !== fields.length || Object.keys(body).some(key => !fields.includes(key))) {
      throw new MarketingError("La solicitud de campaña contiene datos no admitidos.");
    }
    const input = { ...target(body.accountId, body.campaignId), expectedStatus: state(body.expectedStatus), status: state(body.status) };
    if (input.status === input.expectedStatus) throw new MarketingError("Selecciona un estado diferente para la campaña.");
    const task = marketingTask(crmUuid(body.requestId), "campaign-state", input);
    const result = await changeMarketingCampaignState(actor, task, input);
    if (result.outcome === "pending") return crmJson({ accountId: input.accountId, campaignId: input.campaignId, confirmed: false }, 202);
    const response = { accountId: input.accountId, campaign: result.campaign, confirmed: true };
    if (result.outcome === "conflict") {
      return crmJson({ ...response, error: "El estado de la campaña cambió en Meta. Revisa el estado actualizado.", definitive: true }, 409);
    }
    return crmJson(response);
  } catch (error) {
    return failure(error);
  }
}
