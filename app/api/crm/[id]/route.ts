import { CrmError, assertCrmTeamManager, crmUuid, getCrmAccess, parseCrmMutation } from "@/lib/crm-core";
import { assertCrmOrigin, crmDetailResponse, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
import type { CrmDeleteInput } from "@/lib/crm-types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, context: Context) {
  try { return crmJson(crmDetailResponse(await crmStore.detail(await getCrmAccess(), crmUuid((await context.params).id)))); }
  catch (error) { return crmHttpError(error); }
}
export async function PATCH(request: Request, context: Context) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess(), id = crmUuid((await context.params).id), input = parseCrmMutation(await readCrmJson(request));
    await crmStore.mutate(actor, id, input);
    // Reassignment can revoke the caller. Return no stale customer snapshot.
    return crmJson({ ok: true });
  } catch (error) { return crmHttpError(error); }
}
export async function DELETE(request: Request, context: Context) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess(); assertCrmTeamManager(actor);
    const id = crmUuid((await context.params).id), body = await readCrmJson(request);
    if (Object.keys(body).length !== 3 || Object.keys(body).some(key => !["version","requestId","confirmation"].includes(key)) ||
      !Number.isSafeInteger(body.version) || Number(body.version) < 1 || body.confirmation !== "ELIMINAR") throw new CrmError("Confirma el borrado definitivo escribiendo ELIMINAR.");
    const input: CrmDeleteInput = {version:Number(body.version),requestId:crmUuid(body.requestId),confirmation:"ELIMINAR"};
    return crmJson(await crmStore.deleteConversation(actor,id,input));
  } catch (error) { return crmHttpError(error); }
}
