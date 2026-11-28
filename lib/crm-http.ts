// Adapted from FINSERPAY's atencion-http and bounded multipart reader.
import { createHash } from "node:crypto";
import { CrmError, crmText, crmUuid } from "./crm-core";
import { AttentionMetaError, createMetaAttentionAdapter, META_ATTENTION_MAX_MEDIA_BYTES, validateMetaAttentionMedia } from "./crm-meta";
import type { CrmDetail, CrmReplyInput } from "./crm-types";

export function crmJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff" } });
}
export function crmHttpError(error: unknown) {
  if (error instanceof CrmError || error instanceof AttentionMetaError) return crmJson({ error: error.message, code: error.code }, error.status);
  // Never expose SQL, credentials, provider bodies or customer data.
  return crmJson({ error: "No fue posible completar la operación del CRM. Intenta nuevamente." }, 500);
}
export function assertCrmOrigin(request: Request) {
  const origin = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
  try {
    if (!origin || site && !["same-origin", "none"].includes(site)) throw new Error();
    const parsed = new URL(origin), target = new URL(request.url);
    const host = request.headers.get("host") || target.host;
    const protocol = request.headers.get("x-forwarded-proto") || target.protocol.slice(0, -1);
    if (parsed.origin !== origin || parsed.username || parsed.password || parsed.host !== host || !["http", "https"].includes(protocol) ||
      parsed.protocol !== `${protocol}:` && !(target.protocol === "http:" && parsed.protocol === "https:" && !request.headers.has("x-forwarded-proto"))) throw new Error();
  } catch { throw new CrmError("Origen de solicitud no permitido.", 403); }
}
export async function readCrmBody(request: Request, maxBytes: number, timeoutMs = 20_000): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw new CrmError("La solicitud excede el tamaño permitido.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new CrmError("Solicitud vacía.");
  const chunks: Uint8Array[] = []; let size = 0, expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { expired = true; void reader.cancel().catch(() => undefined); reject(new CrmError("La carga tardó demasiado.", 408)); }, timeoutMs);
  });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), deadline]);
      if (expired || request.signal.aborted) throw new CrmError("La carga fue interrumpida.", 408);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new CrmError("La solicitud excede el tamaño permitido.", 413); }
      chunks.push(part.value);
    }
    return Buffer.concat(chunks, size);
  } finally { if (timer) clearTimeout(timer); reader.releaseLock(); }
}
export async function readCrmJson(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") throw new CrmError("Envía los datos en formato JSON.", 415);
  const bytes = await readCrmBody(request, 32_768);
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new CrmError("JSON inválido."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CrmError("Solicitud inválida.");
  return value as Record<string, unknown>;
}
export async function readCrmReply(request: Request): Promise<CrmReplyInput> {
  const contentType = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(contentType) || contentType.length > 250) throw new CrmError("Envía el mensaje y los archivos como formulario.", 415);
  const raw = await readCrmBody(request, META_ATTENTION_MAX_MEDIA_BYTES + 65_536);
  let form: FormData;
  try { form = await new Response(Buffer.from(raw), { headers: { "Content-Type": contentType } }).formData(); }
  catch { throw new CrmError("No se pudo leer el formulario del mensaje."); }
  const allowed = new Set(["requestId", "version", "text", "file", "replyToMessageId"]);
  for (const key of form.keys()) if (!allowed.has(key) || form.getAll(key).length !== 1) throw new CrmError("Campos repetidos o no admitidos.");
  const version = form.get("version");
  if (typeof version !== "string" || !/^[1-9]\d{0,8}$/.test(version)) throw new CrmError("Versión inválida.");
  const result: CrmReplyInput = { requestId: crmUuid(form.get("requestId")), version: Number(version), text: crmText(form.get("text") ?? "", 4096, true),
    ...(form.has("replyToMessageId") ? { replyToMessageId: crmUuid(form.get("replyToMessageId")) } : {}) };
  const file = form.get("file");
  if (file !== null && (typeof file === "string" || typeof file.arrayBuffer !== "function")) throw new CrmError("Archivo inválido.");
  if (!file) { if (!result.text) throw new CrmError("Escribe un mensaje o adjunta un archivo."); return result; }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const media = validateMetaAttentionMedia({ bytes, mimeType: file.type, fileName: file.name });
  if (result.text.length > 1024 || ["audio", "sticker"].includes(media.kind) && result.text) throw new CrmError("Los archivos admiten hasta 1.024 caracteres; audios y stickers se envían sin texto.");
  result.attachment = { bytes, kind: media.kind, mimeType: media.mimeType, fileName: file.name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  return result;
}
export function crmIntegration() {
  const status = createMetaAttentionAdapter().status();
  return { configured: status.configured, canSend: status.canSend, canAudio: status.canSend && process.env.CRM_AUDIO_ENABLED === "true", canTemplates: status.canSend,
    status: status.canSend ? "configured" : "pending", missing: status.missing,
    message: !status.configured ? "Conexión de WhatsApp pendiente: falta la configuración propia de CONECTAMOS."
      : !status.canSend ? "El canal está configurado; falta habilitar el envío y confirmar el control humano."
      : "Canal propio de CONECTAMOS configurado. Cada envío verifica la identidad de la cuenta y la ventana de respuesta en Meta." };
}
export function crmDetailResponse(detail: CrmDetail): CrmDetail {
  const integration = crmIntegration();
  return { ...detail, permissions: { ...detail.permissions, canSend: detail.permissions.canSend && integration.canSend },
    messaging: { ...detail.messaging, canReply: detail.messaging.canReply && integration.canSend,
      reason: integration.canSend ? detail.messaging.reason : integration.message } };
}
