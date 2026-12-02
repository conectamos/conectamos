import { assertCrmTeamManager, CrmError, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess();
    assertCrmTeamManager(actor);
    const body = await readCrmJson(request);
    if (Object.keys(body).length) throw new CrmError("Esta acción no admite parámetros.");
    return crmJson(await crmStore.assignPendingCampaignConversations(actor));
  } catch (error) {
    return crmHttpError(error);
  }
}
