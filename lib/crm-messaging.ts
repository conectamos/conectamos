import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { CrmError, crmText, crmUuid } from "./crm-core";
import { AttentionMetaError, createMetaAttentionAdapter, getMetaAttentionScope, validateMetaAttentionMedia, type MetaMediaDownload } from "./crm-meta";
import type { CrmActor, CrmDetail, CrmMessage, CrmReply, CrmReplyInput } from "./crm-types";

import { compileMetaTemplate, parseCrmTemplateIntent, publicMetaTemplate, templateIntentFingerprint } from "./crm-meta-templates";
import type { CrmTemplateCatalogue, CrmTemplateIntent } from "./crm-template-types";

type Adapter = ReturnType<typeof createMetaAttentionAdapter>;
type MediaDescriptor = { bytes: Uint8Array | null; mediaId: string | null; mimeType: string; fileName: string | null;
  kind: "image" | "audio" | "video" | "document" | "sticker"; sha256?: string | null; phoneNumberId: string; wabaId: string };
export interface CrmMessagingStore {
  detail(actor:CrmActor,conversationId:string):Promise<CrmDetail>;
  queueReply(actor: CrmActor, conversationId: string, input: CrmReplyInput): Promise<CrmReply>;
  claimReply(actor: CrmActor, conversationId: string, requestId: string): Promise<{claimed:boolean;reply:CrmReply;lastInboundAt:string|null}>;
  setUploadedMedia(actor: CrmActor, id: string, leaseToken: string, mediaId: string): Promise<CrmReply>;
  beforeSend(actor: CrmActor, id: string, leaseToken: string): Promise<void>;
  acceptReply(id: string, leaseToken: string, wamid: string): Promise<CrmReply>;
  failReply(id: string, leaseToken: string, error: {code:string;uncertain:boolean}): Promise<CrmReply>;
  getReply(actor: CrmActor, conversationId: string, requestId: string): Promise<CrmReply|null>;
  cancelReply(actor: CrmActor, conversationId: string, requestId: string): Promise<CrmReply>;
  media(actor: CrmActor, conversationId: string, messageId: string): Promise<MediaDescriptor>;
}
const EXTENSION: Record<string,string> = { "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp", "audio/aac":"aac",
  "audio/mp4":"m4a", "audio/mpeg":"mp3", "audio/amr":"amr", "audio/ogg":"ogg", "video/mp4":"mp4", "video/3gpp":"3gp", "application/pdf":"pdf" };
const uncertain = (reply: CrmReply) => ["sending", "uncertain"].includes(reply.status);
/** The durable server record is deliberately reduced to public message fields. */
export function publicCrmReply(reply: CrmReply): CrmMessage {
  const sentAt = new Date(reply.acceptedAt || reply.createdAt).toISOString();
  return { id: reply.messageId||reply.id, direction: "outbound", text: reply.text, author: reply.authorName, sentAt,
    deliveryStatus: reply.status, deliveryError: reply.errorCode ? (uncertain(reply)
      ? "WhatsApp aún no confirmó el resultado. Consulta este intento antes de volver a enviar."
      : "WhatsApp no completó este envío.") : null, canReplyTo: Boolean(reply.wamid),
    ...(reply.attachment ? { attachment: { id: reply.messageId||reply.id, kind: reply.attachment.kind, mimeType: reply.attachment.mimeType,
      fileName: reply.attachment.fileName, url: `/api/crm/${reply.conversationId}/messages/${reply.messageId||reply.id}/media` } } : {}) };
}
function preparedReply(raw: CrmReplyInput): CrmReplyInput {
  const requestId=crmUuid(raw.requestId), text=crmText(raw.text,4096,true);
  if (!Number.isSafeInteger(raw.version) || raw.version < 1) throw new CrmError("Versión de conversación inválida.");
  const replyToMessageId=raw.replyToMessageId===undefined?undefined:crmUuid(raw.replyToMessageId);
  if (!raw.attachment && !text) throw new CrmError("Escribe un mensaje o adjunta un archivo.");
  if (!raw.attachment) return {requestId,version:raw.version,text,...(replyToMessageId?{replyToMessageId}:{})};
  const file=raw.attachment;
  const validated=validateMetaAttentionMedia({bytes:file.bytes,mimeType:file.mimeType,kind:file.kind,...(file.fileName?{fileName:file.fileName}:{})});
  if(text && !["image","video","document"].includes(validated.kind)) throw new CrmError("Envía el texto por separado del audio o sticker.");
  if(text.length>1024) throw new CrmError("La descripción del archivo admite hasta 1024 caracteres.");
  const bytes=new Uint8Array(file.bytes);
  return {requestId,version:raw.version,text,...(replyToMessageId?{replyToMessageId}:{}),attachment:{...validated,bytes,
    fileName:file.fileName??null,sha256:createHash("sha256").update(bytes).digest("hex")}};
}
function verifyHash(bytes: Uint8Array, expected: string | null | undefined) {
  if (!expected) return;
  const hash = Buffer.from(expected, /^[a-f0-9]{64}$/i.test(expected)?"hex":"base64");
  if(hash.length!==32 || !timingSafeEqual(createHash("sha256").update(bytes).digest(),hash)) throw new CrmError("El archivo no coincide con su registro de integridad.",502,"MEDIA_HASH_MISMATCH");
}
function rangeBytes(bytes:Uint8Array,mimeType:string,range?:string|null):MetaMediaDownload {
  if(!range)return {bytes,mimeType,totalBytes:bytes.length,status:200};
  if(range.length>100 || !/^bytes=(?:\d+-\d*|-\d+)$/.test(range))throw new CrmError("Rango no válido.",416);
  const [a,b]=range.slice(6).split("-"),start=a?Number(a):Math.max(0,bytes.length-Number(b)),end=a?(b?Math.min(Number(b),bytes.length-1):bytes.length-1):bytes.length-1;
  if(![start,end].every(Number.isSafeInteger)||start>=bytes.length||end<start||(!a&&Number(b)===0))throw new CrmError("Rango fuera del archivo.",416);
  return {bytes:bytes.slice(start,end+1),mimeType,totalBytes:bytes.length,status:206,contentRange:`bytes ${start}-${end}/${bytes.length}`};
}
/** Reuses FINSERPAY's durable outbox/lease transport pattern. A provider POST is never retried. */
export function createCrmMessaging(store:CrmMessagingStore,adapter:Adapter,scope=getMetaAttentionScope()) {
  function assertScope(row:{phoneNumberId:string;wabaId:string}) {
    if(!scope || row.phoneNumberId!==scope.phoneNumberId || row.wabaId!==scope.wabaId)throw new CrmError("El archivo o envío no pertenece al canal CRM configurado.",409,"CHANNEL_SCOPE_MISMATCH");
  }
  async function dispatch(actor:CrmActor,conversationId:string,queued:CrmReply,requestId:string) {
      assertScope(queued);
      if(queued.status!=="queued")return {message:publicCrmReply(queued),uncertain:uncertain(queued)};
      const claim=await store.claimReply(actor,conversationId,requestId);let row=claim.reply;
      if(!claim.claimed || !row.leaseToken)return {message:publicCrmReply(row),uncertain:["queued","sending","uncertain"].includes(row.status)};
      const leaseToken=row.leaseToken;let posting=false;
      try {
        assertScope(row);
        if(!row.template && !claim.lastInboundAt)throw new CrmError("Hace falta un mensaje reciente del contacto para responder.",409,"SERVICE_WINDOW_CLOSED");
        if(row.attachment && !row.uploadedMediaId) {
          verifyHash(row.attachment.bytes,row.attachment.sha256);
          const validated=validateMetaAttentionMedia({bytes:row.attachment.bytes,mimeType:row.attachment.mimeType,kind:row.attachment.kind,
            ...(row.attachment.fileName?{fileName:row.attachment.fileName}:{})});
          const uploaded=await adapter.uploadMedia({bytes:row.attachment.bytes,mimeType:validated.mimeType,kind:validated.kind,
            fileName:row.attachment.fileName||`archivo.${EXTENSION[validated.mimeType]}`});
          row=await store.setUploadedMedia(actor,row.id,leaseToken,uploaded.mediaId);
        }
        const preflight=async()=>{await store.beforeSend(actor,row.id,leaseToken);posting=true;};
        const send={recipient:row.contactId,attemptId:row.id,lastInboundAt:claim.lastInboundAt!,
          cutoverConfirmed:adapter.status().cutoverConfirmed,...(row.replyToWamid?{replyToId:row.replyToWamid}:{})};
        const receipt=row.template?await adapter.sendTemplate({...send,snapshot:row.template},preflight):row.attachment?await adapter.sendMedia({...send,mediaId:row.uploadedMediaId!,kind:row.attachment.kind,
          ...(row.text?{caption:row.text}:{}),...(row.attachment.kind==="document"&&row.attachment.fileName?{fileName:row.attachment.fileName}:{})},preflight)
          :await adapter.sendText({...send,text:row.text},preflight);
        return {message:publicCrmReply(await store.acceptReply(row.id,leaseToken,receipt.providerMessageId)),uncertain:false};
      } catch(error) {
        const isUncertain=error instanceof AttentionMetaError?error.uncertain:posting;
        const code=error instanceof AttentionMetaError?error.code:error instanceof CrmError?error.code:isUncertain?"ACK_PENDING":"SEND_PRECONDITION_FAILED";
        const failed=await store.failReply(row.id,leaseToken,{code,uncertain:isUncertain});
        if(!isUncertain && error instanceof CrmError && [401,403,404,409].includes(error.status))throw error;
        return {message:publicCrmReply(failed),uncertain:uncertain(failed)};
      }
  }
  async function findReply(actor:CrmActor,id:string,requestId:string) {
    try{return await store.getReply(actor,id,crmUuid(requestId));}catch(error){if(error instanceof CrmError&&error.status===404)return null;throw error;}
  }
  return {
    async send(actor:CrmActor,conversationId:string,raw:CrmReplyInput) {
      const input=preparedReply(raw);
      if(!adapter.status().canSend)throw new CrmError("La conexión de WhatsApp del CRM está pendiente de habilitación.",503,"MESSAGING_NOT_READY");
      return dispatch(actor,conversationId,await store.queueReply(actor,conversationId,input),input.requestId);
    },
    async templates(actor:CrmActor,conversationId:string):Promise<CrmTemplateCatalogue> {
      await store.detail(actor,conversationId);
      const definitions=adapter.status().configured?await adapter.listManualTemplates():[];
      const detail=await store.detail(actor,conversationId),counts=new Map<string,number>();
      for(const definition of definitions)counts.set(definition.key,(counts.get(definition.key)||0)+1);
      const canSend=adapter.status().canSend&&detail.permissions.manage&&detail.conversation.status!=="closed";
      return {templates:definitions.map(publicMetaTemplate).map(template=>counts.get(template.key)!>1
          ?{...template,available:false,reason:"Meta devolvió versiones duplicadas de esta plantilla. Actualiza el catálogo."}:template),
        canSend,reason:canSend?null:detail.conversation.status==="closed"?"Reabre la conversación antes de responder.":"La conexión de WhatsApp del CRM está pendiente de habilitación.",
        conversationVersion:detail.conversation.version,requiresBindingConfirmation:false};
    },
    async sendTemplate(actor:CrmActor,conversationId:string,raw:CrmTemplateIntent) {
      const input=parseCrmTemplateIntent(raw as unknown as Record<string,unknown>);
      let queued=await findReply(actor,conversationId,input.requestId);
      if(queued){
        if(!queued.template || templateIntentFingerprint(conversationId,input)!==templateIntentFingerprint(conversationId,{version:queued.conversationVersion,
          templateKey:queued.template.definition.key,revision:queued.template.definition.revision,parameters:queued.template.parameters}))
          throw new CrmError("La solicitud ya se utilizó con otro contenido.",409,"IDEMPOTENCY_CONFLICT");
      } else {
        const detail=await store.detail(actor,conversationId);
        if(!adapter.status().canSend || !detail.permissions.manage)throw new CrmError("El envío de plantillas no está habilitado.",503,"MESSAGING_NOT_READY");
        const matches=(await adapter.listManualTemplates()).filter(template=>template.key===input.templateKey);
        if(matches.length!==1 || matches[0].revision!==input.revision)throw new CrmError("La plantilla cambió. Actualiza el catálogo y revisa el mensaje.",409,"TEMPLATE_CHANGED");
        const template={definition:matches[0],parameters:input.parameters},compiled=compileMetaTemplate(template);
        queued=await store.queueReply(actor,conversationId,{requestId:input.requestId,version:input.version,text:compiled.text,template});
      }
      return dispatch(actor,conversationId,queued,input.requestId);
    },
    async reply(actor:CrmActor,conversationId:string,requestId:string) {
      const result=await findReply(actor,conversationId,requestId);
      return {message:result?publicCrmReply(result):null,uncertain:result?uncertain(result):false};
    },
    async cancel(actor:CrmActor,conversationId:string,requestId:string) {const result=await store.cancelReply(actor,conversationId,crmUuid(requestId));return {message:publicCrmReply(result),cancelled:true};},
    async media(actor:CrmActor,conversationId:string,messageId:string,range?:string|null) {
      const descriptor=await store.media(actor,conversationId,messageId);assertScope(descriptor);
      let result:MetaMediaDownload;
      if(descriptor.bytes){verifyHash(descriptor.bytes,descriptor.sha256);result=rangeBytes(descriptor.bytes,descriptor.mimeType,range);}
      else {
        if(!descriptor.mediaId)throw new CrmError("El archivo no está disponible.",404,"MEDIA_UNAVAILABLE");
        result=await adapter.downloadMedia({mediaId:descriptor.mediaId,range,expectedSha256:descriptor.sha256});
      }
      const current=await store.media(actor,conversationId,messageId);assertScope(current);
      if(current.mediaId!==descriptor.mediaId || current.mimeType!==result.mimeType || current.sha256!==descriptor.sha256)
        throw new CrmError("El archivo cambió. Actualiza la conversación.",409);
      return {...result,fileName:current.fileName,kind:current.kind};
    },
  };
}
async function runtime() {
  const {crmStore}=await import("./crm-storage");
  return createCrmMessaging(crmStore,createMetaAttentionAdapter());
}
export const crmMessaging = {
  templates:async(actor:CrmActor,id:string)=>(await runtime()).templates(actor,id),
  sendTemplate:async(actor:CrmActor,id:string,intent:CrmTemplateIntent)=>(await runtime()).sendTemplate(actor,id,intent),
  send:async(actor:CrmActor,id:string,input:CrmReplyInput)=>(await runtime()).send(actor,id,input),
  reply:async(actor:CrmActor,id:string,requestId:string)=>(await runtime()).reply(actor,id,requestId),
  cancel:async(actor:CrmActor,id:string,requestId:string)=>(await runtime()).cancel(actor,id,requestId),
  media:async(actor:CrmActor,id:string,messageId:string,range?:string|null)=>(await runtime()).media(actor,id,messageId,range),
};
