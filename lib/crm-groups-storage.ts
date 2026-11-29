import "server-only";
import { createHash, randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { CrmError, crmText, crmUuid } from "./crm-core";
import { crmSignatureName, crmSignedText, crmSignatureRequestId } from "./crm-signature";
import { validateMetaAttentionMedia } from "./crm-meta";
import { assertTeamMember, currentActor, type CrmDatabase, type CrmDb } from "./crm-storage";
import type { CrmActor, CrmDeliveryStatus } from "./crm-types";
import type { CrmGroupEvents, CrmGroupInbox, CrmGroupMessage, CrmGroupScope, CrmGroupSendResult, CrmGroupAttachmentInput, CrmGroupAttempt } from "./crm-groups-types";
import { isCrmGroupId } from "./crm-groups-types";

type GroupRow = { id:string; wabaId:string; phoneNumberId:string; groupId:string; name:string;
  status:"active"|"suspended"|"deleted"; statusAt:Date|string|null; lastInboundAt:Date|string|null };
type Attachment = Omit<CrmGroupAttachmentInput,'bytes'>;
export type CrmGroupOutbound = { id:string; groupRecordId:string; wamid:string|null; direction:"inbound"|"outbound";
  author:string; participantId:string|null; text:string; sentAt:Date|string; deliveryStatus:CrmDeliveryStatus;
  deliveryAt:Date|string|null; actorKey:string|null; requestId:string|null; fingerprint:string|null;
  sendStartedAt:Date|string|null; postStartedAt:Date|string|null; attachment:Attachment|null; attachmentBytes:Uint8Array|null;
  uploadedMediaId:string|null; signatureMessageId:string|null; auxiliaryFor:string|null };
type MessageRow=CrmGroupOutbound;
const txOptions = { isolationLevel:"ReadCommitted" as const,timeout:30000,maxWait:10000 };
const statuses = { queued:0,sending:0,uncertain:0,failed:0,accepted:1,sent:2,delivered:3,read:4 };
const timestamp = (value:Date|string) => new Date(value).getTime();
const iso = (value:Date|string) => new Date(value).toISOString();
const wamid = (value:unknown) => {
  if(typeof value!=="string"||!/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(value))throw new CrmError("Identificador de WhatsApp inválido.");
  return value;
};
function validScope(scope:CrmGroupScope):CrmGroupScope {
  if(!scope||typeof scope.wabaId!=='string'||typeof scope.phoneNumberId!=='string'||
    !/^\d{5,30}$/.test(scope.wabaId)||!/^\d{5,30}$/.test(scope.phoneNumberId)||!isCrmGroupId(scope.groupId))throw new CrmError("El grupo de WhatsApp no está configurado.",503,"GROUP_NOT_CONFIGURED");
  return {...scope,name:crmText(scope.name,160)};
}
function eventTime(value:string,now:Date):Date {
  if(typeof value!=="string"||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)||!Number.isFinite(Date.parse(value)))throw new CrmError("Fecha de evento de grupo inválida.");
  const at=new Date(value);
  if(at.getTime()>now.getTime()+300000)throw new CrmError("Fecha de evento de grupo inválida.");
  return at;
}
function serialize(row:MessageRow,now:Date,scope?:CrmGroupScope):CrmGroupMessage {
  return {id:row.id,direction:row.direction,author:row.author,text:row.text,sentAt:iso(row.sentAt),
    deliveryStatus:row.deliveryStatus==='sending'&&row.sendStartedAt&&timestamp(row.sendStartedAt)<=now.getTime()-120000?'uncertain':row.deliveryStatus,
    ...(row.attachment&&scope?{attachment:{kind:row.attachment.kind,mimeType:row.attachment.mimeType,fileName:row.attachment.fileName,
      url:`/api/crm/groups/messages/${row.id}/media?groupId=${encodeURIComponent(scope.groupId)}`}}:{})};
}
async function ready(tx:CrmDb) {
  const [row]=await tx.$queryRawUnsafe<{ready:boolean}[]>(`SELECT to_regclass('public."CrmGroup"') IS NOT NULL AND to_regclass('public."CrmGroupMessage"') IS NOT NULL AND (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmGroupMessage' AND is_nullable='YES' AND ((column_name='postStartedAt' AND data_type='timestamp with time zone') OR (column_name='attachment' AND data_type='jsonb') OR (column_name='attachmentBytes' AND data_type='bytea') OR (column_name='uploadedMediaId' AND data_type='text') OR (column_name IN ('signatureMessageId','auxiliaryFor') AND data_type='uuid')))=6 AS ready`);
  if(!row?.ready)throw new CrmError("Los grupos requieren aplicar la migración CRM revisada.",503,"SCHEMA_REQUIRED");
}
async function permitted(tx:CrmDb,actor:CrmActor,at:Date) {
  await currentActor(tx,actor,at);
  await assertTeamMember(tx,actor);
}
async function lockGroup(tx:CrmDb,scope:CrmGroupScope) {
  await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,
    `conectamos:crm:groups:${JSON.stringify([scope.wabaId,scope.phoneNumberId,scope.groupId])}`);
}
async function findGroup(tx:CrmDb,scope:CrmGroupScope,lock=false):Promise<GroupRow|null> {
  const [row]=await tx.$queryRawUnsafe<GroupRow[]>(`SELECT * FROM "CrmGroup" WHERE "wabaId"=$1 AND "phoneNumberId"=$2 AND "groupId"=$3 ${lock?'FOR UPDATE':''}`,scope.wabaId,scope.phoneNumberId,scope.groupId);
  return row??null;
}
async function ensureGroup(tx:CrmDb,scope:CrmGroupScope,at:Date):Promise<{group:GroupRow;changed:boolean}> {
  const existing=await findGroup(tx,scope,true);
  if(existing)return {group:existing,changed:false};
  const [group]=await tx.$queryRawUnsafe<GroupRow[]>(`INSERT INTO "CrmGroup"("wabaId","phoneNumberId","groupId",name,"createdAt","updatedAt") VALUES($1,$2,$3,$4,$5::timestamptz,$5::timestamptz) RETURNING *`,scope.wabaId,scope.phoneNumberId,scope.groupId,scope.name,at);
  return {group,changed:true};
}
async function changed(tx:CrmDb) {
  // Only an invalidation; group IDs, participants and content never enter NOTIFY.
  await tx.$queryRawUnsafe(`SELECT pg_notify('conectamos_crm_changes','{"kind":"groups"}')::text AS notified`);
}
function sendReason(group:GroupRow|null,sendEnabled:boolean,now:Date):string|null {
  if(!sendEnabled)return "El envío al grupo todavía no está habilitado.";
  if(group?.status==='deleted')return "Este grupo fue eliminado en WhatsApp.";
  if(group?.status==='suspended')return "WhatsApp suspendió temporalmente este grupo.";
  if(!group?.lastInboundAt)return "Espera un mensaje de un participante del grupo para responder.";
  if(timestamp(group.lastInboundAt)<=now.getTime()-86400000)return "La ventana de atención del grupo terminó. Espera un nuevo mensaje de un participante.";
  return null;
}
function requireSend(group:GroupRow|null,sendEnabled:boolean,now:Date) {
  const reason=sendReason(group,sendEnabled,now);
  if(reason)throw new CrmError(reason,!sendEnabled?503:409,!sendEnabled?'GROUP_SEND_DISABLED':group?.status==='deleted'?'GROUP_DELETED':group?.status==='suspended'?'GROUP_SUSPENDED':'GROUP_WINDOW_CLOSED');
}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cancelledHash=(scope:CrmGroupScope,requestId:string)=>digest({action:'cancel_group_reply',scope:[scope.wabaId,scope.phoneNumberId,scope.groupId],requestId});
async function cancellation(tx:CrmDb,actor:CrmActor,scope:CrmGroupScope,requestId:string):Promise<boolean>{
  const [row]=await tx.$queryRawUnsafe<{fingerprint:string}[]>(`SELECT fingerprint FROM "CrmRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,actor.key,requestId);
  if(!row)return false;
  if(row.fingerprint!==cancelledHash(scope,requestId))throw new CrmError("El identificador ya se utilizó en otra gestión.",409,"IDEMPOTENCY_CONFLICT");
  return true;
}
async function part(tx:CrmDb,groupId:string,actor:CrmActor,id:string,lock=false):Promise<MessageRow>{
  const [row]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE id=$1::uuid AND "groupRecordId"=$2::uuid AND "actorKey"=$3 AND direction='outbound' ${lock?'FOR UPDATE':''}`,crmUuid(id),groupId,actor.key);
  if(!row)throw new CrmError("El intento no está disponible para este perfil y grupo.",404,"NOT_FOUND");return row;
}
const confirmed=(row:MessageRow)=>statuses[row.deliveryStatus]>0;
const recoverable=(row:MessageRow,at:Date)=>!row.postStartedAt&&(row.deliveryStatus==='queued'||row.deliveryStatus==='failed'||row.deliveryStatus==='sending'&&Boolean(row.sendStartedAt&&timestamp(row.sendStartedAt)<=at.getTime()-120000));
async function dependency(tx:CrmDb,group:GroupRow,actor:CrmActor,row:MessageRow):Promise<MessageRow|null>{
  if(!row.signatureMessageId)return null;
  const header=await part(tx,group.id,actor,row.signatureMessageId);
  if(!row.attachment||row.attachment.kind!=='audio'||header.auxiliaryFor!==row.id||header.author!==row.author||header.attachment||header.signatureMessageId)
    throw new CrmError("La identificación del audio no es válida.",409,"GROUP_SIGNATURE_INVALID");
  return header;
}
async function assertPart(tx:CrmDb,group:GroupRow,actor:CrmActor,row:MessageRow,at:Date){
  if(row.deliveryStatus!=='sending'||row.postStartedAt||!row.sendStartedAt||timestamp(row.sendStartedAt)<=at.getTime()-120000)throw new CrmError("El envío ya fue iniciado o requiere conciliación. No lo reenvíes.",409,"SEND_ALREADY_STARTED");
  if(row.requestId&&!row.auxiliaryFor&&await cancellation(tx,actor,{...group,name:group.name},row.requestId))throw new CrmError("El intento fue cancelado.",409,"SEND_CANCELLED");
  const header=await dependency(tx,group,actor,row);
  if(header&&!confirmed(header))throw new CrmError("Espera la confirmación del mensaje con el nombre de quien responde.",409,"GROUP_SIGNATURE_PENDING");
  if(row.auxiliaryFor){
    const parent=await part(tx,group.id,actor,row.auxiliaryFor);
    if(parent.signatureMessageId!==row.id||parent.author!==row.author||parent.attachment?.kind!=='audio'||parent.postStartedAt||parent.deliveryStatus!=='queued')throw new CrmError("El audio asociado ya no permite esta identificación.",409,"GROUP_SIGNATURE_INVALID");
    if(parent.requestId&&await cancellation(tx,actor,{...group,name:group.name},parent.requestId))throw new CrmError("El intento fue cancelado.",409,"SEND_CANCELLED");
  }
}
function attachmentInput(input:CrmGroupAttachmentInput):{metadata:Attachment;bytes:Uint8Array}{
  const validated=validateMetaAttentionMedia({bytes:input.bytes,mimeType:input.mimeType,kind:input.kind,...(input.fileName?{fileName:input.fileName}:{})});
  if(!['image','audio'].includes(validated.kind))throw new CrmError("En grupos puedes adjuntar imágenes JPEG/PNG o audios compatibles.",415);
  const hash=createHash('sha256').update(input.bytes).digest('hex');
  if(input.sha256!==hash||input.size!==input.bytes.byteLength)throw new CrmError("El archivo del grupo no coincide con sus datos.",400,"INVALID_MEDIA_HASH");
  return {metadata:{kind:validated.kind as 'image'|'audio',mimeType:validated.mimeType,fileName:input.fileName,size:input.size,sha256:hash},bytes:input.bytes};
}

/** The groups pilot deliberately has no customer aliases, assignment or sales. */
export function createCrmGroupsStore(database:CrmDatabase=prisma,now:()=>Date=()=>new Date()) {
  return {
    async authorize(actor:CrmActor):Promise<void> {
      await database.$transaction(tx=>permitted(tx,actor,now()),txOptions);
    },
    async inbox(actor:CrmActor,rawScope:CrmGroupScope|null,sendEnabled:boolean):Promise<CrmGroupInbox> {
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);
        if(!rawScope)return {configured:false,group:null,messages:[],hasMore:false};
        const scope=validScope(rawScope);await ready(tx);
        const group=await findGroup(tx,scope),reason=sendReason(group,sendEnabled,at);
        const rows=group?await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid ORDER BY "sentAt" DESC,id DESC LIMIT 101`,group.id):[];
        return {configured:true,group:{id:scope.groupId,name:scope.name,canSend:reason===null,canAudio:reason===null&&process.env.CRM_AUDIO_ENABLED==='true',reason},messages:rows.slice(0,100).reverse().map(row=>serialize(row,at,scope)),hasMore:rows.length>100};
      },txOptions);
    },
    async attempt(actor:CrmActor,rawScope:CrmGroupScope,requestId:string):Promise<CrmGroupMessage|null> {
      const scope=validScope(rawScope),request=crmUuid(requestId);
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);const group=await findGroup(tx,scope);
        if(!group)return null;
        const [row]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid AND direction='outbound'`,group.id,actor.key,request);
        return row?serialize(row,at,scope):null;
      },txOptions);
    },
    async startSend(actor:CrmActor,rawScope:CrmGroupScope,requestId:string,untrustedText:string,sendEnabled:boolean,attachment?:CrmGroupAttachmentInput):Promise<{message:CrmGroupMessage;shouldSend:boolean}> {
      const scope=validScope(rawScope),request=crmUuid(requestId),file=attachment?attachmentInput(attachment):null,original=crmText(untrustedText,file?1024:4096,Boolean(file));
      if(file?.metadata.kind==='audio'&&original)throw new CrmError("Envía el audio sin texto y conserva el texto como borrador.");
      const fingerprint=file?digest({text:original,attachment:file.metadata}):createHash('sha256').update(original).digest('hex');
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);
        const {group}=await ensureGroup(tx,scope,at);
        if(await cancellation(tx,actor,scope,request))throw new CrmError("Este intento de grupo fue cancelado. Prepara uno nuevo.",409,"SEND_CANCELLED");
        const [prior]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid FOR UPDATE`,group.id,actor.key,request);
        if(prior){
          if(prior.fingerprint!==fingerprint)throw new CrmError("La solicitud ya se utilizó con otro mensaje.",409,"IDEMPOTENCY_CONFLICT");
          return {message:serialize(prior,at,scope),shouldSend:false};
        }
        requireSend(group,sendEnabled,at);
        const author=crmSignatureName(actor.name),audio=file?.metadata.kind==='audio',text=audio?'':crmSignedText(author,original,file?1024:4096),id=randomUUID(),signature=audio?randomUUID():null;
        const [row]=await tx.$queryRawUnsafe<MessageRow[]>(`INSERT INTO "CrmGroupMessage"(id,"groupRecordId",direction,author,text,"sentAt","deliveryStatus","actorKey","requestId",fingerprint,"sendStartedAt","createdAt",attachment,"attachmentBytes","signatureMessageId") VALUES($1::uuid,$2::uuid,'outbound',$3,$4,$5::timestamptz,$6,$7,$8::uuid,$9,$5::timestamptz,$5::timestamptz,$10::jsonb,$11::bytea,$12::uuid) RETURNING *`,id,group.id,author,text,at,audio?'queued':'sending',actor.key,request,fingerprint,file?JSON.stringify(file.metadata):null,file?Buffer.from(file.bytes):null,signature);
        if(signature)await tx.$queryRawUnsafe(`INSERT INTO "CrmGroupMessage"(id,"groupRecordId",direction,author,text,"sentAt","deliveryStatus","actorKey","requestId",fingerprint,"sendStartedAt","createdAt","auxiliaryFor") VALUES($1::uuid,$2::uuid,'outbound',$3,$4,$5::timestamptz,'sending',$6,$7::uuid,$8,$5::timestamptz,$5::timestamptz,$9::uuid) RETURNING id`,signature,group.id,author,crmSignedText(author,'',4096),at,actor.key,crmSignatureRequestId(actor.key,request),digest({parent:id,author}),id);
        await changed(tx);return {message:serialize(row,at,scope),shouldSend:true};
      },txOptions);
    },
    async beforeSend(actor:CrmActor,rawScope:CrmGroupScope,messageId:string):Promise<void> {
      const scope=validScope(rawScope),id=crmUuid(messageId);
      await database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);
        const group=await findGroup(tx,scope,true);requireSend(group,true,at);
        const row=await part(tx,group!.id,actor,id,true);await assertPart(tx,group!,actor,row,at);
        await tx.$queryRawUnsafe(`UPDATE "CrmGroupMessage" SET "postStartedAt"=$2::timestamptz,"sentAt"=$2::timestamptz WHERE id=$1::uuid RETURNING id`,id,at);
        await changed(tx);
      },txOptions);
    },
    async finishSend(rawScope:CrmGroupScope,messageId:string,result:CrmGroupSendResult):Promise<CrmGroupMessage> {
      const scope=validScope(rawScope),id=crmUuid(messageId);
      if(!result||!['accepted','failed','uncertain'].includes(result.status))throw new CrmError("Resultado de envío inválido.");
      const providerId=result.status==='accepted'?wamid(result.wamid):null;
      return database.$transaction(async tx=>{
        const at=now();await ready(tx);await lockGroup(tx,scope);const group=await findGroup(tx,scope,true);
        const [row]=group?await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE id=$1::uuid AND "groupRecordId"=$2::uuid AND direction='outbound' FOR UPDATE`,id,group.id):[];
        if(!row)throw new CrmError("Intento de grupo no encontrado.",404,"NOT_FOUND");
        if(providerId&&(!row.postStartedAt||row.wamid&&row.wamid!==providerId))throw new CrmError("La confirmación no coincide con un envío iniciado.",409,"GROUP_RECEIPT_MISMATCH");
        const status=result.status==='accepted'?(row.deliveryStatus==='sending'||row.deliveryStatus==='uncertain'?'accepted':row.deliveryStatus):statuses[row.deliveryStatus]>0||row.deliveryStatus==='failed'?row.deliveryStatus:result.status;
        if(status===row.deliveryStatus&&(!providerId||row.wamid===providerId))return serialize(row,at,scope);
        const [updated]=await tx.$queryRawUnsafe<MessageRow[]>(`UPDATE "CrmGroupMessage" SET "deliveryStatus"=$2,wamid=COALESCE(wamid,$3) WHERE id=$1::uuid RETURNING *`,id,status,providerId);
        await changed(tx);return serialize(updated,at,scope);
      },txOptions);
    },
    async outbound(actor:CrmActor,rawScope:CrmGroupScope,messageId:string):Promise<CrmGroupOutbound>{
      const scope=validScope(rawScope),id=crmUuid(messageId);
      return database.$transaction(async tx=>{await permitted(tx,actor,now());await ready(tx);const group=await findGroup(tx,scope);if(!group)throw new CrmError("Grupo no disponible.",404,"NOT_FOUND");return part(tx,group.id,actor,id);},txOptions);
    },
    async state(actor:CrmActor,rawScope:CrmGroupScope,requestId:string,sendEnabled:boolean):Promise<CrmGroupAttempt>{
      const scope=validScope(rawScope),request=crmUuid(requestId);
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);const group=await findGroup(tx,scope),cancelled=await cancellation(tx,actor,scope,request);
        const [row]=group?await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid AND direction='outbound' AND "auxiliaryFor" IS NULL`,group.id,actor.key,request):[];
        if(!row)return {message:null,canResume:false,canCancel:!cancelled,...(cancelled?{cancelled:true}:{})};
        const header=await dependency(tx,group!,actor,row),headerUnknown=Boolean(header&&(header.deliveryStatus==='uncertain'||header.deliveryStatus==='sending'&&header.postStartedAt));
        const headerReady=!header||confirmed(header)||recoverable(header,at);
        return {message:serialize(row,at,scope),canResume:!cancelled&&sendReason(group,sendEnabled,at)===null&&recoverable(row,at)&&headerReady&&!headerUnknown,
          canCancel:!cancelled&&!row.postStartedAt&&row.deliveryStatus!=='uncertain'&&!headerUnknown,...(cancelled?{cancelled:true}:{})};
      },txOptions);
    },
    async claimPart(actor:CrmActor,rawScope:CrmGroupScope,messageId:string,sendEnabled:boolean):Promise<{claimed:boolean;row:CrmGroupOutbound}>{
      const scope=validScope(rawScope),id=crmUuid(messageId);
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);const group=await findGroup(tx,scope,true);requireSend(group,sendEnabled,at);
        const row=await part(tx,group!.id,actor,id,true);
        const parent=row.auxiliaryFor?await part(tx,group!.id,actor,row.auxiliaryFor):row;
        if(parent.requestId&&await cancellation(tx,actor,scope,parent.requestId))throw new CrmError("El intento fue cancelado.",409,"SEND_CANCELLED");
        if(!recoverable(row,at))return {claimed:false,row};
        const [updated]=await tx.$queryRawUnsafe<MessageRow[]>(`UPDATE "CrmGroupMessage" SET "deliveryStatus"='sending',"sendStartedAt"=$2::timestamptz WHERE id=$1::uuid RETURNING *`,id,at);
        await changed(tx);return {claimed:true,row:updated};
      },txOptions);
    },
    async beforeUpload(actor:CrmActor,rawScope:CrmGroupScope,messageId:string):Promise<void>{
      const scope=validScope(rawScope),id=crmUuid(messageId);
      await database.$transaction(async tx=>{const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);const group=await findGroup(tx,scope,true);requireSend(group,true,at);await assertPart(tx,group!,actor,await part(tx,group!.id,actor,id,true),at);},txOptions);
    },
    async uploaded(actor:CrmActor,rawScope:CrmGroupScope,messageId:string,mediaId:string):Promise<CrmGroupOutbound>{
      const scope=validScope(rawScope),id=crmUuid(messageId);if(!/^\d{5,30}$/.test(mediaId))throw new CrmError("Identificador de medio inválido.");
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);const group=await findGroup(tx,scope,true);requireSend(group,true,at);
        const row=await part(tx,group!.id,actor,id,true);await assertPart(tx,group!,actor,row,at);if(!row.attachment)throw new CrmError("El mensaje no contiene un archivo.");
        const [updated]=await tx.$queryRawUnsafe<MessageRow[]>(`UPDATE "CrmGroupMessage" SET "uploadedMediaId"=COALESCE("uploadedMediaId",$2) WHERE id=$1::uuid RETURNING *`,id,mediaId);return updated;
      },txOptions);
    },
    async cancel(actor:CrmActor,rawScope:CrmGroupScope,requestId:string):Promise<CrmGroupAttempt>{
      const scope=validScope(rawScope),request=crmUuid(requestId);
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);
        await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,`crm:${actor.key}:${request}`);
        const cancelled=await cancellation(tx,actor,scope,request),group=await findGroup(tx,scope,true);
        const [row]=group?await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid AND "auxiliaryFor" IS NULL FOR UPDATE`,group.id,actor.key,request):[];
        if(cancelled)return {message:row?serialize(row,at,scope):null,cancelled:true,canResume:false,canCancel:false};
        if(row){
          const header=await dependency(tx,group!,actor,row);
          if(row.postStartedAt||row.deliveryStatus==='uncertain'||header&&(header.deliveryStatus==='uncertain'||header.postStartedAt&&header.deliveryStatus==='sending'))throw new CrmError("Hay un envío pendiente de confirmación. Consulta su estado antes de cancelar.",409,"GROUP_SEND_PENDING");
          if(header&&!header.postStartedAt)await tx.$queryRawUnsafe(`UPDATE "CrmGroupMessage" SET "deliveryStatus"='failed' WHERE id=$1::uuid RETURNING id`,header.id);
          await tx.$queryRawUnsafe(`UPDATE "CrmGroupMessage" SET "deliveryStatus"='failed' WHERE id=$1::uuid RETURNING id`,row.id);row.deliveryStatus='failed';
        }
        await tx.$queryRawUnsafe(`INSERT INTO "CrmRequest"("actorKey","requestId",fingerprint,"createdAt") VALUES($1,$2::uuid,$3,$4::timestamptz) RETURNING "requestId"`,actor.key,request,cancelledHash(scope,request),at);
        await changed(tx);return {message:row?serialize(row,at,scope):null,cancelled:true,canResume:false,canCancel:false};
      },txOptions);
    },
    async media(actor:CrmActor,rawScope:CrmGroupScope,messageId:string):Promise<{bytes:Uint8Array;mimeType:string;fileName:string|null}>{
      const scope=validScope(rawScope),id=crmUuid(messageId);
      return database.$transaction(async tx=>{
        await permitted(tx,actor,now());await ready(tx);const group=await findGroup(tx,scope),[row]=group?await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE id=$1::uuid AND "groupRecordId"=$2::uuid`,id,group.id):[];
        if(!row?.attachment||!row.attachmentBytes)throw new CrmError("Archivo no disponible.",404,"NOT_FOUND");
        const file=attachmentInput({...row.attachment,bytes:new Uint8Array(row.attachmentBytes)});return {bytes:file.bytes,mimeType:file.metadata.mimeType,fileName:file.metadata.fileName};
      },txOptions);
    },
    async ingest(events:CrmGroupEvents):Promise<void> {
      const scope=validScope(events.scope);
      if(!events.messages.length&&!events.statuses.length&&!events.availability.length)return;
      await database.$transaction(async tx=>{
        const at=now();await ready(tx);await lockGroup(tx,scope);const ensured=await ensureGroup(tx,scope,at),group=ensured.group;
        let dirty=ensured.changed;
        for(const event of events.availability){
          if(!['active','suspended','deleted'].includes(event.status))throw new CrmError("Estado de grupo inválido.");
          const sentAt=eventTime(event.sentAt,at),priority={active:0,suspended:1,deleted:2};
          if(group.status==='deleted'||group.statusAt&&(sentAt.getTime()<timestamp(group.statusAt)||sentAt.getTime()===timestamp(group.statusAt)&&priority[event.status]<=priority[group.status]))continue;
          await tx.$queryRawUnsafe(`UPDATE "CrmGroup" SET status=$2,"statusAt"=$3::timestamptz,"updatedAt"=$4::timestamptz WHERE id=$1::uuid RETURNING id`,group.id,event.status,sentAt,at);
          group.status=event.status;group.statusAt=sentAt;dirty=true;
        }
        for(const event of events.messages){
          const id=wamid(event.wamid),sentAt=eventTime(event.sentAt,at),participant=crmText(event.participantId,512),author=crmText(event.author,160),text=crmText(event.text,16000);
          const rows=await tx.$queryRawUnsafe<{id:string}[]>(`INSERT INTO "CrmGroupMessage"("groupRecordId",wamid,direction,author,"participantId",text,"sentAt","deliveryStatus","createdAt") VALUES($1::uuid,$2,'inbound',$3,$4,$5,$6::timestamptz,'sent',$7::timestamptz) ON CONFLICT("groupRecordId",wamid) DO NOTHING RETURNING id`,group.id,id,author,participant,text,sentAt,at);
          if(!rows.length)continue;
          if(!group.lastInboundAt||sentAt.getTime()>timestamp(group.lastInboundAt)){
            await tx.$queryRawUnsafe(`UPDATE "CrmGroup" SET "lastInboundAt"=$2::timestamptz,"updatedAt"=$3::timestamptz WHERE id=$1::uuid RETURNING id`,group.id,sentAt,at);group.lastInboundAt=sentAt;
          }
          dirty=true;
        }
        for(const event of events.statuses){
          const id=wamid(event.wamid),sentAt=eventTime(event.sentAt,at);
          if(!['sent','delivered','read','failed'].includes(event.status))throw new CrmError("Estado de mensaje inválido.");
          const reference=event.reference?crmUuid(event.reference):null;
          let row:MessageRow|undefined;
          if(reference)[row]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND id=$2::uuid AND direction='outbound' FOR UPDATE`,group.id,reference);
          if(!row)[row]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND wamid=$2 AND direction='outbound' FOR UPDATE`,group.id,id);
          if(!row||!row.postStartedAt||row.wamid&&row.wamid!==id||row.deliveryAt&&sentAt.getTime()<timestamp(row.deliveryAt))continue;
          if(event.status==='failed'?statuses[row.deliveryStatus]>=3:statuses[event.status]<statuses[row.deliveryStatus])continue;
          if(row.deliveryStatus===event.status&&row.wamid===id)continue;
          await tx.$queryRawUnsafe(`UPDATE "CrmGroupMessage" SET wamid=COALESCE(wamid,$2),"deliveryStatus"=$3,"deliveryAt"=$4::timestamptz WHERE id=$1::uuid RETURNING id`,row.id,id,event.status,sentAt);dirty=true;
        }
        if(dirty)await changed(tx);
      },txOptions);
    },
  };
}
export const crmGroupsStore=createCrmGroupsStore();
