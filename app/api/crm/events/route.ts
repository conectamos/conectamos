import { CrmError, getCrmAccess } from "@/lib/crm-core";
import { readCrmGroupsConfig } from "@/lib/crm-groups-meta";
import { crmGroupsStore } from "@/lib/crm-groups-storage";
import { crmHttpError } from "@/lib/crm-http";
import { createCrmRealtimeStream, getCrmRealtimeBroker } from "@/lib/crm-realtime";
import { crmStore } from "@/lib/crm-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function GET(request: Request) {
  try {
    const actor = await getCrmAccess(); await crmStore.authorize(actor);
    if (!await crmStore.schemaReady()) throw new CrmError("Falta instalar el almacenamiento del CRM.", 503);
    return new Response(createCrmRealtimeStream({ actor, signal: request.signal, broker: getCrmRealtimeBroker(), authorize: () => crmStore.authorize(actor),
      authorizeGroups: readCrmGroupsConfig() ? () => crmGroupsStore.authorize(actor) : undefined }), { headers: {
      "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-cache, max-age=0, no-transform",
      "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff", Vary: "Cookie",
    } });
  } catch (error) { return crmHttpError(error); }
}
