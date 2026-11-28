import { crmUuid, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmMessaging } from "@/lib/crm-messaging";
import { parseCrmTemplateIntent } from "@/lib/crm-meta-templates";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, context: Context) {
  try { return crmJson(await crmMessaging.templates(await getCrmAccess(), crmUuid((await context.params).id))); }
  catch (error) { return crmHttpError(error); }
}
export async function POST(request: Request, context: Context) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(), id = crmUuid((await context.params).id);
    const result = await crmMessaging.sendTemplate(actor, id, parseCrmTemplateIntent(await readCrmJson(request)));
    return crmJson(result, result.uncertain ? 202 : 200);
  } catch (error) { return crmHttpError(error); }
}
