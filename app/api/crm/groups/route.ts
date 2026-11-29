import { CrmError, crmText, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { readCrmGroupsConfig, sendCrmGroupText } from "@/lib/crm-groups-meta";
import { crmGroupsStore } from "@/lib/crm-groups-storage";
import type { CrmGroupSendResult } from "@/lib/crm-groups-types";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import type { CrmActor } from "@/lib/crm-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function configuredGroup(actor: CrmActor, expectedGroupId: string) {
  const config = readCrmGroupsConfig();
  if (config?.scope.groupId === expectedGroupId) return config;
  await crmGroupsStore.authorize(actor);
  if (!config) throw new CrmError("La conexión de Grupos con WhatsApp está pendiente.", 503, "CRM_GROUPS_NOT_CONFIGURED");
  throw new CrmError("El grupo cambió. Actualiza la conversación antes de responder.", 409, "CRM_GROUPS_SCOPE_CHANGED");
}

export async function GET(request: Request) {
  try {
    const actor = await getCrmAccess();
    const params = new URL(request.url).searchParams;
    if (params.size) {
      const groupId = params.get("groupId");
      if (params.size !== 2 || !groupId || !params.has("requestId")) throw new CrmError("Consulta de grupo inválida.");
      const requestId = crmUuid(params.get("requestId"));
      const { scope } = await configuredGroup(actor, groupId);
      return crmJson({ message: await crmGroupsStore.attempt(actor, scope, requestId) });
    }
    const config = readCrmGroupsConfig();
    return crmJson(await crmGroupsStore.inbox(actor, config?.scope ?? null, config?.sendEnabled ?? false));
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess();
    const body = await readCrmJson(request);
    if (Object.keys(body).length !== 3 || !Object.hasOwn(body, "requestId") || !Object.hasOwn(body, "text") || typeof body.groupId !== "string") {
      throw new CrmError("Indica únicamente el grupo, el identificador del intento y el texto del mensaje.");
    }
    const requestId = crmUuid(body.requestId);
    const text = crmText(body.text);
    const config = await configuredGroup(actor, body.groupId);
    const { scope, sendEnabled } = config;
    const attempt = await crmGroupsStore.startSend(actor, scope, requestId, text, sendEnabled);
    let message = attempt.message;
    if (attempt.shouldSend) {
      let postAuthorized = false;
      let result: CrmGroupSendResult;
      try {
        result = await sendCrmGroupText(config, message, {
          beforePost: async () => {
            await crmGroupsStore.beforeSend(actor, scope, message.id);
            postAuthorized = true;
          },
        });
      } catch (error) {
        if (!postAuthorized) {
          await crmGroupsStore.finishSend(scope, message.id, { status: "failed" });
          throw error;
        }
        result = { status: "uncertain" };
      }
      message = await crmGroupsStore.finishSend(scope, message.id, result);
    }
    const pending = message.deliveryStatus === "sending" || message.deliveryStatus === "uncertain";
    return crmJson({ message }, pending ? 202 : 200);
  } catch (error) {
    return crmHttpError(error);
  }
}
