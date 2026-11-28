import { CrmError, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmDetailResponse, crmHttpError } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
import { convertCrmRecording, readCrmRecording } from "@/lib/crm-audio";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(), id = crmUuid((await context.params).id);
    if (process.env.CRM_AUDIO_ENABLED !== "true") throw new CrmError("La grabación requiere FFmpeg y habilitación del servidor. Puedes adjuntar un audio compatible.", 503);
    const current = crmDetailResponse(await crmStore.detail(actor, id));
    if (!current.messaging.canReply) throw new CrmError(current.messaging.reason || "No puedes responder este chat.", 409);
    const bytes = await convertCrmRecording(await readCrmRecording(request), request.signal);
    const after = crmDetailResponse(await crmStore.detail(actor, id));
    if (!after.messaging.canReply) throw new CrmError(after.messaging.reason || "No puedes responder este chat.", 409);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "audio/ogg", "Content-Disposition": 'attachment; filename="audio.ogg"',
      "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff" } });
  } catch (error) { return crmHttpError(error); }
}
