import { CrmError, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson, readCrmReply } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
import { crmMessaging } from "@/lib/crm-messaging";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;
type Context = { params: Promise<{ id: string }> };
export async function POST(request: Request, context: Context) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(), id = crmUuid((await context.params).id);
    // Deny unauthorized uploads before parsing bytes.
    await crmStore.detail(actor, id);
    const result = await crmMessaging.send(actor, id, await readCrmReply(request));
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
    await crmMessaging.cancel(actor, crmUuid((await context.params).id), crmUuid(body.requestId));
    return crmJson({ ok: true });
  } catch (error) { return crmHttpError(error); }
}
