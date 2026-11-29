// Adapted from FINSERPAY atencion-audio; no provider or business credentials.
import "server-only";
import { spawn } from "node:child_process";
import { CrmError } from "./crm-core";
import { readCrmBody } from "./crm-http";
import { validateMetaAttentionMedia } from "./crm-meta";

const MAX_RECORDING_BYTES = 8 * 1024 * 1024;
let activeConversions = 0;
function recordingFormat(bytes:Uint8Array):"matroska"|"ogg"|"mov"|null {
  if(bytes.length<16)return null;
  const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if([0x1a,0x45,0xdf,0xa3].every((value,index)=>b[index]===value))return "matroska";
  if(b.toString("ascii",0,4)==="OggS")return "ogg";
  if(b.toString("ascii",4,8)==="ftyp")return "mov";
  return null;
}

export async function readCrmRecording(request: Request) {
  const type = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(type) || type.length > 250) throw new CrmError("Grabación inválida.", 415);
  const raw = await readCrmBody(request, MAX_RECORDING_BYTES + 4096);
  let form: FormData;
  try { form = await new Response(Buffer.from(raw), { headers: { "Content-Type": type } }).formData(); }
  catch { throw new CrmError("No se pudo leer la grabación.", 400); }
  if ([...form.keys()].some(key => key !== "file") || form.getAll("file").length !== 1) throw new CrmError("Adjunta una única grabación.");
  return readCrmRecordingFile(form.get("file"));
}

/** Share validation with the scoped Groups recording endpoint without copying
 * the uploaded recording into a second multipart request. */
export async function readCrmRecordingFile(file: FormDataEntryValue | null) {
  if (!file || typeof file === "string") throw new CrmError("El formato de la grabación no es válido.", 415);
  const mime=file.type.split(";")[0].trim().toLowerCase();
  const formats:Record<string,string>={"audio/webm":"matroska","audio/ogg":"ogg","audio/mp4":"mov"};
  if(!Object.hasOwn(formats,mime))throw new CrmError("Graba el audio en formato WebM, OGG o MP4.",415);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_RECORDING_BYTES) throw new CrmError("El audio supera el límite de 8 MB.", 413);
  if(recordingFormat(bytes)!==formats[mime])throw new CrmError("El contenido no corresponde al formato de la grabación.",415);
  if(mime==="audio/mp4")validateMetaAttentionMedia({bytes,mimeType:mime,kind:"audio"});
  return bytes;
}

/** Normalize browser recordings to Opus. Only three forced demuxers and pipe input are allowed. */
export async function convertCrmRecording(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  if (signal?.aborted) throw new CrmError("Grabación cancelada.", 408);
  const format=recordingFormat(bytes);
  if(!format || bytes.length>MAX_RECORDING_BYTES)throw new CrmError("El contenido de la grabación no es válido.",415);
  if (activeConversions >= 2) throw new CrmError("Hay otros audios en preparación. Intenta de nuevo en unos segundos.", 429);
  activeConversions++;
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "1",
        "-protocol_whitelist", "pipe", "-f", format, "-i", "pipe:0", "-map", "0:a:0", "-vn",
        "-t", "300", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "48k", "-threads", "1", "-f", "ogg", "pipe:1"],
      { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const parts: Buffer[] = []; let size = 0; let settled = false;
      const finish = (error?: CrmError) => {
        if (settled) return; settled = true;
        clearTimeout(timeout); signal?.removeEventListener("abort", abort);
        if (error) { child.kill("SIGKILL"); reject(error); return; }
        try {
          const output = Buffer.concat(parts, size);
          validateMetaAttentionMedia({ bytes: output, mimeType: "audio/ogg", fileName: "audio.ogg" });
          resolve(output);
        } catch { reject(new CrmError("No se pudo preparar el audio. Grábalo nuevamente.", 415)); }
      };
      const abort = () => finish(new CrmError("Grabación cancelada.", 408));
      const timeout = setTimeout(() => finish(new CrmError("La preparación del audio tardó demasiado. Intenta con una grabación más corta.", 408)), 45_000);
      signal?.addEventListener("abort", abort, { once: true });
      child.stdout.on("data", (part: Buffer) => {
        size += part.length;
        if (size > MAX_RECORDING_BYTES) finish(new CrmError("El audio supera el tamaño permitido.", 413));
        else parts.push(part);
      });
      // Drain stderr without logging user recordings or codec payloads.
      child.stderr.resume(); child.stdin.on("error", () => undefined);
      child.on("error", () => finish(new CrmError("La preparación de audios no está disponible. Puedes adjuntar un audio MP3, M4A u OGG.", 503)));
      child.on("close", code => finish(code === 0 ? undefined : new CrmError("No se pudo leer la grabación. Grábala nuevamente.", 415)));
      child.stdin.end(bytes);
    });
  } finally { activeConversions--; }
}
