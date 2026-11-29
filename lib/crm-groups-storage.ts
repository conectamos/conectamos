import "server-only";
import { createHash, randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { CrmError, crmText, crmUuid } from "./crm-core";
import { crmSignatureName, crmSignedText } from "./crm-signature";
import { assertTeamMember, currentActor, type CrmDatabase, type CrmDb } from "./crm-storage";
import type { CrmActor, CrmDeliveryStatus } from "./crm-types";
import type { CrmGroupEvents, CrmGroupInbox, CrmGroupMessage, CrmGroupScope, CrmGroupSendResult } from "./crm-groups-types";
import { isCrmGroupId } from "./crm-groups-types";

type GroupRow = { id:string; wabaId:string; phoneNumberId:string; groupId:string; name:string;
  status:"active"|"suspended"|"deleted"; statusAt:Date|string|null; lastInboundAt:Date|string|null };
type MessageRow = { id:string; groupRecordId:string; wamid:string|null; direction:"inbound"|"outbound";
  author:string; participantId:string|null; text:string; sentAt:Date|string; deliveryStatus:CrmDeliveryStatus;
  deliveryAt:Date|string|null; actorKey:string|null; requestId:string|null; fingerprint:string|null;
  sendStartedAt:Date|string|null; postStartedAt:Date|string|null };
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
function serialize(row:MessageRow,now:Date):CrmGroupMessage {
  return {id:row.id,direction:row.direction,author:row.author,text:row.text,sentAt:iso(row.sentAt),
    deliveryStatus:row.deliveryStatus==='sending'&&row.sendStartedAt&&timestamp(row.sendStartedAt)<=now.getTime()-120000?'uncertain':row.deliveryStatus};
}
async function ready(tx:CrmDb) {
  const [row]=await tx.$queryRawUnsafe<{ready:boolean}[]>(`SELECT to_regclass('public."CrmGroup"') IS NOT NULL AND to_regclass('public."CrmGroupMessage"') IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmGroupMessage' AND column_name='postStartedAt' AND data_type='timestamp with time zone' AND is_nullable='YES') AS ready`);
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
  await tx.$queryRawUnsafe(`SELECT pg_notify('conectamos_crm_changes','{"kind":"groups"}')`);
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
        return {configured:true,group:{id:scope.groupId,name:scope.name,canSend:reason===null,reason},messages:rows.slice(0,100).reverse().map(row=>serialize(row,at)),hasMore:rows.length>100};
      },txOptions);
    },
    async attempt(actor:CrmActor,rawScope:CrmGroupScope,requestId:string):Promise<CrmGroupMessage|null> {
      const scope=validScope(rawScope),request=crmUuid(requestId);
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);const group=await findGroup(tx,scope);
        if(!group)return null;
        const [row]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid AND direction='outbound'`,group.id,actor.key,request);
        return row?serialize(row,at):null;
      },txOptions);
    },
    async startSend(actor:CrmActor,rawScope:CrmGroupScope,requestId:string,untrustedText:string,sendEnabled:boolean):Promise<{message:CrmGroupMessage;shouldSend:boolean}> {
      const scope=validScope(rawScope),request=crmUuid(requestId),original=crmText(untrustedText,4096);
      const fingerprint=createHash('sha256').update(original).digest('hex');
      return database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);
        const {group}=await ensureGroup(tx,scope,at);
        const [prior]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE "groupRecordId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid FOR UPDATE`,group.id,actor.key,request);
        if(prior){
          if(prior.fingerprint!==fingerprint)throw new CrmError("La solicitud ya se utilizó con otro mensaje.",409,"IDEMPOTENCY_CONFLICT");
          return {message:serialize(prior,at),shouldSend:false};
        }
        requireSend(group,sendEnabled,at);
        const author=crmSignatureName(actor.name),text=crmSignedText(author,original,4096);
        const [row]=await tx.$queryRawUnsafe<MessageRow[]>(`INSERT INTO "CrmGroupMessage"(id,"groupRecordId",direction,author,text,"sentAt","deliveryStatus","actorKey","requestId",fingerprint,"sendStartedAt","createdAt") VALUES($1::uuid,$2::uuid,'outbound',$3,$4,$5::timestamptz,'sending',$6,$7::uuid,$8,$5::timestamptz,$5::timestamptz) RETURNING *`,randomUUID(),group.id,author,text,at,actor.key,request,fingerprint);
        await changed(tx);return {message:serialize(row,at),shouldSend:true};
      },txOptions);
    },
    async beforeSend(actor:CrmActor,rawScope:CrmGroupScope,messageId:string):Promise<void> {
      const scope=validScope(rawScope),id=crmUuid(messageId);
      await database.$transaction(async tx=>{
        const at=now();await permitted(tx,actor,at);await ready(tx);await lockGroup(tx,scope);
        const group=await findGroup(tx,scope,true);requireSend(group,true,at);
        const [row]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmGroupMessage" WHERE id=$1::uuid AND "groupRecordId"=$2::uuid AND "actorKey"=$3 AND direction='outbound' FOR UPDATE`,id,group!.id,actor.key);
        if(!row)throw new CrmError("El intento no está disponible para este perfil y grupo.",404,"NOT_FOUND");
        if(row.deliveryStatus!=='sending'||row.postStartedAt||!row.sendStartedAt||timestamp(row.sendStartedAt)<=at.getTime()-120000)throw new CrmError("El envío ya fue iniciado o requiere conciliación. No lo reenvíes.",409,"SEND_ALREADY_STARTED");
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
        if(status===row.deliveryStatus&&(!providerId||row.wamid===providerId))return serialize(row,at);
        const [updated]=await tx.$queryRawUnsafe<MessageRow[]>(`UPDATE "CrmGroupMessage" SET "deliveryStatus"=$2,wamid=COALESCE(wamid,$3) WHERE id=$1::uuid RETURNING *`,id,status,providerId);
        await changed(tx);return serialize(updated,at);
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
