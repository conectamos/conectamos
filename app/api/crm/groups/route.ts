import { CrmError, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { readCrmGroupsConfig } from "@/lib/crm-groups-meta";
import { crmGroupsStore } from "@/lib/crm-groups-storage";
import { crmGroupsMessaging } from "@/lib/crm-groups-messaging";
import { configuredCrmGroup, readCrmGroupIntent } from "@/lib/crm-groups-http";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const actor = await getCrmAccess(), params = new URL(request.url).searchParams;
    if (params.size) {
      if (params.size !== 2 || params.getAll("groupId").length !== 1 || params.getAll("requestId").length !== 1) throw new CrmError("Consulta de grupo inválida.");
      const requestId = crmUuid(params.get("requestId")), config = await configuredCrmGroup(actor,params.get("groupId"));
      return crmJson(await crmGroupsStore.state(actor,config.scope,requestId,config.sendEnabled));
    }
    const config = readCrmGroupsConfig();
    return crmJson(await crmGroupsStore.inbox(actor,config?.scope ?? null,config?.sendEnabled ?? false));
  } catch (error) { return crmHttpError(error); }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess();
    await crmGroupsStore.authorize(actor);
    const input = await readCrmGroupIntent(request), config = await configuredCrmGroup(actor,input.groupId);
    const result = input.action === "resume" ? await crmGroupsMessaging.resume(actor,config,input.requestId) : await crmGroupsMessaging.send(actor,config,input);
    return crmJson(result,["queued","sending","uncertain"].includes(result.message?.deliveryStatus || "") ? 202 : 200);
  } catch (error) { return crmHttpError(error); }
}

export async function DELETE(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess(), body = await readCrmJson(request);
    if (Object.keys(body).length !== 2 || !Object.hasOwn(body,"groupId") || !Object.hasOwn(body,"requestId")) throw new CrmError("Cancelación de grupo inválida.");
    const config = await configuredCrmGroup(actor,body.groupId);
    return crmJson(await crmGroupsStore.cancel(actor,config.scope,crmUuid(body.requestId)));
  } catch (error) { return crmHttpError(error); }
}
