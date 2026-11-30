import "server-only";
import { createHash } from "node:crypto";
import { CrmError } from "./crm-core";
import { readCrmBody } from "./crm-http";
import { CRM_INTERNAL_FILE_LIMITS, inspectCrmInternalFile, type CrmInternalFileMetadata } from "./crm-internal-types";

export type CrmInternalUpload = { metadata: CrmInternalFileMetadata & { sha256: string }; bytes: Uint8Array };

function matchesFormat(bytes: Buffer, mimeType: string) {
  const header = bytes.toString("latin1", 0, 16);
  const riffFormat = (type: string) => header.startsWith("RIFF") && header.slice(8, 12) === type;
  const office = (entry: string) => header.startsWith("PK\u0003\u0004") && bytes.includes("[Content_Types].xml") && bytes.includes(entry);
  switch (mimeType) {
    case "image/jpeg": return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png": return header.startsWith("\x89PNG\r\n\x1a\n");
    case "image/gif": return header.startsWith("GIF87a") || header.startsWith("GIF89a");
    case "image/webp": return riffFormat("WEBP");
    case "audio/wav": return riffFormat("WAVE");
    case "audio/ogg": return header.startsWith("OggS");
    case "audio/webm": case "video/webm": return header.startsWith("\x1a\x45\xdf\xa3") && bytes.subarray(0, 4096).includes("webm");
    case "audio/mpeg": return header.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2);
    case "audio/aac": return bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
    case "audio/mp4": case "video/mp4": case "video/quicktime": return header.slice(4, 8) === "ftyp";
    case "application/pdf": return header.startsWith("%PDF-") && bytes.subarray(-2048).includes("%%EOF");
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": return office("word/document.xml");
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": return office("xl/workbook.xml");
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation": return office("ppt/presentation.xml");
    case "text/plain": case "text/csv": return !bytes.includes(0);
    default: return false;
  }
}

export async function readCrmInternalUpload(request: Request) {
  const contentType = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(contentType) || contentType.length > 250) {
    throw new CrmError("Envía los archivos como formulario.", 415);
  }
  // Keep the upload within the request buffer of the Next proxy, including form overhead.
  const raw = await readCrmBody(request, CRM_INTERNAL_FILE_LIMITS.document + 65_536, 45_000);
  let form: FormData;
  try {
    form = await new Response(Buffer.from(raw), { headers: { "Content-Type": contentType } }).formData();
  } catch {
    throw new CrmError("No se pudo leer el archivo adjunto.");
  }
  const allowed = new Set(["peerId", "requestId", "text", "file"]);
  for (const key of form.keys()) {
    if (!allowed.has(key) || form.getAll(key).length !== 1) throw new CrmError("Campos repetidos o no admitidos.");
  }
  const file = form.get("file");
  if (!file || typeof file === "string") throw new CrmError("Adjunta un archivo válido.");
  const checked = inspectCrmInternalFile(file);
  if ("error" in checked) throw new CrmError(checked.error, checked.status, "INVALID_INTERNAL_FILE");
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length !== checked.size || !matchesFormat(bytes, checked.mimeType)) {
    throw new CrmError("El contenido del archivo no corresponde al formato indicado.", 415, "INVALID_INTERNAL_FILE");
  }
  const upload: CrmInternalUpload = { metadata: { ...checked, sha256: createHash("sha256").update(bytes).digest("hex") }, bytes };
  return { peerId: form.get("peerId"), requestId: form.get("requestId"), text: form.get("text"), upload };
}

export function crmInternalMediaRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || !match[1] && !match[2]) return null;
  const first = match[1] ? Number(match[1]) : null;
  const last = match[2] ? Number(match[2]) : null;
  if (first === null) {
    if (!last || !Number.isSafeInteger(last)) return null;
    return { start: Math.max(0, size - last), end: size - 1 };
  }
  if (!Number.isSafeInteger(first) || first >= size || last !== null && (!Number.isSafeInteger(last) || last < first)) return null;
  return { start: first, end: Math.min(last ?? size - 1, size - 1) };
}
