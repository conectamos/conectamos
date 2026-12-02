import { CrmError, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson, readCrmReply } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
import { crmMessaging } from "@/lib/crm-messaging";
import { loadCrmStoreInvitation } from "@/lib/crm-store-invitations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;
type Context = { params: Promise<{ id: string }> };
export async function POST(request: Request, context: Context) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(), id = crmUuid((await context.params).id);
    // Deny unauthorized uploads before parsing bytes.
    const detail = await crmStore.detail(actor, id);
    if (!detail.permissions.manage) throw new CrmError("Este historial sólo está disponible para consulta.",403,"CRM_ADVISOR_NOT_IN_TEAM");
    let result;
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json") {
      const body = await readCrmJson(request);
      if (body.action === "invite-store") {
        if (Object.keys(body).length !== 4 || typeof body.sedeId !== "number" || !Number.isInteger(body.sedeId) || body.sedeId < 1 || body.sedeId > 2147483647 ||
          typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 1) throw new CrmError("Selecciona una sede válida para enviar la invitación.");
        const requestId = crmUuid(body.requestId);
        const invitation = await loadCrmStoreInvitation(body.sedeId);
        result = await crmMessaging.send(actor, id, { ...invitation, requestId, version: body.version });
      } else {
        if (Object.keys(body).length !== 2 || body.action !== "resume" || !Object.hasOwn(body,"requestId")) throw new CrmError("Para retomar un envío usa únicamente su identificador guardado.");
        result = await crmMessaging.resume(actor, id, crmUuid(body.requestId));
      }
    } else result = await crmMessaging.send(actor, id, await readCrmReply(request));
    return crmJson(result, result.uncertain ? 202 : 200);
  } catch (error) { return crmHttpError(error); }
}
export async function GET(request: Request, context: Context) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.size !== 1 || params.getAll("requestId").length !== 1) throw new CrmError("Intento inválido.");
    return crmJson(await crmMessaging.reply(await getCrmAccess(), crmUuid((await context.params).id), crmUuid(params.get("requestId"))));
  } catch (error) { return crmHttpError(error); }
}
export async function DELETE(request: Request, context: Context) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(), body = await readCrmJson(request);
    if (Object.keys(body).length !== 1 || !Object.hasOwn(body, "requestId")) throw new CrmError("Intento inválido.");
    const result = await crmMessaging.cancel(actor, crmUuid((await context.params).id), crmUuid(body.requestId));
    return crmJson({ ...result, ok: true });
  } catch (error) { return crmHttpError(error); }
}
