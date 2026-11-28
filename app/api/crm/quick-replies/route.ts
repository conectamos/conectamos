import { CrmError, crmText, crmUuid, getCrmAccess, assertCrmAdministrator } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(); assertCrmAdministrator(actor); const body = await readCrmJson(request);
    if (Object.keys(body).some(k => !["id", "title", "text", "requestId"].includes(k))) throw new CrmError("Solicitud inválida.");
    return crmJson(await crmStore.saveQuickReply(actor, { ...(body.id ? { id: crmUuid(body.id) } : {}), title: crmText(body.title, 100), text: crmText(body.text, 4096), requestId: crmUuid(body.requestId) }));
  } catch (error) { return crmHttpError(error); }
}
export async function DELETE(request: Request) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(); assertCrmAdministrator(actor); const body = await readCrmJson(request);
    if (Object.keys(body).some(k => !["id", "requestId"].includes(k))) throw new CrmError("Solicitud inválida.");
    return crmJson(await crmStore.deleteQuickReply(actor, crmUuid(body.id), crmUuid(body.requestId)));
  } catch (error) { return crmHttpError(error); }
}
