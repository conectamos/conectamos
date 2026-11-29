import { CrmError, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError } from "@/lib/crm-http";
import { crmGroupsStore } from "@/lib/crm-groups-storage";
import { configuredCrmGroup, readCrmGroupForm } from "@/lib/crm-groups-http";
import { convertCrmRecording, readCrmRecordingFile } from "@/lib/crm-audio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess();
    await crmGroupsStore.authorize(actor);
    if (process.env.CRM_AUDIO_ENABLED !== "true") throw new CrmError("La grabación requiere FFmpeg y habilitación del servidor. Puedes adjuntar un audio compatible.",503);
    const form = await readCrmGroupForm(request,["groupId","file"],8*1024*1024+8192), config = await configuredCrmGroup(actor,form.get("groupId"));
    const before = await crmGroupsStore.inbox(actor,config.scope,config.sendEnabled);
    if (!before.group?.canAudio) throw new CrmError(before.group?.reason || "No puedes grabar audio para este grupo.",409);
    const bytes = await convertCrmRecording(await readCrmRecordingFile(form.get("file")),request.signal);
    const latest = await configuredCrmGroup(actor,form.get("groupId")), after = await crmGroupsStore.inbox(actor,latest.scope,latest.sendEnabled);
    if (!after.group?.canAudio) throw new CrmError(after.group?.reason || "No puedes responder este grupo.",409);
    return new Response(new Uint8Array(bytes),{headers:{"Content-Type":"audio/ogg","Content-Disposition":'attachment; filename="audio.ogg"',
      "Cache-Control":"private, no-store, max-age=0",Vary:"Cookie","X-Content-Type-Options":"nosniff"}});
  } catch (error) { return crmHttpError(error); }
}
