import "server-only";
import { createHash } from "node:crypto";
import { CrmError, crmText, crmUuid } from "./crm-core";
import { readCrmBody, readCrmJson } from "./crm-http";
import { readCrmGroupsConfig } from "./crm-groups-meta";
import { crmGroupsStore } from "./crm-groups-storage";
import { isCrmGroupId, type CrmGroupAttachmentInput } from "./crm-groups-types";
import { validateMetaAttentionMedia } from "./crm-meta";
import type { CrmActor } from "./crm-types";

export function crmGroupId(value: unknown): string {
  if (!isCrmGroupId(value)) throw new CrmError("Identificador de grupo inválido.");
  return value;
}
export async function configuredCrmGroup(actor: CrmActor, value: unknown) {
  const groupId = crmGroupId(value), config = readCrmGroupsConfig();
  await crmGroupsStore.authorize(actor);
  if (!config) throw new CrmError("La conexión de Grupos con WhatsApp está pendiente.",503,"CRM_GROUPS_NOT_CONFIGURED");
  if (config.scope.groupId !== groupId) throw new CrmError("El grupo cambió. Actualiza la conversación antes de responder.",409,"CRM_GROUPS_SCOPE_CHANGED");
  return config;
}
export async function readCrmGroupForm(request: Request, keys: string[], maximum: number): Promise<FormData> {
  const type = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(type) || type.length > 250) throw new CrmError("Adjunto de grupo inválido.",415);
  const bytes = await readCrmBody(request, maximum);
  let form: FormData;
  try { form = await new Response(Buffer.from(bytes),{headers:{"Content-Type":type}}).formData(); }
  catch { throw new CrmError("No se pudo leer el archivo del grupo."); }
  if ([...form.keys()].length !== keys.length || keys.some(key => form.getAll(key).length !== 1) || [...form.keys()].some(key => !keys.includes(key))) throw new CrmError("Los campos del mensaje de grupo no son válidos.");
  return form;
}
type GroupIntent = {action:"resume";groupId:string;requestId:string} | {action:"send";groupId:string;requestId:string;text:string;attachment?:CrmGroupAttachmentInput};
export async function readCrmGroupIntent(request: Request): Promise<GroupIntent> {
  if (/^multipart\/form-data\s*;/i.test(request.headers.get("content-type") || "")) {
    const form = await readCrmGroupForm(request,["groupId","requestId","text","file"],16*1024*1024+65536);
    const groupId = crmGroupId(form.get("groupId")), requestId = crmUuid(form.get("requestId")), text = crmText(form.get("text"),1024,true), file = form.get("file");
    if (!file || typeof file === "string") throw new CrmError("Adjunta una imagen o un audio.",415);
    const bytes = new Uint8Array(await file.arrayBuffer()), validated = validateMetaAttentionMedia({bytes,mimeType:file.type,fileName:file.name});
    if (validated.kind !== "image" && validated.kind !== "audio") throw new CrmError("En grupos puedes adjuntar imágenes JPEG/PNG o audios compatibles.",415);
    if (validated.kind === "audio" && text) throw new CrmError("Envía el audio sin texto y conserva el texto como borrador.");
    return {action:"send",groupId,requestId,text,attachment:{kind:validated.kind,mimeType:validated.mimeType,fileName:file.name,bytes,size:bytes.byteLength,sha256:createHash("sha256").update(bytes).digest("hex")}};
  }
  const body = await readCrmJson(request), keys = Object.keys(body);
  if (body.action === "resume" && keys.length === 3 && keys.every(key => ["action","groupId","requestId"].includes(key))) return {action:"resume",groupId:crmGroupId(body.groupId),requestId:crmUuid(body.requestId)};
  if (keys.length !== 3 || !keys.every(key => ["groupId","requestId","text"].includes(key))) throw new CrmError("Indica únicamente el grupo, el identificador del intento y el texto del mensaje.");
  return {action:"send",groupId:crmGroupId(body.groupId),requestId:crmUuid(body.requestId),text:crmText(body.text)};
}
