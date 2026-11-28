import { CrmError, getCrmAccess, assertCrmAdministrator } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function PATCH(request: Request) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(); assertCrmAdministrator(actor); const body = await readCrmJson(request);
    if (Object.keys(body).some(k => !["profileId", "enabled"].includes(k)) || !Number.isSafeInteger(body.profileId) || Number(body.profileId) < 1 || typeof body.enabled !== "boolean") throw new CrmError("Asesor inválido.");
    return crmJson(await crmStore.setAdvisor(actor, { profileId: Number(body.profileId), enabled: body.enabled }));
  } catch (error) { return crmHttpError(error); }
}
