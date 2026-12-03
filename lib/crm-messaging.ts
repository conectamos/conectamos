import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { CrmError, crmDeliveryFailure, crmText, crmUuid } from "./crm-core";
import { AttentionMetaError, createMetaAttentionAdapter, getMetaAttentionScope, validateMetaAttentionMedia, type MetaMediaDownload } from "./crm-meta";
import type { CrmActor, CrmDetail, CrmMessage, CrmReply, CrmReplyInput } from "./crm-types";

import { compileMetaTemplate, parseCrmTemplateIntent, publicMetaTemplate, templateIntentFingerprint } from "./crm-meta-templates";
import type { CrmTemplateCatalogue, CrmTemplateIntent } from "./crm-template-types";
import { CRM_TEMPLATE_SIGNATURE_REASON, crmSignatureName, crmSignedText, crmSignatureRequestId, crmTemplateSignatureKeys } from "./crm-signature";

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
  cancelReply(actor: CrmActor, conversationId: string, requestId: string): Promise<CrmReply|null>;
  media(actor: CrmActor, conversationId: string, messageId: string): Promise<MediaDescriptor>;
}
const EXTENSION: Record<string,string> = { "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp", "audio/aac":"aac",
  "audio/mp4":"m4a", "audio/mpeg":"mp3", "audio/amr":"amr", "audio/ogg":"ogg", "video/mp4":"mp4", "video/3gpp":"3gp", "application/pdf":"pdf" };
const uncertain = (reply: CrmReply) => ["sending", "uncertain"].includes(reply.status);
const accepted = (reply: CrmReply) => ["accepted", "sent", "delivered", "read"].includes(reply.status) && Boolean(reply.wamid);
type SendResult = { message: CrmMessage; uncertain: boolean; canResume?: boolean; canCancel?: boolean };
/** The durable server record is deliberately reduced to public message fields. */
export function publicCrmReply(reply: CrmReply): CrmMessage {
  const sentAt = new Date(reply.acceptedAt || reply.createdAt).toISOString();
  return { id: reply.messageId||reply.id, direction: "outbound", text: reply.text, author: reply.authorName, sentAt,
    deliveryStatus: reply.status, deliveryError: uncertain(reply)
      ? "WhatsApp aún no confirmó el resultado. Consulta este intento antes de volver a enviar."
      : reply.status === "failed" ? crmDeliveryFailure(reply.errorCode) : null, canReplyTo: Boolean(reply.wamid),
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
  async function signatureReply(actor:CrmActor,conversationId:string,row:CrmReply) {
    const dependency=row.attachment?.signatureRequestId;
    if(!dependency)return null;
    const signature=await store.getReply(actor,conversationId,dependency);
    if(dependency!==crmSignatureRequestId(row.actorKey,row.requestId)||!signature||signature.actorKey!==row.actorKey||signature.conversationId!==row.conversationId||
      signature.attachment||signature.template||signature.authorName!==row.authorName||!signature.fingerprint.startsWith(`signature:${row.requestId}:`)||
      signature.text!==crmSignedText(row.authorName,row.attachment!.kind==='audio'?'Nota de voz':'Sticker',4096))
      throw new CrmError("No se pudo verificar la identificación de este archivo.",409,"SIGNATURE_DEPENDENCY_INVALID");
    assertScope(signature);return signature;
  }
  async function dispatch(actor:CrmActor,conversationId:string,queued:CrmReply,requestId:string):Promise<SendResult> {
      assertScope(queued);
      if(queued.status!=="queued")return {message:publicCrmReply(queued),uncertain:uncertain(queued)};
      let signature=await signatureReply(actor,conversationId,queued);
      if(signature){
        if(signature.status==='queued')await dispatch(actor,conversationId,signature,signature.requestId);
        signature=await signatureReply(actor,conversationId,queued);
        if(signature?.status==='failed'){
          const cancelled=await store.cancelReply(actor,conversationId,requestId);
          if(!cancelled)throw new CrmError("El intento de archivo ya no está disponible.",409,"SIGNATURE_DEPENDENCY_INVALID");
          return {message:{...publicCrmReply(cancelled),deliveryError:"El archivo no se envió porque no se confirmó el mensaje con el nombre de quien responde."},uncertain:false};
        }
        if(!signature||!accepted(signature))return {message:{...publicCrmReply(queued),deliveryError:"La identificación del archivo está pendiente de confirmación. El archivo todavía no se ha enviado."},uncertain:true,canResume:false,canCancel:Boolean(signature?.status==='queued'&&!signature.sendStartedAt)};
      }
      const claim=await store.claimReply(actor,conversationId,requestId);let row=claim.reply;
      if(!claim.claimed || !row.leaseToken)return {message:publicCrmReply(row),uncertain:["queued","sending","uncertain"].includes(row.status)};
      const leaseToken=row.leaseToken;let posting=false;
      try {
        assertScope(row);
        if(!row.template && !claim.lastInboundAt)throw new CrmError("Hace falta un mensaje reciente del contacto para responder.",409,"SERVICE_WINDOW_CLOSED");
        const authorName=crmSignatureName(row.authorName);
        if(row.template){
          const keys=crmTemplateSignatureKeys(row.template.definition);
          if(!keys.length||keys.some(key=>row.template!.parameters[key]!==authorName))throw new CrmError(CRM_TEMPLATE_SIGNATURE_REASON,409,"TEMPLATE_SIGNATURE_REQUIRED");
        }else if(row.attachment&&['audio','sticker'].includes(row.attachment.kind)){
          if(!row.attachment.signatureRequestId)throw new CrmError("Este archivo requiere identificar a quien responde. Cancela el intento y vuelve a prepararlo.",409,"SIGNATURE_REQUIRED");
        }else if(crmSignedText(authorName,row.text,row.attachment?1024:4096)!==row.text)
          throw new CrmError("Este mensaje no incluye la identificación de quien responde. Cancela el intento y vuelve a prepararlo.",409,"SIGNATURE_REQUIRED");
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
    return store.getReply(actor,id,crmUuid(requestId));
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
      const authorName=crmSignatureName(actor.name);
      return {templates:definitions.map(publicMetaTemplate).map(template=>{
        const keys=crmTemplateSignatureKeys(template);
        const nameTooLong=template.parameters.some(parameter=>keys.includes(parameter.key)&&authorName.length>parameter.maxLength);
        return {...template,parameters:template.parameters.map(parameter=>keys.includes(parameter.key)?{...parameter,autoFill:"advisor" as const,value:authorName}:parameter),
          ...(counts.get(template.key)!>1?{available:false,reason:"Meta devolvió versiones duplicadas de esta plantilla. Actualiza el catálogo."}:
            !keys.length?{available:false,reason:template.reason||CRM_TEMPLATE_SIGNATURE_REASON}:
              nameTooLong?{available:false,reason:"El nombre de tu perfil excede el espacio aprobado para la firma de esta plantilla."}:{})};
      }),
        canSend,reason:canSend?null:detail.conversation.status==="closed"?"Reabre la conversación antes de responder.":"La conexión de WhatsApp del CRM está pendiente de habilitación.",
        conversationVersion:detail.conversation.version,requiresBindingConfirmation:false};
    },
    async sendTemplate(actor:CrmActor,conversationId:string,raw:CrmTemplateIntent) {
      const input=parseCrmTemplateIntent(raw as unknown as Record<string,unknown>);
      let queued=await findReply(actor,conversationId,input.requestId);
      if(queued){
        const keys=queued.template?crmTemplateSignatureKeys(queued.template.definition):[];
        const replay={...input,parameters:{...input.parameters,...Object.fromEntries(keys.map(key=>[key,crmSignatureName(queued!.authorName)]))}};
        if(!queued.template || templateIntentFingerprint(conversationId,replay)!==templateIntentFingerprint(conversationId,{version:queued.conversationVersion,
          templateKey:queued.template.definition.key,revision:queued.template.definition.revision,parameters:queued.template.parameters}))
          throw new CrmError("La solicitud ya se utilizó con otro contenido.",409,"IDEMPOTENCY_CONFLICT");
      } else {
        const detail=await store.detail(actor,conversationId);
        if(!adapter.status().canSend || !detail.permissions.manage)throw new CrmError("El envío de plantillas no está habilitado.",503,"MESSAGING_NOT_READY");
        const matches=(await adapter.listManualTemplates()).filter(template=>template.key===input.templateKey);
        if(matches.length!==1 || matches[0].revision!==input.revision)throw new CrmError("La plantilla cambió. Actualiza el catálogo y revisa el mensaje.",409,"TEMPLATE_CHANGED");
        const keys=crmTemplateSignatureKeys(matches[0]);
        if(!keys.length)throw new CrmError(CRM_TEMPLATE_SIGNATURE_REASON,409,"TEMPLATE_SIGNATURE_REQUIRED");
        const authorName=crmSignatureName(actor.name);
        if(matches[0].parameters.some(parameter=>keys.includes(parameter.key)&&authorName.length>parameter.maxLength))throw new CrmError("El nombre de tu perfil excede el espacio aprobado para la firma de esta plantilla.",409,"TEMPLATE_SIGNATURE_TOO_LONG");
        const template={definition:matches[0],parameters:{...input.parameters,...Object.fromEntries(keys.map(key=>[key,authorName]))}},compiled=compileMetaTemplate(template);
        queued=await store.queueReply(actor,conversationId,{requestId:input.requestId,version:input.version,text:compiled.text,template});
      }
      return dispatch(actor,conversationId,queued,input.requestId);
    },
    async reply(actor:CrmActor,conversationId:string,requestId:string) {
      const result=await findReply(actor,conversationId,requestId);
      const signature=result&&result.status==='queued'?await signatureReply(actor,conversationId,result):null;
      const blocked=Boolean(signature&&!accepted(signature));
      return {message:result?{...publicCrmReply(result),...(blocked?{deliveryError:signature?.status==='failed'?'El mensaje con el nombre no se envió. Cancela este intento antes de preparar otro archivo.':'La identificación del archivo está pendiente de confirmación. El archivo todavía no se ha enviado.'}:{})}:null,
        uncertain:result?uncertain(result)||blocked:false,canStartNew:result?.canStartNew===true,
        canResume:Boolean(result?.status==='queued'&&!result.leaseToken&&(!signature||signature.status==='queued'&&!signature.leaseToken||accepted(signature))),
        canCancel:!result||Boolean(result.status==='queued'&&!result.sendStartedAt&&(!signature||signature.status==='failed'||accepted(signature)||signature.status==='queued'&&!signature.sendStartedAt))};
    },
    async resume(actor:CrmActor,conversationId:string,requestId:string):Promise<SendResult> {
      const row=await findReply(actor,conversationId,requestId);
      if(!row)throw new CrmError("Envío no encontrado.",404,"NOT_FOUND");
      if(!adapter.status().canSend)throw new CrmError("El canal no está habilitado para continuar este envío.",503,"MESSAGING_NOT_READY");
      return dispatch(actor,conversationId,row,row.requestId);
    },
    async cancel(actor:CrmActor,conversationId:string,requestId:string) {
      const result=await store.cancelReply(actor,conversationId,crmUuid(requestId));
      return {message:result?publicCrmReply(result):null,cancelled:true};
    },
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
  resume:async(actor:CrmActor,id:string,requestId:string)=>(await runtime()).resume(actor,id,requestId),
  cancel:async(actor:CrmActor,id:string,requestId:string)=>(await runtime()).cancel(actor,id,requestId),
  media:async(actor:CrmActor,id:string,messageId:string,range?:string|null)=>(await runtime()).media(actor,id,messageId,range),
};
