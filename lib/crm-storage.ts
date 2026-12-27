import { createHash, randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { assertCrmActor, CrmError, crmDeliveryFailure, crmTag, crmText, crmUuid, parseCrmAssignmentPolicy, parseCrmMutation, publicCrmActor, CRM_CONVERSION_WINDOW_DAYS, CRM_REPLY_LEASE_MS } from "./crm-core";
import type { CrmAccessRole } from "./crm-core";
import { CRM_STAGES } from "./crm-types";
import type { CrmActor, CrmAdvisor, CrmAdvisorCandidate, CrmAssignmentPolicy, CrmAssignmentPolicyInput, CrmBoard, CrmBoardColumn, CrmStage, CrmConversation, CrmDeleteInput, CrmDetail, CrmFilters, CrmInbox, CrmMessage, CrmMutation, CrmQuickReply, CrmReply, CrmReplyAttachment, CrmReplyInput, CrmTagOption } from "./crm-types";
import type { MetaScope, MetaWebhookEvents, MetaDeliveryStatus, MetaInboundMessage } from "./crm-meta";
import { getMetaAttentionScope } from "./crm-meta";
import { isMetaRecipient, isMetaBusinessUserId, metaRecipientPhone } from "./crm-meta-identity";
import { compileMetaTemplate } from "./crm-meta-templates";
import { crmSignatureName, crmSignedText, crmSignatureRequestId } from "./crm-signature";
import { CRM_ADVISOR_WELCOME_TEXT, renderCrmQuickReply } from "./crm-quick-replies";
import { createMarketingMetaAdapter } from "./marketing-meta";
import { MATEO_AUTO_ACTOR,MATEO_AUTO_DRAFT,MATEO_AUTO_NAME } from "./mateo-auto-contract";
import { isPilotActor, requirePilotActor, PILOT_ACTOR_KEY, createPilotActor,readPilotConfig } from "./crm-pilot-auth";
import { assertPilotMaySend,assertNativeReuseMaySend,pilotQuotaRemaining } from "./crm-pilot-inbound";
import { financialButtonCandidate, type FinancialIngestHook } from "./crm-financial-webhook";
import type { FinancialTransportBinding,FinancialTransportReservation,FinancialReturnReceipt } from "./crm-financial-entrypoints";
import type { FinancialConsentGuard } from "./crm-financial-consent";
import { assertFinancialSource,insertFinancialBinding,assertFinancialOutboxBinding,authorizedFinancialBinding,type FinancialReservationAuthority } from "./crm-financial-outbox-binding";
import { financialLinkEcho,financialContinuationEcho,financialHolderDataLinkEcho,redactFinancialCaptureText,type FinancialLinkDigestResolver } from "./crm-financial-link-redaction";
import {HOLDER_DATA_LINK_AUTHOR,HOLDER_DATA_LINK_DISPLAY,HOLDER_DATA_LINK_FINGERPRINT,holderDataLinkFingerprintValid,holderDataLinkReceiptRef,type HolderDataLinkAuthorize,type HolderDataLinkBinding,type HolderDataLinkReservation,type HolderDataLinkReserveResult} from "./crm-financial-holder-data-link-binding";
import {financialHolderDataLinkEnabled} from "./crm-financial-holder-data-link-mode";

// Ported from FINSERPAY Attention: explicit SQL scopes, transaction revalidation,
// append-only audit, request ledger and leased provider outbox. No financial joins.
export interface CrmDb { $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T> }
export interface CrmDatabase extends CrmDb { $transaction<T>(fn: (tx: CrmDb) => Promise<T>, options?: {isolationLevel:"ReadCommitted";timeout:number;maxWait:number}): Promise<T> }
type CampaignLookup = (adIds: readonly string[], requireComplete?: boolean) => Promise<ReadonlySet<string>>;
type Options = { now?: () => Date; scope?: MetaScope; advisorWelcomeRequired?: boolean; automaticAssignmentFrom?: string; automaticAssignmentAdIds?: string; activeCampaignAdIds?: CampaignLookup; pilotOnly?: boolean; financialWebhookRole?:string; nativeReuseOnly?:boolean; holderDataLinkOnly?:true };
type AssignmentPolicyRow = { mode: CrmAssignmentPolicy['mode']; version: number; updatedAt: Date|string; lastProfileId: number };
type ConversationRow = Omit<CrmConversation,"channel"|"createdAt"|"updatedAt"|"lastInboundAt"|"waitingSince"|"lastContactAt"|"preview"> & {
  scope:string;phoneNumberId:string;wabaId:string;createdAt:Date|string;updatedAt:Date|string;closedAt:Date|string|null;
  lastInboundAt:Date|string|null;waitingSince:Date|string|null;lastContactAt:Date|string|null;preview?:string|null;
};
type Attachment = Omit<CrmReplyAttachment,"bytes"> & {mediaId?:string};
type MessageRow = {id:string;conversationId:string;scope:string;wamid:string|null;direction:"inbound"|"outbound";text:string;author:string|null;
  sentAt:Date|string;deliveryStatus:CrmMessage["deliveryStatus"];errorCode:string|null;replyToWamid:string|null;attachment:Attachment|null;attachmentBytes:Uint8Array|null;readSequence:bigint|string|number};
type ReplyRow = Omit<CrmReply,"attachment"> & {attachment:Attachment|null;attachmentBytes:Uint8Array|null;messageId:string;deliveryAt:Date|string|null};
const transactionOptions = {isolationLevel:"ReadCommitted" as const,timeout:30000,maxWait:10000};
const iso = (value:Date|string) => new Date(value).toISOString();
const rank:Record<string,number> = {queued:0,sending:0,uncertain:0,failed:0,accepted:1,sent:2,delivered:3,read:4};
const strictWamid = (v:unknown) => { if(typeof v!=="string"||!/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(v))throw new CrmError("Identificador de WhatsApp inválido.");return v; };
const safeCode = (v:unknown) => typeof v==="string"&&/^[A-Z0-9_:-]{1,80}$/.test(v)?v:"PROVIDER_ERROR";
const scopeKey = (s:MetaScope) => `${s.wabaId}:${s.phoneNumberId}`;
const hash = (v:unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const replyCancellationFingerprint = (conversationId:string,requestId:string) => hash({action:'cancel_reply',conversationId,requestId});
const scoped = (actor:CrmActor,alias="c") => ({sql:`(${alias}."deletedAt" IS NULL AND ($1::boolean OR (${alias}."assigneeProfileId"=$2::integer AND (${alias}.status='closed' OR EXISTS(SELECT 1 FROM "CrmAdvisor" membership WHERE membership."profileId"=$2::integer AND membership.enabled=true)))))`,values:[actor.central,actor.profileId]});
const deletedEventFingerprint = (scope:string,wamid:string) => createHash('sha256').update(scope).update('\0').update(wamid).digest('hex');
// A name header accompanying audio/stickers is delivered, but it is not the
// customer's substantive response. Its marker is generated only by queueReply.
const substantiveReplySql = (alias:string) => `NOT EXISTS(SELECT 1 FROM "CrmReply" auxiliary WHERE auxiliary."messageId"=${alias}.id AND auxiliary.fingerprint LIKE 'signature:%')`;
const unreadMessagesSql = (actorParameter:string,alias='c') => `SELECT 1 FROM "CrmMessage" unread WHERE unread."conversationId"=${alias}.id AND unread.direction='inbound' AND unread."readSequence">COALESCE((SELECT personal."readSequence" FROM "CrmReadState" personal WHERE personal."conversationId"=${alias}.id AND personal."actorKey"=${actorParameter}),0)`;
const unreadCountSql = (actorParameter:string,alias='c') => `(SELECT count(*)::integer FROM (${unreadMessagesSql(actorParameter,alias)}) AS personal_unread)`;
const waitingSinceSql=`CASE WHEN c.status='closed' THEN c."waitingSince" ELSE (SELECT min(i."sentAt") FROM "CrmMessage" i WHERE i."conversationId"=c.id AND i.direction='inbound' AND i."sentAt">COALESCE((SELECT max(o."sentAt") FROM "CrmMessage" o WHERE o."conversationId"=c.id AND o.direction='outbound' AND o."deliveryStatus" IN ('accepted','sent','delivered','read') AND ${substantiveReplySql('o')}),'-infinity'::timestamptz)) END`;
const signatureParentRequestId = (row:Pick<ReplyRow,'fingerprint'>) => row.fingerprint.match(/^signature:([a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}):[a-f\d]{64}$/i)?.[1]?.toLowerCase()??null;
async function templateRejection(tx:CrmDb,conversationId:string,scope:string,message:MetaInboundMessage,at:Date) {
  if(message.type!=='text'||message.text!=='RECHAZAR'||message.quickReply?.text!=='RECHAZAR'||!message.replyToId)return null;
  const payload=message.quickReply.payload,match=payload.match(/^conectamos-crm:([a-f0-9]{24}):([0-2])$/);
  if(!match)return null;
  const [origin]=await tx.$queryRawUnsafe<{id:string;messageId:string;template:CrmReply['template'];sendStartedAt:Date|string}[]>(`SELECT r.id,r."messageId",r.template,r."sendStartedAt" FROM "CrmReply" r JOIN "CrmMessage" m ON m.id=r."messageId"
    WHERE r."conversationId"=$1::uuid AND m."conversationId"=$1::uuid AND m.scope=$2 AND r."wabaId"||':'||r."phoneNumberId"=$2 AND m.wamid=$3 AND r.wamid=$3
    AND m.direction='outbound' AND r.template IS NOT NULL AND r."sendStartedAt" IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r.status IN ('accepted','sent','delivered','read') LIMIT 1`,conversationId,scope,strictWamid(message.replyToId));
  const definition=origin?.template?.definition,index=Number(match[2]),button=definition?.buttons?.[index];
  if(!origin||!definition||definition.name!=='retomar_conversacion_conectamos'||definition.language!=='es_CO'||typeof definition.key!=='string'||definition.key.slice(0,24)!==match[1]||button?.type!=='QUICK_REPLY'||button.text!=='RECHAZAR'||Math.floor(new Date(origin.sendStartedAt).getTime()/1000)>Math.floor(at.getTime()/1000))return null;
  const [newer]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmMessage" WHERE "conversationId"=$1::uuid AND direction='inbound' AND "sentAt">$2::timestamptz LIMIT 1`,conversationId,at);
  if(newer)return null;
  const [reopened]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmAudit" WHERE "conversationId"=$1::uuid AND action='CONVERSATION_STATUS' AND metadata->>'status'='open' AND metadata->>'previousStatus'='closed' AND "createdAt">$2::timestamptz AND "createdAt">$3::timestamptz LIMIT 1`,conversationId,at,origin.sendStartedAt);
  return reopened?null:{replyId:origin.id,messageId:origin.messageId,buttonIndex:index};
}
function conversationConditions(actor:CrmActor,filters:CrmFilters,includeStage=true) {
  if(!actor.central&&filters.assigneeProfileId!==undefined&&filters.assigneeProfileId!==actor.profileId)throw new CrmError("Solo puedes consultar tu bandeja.",403,"FORBIDDEN");
  const access=scoped(actor),conditions=[access.sql],values:unknown[]=[...access.values];
  const add=(sql:string,value:unknown)=>{values.push(value);conditions.push(sql.replaceAll('?',`$${values.length}`));};
  if(filters.search)add(`(COALESCE(c."customName",c.name) ILIKE ? ESCAPE '\\' OR c.name ILIKE ? ESCAPE '\\' OR c.phone ILIKE ? ESCAPE '\\')`,`%${crmText(filters.search,120).replace(/[\\%_]/g,'\\$&')}%`);
  if(['pending','open','closed'].includes(filters.filter))add(`c.status=?`,filters.filter);
  if(filters.filter==='mine')add(`c."assigneeProfileId"=?::integer`,actor.profileId);
  if(filters.filter==='unassigned')conditions.push(`c."assigneeProfileId" IS NULL`);
  if(filters.filter==='unanswered')conditions.push(`c."waitingSince" IS NOT NULL`);
  if(filters.filter==='unread')add(`EXISTS(${unreadMessagesSql('?')})`,actor.key);
  if(filters.filter==='attended')conditions.push(`EXISTS(SELECT 1 FROM "CrmMessage" attended WHERE attended."conversationId"=c.id AND attended.direction='outbound' AND attended."deliveryStatus" IN ('accepted','sent','delivered','read') AND ${substantiveReplySql('attended')})`);
  if(filters.assigneeProfileId!==undefined)add(`c."assigneeProfileId"=?::integer`,filters.assigneeProfileId);
  if(includeStage&&filters.stage)add(`c.stage=?`,filters.stage);
  if(filters.tag)add(`?=ANY(c.tags)`,crmTag(filters.tag));
  return {where:conditions.join(' AND '),values};
}
function serializeConversation(row:ConversationRow):CrmConversation {
  return {id:row.id,contactId:row.contactId,phone:row.phone,name:row.customName??row.name,customName:row.customName,status:row.status,stage:row.stage,channel:"whatsapp",
    assigneeProfileId:row.assigneeProfileId,assigneeName:row.assigneeName,sedeId:row.sedeId,version:row.version,tags:row.tags,
    createdAt:iso(row.createdAt),updatedAt:iso(row.updatedAt),lastInboundAt:row.lastInboundAt?iso(row.lastInboundAt):null,
    waitingSince:row.waitingSince?iso(row.waitingSince):null,lastContactAt:row.lastContactAt?iso(row.lastContactAt):null,preview:row.preview??null,unreadCount:row.unreadCount??0};
}
function serializeMessage(row:MessageRow):CrmMessage {
  return {id:row.id,direction:row.direction,text:row.text,author:row.author,sentAt:iso(row.sentAt),deliveryStatus:row.deliveryStatus,
    deliveryError:row.deliveryStatus==="uncertain"?"Envío pendiente de confirmación. No lo reenvíes.":row.deliveryStatus==="failed"?crmDeliveryFailure(row.errorCode):null,
    canReplyTo:Boolean(row.wamid&&!['queued','sending','failed','uncertain'].includes(row.deliveryStatus)),
    ...(row.attachment?{attachment:{id:row.id,kind:row.attachment.kind,mimeType:row.attachment.mimeType,fileName:row.attachment.fileName,
      url:`/api/crm/${row.conversationId}/messages/${row.id}/media`}}:{})};
}
function serializeReply(row:ReplyRow):CrmReply {
  const {attachmentBytes,attachment,...fields}=row;
  return {...fields,attachment:attachment?{...attachment,bytes:new Uint8Array(attachmentBytes||[])}:null};
}
async function schemaReady(db:CrmDb):Promise<boolean> {
  const [row]=await db.$queryRawUnsafe<{ready:boolean}[]>(`SELECT bool_and(to_regclass('public.'||quote_ident(t)) IS NOT NULL) AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmConversation' AND column_name='deletedAt' AND data_type='timestamp with time zone' AND is_nullable='YES') AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmConversation' AND column_name='customName' AND data_type='text' AND is_nullable='YES') AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmMessage' AND column_name='readSequence' AND data_type='bigint' AND is_nullable='NO') AS ready FROM unnest(ARRAY['CrmAdvisor','CrmRoundRobin','CrmConversation','CrmDeletedEvent','CrmContactAlias','CrmMessage','CrmReadState','CrmNote','CrmTask','CrmQuickReply','CrmAudit','CrmRequest','CrmReply','CrmResponseSample']) t`);
  if(row?.ready!==true)return false;
  const [policy]=await db.$queryRawUnsafe<{ready:boolean}[]>(`SELECT count(*)=3 AS ready FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmRoundRobin' AND is_nullable='NO' AND ((column_name='mode' AND data_type='text') OR (column_name='version' AND data_type='integer') OR (column_name='updatedAt' AND data_type='timestamp with time zone'))`);
  return policy?.ready===true;
}
async function requireSchema(db:CrmDb) {if(!await schemaReady(db))throw new CrmError("El CRM requiere aplicar su migración de base de datos.",503,"SCHEMA_REQUIRED");}
async function assignmentPolicyRow(tx:CrmDb,lock=false):Promise<AssignmentPolicyRow> {
  const [row]=await tx.$queryRawUnsafe<AssignmentPolicyRow[]>(`SELECT mode,version,"updatedAt","lastProfileId" FROM "CrmRoundRobin" WHERE id=1 ${lock?'FOR UPDATE':''}`);
  if(!row)throw new CrmError("Falta la configuración persistente de asignación del CRM.",503,"SCHEMA_REQUIRED");
  return row;
}
function scheduledAssignmentStart(value:string|undefined):Date|null {
  if(!value||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return null;
  const date=new Date(value);
  if(!Number.isFinite(date.getTime()))return null;
  return date.toISOString()===value||date.toISOString().replace(/\.000Z$/,'Z')===value?date:null;
}
function effectiveAssignmentPolicy(row:AssignmentPolicyRow,at:Date,startsAt:Date|null):CrmAssignmentPolicy {
  // A policy explicitly saved at or after activation takes precedence over the schedule.
  const scheduled=startsAt!==null&&row.mode==='manual'&&at>=startsAt&&new Date(row.updatedAt)<startsAt;
  return {mode:scheduled?'automatic':row.mode,version:row.version,updatedAt:iso(scheduled?startsAt:row.updatedAt)};
}
async function audit(tx:CrmDb,actor:CrmActor|string,action:string,id:string|null,metadata:object={},at?:Date) {
  await tx.$queryRawUnsafe(`INSERT INTO "CrmAudit"("conversationId","actorKey",action,metadata,"createdAt") VALUES($1::uuid,$2,$3,$4::jsonb,COALESCE($5::timestamptz,now())) RETURNING id`,id,typeof actor==="string"?actor:actor.key,action,JSON.stringify(metadata),at??null);
}
/** Re-check DB roles, active session and scope, even after a valid HTTP cookie. */
export async function currentActor(tx:CrmDb,actor:CrmActor,now:Date,membershipWrite=false) {
  assertCrmActor(actor);
  const [user]=await tx.$queryRawUnsafe<{role:string;sessionKey:string|null;lastSeen:Date|string|null}[]>(`SELECT upper(trim(r.nombre)) AS role,u."activeSessionKey" AS "sessionKey",u."activeSessionLastSeenAt" AS "lastSeen"
    FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId" JOIN "Sede" s ON s.id=u."sedeId"
    WHERE u.id=$1 AND u.activo=true AND u."sedeId"=$2 AND s.activa=true AND s."eliminadoEn" IS NULL FOR SHARE OF u,r,s`,actor.userId,actor.sedeId);
  if(!user||user.role==="BODEGA"||user.role==="FACTURADOR")throw new CrmError("El acceso al CRM ya no está autorizado.",403,"FORBIDDEN");
  let state=user,role:CrmAccessRole;
  if(actor.profileId!==null) {
    const [profile]=await tx.$queryRawUnsafe<{role:string;sessionKey:string|null;lastSeen:Date|string|null}[]>(`SELECT p.tipo::text AS role,p."activeSessionKey" AS "sessionKey",p."activeSessionLastSeenAt" AS "lastSeen" FROM "PerfilVendedor" p
      WHERE p.id=$1 AND p.activo=true AND p."eliminadoEn" IS NULL AND (p.tipo::text IN ('ADMINISTRADOR','AUDITOR') OR EXISTS(SELECT 1 FROM "PerfilVendedorSede" ps WHERE ps."perfilVendedorId"=p.id AND ps."sedeId"=$2)) FOR SHARE OF p`,actor.profileId,actor.sedeId);
    if(!profile||!['ADMINISTRADOR','AUDITOR','VENDEDOR'].includes(profile.role)||actor.central!==(profile.role!=='VENDEDOR'))throw new CrmError("El perfil ya no está autorizado.",403,"FORBIDDEN");
    state=profile;role=profile.role==='ADMINISTRADOR'?'admin':profile.role==='AUDITOR'?'auditor':'advisor';
  } else {
    if(!actor.central||!['ADMIN','AUDITOR'].includes(user.role))throw new CrmError("El perfil ya no está autorizado.",403,"FORBIDDEN");
    role=user.role==='ADMIN'?'admin':'auditor';
  }
  if(state.sessionKey!==actor.sessionKey||!state.lastSeen||new Date(state.lastSeen).getTime()<=now.getTime()-3600000)throw new CrmError("La sesión del CRM ha vencido.",401,"SESSION_EXPIRED");
  // Membership precedes conversation locks. Removing an advisor therefore waits
  // for an already authorised operation, and revokes every subsequent write.
  if(role==='advisor')await tx.$queryRawUnsafe(`SELECT "profileId" FROM "CrmAdvisor" WHERE "profileId"=$1 ${membershipWrite?'FOR NO KEY UPDATE':'FOR SHARE'}`,actor.profileId);
  return role;
}
async function isTeamMember(tx:CrmDb,actor:CrmActor):Promise<boolean> {
  if(actor.central)return true;
  const [row]=await tx.$queryRawUnsafe<{enabled:boolean}[]>(`SELECT enabled FROM "CrmAdvisor" WHERE "profileId"=$1`,actor.profileId);
  return row?.enabled===true;
}
export async function assertTeamMember(tx:CrmDb,actor:CrmActor) {
  if(!await isTeamMember(tx,actor))throw new CrmError("Este asesor no forma parte del equipo CRM. Solicita su incorporación al administrador.",403,"CRM_ADVISOR_NOT_IN_TEAM");
}
const previewSql=`(SELECT CASE WHEN m.text<>'' THEN left(m.text,160) ELSE COALESCE(m.attachment->>'fileName',CASE m.attachment->>'kind' WHEN 'image' THEN 'Imagen' WHEN 'audio' THEN 'Audio' WHEN 'video' THEN 'Video' WHEN 'document' THEN 'Documento' WHEN 'sticker' THEN 'Sticker' ELSE '' END) END FROM "CrmMessage" m WHERE m."conversationId"=c.id ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1)`;
export async function loadConversation(tx:CrmDb,actor:CrmActor,id:string,lock=false):Promise<ConversationRow> {
  if(isPilotActor(actor)){
    const {intent}=requirePilotActor(actor),scope=getMetaAttentionScope();
    if(!scope||id!==intent.conversationId)throw new CrmError("Conversación no autorizada para el piloto.",403,"PILOT_SCOPE");
    const [row]=await tx.$queryRawUnsafe<ConversationRow[]>(`SELECT c.*,NULL AS preview,0 AS "unreadCount" FROM "CrmConversation" c
      WHERE c.id=$1::uuid AND c."deletedAt" IS NULL AND c."phoneNumberId"=$2 AND c."wabaId"=$3 ${lock?'FOR UPDATE OF c':'FOR SHARE OF c'}`,crmUuid(id),scope.phoneNumberId,scope.wabaId);
    if(!row)throw new CrmError("Conversación no autorizada para el piloto.",404,"PILOT_SCOPE");return row;
  }
  if(lock)await assertTeamMember(tx,actor);
  const access=scoped(actor);const [row]=await tx.$queryRawUnsafe<ConversationRow[]>(`SELECT c.*,${previewSql} AS preview,${unreadCountSql('$4')} AS "unreadCount" FROM "CrmConversation" c WHERE ${access.sql} AND c.id=$3::uuid ${lock?'FOR UPDATE OF c':'FOR SHARE OF c'}`,...access.values,crmUuid(id),actor.key);
  if(!row)throw new CrmError("Conversación no encontrada o no autorizada.",404,"NOT_FOUND");return row;
}
async function requestLedger(tx:CrmDb,actor:CrmActor,requestId:string,input:unknown):Promise<{replay:boolean;resultId:string|null}> {
  const id=crmUuid(requestId),fingerprint=hash(input);
  await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,`crm:${actor.key}:${id}`);
  const [prior]=await tx.$queryRawUnsafe<{fingerprint:string;resultId:string|null}[]>(`SELECT fingerprint,"resultId" FROM "CrmRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,actor.key,id);
  if(prior){if(prior.fingerprint!==fingerprint)throw new CrmError("La solicitud ya se utilizó con otros datos.",409,"IDEMPOTENCY_CONFLICT");return {replay:true,resultId:prior.resultId};}
  await tx.$queryRawUnsafe(`INSERT INTO "CrmRequest"("actorKey","requestId",fingerprint) VALUES($1,$2::uuid,$3) RETURNING "requestId"`,actor.key,id,fingerprint);
  return {replay:false,resultId:null};
}
function assertManager(actor:CrmActor) {if(!actor.central)throw new CrmError("Solo administración o auditoría pueden realizar esta operación.",403,"FORBIDDEN");}
function assertAdmin(role:CrmAccessRole) {if(role!=='admin')throw new CrmError("Solo el administrador puede realizar esta operación.",403,"FORBIDDEN");}
function assertTeamRole(role:CrmAccessRole) {if(!['admin','auditor'].includes(role))throw new CrmError("Solo administración o auditoría pueden gestionar el equipo CRM.",403,"FORBIDDEN");}
async function teamLock(tx:CrmDb) {await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('conectamos:crm:team',0::bigint))`);}
type AssignmentAdvisor = {profileId:number;name:string;sedeId:number};
const advisorPresenceWindowMs=90_000;
const advisorSessionWindowMs=3_600_000;
async function eligibleAdvisors(tx:CrmDb,now:Date,lock=true,financialWebhook=false):Promise<AssignmentAdvisor[]> {
  if(financialWebhook)return tx.$queryRawUnsafe(`SELECT * FROM public.crm_financial_webhook_assignment_advisors($1::timestamptz,$2::timestamptz,false)`,new Date(now.getTime()-advisorPresenceWindowMs),new Date(now.getTime()-advisorSessionWindowMs));
  return tx.$queryRawUnsafe(`SELECT a."profileId",p.nombre AS name,a."sedeId" FROM "CrmAdvisor" a
    JOIN "PerfilVendedor" p ON p.id=a."profileId" JOIN "Usuario" u ON u.id=a."userId" JOIN "Sede" s ON s.id=a."sedeId"
    JOIN "Rol" r ON r.id=u."rolId" JOIN "PerfilVendedorSede" ps ON ps."perfilVendedorId"=p.id AND ps."sedeId"=a."sedeId"
    WHERE a.enabled=true AND a.available=true AND a."lastSeenAt">$1::timestamptz
    AND p.activo=true AND p."eliminadoEn" IS NULL AND p.tipo::text='VENDEDOR' AND p."activeSessionKey"=a."sessionKey"
    AND p."activeSessionLastSeenAt">$2::timestamptz AND u.activo=true AND u."sedeId"=a."sedeId"
    AND upper(trim(r.nombre)) NOT IN ('BODEGA','FACTURADOR') AND s.activa=true AND s."eliminadoEn" IS NULL
    ORDER BY a."profileId" ${lock?'FOR SHARE OF a,p,u,s,r,ps':''}`,new Date(now.getTime()-advisorPresenceWindowMs),new Date(now.getTime()-advisorSessionWindowMs));
}
async function offlineAdvisors(tx:CrmDb,now:Date,financialWebhook=false):Promise<AssignmentAdvisor[]> {
  if(financialWebhook)return tx.$queryRawUnsafe(`SELECT * FROM public.crm_financial_webhook_assignment_advisors($1::timestamptz,$2::timestamptz,true)`,new Date(now.getTime()-advisorPresenceWindowMs),new Date(now.getTime()-advisorSessionWindowMs));
  return tx.$queryRawUnsafe(`SELECT a."profileId",p.nombre AS name,site."sedeId" FROM "CrmAdvisor" a
    JOIN "PerfilVendedor" p ON p.id=a."profileId"
    JOIN LATERAL(SELECT ps."sedeId" FROM "PerfilVendedorSede" ps JOIN "Sede" s ON s.id=ps."sedeId"
      WHERE ps."perfilVendedorId"=p.id AND (a."sedeId" IS NULL OR ps."sedeId"=a."sedeId")
      AND s.activa=true AND s."eliminadoEn" IS NULL ORDER BY ps."sedeId" LIMIT 1 FOR SHARE OF ps,s) site ON true
    WHERE a.enabled=true AND p.activo=true AND p."eliminadoEn" IS NULL AND p.tipo::text='VENDEDOR'
    AND (a."userId" IS NULL OR EXISTS(SELECT 1 FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId"
      WHERE u.id=a."userId" AND u.activo=true AND u."sedeId"=site."sedeId"
      AND upper(trim(r.nombre)) NOT IN ('BODEGA','FACTURADOR') FOR SHARE OF u,r))
    AND (a."lastSeenAt">$1::timestamptz AND p."activeSessionKey"=a."sessionKey"
      AND p."activeSessionLastSeenAt">$2::timestamptz) IS NOT TRUE
    ORDER BY a."profileId" FOR SHARE OF a,p`,new Date(now.getTime()-advisorPresenceWindowMs),new Date(now.getTime()-advisorSessionWindowMs));
}
/** Called under the team lock after the caller checks the conversation's eligibility. */
async function assignPendingConversation(tx:CrmDb,id:string,at:Date,startsAt:Date|null,excludedProfileIds:ReadonlySet<number>,initiatedBy:CrmActor|'system'='system',expectedVersion?:number,financialWebhook=false) {
  const row=await assignmentPolicyRow(tx,true),policy=effectiveAssignmentPolicy(row,at,startsAt);
  if(policy.mode!=='automatic')return;
  if(row.mode!==policy.mode){
    await tx.$queryRawUnsafe(`UPDATE "CrmRoundRobin" SET mode='automatic',version=version+1,"updatedAt"=$1::timestamptz WHERE id=1 RETURNING id`,at);
    await audit(tx,'system','ASSIGNMENT_POLICY_CHANGED',null,{previousMode:row.mode,mode:policy.mode,scheduledFor:policy.updatedAt},at);
    await tx.$queryRawUnsafe(`SELECT pg_notify('conectamos_crm_changes','{"kind":"team"}')::text AS notified`);
  }
  const [chat]=await tx.$queryRawUnsafe<{status:string;assigneeProfileId:number|null;version:number}[]>(`SELECT status,"assigneeProfileId",version FROM "CrmConversation" WHERE id=$1::uuid AND "deletedAt" IS NULL FOR UPDATE`,id);
  if(!chat||chat.status!=='pending'||chat.assigneeProfileId!==null||expectedVersion!==undefined&&chat.version!==expectedVersion)return;
  const included=(advisor:AssignmentAdvisor)=>!excludedProfileIds.has(advisor.profileId);
  const online=(await eligibleAdvisors(tx,at,true,financialWebhook)).filter(included);
  const eligible=online.length?online:(await offlineAdvisors(tx,at,financialWebhook)).filter(included);
  const selected=eligible.find(candidate=>candidate.profileId>row.lastProfileId)??eligible[0];
  if(!selected)return;
  await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "assigneeProfileId"=$2,"assigneeName"=$3,"sedeId"=$4,status='open',version=version+1,"updatedAt"=$5::timestamptz WHERE id=$1::uuid RETURNING id`,id,selected.profileId,selected.name,selected.sedeId,at);
  await tx.$queryRawUnsafe(`UPDATE "CrmRoundRobin" SET "lastProfileId"=$1 WHERE id=1 RETURNING id`,selected.profileId);
  await audit(tx,initiatedBy,'ROUND_ROBIN_ASSIGNED',id,{profileId:selected.profileId,sedeId:selected.sedeId},at);
  return selected.profileId;
}
type CrmPerformance = {profileId:number;attended:number;sales:number;conversion:number};
/** Only attributed sale events recorded by this version are evidence. We do not
 * infer past sale dates/owners from a conversation's frequently changing updatedAt. */
async function performance(tx:CrmDb,profileIds:number[],now:Date):Promise<Map<number,CrmPerformance>> {
  if(!profileIds.length)return new Map();
  const since=new Date(now.getTime()-CRM_CONVERSION_WINDOW_DAYS*86400000);
  const rows=await tx.$queryRawUnsafe<{profileId:number;attended:number;sales:number}[]>(`WITH attended AS (
    SELECT m."authorProfileId" AS "profileId",m."conversationId" FROM "CrmMessage" m
    WHERE m."authorProfileId"=ANY($1::integer[]) AND m.direction='outbound' AND m."deliveryStatus" IN ('accepted','sent','delivered','read') AND ${substantiveReplySql('m')}
      AND m."sentAt">=$2::timestamptz AND m."sentAt"<=$3::timestamptz GROUP BY m."authorProfileId",m."conversationId"
  ), latest_sale AS (
    SELECT DISTINCT ON (a."conversationId") a."conversationId",(a.metadata->>'assigneeProfileId')::integer AS "profileId"
    FROM "CrmAudit" a WHERE a.action='CONVERSATION_STAGE' AND a.metadata->>'stage'='venta_realizada' AND a.metadata->>'changed'='true'
      AND a."createdAt">=$2::timestamptz AND a."createdAt"<=$3::timestamptz
    ORDER BY a."conversationId",a."createdAt" DESC,a.id DESC
  ) SELECT attended."profileId",count(*)::integer AS attended,
    count(*) FILTER(WHERE latest_sale."profileId"=attended."profileId" AND c.stage='venta_realizada')::integer AS sales
    FROM attended JOIN "CrmConversation" c ON c.id=attended."conversationId" LEFT JOIN latest_sale ON latest_sale."conversationId"=c.id
    GROUP BY attended."profileId"`,profileIds,since,now);
  return new Map(profileIds.map(profileId=>{const row=rows.find(r=>r.profileId===profileId),attended=row?.attended??0,sales=row?.sales??0;
    return [profileId,{profileId,attended,sales,conversion:attended?Math.round(sales/attended*10000)/100:0}];}));
}
async function team(tx:CrmDb,actor:CrmActor,now:Date):Promise<CrmAdvisor[]> {
  // Presence informs eligibility during assignment without changing chats or membership.
  const online=new Set((await eligibleAdvisors(tx,now,false)).map(a=>a.profileId));
  const rows=await tx.$queryRawUnsafe<(Omit<CrmAdvisor,'attended'|'sales'|'conversion'>&{lastSeenAt:Date|string|null;sessionKey:string|null;profileSession:string|null;validSession:boolean})[]>(`SELECT p.id AS "profileId",'profile:'||p.id::text AS key,p.nombre AS name,(p.activo AND p."eliminadoEn" IS NULL) AS active,
    COALESCE(a.enabled,false) AS enabled,COALESCE(a.available,false) AS available,a."lastSeenAt",a."sessionKey",p."activeSessionKey" AS "profileSession",
    (u.activo=true AND s.activa=true AND s."eliminadoEn" IS NULL AND u."sedeId"=a."sedeId" AND p."activeSessionLastSeenAt">$3::timestamptz AND EXISTS(SELECT 1 FROM "PerfilVendedorSede" x WHERE x."perfilVendedorId"=p.id AND x."sedeId"=a."sedeId")) AS "validSession",
    ARRAY(SELECT ps."sedeId" FROM "PerfilVendedorSede" ps JOIN "Sede" psede ON psede.id=ps."sedeId" WHERE ps."perfilVendedorId"=p.id AND psede.activa=true AND psede."eliminadoEn" IS NULL ORDER BY ps."sedeId") AS "sedeIds",
    counts.assigned,counts."activeAssigned",counts."unansweredAssigned",
    (SELECT avg(rs.seconds)::double precision FROM "CrmResponseSample" rs WHERE rs."profileId"=p.id) AS "averageResponseSeconds"
    FROM "PerfilVendedor" p LEFT JOIN "CrmAdvisor" a ON a."profileId"=p.id LEFT JOIN "Usuario" u ON u.id=a."userId" LEFT JOIN "Sede" s ON s.id=a."sedeId"
    CROSS JOIN LATERAL(SELECT count(*)::integer AS assigned,
      count(*) FILTER(WHERE c.status<>'closed')::integer AS "activeAssigned",
      count(*) FILTER(WHERE c.status<>'closed' AND c."waitingSince" IS NOT NULL)::integer AS "unansweredAssigned"
      FROM "CrmConversation" c WHERE c."assigneeProfileId"=p.id AND c."deletedAt" IS NULL) counts
    WHERE p.tipo::text='VENDEDOR' AND a.enabled=true AND ($1::boolean OR p.id=$2::integer) ORDER BY p.nombre,p.id`,actor.central,actor.profileId,new Date(now.getTime()-advisorSessionWindowMs));
  const stats=await performance(tx,rows.map(row=>row.profileId),now);
  return rows.map(({lastSeenAt,sessionKey,profileSession,validSession,...row})=>({...row,attended:stats.get(row.profileId)?.attended??0,sales:stats.get(row.profileId)?.sales??0,
    online:Boolean(row.active&&validSession&&sessionKey&&sessionKey===profileSession&&lastSeenAt&&new Date(lastSeenAt).getTime()>now.getTime()-advisorPresenceWindowMs),
    available:online.has(row.profileId),conversion:stats.get(row.profileId)?.conversion??0,conversionWindowDays:CRM_CONVERSION_WINDOW_DAYS}));
}
async function advisorCandidates(tx:CrmDb,role:CrmAccessRole):Promise<CrmAdvisorCandidate[]> {
  if(role!=='admin'&&role!=='auditor')return [];
  return tx.$queryRawUnsafe(`SELECT p.id AS "profileId",p.nombre AS name,
    ARRAY(SELECT ps."sedeId" FROM "PerfilVendedorSede" ps JOIN "Sede" s ON s.id=ps."sedeId" WHERE ps."perfilVendedorId"=p.id AND s.activa=true AND s."eliminadoEn" IS NULL ORDER BY ps."sedeId") AS "sedeIds"
    FROM "PerfilVendedor" p WHERE p.tipo::text='VENDEDOR' AND p.activo=true AND p."eliminadoEn" IS NULL
    AND NOT EXISTS(SELECT 1 FROM "CrmAdvisor" a WHERE a."profileId"=p.id AND a.enabled=true)
    AND EXISTS(SELECT 1 FROM "PerfilVendedorSede" ps JOIN "Sede" s ON s.id=ps."sedeId" WHERE ps."perfilVendedorId"=p.id AND s.activa=true AND s."eliminadoEn" IS NULL) ORDER BY p.nombre,p.id`);
}
async function assignmentTarget(tx:CrmDb,profileId:number,financialWebhook=false) {
  if(financialWebhook){
    const [row]=await tx.$queryRawUnsafe<{id:number;name:string;sedeId:number}[]>(`SELECT * FROM public.crm_financial_webhook_assignment_target($1::integer)`,profileId);
    return row?.sedeId?row:null;
  }
  const [row]=await tx.$queryRawUnsafe<{id:number;name:string;sedeId:number}[]>(`SELECT p.id,p.nombre AS name,site."sedeId"
    FROM "CrmAdvisor" a JOIN "PerfilVendedor" p ON p.id=a."profileId"
    JOIN LATERAL(SELECT ps."sedeId" FROM "PerfilVendedorSede" ps JOIN "Sede" s ON s.id=ps."sedeId" WHERE ps."perfilVendedorId"=p.id AND s.activa=true AND s."eliminadoEn" IS NULL ORDER BY ps."sedeId" LIMIT 1 FOR SHARE OF ps,s) site ON true
    WHERE p.id=$1 AND a.enabled=true AND p.tipo::text='VENDEDOR' AND p.activo=true AND p."eliminadoEn" IS NULL FOR SHARE OF a,p`,profileId);
  return row?.sedeId?row:null;
}
async function cancelUnsent(tx:CrmDb,id:string,at:Date,code:string) {
  await tx.$queryRawUnsafe(`WITH cancelled AS (UPDATE "CrmReply" SET status='failed',"errorCode"=$3,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2::timestamptz WHERE "conversationId"=$1::uuid AND status='queued' AND "sendStartedAt" IS NULL RETURNING "messageId")
    UPDATE "CrmMessage" m SET "deliveryStatus"='failed',"errorCode"=$3 FROM cancelled WHERE m.id=cancelled."messageId" RETURNING m.id`,id,at,code);
}
// Call with the conversation locked so a late delivery callback cannot race recovery.
async function settleExpiredReplyLeases(tx:CrmDb,conversationId:string,at:Date,replyId:string|null,abandonIdle=false) {
  await tx.$queryRawUnsafe(`WITH expired AS (
    UPDATE "CrmReply" SET status=CASE WHEN "sendStartedAt" IS NULL THEN 'failed' ELSE 'uncertain' END,
      "errorCode"=CASE WHEN "sendStartedAt" IS NOT NULL THEN 'LEASE_EXPIRED_AFTER_SEND'
        WHEN "leaseUntil" IS NULL THEN 'ABANDONED_BEFORE_SEND' ELSE 'LEASE_EXPIRED_BEFORE_SEND' END,
      "leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2::timestamptz
    WHERE "conversationId"=$1::uuid AND ($3::uuid IS NULL OR id=$3::uuid) AND status IN ('queued','sending')
      AND ("leaseUntil"<=$2::timestamptz OR ($4::boolean AND status='queued' AND "leaseUntil" IS NULL
        AND "sendStartedAt" IS NULL AND "createdAt"<=$5::timestamptz))
    RETURNING "messageId",status,"errorCode"
  )
  UPDATE "CrmMessage" m SET "deliveryStatus"=expired.status,"errorCode"=expired."errorCode"
  FROM expired WHERE m.id=expired."messageId" RETURNING m.id`,conversationId,at,replyId,abandonIdle,new Date(at.getTime()-CRM_REPLY_LEASE_MS));
}
async function quickReplies(tx:CrmDb):Promise<CrmQuickReply[]> {
  const rows=await tx.$queryRawUnsafe<(Omit<CrmQuickReply,"approvedAt">&{approvedAt:Date|string})[]>(`SELECT id,title,text,"approvedBy","approvedAt" FROM "CrmQuickReply" WHERE active=true ORDER BY title,id LIMIT 200`);
  return rows.map(r=>({...r,approvedAt:iso(r.approvedAt)}));
}
/** Same effective source as ventas-personal.obtenerCatalogoPersonalVenta:
 * FINANCIERA rows are global and have no active/sede flags. Select only IDs and
 * names, never the other personnel groups or intermediation rates. A savepoint
 * preserves CRM reads when this separate catalog is unavailable. */
async function financialTagOptions(tx:CrmDb,names?:string[],lock=false):Promise<{tagOptions:CrmTagOption[];tagOptionsError:string|null}> {
  await tx.$queryRawUnsafe(`SAVEPOINT crm_financial_tag_catalog`);
  try {
    const rows=await tx.$queryRawUnsafe<{id:unknown;name:unknown}[]>(`SELECT id,nombre AS name FROM "CatalogoPersonalVenta" WHERE tipo='FINANCIERA' ${names?'AND nombre=ANY($1::text[])':''} ORDER BY id ${lock?'FOR SHARE':''}`,...(names?[names]:[]));
    const unique=new Map<string,CrmTagOption>();
    for(const row of rows){const id=Number(row.id),name=crmTag(row.name);
      if(!Number.isSafeInteger(id)||id<1)throw new Error('Invalid financial catalog identifier');
      if(!unique.has(name))unique.set(name,{id,name});
    }
    await tx.$queryRawUnsafe(`RELEASE SAVEPOINT crm_financial_tag_catalog`);
    return {tagOptions:[...unique.values()],tagOptionsError:null};
  } catch {
    await tx.$queryRawUnsafe(`ROLLBACK TO SAVEPOINT crm_financial_tag_catalog`);
    await tx.$queryRawUnsafe(`RELEASE SAVEPOINT crm_financial_tag_catalog`);
    return {tagOptions:[],tagOptionsError:"No fue posible cargar las financieras disponibles. Puedes conservar o quitar las etiquetas actuales."};
  }
}
async function referralsInstalled(tx:CrmDb):Promise<boolean> {
  const [row]=await tx.$queryRawUnsafe<{installed:boolean}[]>(`SELECT to_regclass('public."MarketingCrmReferral"') IS NOT NULL AS installed`);
  return row?.installed===true;
}
async function captureAdReferral(tx:CrmDb,messageId:string,message:MetaInboundMessage,at:Date) {
  const referral=message.referral;
  if(referral?.sourceType!=='ad'||typeof referral.adId!=='string'||!/^[1-9]\d{0,29}$/.test(referral.adId)||!await referralsInstalled(tx))return;
  const headline=typeof referral.headline==='string'&&referral.headline.length<=500&&!/[\x00-\x1f\x7f]/.test(referral.headline)?referral.headline:null;
  const click=typeof referral.ctwaClid==='string'&&/^[A-Za-z0-9._~+/=-]{1,2048}$/.test(referral.ctwaClid)?referral.ctwaClid:null;
  // With the schema installed, failure rolls back the inbound too so a provider
  // retry can recover both. No best-effort write after the message commits.
  await tx.$queryRawUnsafe(`INSERT INTO "MarketingCrmReferral"("messageId","adId","ctwaClid",headline,"createdAt") VALUES($1::uuid,$2,$3,$4,$5::timestamptz) ON CONFLICT("messageId") DO NOTHING RETURNING "messageId"`,messageId,referral.adId,click,headline,at);
}
async function firstAdReferral(tx:CrmDb,conversationId:string):Promise<CrmDetail['adReferral']> {
  if(!await referralsInstalled(tx))return null;
  await tx.$queryRawUnsafe(`SAVEPOINT crm_ad_referral_read`);
  try {
    const [row]=await tx.$queryRawUnsafe<{adId:string;headline:string|null}[]>(`SELECT r."adId",r.headline FROM "MarketingCrmReferral" r JOIN "CrmMessage" m ON m.id=r."messageId" WHERE m."conversationId"=$1::uuid AND m.direction='inbound' ORDER BY m."readSequence" ASC LIMIT 1`,conversationId);
    await tx.$queryRawUnsafe(`RELEASE SAVEPOINT crm_ad_referral_read`);
    return row??null;
  } catch {
    await tx.$queryRawUnsafe(`ROLLBACK TO SAVEPOINT crm_ad_referral_read`);
    await tx.$queryRawUnsafe(`RELEASE SAVEPOINT crm_ad_referral_read`);
    return null;
  }
}
function capability(row:ConversationRow,now:Date) {
  const expires=row.lastInboundAt?new Date(new Date(row.lastInboundAt).getTime()+86400000):null;
  const canReply=row.status!=="closed"&&Boolean(expires&&expires>now);
  return {canReply,windowExpiresAt:expires?.toISOString()||null,reason:canReply?null:row.status==="closed"?"Reabre la conversación antes de responder.":"La ventana de WhatsApp de 24 horas está cerrada. El cliente debe escribir de nuevo o se requiere una plantilla aprobada."};
}
async function requiredWelcome(tx:CrmDb,actor:CrmActor,row:ConversationRow,now:Date,enabled:boolean):Promise<string|null> {
  if(!enabled||actor.central||!capability(row,now).canReply)return null;
  const [answered]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT m.id FROM "CrmMessage" m WHERE m."conversationId"=$1::uuid AND m.direction='outbound' AND m."deliveryStatus" IN ('accepted','sent','delivered','read') AND ${substantiveReplySql('m')} LIMIT 1`,row.id);
  return answered?null:renderCrmQuickReply(CRM_ADVISOR_WELCOME_TEXT,crmSignatureName(actor.name));
}
async function detail(tx:CrmDb,actor:CrmActor,id:string,now:Date,welcomeEnabled=false):Promise<CrmDetail> {
  const row=await loadConversation(tx,actor,id),messages=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmMessage" WHERE "conversationId"=$1::uuid ORDER BY "sentAt" DESC,id DESC LIMIT 201`,id);
  const manage=await isTeamMember(tx,actor),messaging=manage?capability(row,now):{...capability(row,now),canReply:false,reason:"El asesor fue retirado del equipo CRM. El historial cerrado permanece disponible sólo para consulta."};
  const notes=await tx.$queryRawUnsafe<{id:string;text:string;author:string;createdAt:Date|string}[]>(`SELECT id,text,author,"createdAt" FROM "CrmNote" WHERE "conversationId"=$1::uuid ORDER BY "createdAt" DESC,id DESC LIMIT 101`,id);
  const tasks=await tx.$queryRawUnsafe<{id:string;title:string;author:string;dueAt:Date|string|null;completedAt:Date|string|null}[]>(`SELECT id,title,author,"dueAt","completedAt" FROM "CrmTask" WHERE "conversationId"=$1::uuid ORDER BY "createdAt" DESC,id DESC LIMIT 101`,id);
  const selected=messages.slice(0,200).reverse();
  // Keep an actual inbound in the rendered window even after many outgoing
  // messages or a late provider timestamp. A read boundary must never point to
  // a message omitted from this response. The conversation lock holds back
  // racing inbound inserts until this snapshot is complete.
  const [latestInbound]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmMessage" WHERE "conversationId"=$1::uuid AND direction='inbound' ORDER BY "readSequence" DESC LIMIT 1`,id);
  if(latestInbound&&!selected.some(message=>message.id===latestInbound.id)){
    if(selected.length===200)selected.shift();selected.push(latestInbound);
    selected.sort((a,b)=>new Date(a.sentAt).getTime()-new Date(b.sentAt).getTime()||(a.id<b.id?-1:a.id>b.id?1:0));
  }
  const serialized=selected.map(serializeMessage);
  for(let i=0;i<selected.length;i++)if(selected[i].replyToWamid){const [quoted]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmMessage" WHERE "conversationId"=$1::uuid AND wamid=$2 LIMIT 1`,id,selected[i].replyToWamid);
    if(quoted)serialized[i].replyTo={id:quoted.id,text:quoted.text.slice(0,1000),author:quoted.author,...(quoted.attachment?{attachment:{kind:quoted.attachment.kind,fileName:quoted.attachment.fileName}}:{})};}
  const boundary=selected.filter(message=>message.direction==='inbound').reduce<MessageRow|null>((latest,message)=>!latest||BigInt(message.readSequence)>BigInt(latest.readSequence)?message:latest,null);
  const welcome=manage?await requiredWelcome(tx,actor,row,now,welcomeEnabled):null;
  return {conversation:serializeConversation(row),messages:serialized,adReferral:await firstAdReferral(tx,id),readThrough:boundary?.id??null,welcome:welcome?{text:welcome}:null,notes:notes.slice(0,100).map(n=>({...n,createdAt:iso(n.createdAt)})),
    tasks:tasks.slice(0,100).map(t=>({...t,dueAt:t.dueAt?iso(t.dueAt):null,completedAt:t.completedAt?iso(t.completedAt):null})),
    permissions:{manage,assign:actor.central,canSend:messaging.canReply,canDelete:actor.central},messaging,historyTruncated:messages.length>200,notesTruncated:notes.length>100,tasksTruncated:tasks.length>100};
}

export function createCrmStore(database:CrmDatabase = prisma,options:Options={}) {
  const now=options.now||(()=>new Date()),transact=<T>(fn:(tx:CrmDb)=>Promise<T>)=>database.$transaction(fn,transactionOptions);
  const automaticAssignmentFrom=scheduledAssignmentStart(options.automaticAssignmentFrom??process.env.CRM_AUTOMATIC_ASSIGNMENT_FROM);
  const configuredAdIds=options.automaticAssignmentAdIds??process.env.CRM_AUTOMATIC_ASSIGNMENT_AD_IDS;
  const assignmentAdIds=configuredAdIds===undefined?null:new Set(configuredAdIds.split(',').map(id=>id.trim()).filter(id=>/^[1-9]\d{0,29}$/.test(id)));
  const activeCampaignAdIds=options.activeCampaignAdIds??(process.env.CRM_AUTOMATIC_ASSIGNMENT_ACTIVE_CAMPAIGNS_ONLY==='true'
    ?createMarketingMetaAdapter().activeCampaignAdIds:null);
  const excludedProfileIds=new Set((process.env.CRM_AUTOMATIC_ASSIGNMENT_EXCLUDED_PROFILE_IDS??'').split(',')
    .map(value=>value.trim()).filter(value=>/^[1-9]\d{0,9}$/.test(value))
    .map(Number).filter(profileId=>profileId<=2147483647));
  const welcomeEnabled=()=>options.advisorWelcomeRequired??process.env.CRM_ADVISOR_WELCOME_REQUIRED==='true';
  const userTransaction=<T>(actor:CrmActor,fn:(tx:CrmDb,role:CrmAccessRole)=>Promise<T>,membershipWrite=false,pilotOperation=false)=>transact(async tx=>{
    await requireSchema(tx);
    if(isPilotActor(actor)){
      if(!options.pilotOnly||!pilotOperation)throw new CrmError("Operación no autorizada para el piloto.",403,"PILOT_SCOPE");
      requirePilotActor(actor,now());return fn(tx,"advisor");
    }
    if(options.pilotOnly)throw new CrmError("Identidad técnica no autorizada.",403,"PILOT_SCOPE");
    const role=await currentActor(tx,actor,now(),membershipWrite);return fn(tx,role);
  });
  async function checkAutomaticMode(tx:CrmDb) {
    if(effectiveAssignmentPolicy(await assignmentPolicyRow(tx),now(),automaticAssignmentFrom).mode!=='automatic')
      throw new CrmError("Activa la asignación automática para repartir los pendientes de campañas.",409,"CRM_ASSIGNMENT_MANUAL");
  }
  async function loadReply(tx:CrmDb,actor:CrmActor,conversationId:string,requestId:string,lock=false):Promise<ReplyRow> {
    await loadConversation(tx,actor,conversationId,lock);
    const [row]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "conversationId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid ${lock?'FOR UPDATE':''}`,crmUuid(conversationId),actor.key,crmUuid(requestId));
    if(!row)throw new CrmError("Intento de envío no encontrado.",404,"NOT_FOUND");return row;
  }
  async function ownedReply(tx:CrmDb,actor:CrmActor,id:string,leaseToken:string) {
    const [identity]=await tx.$queryRawUnsafe<{conversationId:string}[]>(`SELECT "conversationId" FROM "CrmReply" WHERE id=$1::uuid AND "actorKey"=$2`,crmUuid(id),actor.key);
    if(!identity)throw new CrmError("Envío no autorizado.",404,"NOT_FOUND");
    const conversation=await loadConversation(tx,actor,identity.conversationId,true);
    const [row]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE id=$1::uuid AND "actorKey"=$2 FOR UPDATE`,id,actor.key);
    if(row.leaseToken!==crmUuid(leaseToken)||!row.leaseUntil||new Date(row.leaseUntil)<=now())throw new CrmError("El envío perdió su autorización temporal.",409,"LEASE_EXPIRED");
    return {row,conversation};
  }
  async function systemReply(tx:CrmDb,id:string):Promise<ReplyRow> {
    const [identity]=await tx.$queryRawUnsafe<{conversationId:string}[]>(`SELECT "conversationId" FROM "CrmReply" WHERE id=$1::uuid`,crmUuid(id));
    if(!identity)throw new CrmError("Envío no encontrado.",404,"NOT_FOUND");
    await tx.$queryRawUnsafe(`SELECT id FROM "CrmConversation" WHERE id=$1::uuid FOR UPDATE`,identity.conversationId);
    const [row]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE id=$1::uuid FOR UPDATE`,id);
    return row;
  }
  async function accepted(tx:CrmDb,row:ReplyRow,providerId:string) {
    const [conversation]=await tx.$queryRawUnsafe<ConversationRow[]>(`SELECT * FROM "CrmConversation" WHERE id=$1::uuid FOR UPDATE`,row.conversationId);
    const at=now(),sentAt=row.sendStartedAt?new Date(row.sendStartedAt):at;
    await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET wamid=$2,"deliveryStatus"=CASE WHEN "deliveryStatus" IN ('queued','sending','uncertain','failed') THEN 'accepted' ELSE "deliveryStatus" END,"errorCode"=NULL,"sentAt"=$3::timestamptz,attachment=CASE WHEN attachment IS NULL THEN NULL ELSE attachment||jsonb_build_object('mediaId',$4::text) END WHERE id=$1::uuid RETURNING id`,row.messageId,providerId,sentAt,row.uploadedMediaId);
    const [updated]=await tx.$queryRawUnsafe<ReplyRow[]>(`UPDATE "CrmReply" SET wamid=$2,status=CASE WHEN status IN ('queued','sending','uncertain','failed') THEN 'accepted' ELSE status END,"acceptedAt"=COALESCE("acceptedAt",$3::timestamptz),"leaseToken"=NULL,"leaseUntil"=NULL,"errorCode"=NULL,"updatedAt"=$3::timestamptz WHERE id=$1::uuid RETURNING *`,row.id,providerId,at);
    // Derive this response cycle from chronological evidence. A delayed callback
    // must not use a later customer's current waiting timestamp or callback lag.
    const [cycle]=await tx.$queryRawUnsafe<{waitingSince:Date|string|null}[]>(`SELECT min(i."sentAt") AS "waitingSince" FROM "CrmMessage" i WHERE i."conversationId"=$1::uuid AND i.direction='inbound' AND i."sentAt"<=$2::timestamptz AND i."sentAt">COALESCE((SELECT max(o."sentAt") FROM "CrmMessage" o WHERE o."conversationId"=$1::uuid AND o.direction='outbound' AND o.id<>$3::uuid AND o."sentAt"<=$2::timestamptz AND o."deliveryStatus" IN ('accepted','sent','delivered','read') AND ${substantiveReplySql('o')}),'-infinity'::timestamptz)`,conversation.id,sentAt,row.messageId);
    if(!row.fingerprint.startsWith('signature:')&&cycle.waitingSince&&row.profileId!==null)await tx.$queryRawUnsafe(`INSERT INTO "CrmResponseSample"("conversationId","outboundMessageId","profileId",seconds) VALUES($1::uuid,$2::uuid,$3,$4) ON CONFLICT("outboundMessageId") DO NOTHING RETURNING id`,row.conversationId,row.messageId,row.profileId,Math.max(0,(sentAt.getTime()-new Date(cycle.waitingSince).getTime())/1000));
    await tx.$queryRawUnsafe(`UPDATE "CrmConversation" c SET "waitingSince"=${waitingSinceSql},"lastContactAt"=GREATEST("lastContactAt",$2::timestamptz),"updatedAt"=$3::timestamptz WHERE c.id=$1::uuid RETURNING id`,row.conversationId,sentAt,at);
    await audit(tx,row.actorKey,"REPLY_ACCEPTED",row.conversationId,{replyId:row.id});return serializeReply(updated);
  }
  function holderPermitted(binding:HolderDataLinkBinding){
    return options.pilotOnly===true&&options.holderDataLinkOnly===true&&financialHolderDataLinkEnabled(process.env)&&
      binding.caseRef===process.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF&&
      binding.conversationId===process.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID&&holderDataLinkFingerprintValid(binding);
  }
  function holderIntent(binding:HolderDataLinkBinding){
    return {conversationId:crmUuid(binding.conversationId),inboundMessageId:crmUuid(binding.inboundId),
      version:binding.sourceVersion,requestId:crmUuid(binding.requestId),text:HOLDER_DATA_LINK_DISPLAY};
  }
  function matchesHolderReply(row:ReplyRow,binding:HolderDataLinkBinding,source:{recipient:string;inboundWamid:string},scope:MetaScope){
    return row.conversationId===binding.conversationId&&row.requestId===binding.requestId&&row.actorKey===PILOT_ACTOR_KEY&&
      row.userId===0&&row.profileId===null&&row.authorName===HOLDER_DATA_LINK_AUTHOR&&row.fingerprint===binding.fingerprint&&
      row.conversationVersion===binding.sourceVersion&&row.phoneNumberId===scope.phoneNumberId&&row.wabaId===scope.wabaId&&
      row.contactId===source.recipient&&row.replyToWamid===source.inboundWamid&&row.text===HOLDER_DATA_LINK_DISPLAY&&
      row.attachment===null&&row.attachmentBytes===null&&row.template===null&&row.attempts===1;
  }
  async function holderReplyMessage(tx:CrmDb,row:ReplyRow,scope:MetaScope){
    const [message]=await tx.$queryRawUnsafe<(MessageRow&{deliveryAt:Date|string|null})[]>(`SELECT * FROM "CrmMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid
      AND scope=$3 AND direction='outbound' AND text=$4 AND author=$5 AND "replyToWamid"=$6
      AND "authorProfileId" IS NULL AND attachment IS NULL AND "attachmentBytes" IS NULL`,
      row.messageId,row.conversationId,scopeKey(scope),HOLDER_DATA_LINK_DISPLAY,HOLDER_DATA_LINK_AUTHOR,row.replyToWamid);
    return message??null;
  }
  const store={
    schemaReady:()=>schemaReady(database),
    authorize:(actor:CrmActor)=>transact(async tx=>{await currentActor(tx,actor,now());}),
    async inbox(actor:CrmActor,filters:CrmFilters):Promise<CrmInbox> {return userTransaction(actor,async (tx,role)=>{
      const access=scoped(actor),page=Math.max(1,Math.min(100000,Number(filters.page)||1));
      if(filters.section!==undefined&&filters.section!=='active'&&filters.section!=='closed')throw new CrmError("Sección de conversaciones inválida.");
      const {where:baseWhere,values}=conversationConditions(actor,filters);
      const sectionPredicate=filters.section==='active'?`c.status<>'closed'`:filters.section==='closed'?`c.status='closed'`:'true';
      const where=`${baseWhere} AND ${sectionPredicate}`,otherSectionName=filters.stage&&filters.section?(filters.section==='active'?'closed':'active'):null;
      // Both section counts share one snapshot and the exact same ACL/search/
      // stage/status/unread predicates. Pagination never changes the hint.
      const [count]=await tx.$queryRawUnsafe<{total:number;otherTotal:number}[]>(otherSectionName
        ? `SELECT count(*) FILTER(WHERE ${sectionPredicate})::integer AS total,count(*) FILTER(WHERE ${otherSectionName==='closed'?`c.status='closed'`:`c.status<>'closed'`})::integer AS "otherTotal" FROM "CrmConversation" c WHERE ${baseWhere}`
        : `SELECT count(*)::integer AS total,0::integer AS "otherTotal" FROM "CrmConversation" c WHERE ${where}`,...values);
      const otherSection:CrmInbox['otherSection']=otherSectionName?{section:otherSectionName,total:count.otherTotal}:null;
      const rows=await tx.$queryRawUnsafe<ConversationRow[]>(`SELECT c.*,${previewSql} AS preview,${unreadCountSql(`$${values.length+2}`)} AS "unreadCount" FROM "CrmConversation" c WHERE ${where} ORDER BY c."lastContactAt" DESC NULLS LAST,c.id LIMIT 40 OFFSET $${values.length+1} FOR SHARE OF c`,...values,(page-1)*40,actor.key);
      const [metrics]=await tx.$queryRawUnsafe<CrmInbox['metrics'][]>(`SELECT count(*) FILTER(WHERE c.status='pending')::integer AS pending,count(*) FILTER(WHERE c.status='open')::integer AS open,count(*) FILTER(WHERE c.status='closed')::integer AS closed,
        count(*) FILTER(WHERE c."assigneeProfileId"=$2::integer)::integer AS mine,count(*) FILTER(WHERE c."assigneeProfileId" IS NULL)::integer AS unassigned,
        count(*) FILTER(WHERE c."assigneeProfileId" IS NULL AND c.status<>'closed')::integer AS "activeUnassigned",
        count(*) FILTER(WHERE c."waitingSince" IS NOT NULL)::integer AS unanswered,count(*) FILTER(WHERE EXISTS(${unreadMessagesSql('$3')}))::integer AS unread,
        count(*) FILTER(WHERE EXISTS(SELECT 1 FROM "CrmMessage" m WHERE m."conversationId"=c.id AND m.direction='outbound' AND m."deliveryStatus" IN ('accepted','sent','delivered','read') AND ${substantiveReplySql('m')}))::integer AS attended,
        count(*) FILTER(WHERE c.stage='venta_realizada')::integer AS sales FROM "CrmConversation" c WHERE ${access.sql}`,...access.values,actor.key);
      const totalScoped=metrics.pending+metrics.open+metrics.closed;metrics.conversion=totalScoped?Math.round(metrics.sales/totalScoped*10000)/100:0;
      const financialTags=await financialTagOptions(tx);
      const assignmentPolicy=effectiveAssignmentPolicy(await assignmentPolicyRow(tx),now(),automaticAssignmentFrom);
      return {schemaReady:true,conversations:rows.map(serializeConversation),total:count.total,page,pageSize:40,otherSection,assignmentPolicy,metrics,team:await team(tx,actor,now()),advisorCandidates:await advisorCandidates(tx,role),...financialTags,quickReplies:await quickReplies(tx),actor:publicCrmActor(actor,role)};
    });},
    async board(actor:CrmActor,filters:CrmFilters):Promise<CrmBoard> {return userTransaction(actor,async (tx,role)=>{
      const page=filters.page??1,pageSize=20;
      if(!Number.isSafeInteger(page)||page<1||page>100000||filters.stage&&!Object.hasOwn(CRM_STAGES,filters.stage)||page>1&&!filters.stage)throw new CrmError("Selecciona una etapa válida para consultar su página.");
      const {where,values}=conversationConditions(actor,filters,false),stages=Object.keys(CRM_STAGES) as CrmStage[];
      // Counts and cards must use one PostgreSQL statement/snapshot. Concurrent
      // stage moves cannot split this response between seven different reads.
      const [snapshot]=await tx.$queryRawUnsafe<{totals:Partial<Record<CrmStage,number>>;conversations:ConversationRow[]}[]>(`WITH filtered AS MATERIALIZED(SELECT c.* FROM "CrmConversation" c WHERE ${where}),
        ordered AS(SELECT c.*,row_number() OVER(PARTITION BY c.stage ORDER BY c."lastContactAt" DESC NULLS LAST,c.id) AS position FROM filtered c),
        counts AS(SELECT stage,count(*)::integer AS total FROM filtered GROUP BY stage),
        cards AS(SELECT c.*,${previewSql} AS preview,${unreadCountSql(`$${values.length+4}`)} AS "unreadCount" FROM ordered c WHERE c.stage=ANY($${values.length+1}::text[]) AND c.position>$${values.length+2}::integer AND c.position<=$${values.length+3}::integer)
        SELECT COALESCE((SELECT jsonb_object_agg(stage,total) FROM counts),'{}'::jsonb) AS totals,
          COALESCE((SELECT jsonb_agg(to_jsonb(cards)-'position' ORDER BY cards.stage,cards.position) FROM cards),'[]'::jsonb) AS conversations`,...values,filters.stage?[filters.stage]:stages,(page-1)*pageSize,page*pageSize,actor.key);
      const totals=Object.fromEntries(stages.map(stage=>[stage,snapshot.totals[stage]??0])) as Record<CrmStage,number>,columns:CrmBoardColumn[]=[];
      for(const stage of filters.stage?[filters.stage]:stages)columns.push({stage,title:CRM_STAGES[stage],conversations:snapshot.conversations.filter(row=>row.stage===stage).map(serializeConversation),total:totals[stage],page,pageSize});
      return {schemaReady:true,columns,totals,totalAll:Object.values(totals).reduce((sum,value)=>sum+value,0),pageSize,actor:publicCrmActor(actor,role)};
    });},
    detail:(actor:CrmActor,id:string)=>userTransaction(actor,tx=>detail(tx,actor,crmUuid(id),now(),welcomeEnabled())),
    async markRead(actor:CrmActor,id:string,readThrough:string):Promise<{ok:true;unreadCount:number}> {
      const conversationId=crmUuid(id),messageId=crmUuid(readThrough);
      return userTransaction(actor,async tx=>{
        // A shared conversation lock follows the same read ACL as detail,
        // including retired advisors' own closed history. It also holds back
        // inbound inserts while the exact visible boundary is resolved.
        const conversation=await loadConversation(tx,actor,conversationId);
        const [boundary]=await tx.$queryRawUnsafe<{readSequence:bigint|string|number}[]>(`SELECT "readSequence" FROM "CrmMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid AND direction='inbound'`,messageId,conversationId);
        if(!boundary)throw new CrmError("El mensaje de lectura ya no está disponible en esta conversación.",409,"INVALID_READ_BOUNDARY");
        const changed=await tx.$queryRawUnsafe<{readSequence:bigint|string|number}[]>(`INSERT INTO "CrmReadState"("actorKey","conversationId","readSequence","updatedAt") VALUES($1,$2::uuid,$3::bigint,$4::timestamptz) ON CONFLICT("actorKey","conversationId") DO UPDATE SET "readSequence"=excluded."readSequence","updatedAt"=excluded."updatedAt" WHERE "CrmReadState"."readSequence"<excluded."readSequence" RETURNING "readSequence"`,actor.key,conversationId,String(boundary.readSequence),now());
        if(changed.length)await tx.$queryRawUnsafe(`SELECT pg_notify('conectamos_crm_changes',json_build_object('conversationId',$1::text,'previousProfileId',$2::integer,'currentProfileId',$2::integer)::text)::text AS notified`,conversationId,conversation.assigneeProfileId);
        const [state]=await tx.$queryRawUnsafe<{unreadCount:number}[]>(`SELECT ${unreadCountSql('$2')} AS "unreadCount" FROM "CrmConversation" c WHERE c.id=$1::uuid`,conversationId,actor.key);
        return {ok:true,unreadCount:state.unreadCount};
      });
    },
    async deleteConversation(actor:CrmActor,id:string,input:CrmDeleteInput) {
      assertManager(actor);const conversationId=crmUuid(id);
      if(!input||Object.keys(input).some(key=>!['version','requestId','confirmation'].includes(key))||!Number.isSafeInteger(input.version)||input.version<1||input.confirmation!=='ELIMINAR')throw new CrmError("Confirma el borrado definitivo escribiendo ELIMINAR.");
      const requestId=crmUuid(input.requestId);
      return userTransaction(actor,async(tx,role)=>{assertTeamRole(role);await teamLock(tx);
        // Match mutation lock order (chat before request ledger), while allowing
        // a committed deletion to replay against its anonymised tombstone.
        await tx.$queryRawUnsafe(`SELECT id FROM "CrmConversation" WHERE id=$1::uuid FOR UPDATE`,conversationId);
        const request=await requestLedger(tx,actor,requestId,{action:'delete_conversation',conversationId,version:input.version,confirmation:input.confirmation});
        if(request.replay)return {ok:true,deleted:true};
        const conversation=await loadConversation(tx,actor,conversationId,true);
        if(conversation.version!==input.version)throw new CrmError("La conversación cambió. Actualiza antes de eliminar.",409,"VERSION_CONFLICT");
        const replies=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "conversationId"=$1::uuid ORDER BY id FOR UPDATE`,conversationId);
        if(replies.some(row=>row.status==='sending'||row.status==='uncertain'))throw new CrmError("Hay un envío iniciado o pendiente de confirmación. Espera su conciliación antes de eliminar el historial.",409,"DELETE_SEND_IN_PROGRESS");
        const events=await tx.$queryRawUnsafe<{scope:string;wamid:string}[]>(`SELECT scope,wamid FROM "CrmMessage" WHERE "conversationId"=$1::uuid AND wamid IS NOT NULL UNION SELECT "wabaId"||':'||"phoneNumberId" AS scope,wamid FROM "CrmReply" WHERE "conversationId"=$1::uuid AND wamid IS NOT NULL`,conversationId);
        for(const event of events)await tx.$queryRawUnsafe(`INSERT INTO "CrmDeletedEvent"(fingerprint,"createdAt") VALUES($1,$2::timestamptz) ON CONFLICT DO NOTHING RETURNING fingerprint`,deletedEventFingerprint(event.scope,event.wamid),now());
        const counts:Record<string,number>={};
        for(const table of ['CrmReadState','CrmResponseSample','CrmReply','CrmMessage','CrmNote','CrmTask','CrmContactAlias']){
          const rows=await tx.$queryRawUnsafe<unknown[]>(`DELETE FROM "${table}" WHERE "conversationId"=$1::uuid RETURNING 1`,conversationId);counts[table]=rows.length;
        }
        const [captureSchema] = await tx.$queryRawUnsafe<{ installed: boolean }[]>(`SELECT to_regclass('public."CrmPhotoCapture"') IS NOT NULL AS installed`);
        if (captureSchema?.installed) {
          const captures = await tx.$queryRawUnsafe<unknown[]>(`DELETE FROM "CrmPhotoCapture"
            WHERE "targetKind"='conversation' AND "targetId"=$1 AND "targetScope"=$2 RETURNING id`, conversationId, conversation.scope);
          counts.CrmPhotoCapture = captures.length;
        }
        await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "contactId"='deleted:'||id::text,phone=NULL,name='Conversación eliminada',"customName"=NULL,status='closed',stage='nuevo_cliente',"assigneeProfileId"=NULL,"assigneeName"=NULL,"sedeId"=NULL,tags=ARRAY[]::text[],"lastInboundAt"=NULL,"lastContactAt"=NULL,"waitingSince"=NULL,"closedAt"=NULL,"deletedAt"=$2::timestamptz,"createdAt"=$2::timestamptz,"updatedAt"=$2::timestamptz,version=version+1 WHERE id=$1::uuid RETURNING id`,conversationId,now());
        await audit(tx,actor,'CONVERSATION_DELETED',conversationId,{counts,deletedEventCount:events.length},now());
        return {ok:true,deleted:true};
      });
    },
    async mutate(actor:CrmActor,id:string,input:CrmMutation) {const change=parseCrmMutation(input);return userTransaction(actor,async tx=>{
      if(change.action==='assign')assertManager(actor);
      // Team membership, manual assignment and ingestion serialize before chats.
      if(change.action==='assign'||actor.central&&change.action==='status')await teamLock(tx);
      const row=await loadConversation(tx,actor,crmUuid(id),true),request=await requestLedger(tx,actor,change.requestId,{id,...change});
      if(request.replay)return detail(tx,actor,id,now(),welcomeEnabled());
      if(row.version!==change.version)throw new CrmError("La conversación cambió. Actualiza antes de guardar.",409,"VERSION_CONFLICT");
      if(change.action==='assign') {
        if(change.profileId===null)await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "assigneeProfileId"=NULL,"assigneeName"=NULL,"sedeId"=NULL,status='pending',"closedAt"=NULL WHERE id=$1::uuid RETURNING id`,id);
        else {const advisor=await assignmentTarget(tx,change.profileId!);
          if(!advisor)throw new CrmError("El asesor debe pertenecer al equipo CRM, estar activo y tener una sede vigente.",409,"INVALID_ADVISOR");
          await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "assigneeProfileId"=$2,"assigneeName"=$3,"sedeId"=$4,status=CASE WHEN status='closed' THEN 'closed' ELSE 'open' END WHERE id=$1::uuid RETURNING id`,id,advisor.id,advisor.name,advisor.sedeId);}
        // A revoked owner cannot recover an unsent attempt. Cancel only work
        // that never crossed beforeSend, preserving all uncertain/posted sends.
        await cancelUnsent(tx,id,now(),'ASSIGNMENT_CHANGED');
      }
      if(change.action==='status') {if(change.status==='open'&&row.assigneeProfileId===null)throw new CrmError("Asigna un asesor antes de abrir la conversación.",409,"ASSIGNMENT_REQUIRED");
        if(change.status==='open'&&row.assigneeProfileId!==null&&!await assignmentTarget(tx,row.assigneeProfileId)) {
          await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "assigneeProfileId"=NULL,"assigneeName"=NULL,"sedeId"=NULL,status='pending',"closedAt"=NULL WHERE id=$1::uuid RETURNING id`,id);
          await cancelUnsent(tx,id,now(),'ADVISOR_REMOVED');
        } else await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET status=$2,"closedAt"=CASE WHEN $2='closed' THEN $3::timestamptz ELSE NULL END WHERE id=$1::uuid RETURNING id`,id,change.status,now());}
      if(change.action==='stage')await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET stage=$2 WHERE id=$1::uuid RETURNING id`,id,change.stage);
      if(change.action==='rename')await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "customName"=$2 WHERE id=$1::uuid RETURNING id`,id,change.name);
      if(change.action==='tags'){
        const additions=change.tags!.filter(tag=>!row.tags.includes(tag));
        if(additions.length){const catalog=await financialTagOptions(tx,additions,true);
          if(catalog.tagOptionsError)throw new CrmError("No fue posible verificar las financieras disponibles. Intenta nuevamente antes de agregar etiquetas.",503,"FINANCIAL_TAG_CATALOG_UNAVAILABLE");
          const names=new Set(catalog.tagOptions.map(option=>option.name));
          if(additions.some(tag=>!names.has(tag)))throw new CrmError("Sólo puedes agregar financieras disponibles en el catálogo. Las etiquetas existentes se pueden conservar o quitar.",409,"INVALID_FINANCIAL_TAG");
        }
        await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET tags=$2::text[] WHERE id=$1::uuid RETURNING id`,id,change.tags);
      }
      if(change.action==='note')await tx.$queryRawUnsafe(`INSERT INTO "CrmNote"("conversationId",text,author,"actorKey") VALUES($1::uuid,$2,$3,$4) RETURNING id`,id,change.text,actor.name,actor.key);
      if(change.action==='task')await tx.$queryRawUnsafe(`INSERT INTO "CrmTask"("conversationId",title,author,"actorKey","dueAt") VALUES($1::uuid,$2,$3,$4,$5::timestamptz) RETURNING id`,id,change.text,actor.name,actor.key,change.dueAt??null);
      if(change.action==='complete_task'){const completed=await tx.$queryRawUnsafe(`UPDATE "CrmTask" SET "completedAt"=COALESCE("completedAt",$3::timestamptz) WHERE id=$1::uuid AND "conversationId"=$2::uuid RETURNING id`,change.taskId,id,now());if(!Array.isArray(completed)||!completed.length)throw new CrmError("Tarea no encontrada.",404,"NOT_FOUND");}
      const [persisted]=await tx.$queryRawUnsafe<{status:CrmConversation['status']}[]>(`UPDATE "CrmConversation" SET version=version+1,"updatedAt"=$2::timestamptz WHERE id=$1::uuid RETURNING status`,id,now());
      await audit(tx,actor,`CONVERSATION_${change.action.toUpperCase()}`,id,{profileId:change.profileId??null,...(change.action==='status'?{status:persisted.status,previousStatus:row.status}:{}),...(change.action==='stage'?{stage:change.stage,previousStage:row.stage,changed:change.stage!==row.stage,assigneeProfileId:row.assigneeProfileId}:{}),...(change.action==='rename'?{customNameSet:change.name!==null}:{})},now());return detail(tx,actor,id,now(),welcomeEnabled());
    });},
    async setAssignmentPolicy(actor:CrmActor,input:CrmAssignmentPolicyInput) {const change=parseCrmAssignmentPolicy(input);return userTransaction(actor,async(tx,role)=>{
      assertAdmin(role);await teamLock(tx);
      const row=await assignmentPolicyRow(tx,true),at=now(),prior=effectiveAssignmentPolicy(row,at,automaticAssignmentFrom);
      const request=await requestLedger(tx,actor,change.requestId,{action:'assignment_policy',...change});
      if(request.replay)return {ok:true,assignmentPolicy:prior};
      if(prior.version!==change.version)throw new CrmError("La política de asignación cambió. Actualiza antes de guardar.",409,"VERSION_CONFLICT");
      if(prior.mode!==change.mode||row.mode!==change.mode){
        await tx.$queryRawUnsafe(`UPDATE "CrmRoundRobin" SET mode=$1,version=version+1,"updatedAt"=$2::timestamptz WHERE id=1 RETURNING id`,change.mode,at);
        await audit(tx,actor,'ASSIGNMENT_POLICY_CHANGED',null,{previousMode:prior.mode,mode:change.mode},at);
        await tx.$queryRawUnsafe(`SELECT pg_notify('conectamos_crm_changes','{"kind":"team"}')::text AS notified`);
      }
      return {ok:true,assignmentPolicy:effectiveAssignmentPolicy(await assignmentPolicyRow(tx),at,automaticAssignmentFrom)};
    });},
    async assignPendingCampaignConversations(actor:CrmActor) {
      assertManager(actor);
      const line=options.scope??getMetaAttentionScope(),lookup=activeCampaignAdIds;
      if(!line||!lookup)throw new CrmError("El reparto de campañas activas todavía no está configurado.",503,"CRM_CAMPAIGN_ASSIGNMENT_UNAVAILABLE");
      const candidates=await userTransaction(actor,async(tx,role)=>{
        assertTeamRole(role);
        await checkAutomaticMode(tx);
        if(!await referralsInstalled(tx))throw new CrmError("El registro de orígenes publicitarios no está disponible.",503,"CRM_REFERRALS_UNAVAILABLE");
        return tx.$queryRawUnsafe<{id:string;version:number;adIds:string[]}[]>(`SELECT c.id,c.version,array_agg(DISTINCT r."adId") AS "adIds"
          FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id AND m.scope=c.scope AND m.direction='inbound'
          JOIN "MarketingCrmReferral" r ON r."messageId"=m.id
          WHERE c.scope=$1 AND c.status='pending' AND c."assigneeProfileId" IS NULL AND c."deletedAt" IS NULL
          GROUP BY c.id,c.version,c."createdAt" ORDER BY c."createdAt",c.id`,scopeKey(line));
      });
      if(!candidates.length)return {assigned:0,considered:0};
      const adIds=[...new Set(candidates.flatMap(chat=>chat.adIds))];
      const activeIds=new Set<string>();
      try{
        for(let offset=0;offset<adIds.length;offset+=20){
          for(const id of await lookup(adIds.slice(offset,offset+20),true))activeIds.add(id);
        }
      }catch{
        throw new CrmError("No se pudo verificar el estado de las campañas en Meta. Intenta nuevamente.",503,"CRM_CAMPAIGNS_UNAVAILABLE");
      }
      const eligible=candidates.filter(chat=>chat.adIds.some(id=>activeIds.has(id)));
      let assigned=0;
      for(let offset=0;offset<eligible.length;offset+=25){
        assigned+=await userTransaction(actor,async(tx,role)=>{
          assertTeamRole(role);
          await teamLock(tx);
          await checkAutomaticMode(tx);
          let batchAssigned=0;
          for(const chat of eligible.slice(offset,offset+25)){
            if(await assignPendingConversation(tx,chat.id,now(),automaticAssignmentFrom,excludedProfileIds,actor,chat.version))batchAssigned++;
          }
          return batchAssigned;
        });
      }
      return {assigned,considered:eligible.length};
    },
    async presence(actor:CrmActor,input:{available:boolean}) {if(typeof input.available!=="boolean")throw new CrmError("Disponibilidad inválida.");return userTransaction(actor,async tx=>{
      if(actor.central||!actor.profileId)throw new CrmError("La disponibilidad corresponde a los asesores.",403,"FORBIDDEN");
      if(!await isTeamMember(tx,actor)){if(input.available)await assertTeamMember(tx,actor);return {team:[]};}
      await tx.$queryRawUnsafe(`UPDATE "CrmAdvisor" SET available=$2,"userId"=$3,"sedeId"=$4,"sessionKey"=$5,"lastSeenAt"=$6::timestamptz,"updatedAt"=$6::timestamptz WHERE "profileId"=$1 AND enabled=true RETURNING "profileId"`,actor.profileId,input.available,actor.userId,actor.sedeId,actor.sessionKey,now());
      return {team:await team(tx,actor,now())};
    },true);},
    async setAdvisor(actor:CrmActor,input:{profileId:number;enabled:boolean}) {assertManager(actor);if(!Number.isSafeInteger(input.profileId)||input.profileId<1||typeof input.enabled!=="boolean")throw new CrmError("Asesor inválido.");return userTransaction(actor,async (tx,role)=>{
      assertTeamRole(role);
      await teamLock(tx);const [profile]=await tx.$queryRawUnsafe<{id:number}[]>(`SELECT p.id FROM "PerfilVendedor" p WHERE p.id=$1 AND (NOT $2::boolean OR (p.tipo::text='VENDEDOR' AND p.activo=true AND p."eliminadoEn" IS NULL AND EXISTS(SELECT 1 FROM "PerfilVendedorSede" ps JOIN "Sede" s ON s.id=ps."sedeId" WHERE ps."perfilVendedorId"=p.id AND s.activa=true AND s."eliminadoEn" IS NULL))) FOR SHARE OF p`,input.profileId,input.enabled);
      if(!profile)throw new CrmError("Perfil de asesor no encontrado.",404,"NOT_FOUND");
      await tx.$queryRawUnsafe(`INSERT INTO "CrmAdvisor"("profileId",enabled) VALUES($1,$2) ON CONFLICT("profileId") DO UPDATE SET enabled=excluded.enabled,available=CASE WHEN excluded.enabled THEN "CrmAdvisor".available ELSE false END,"sessionKey"=CASE WHEN excluded.enabled THEN "CrmAdvisor"."sessionKey" ELSE NULL END,"lastSeenAt"=CASE WHEN excluded.enabled THEN "CrmAdvisor"."lastSeenAt" ELSE NULL END,"updatedAt"=$3::timestamptz RETURNING "profileId"`,input.profileId,input.enabled,now());
      let unassignedCount=0;
      if(!input.enabled){const chats=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmConversation" WHERE "assigneeProfileId"=$1 AND status IN ('open','pending') ORDER BY id FOR UPDATE`,input.profileId);
        for(const chat of chats){await cancelUnsent(tx,chat.id,now(),'ADVISOR_REMOVED');await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "assigneeProfileId"=NULL,"assigneeName"=NULL,"sedeId"=NULL,status='pending',"closedAt"=NULL,version=version+1,"updatedAt"=$2::timestamptz WHERE id=$1::uuid RETURNING id`,chat.id,now());await audit(tx,actor,'ADVISOR_REMOVED_UNASSIGNED',chat.id,{previousProfileId:input.profileId},now());}unassignedCount=chats.length;}
      await audit(tx,actor,input.enabled?'ADVISOR_ADDED':'ADVISOR_REMOVED',null,{profileId:input.profileId,unassignedCount},now());
      return {team:await team(tx,actor,now()),advisorCandidates:await advisorCandidates(tx,role),unassignedCount};
    });},
    async saveQuickReply(actor:CrmActor,input:{id?:string;title:string;text:string;requestId:string}) {assertManager(actor);const title=crmText(input.title,100),text=crmText(input.text,4096),id=input.id?crmUuid(input.id):null;
      if(financialHolderDataLinkEcho(title)||financialHolderDataLinkEcho(text))throw new CrmError("El enlace protegido requiere su envío dedicado.",403,"PILOT_SCOPE");
      return userTransaction(actor,async (tx,role)=>{
      assertAdmin(role);
      const request=await requestLedger(tx,actor,input.requestId,{action:"quick_reply",id,title,text});if(!request.replay){if(id){const rows=await tx.$queryRawUnsafe(`UPDATE "CrmQuickReply" SET title=$2,text=$3,"approvedBy"=$4,"approvedAt"=$5::timestamptz,active=true WHERE id=$1::uuid RETURNING id`,id,title,text,actor.name,now());if(!Array.isArray(rows)||!rows.length)throw new CrmError("Respuesta rápida no encontrada.",404,"NOT_FOUND");}
        else await tx.$queryRawUnsafe(`INSERT INTO "CrmQuickReply"(title,text,"approvedBy","approvedAt") VALUES($1,$2,$3,$4::timestamptz) RETURNING id`,title,text,actor.name,now());await audit(tx,actor,"QUICK_REPLY_SAVED",null);await tx.$queryRawUnsafe(`SELECT pg_notify('conectamos_crm_changes','{"kind":"team"}')::text AS notified`);}
      return {quickReplies:await quickReplies(tx)};
    });},
    async deleteQuickReply(actor:CrmActor,id:string,requestId:string) {assertManager(actor);return userTransaction(actor,async (tx,role)=>{assertAdmin(role);const request=await requestLedger(tx,actor,requestId,{action:"quick_reply_delete",id:crmUuid(id)});if(!request.replay){await tx.$queryRawUnsafe(`UPDATE "CrmQuickReply" SET active=false WHERE id=$1::uuid RETURNING id`,id);await audit(tx,actor,"QUICK_REPLY_DELETED",null);await tx.$queryRawUnsafe(`SELECT pg_notify('conectamos_crm_changes','{"kind":"team"}')::text AS notified`);}return {quickReplies:await quickReplies(tx)};});},
    async media(actor:CrmActor,conversationId:string,messageId:string) {return userTransaction(actor,async tx=>{const c=await loadConversation(tx,actor,conversationId);const [m]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid`,crmUuid(messageId),crmUuid(conversationId));if(!m?.attachment)throw new CrmError("Archivo no encontrado.",404,"NOT_FOUND");return {bytes:m.attachmentBytes?new Uint8Array(m.attachmentBytes):null,mediaId:m.attachment.mediaId||null,mimeType:m.attachment.mimeType,fileName:m.attachment.fileName,kind:m.attachment.kind,sha256:m.attachment.sha256,phoneNumberId:c.phoneNumberId,wabaId:c.wabaId};});},
    async queueReply(actor:CrmActor,conversationId:string,input:CrmReplyInput):Promise<CrmReply> {const requestId=crmUuid(input.requestId),rawText=crmText(input.text,input.template?16000:4096,true);if(!Number.isSafeInteger(input.version)||input.version<1)throw new CrmError("Versión inválida.");
      if(financialHolderDataLinkEcho(rawText)||financialHolderDataLinkEcho(input.attachment?.fileName??undefined))throw new CrmError("El enlace protegido requiere su envío dedicado.",403,"PILOT_SCOPE");
      if(isPilotActor(actor)){
        const {intent}=requirePilotActor(actor,now());
        if(input.attachment||input.template||conversationId!==intent.conversationId||requestId!==intent.requestId||input.version!==intent.version||input.replyToMessageId!==intent.inboundMessageId||rawText!==intent.text)
          throw new CrmError("La respuesta no coincide con la solicitud autorizada del piloto.",403,"PILOT_SCOPE");
      }
      let attachment:Attachment|null=null,bytes:Uint8Array|null=null;
      if(input.attachment){const a=input.attachment;bytes=a.bytes;if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>16777216||a.size!==bytes.byteLength||a.sha256!==createHash('sha256').update(bytes).digest('hex'))throw new CrmError("El archivo no coincide con su contenido.");
        attachment={kind:a.kind,mimeType:crmText(a.mimeType,120),fileName:a.fileName?crmText(a.fileName,160):null,sha256:a.sha256,size:a.size};}
      if(!rawText&&!attachment)throw new CrmError("Escribe un mensaje o adjunta un archivo.");
      if(input.template&&(attachment||input.replyToMessageId||compileMetaTemplate(input.template).text!==rawText))throw new CrmError("La plantilla no coincide con el texto confirmado.");
      const companion=Boolean(attachment&&['audio','sticker'].includes(attachment.kind));
      if(companion&&rawText)throw new CrmError("Envía el texto por separado del audio o sticker.");
      return userTransaction(actor,async tx=>{const c=await loadConversation(tx,actor,conversationId,true);
        await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,`crm-reply:${actor.key}:${requestId}`);
        const [cancelled]=await tx.$queryRawUnsafe<{fingerprint:string}[]>(`SELECT fingerprint FROM "CrmRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,actor.key,requestId);
        if(cancelled)throw new CrmError(cancelled.fingerprint===replyCancellationFingerprint(conversationId,requestId)?"Este intento de envío fue cancelado. Prepara uno nuevo.":"La solicitud ya se utilizó con otra operación.",409,cancelled.fingerprint===replyCancellationFingerprint(conversationId,requestId)?"SEND_CANCELLED":"IDEMPOTENCY_CONFLICT");
        const [prior]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,actor.key,requestId);
        const authorName=crmSignatureName(prior?.authorName||actor.name);
        if(companion)attachment={...attachment!,signatureRequestId:crmSignatureRequestId(actor.key,requestId)};
        const fingerprintFor=(text:string)=>hash({conversationId,version:input.version,text,attachment,replyToMessageId:input.replyToMessageId||null,template:input.template||null});
        const legacyText=input.template||companion?rawText:crmSignedText(authorName,rawText,attachment?1024:4096);
        // Existing authorised attempts retain their frozen author and payload,
        // including placeholder literals persisted before this feature existed.
        if(prior?.fingerprint===fingerprintFor(legacyText))return serializeReply(prior);
        const text=input.template||companion?rawText:crmSignedText(authorName,renderCrmQuickReply(rawText,authorName),attachment?1024:4096);
        if(financialHolderDataLinkEcho(text))throw new CrmError("El enlace protegido requiere su envío dedicado.",403,"PILOT_SCOPE");
        const fingerprint=fingerprintFor(text);
        if(prior){if(prior.fingerprint!==fingerprint)throw new CrmError("El intento de envío ya contiene otros datos.",409,"IDEMPOTENCY_CONFLICT");return serializeReply(prior);}
        if(c.version!==input.version)throw new CrmError("La conversación cambió. Actualiza antes de enviar.",409,"VERSION_CONFLICT");
        const at=now(),can=capability(c,at);if(c.status==='closed'||!can.canReply&&!input.template)throw new CrmError(can.reason!,409,"WINDOW_CLOSED");
        if(isPilotActor(actor)){
          const {config,intent}=requirePilotActor(actor,at);
          await assertPilotMaySend(tx,config,intent,at);
          const [unsettled]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmReply" WHERE "conversationId"=$1::uuid AND status IN ('queued','sending','uncertain') LIMIT 1`,conversationId);
          if(unsettled)throw new CrmError("Hay un envío sin confirmar. Se requiere revisión humana.",409,"PILOT_UNRESOLVED");
        }else await settleExpiredReplyLeases(tx,conversationId,at,null,true);
        // An older unknown outcome remains reconcilable, without blocking a distinct new message.
        const [unresolved]=await tx.$queryRawUnsafe<{agedDuplicate:boolean}[]>(`SELECT
          status='uncertain' AND COALESCE("sendStartedAt","createdAt")<=$2::timestamptz AS "agedDuplicate"
          FROM "CrmReply" WHERE "conversationId"=$1::uuid
          AND (status IN ('queued','sending') OR (status='uncertain' AND (
            COALESCE("sendStartedAt","createdAt")>$2::timestamptz
            OR (text=$3 AND (attachment->>'sha256') IS NOT DISTINCT FROM $4::text))))
          ORDER BY "agedDuplicate" LIMIT 1`,conversationId,new Date(at.getTime()-CRM_REPLY_LEASE_MS),text,attachment?.sha256??null);
        if(unresolved?.agedDuplicate)throw new CrmError("WhatsApp todavía no confirma un intento con este contenido. Para evitar duplicados, escribe un mensaje diferente.",409,"UNCERTAIN_DUPLICATE");
        if(unresolved)throw new CrmError("Hay un envío pendiente de confirmación. Consulta su estado antes de enviar otro.",409,"UNRESOLVED_SEND");
        const welcome=await requiredWelcome(tx,actor,c,now(),welcomeEnabled());
        // Browser multipart encodes the welcome's line breaks as CRLF.
        if(welcome&&(input.template||attachment||text.replace(/\r\n/g,"\n")!==crmSignedText(authorName,welcome,4096)))throw new CrmError("Envía primero la bienvenida del asesor. Después podrás responder con tu mensaje o archivo.",409,"WELCOME_REQUIRED");
        let replyToWamid:string|null=null;if(input.replyToMessageId){const [source]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid`,crmUuid(input.replyToMessageId),conversationId);if(!source?.wamid||['queued','sending','failed','uncertain'].includes(source.deliveryStatus))throw new CrmError("El mensaje citado ya no está disponible.",409,"INVALID_REPLY_CONTEXT");replyToWamid=source.wamid;}
        if(isPilotActor(actor)){
          const [duplicate]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmReply" WHERE "actorKey"=$1 AND "conversationId"=$2::uuid AND "replyToWamid"=$3 LIMIT 1`,PILOT_ACTOR_KEY,conversationId,replyToWamid);
          if(duplicate)throw new CrmError("Ya existe una respuesta automática para esta entrada.",409,"PILOT_DUPLICATE_INBOUND");
        }
        const messageId=randomUUID(),id=randomUUID();
        await tx.$queryRawUnsafe(`INSERT INTO "CrmMessage"(id,"conversationId",scope,direction,text,author,"authorProfileId","sentAt","deliveryStatus",attachment,"attachmentBytes","replyToWamid") VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5,$6,$7::timestamptz,'queued',$8::jsonb,$9::bytea,$10) RETURNING id`,messageId,conversationId,c.scope,text,authorName,actor.profileId,at,attachment?JSON.stringify(attachment):null,bytes?Buffer.from(bytes):null,replyToWamid);
        const [reply]=await tx.$queryRawUnsafe<ReplyRow[]>(`INSERT INTO "CrmReply"(id,"conversationId","requestId","actorKey","userId","profileId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,attachment,"attachmentBytes","replyToWamid","messageId","createdAt","updatedAt",template)
          VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::bytea,$16,$17::uuid,$18::timestamptz,$18::timestamptz,$19::jsonb) RETURNING *`,id,conversationId,requestId,actor.key,actor.userId,actor.profileId,authorName,fingerprint,c.version,c.phoneNumberId,c.wabaId,c.contactId,text,attachment?JSON.stringify(attachment):null,bytes?Buffer.from(bytes):null,replyToWamid,messageId,at,input.template?JSON.stringify(input.template):null);
        if(companion){
          const signatureMessageId=randomUUID(),signatureId=randomUUID(),signatureRequestId=attachment!.signatureRequestId!;
          const signatureText=crmSignedText(authorName,attachment!.kind==='audio'?'Nota de voz':'Sticker',4096);
          const signatureFingerprint=`signature:${requestId}:${hash({conversationId,requestId,authorName,kind:attachment!.kind})}`;
          await tx.$queryRawUnsafe(`INSERT INTO "CrmMessage"(id,"conversationId",scope,direction,text,author,"authorProfileId","sentAt","deliveryStatus") VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5,$6,$7::timestamptz,'queued') RETURNING id`,signatureMessageId,conversationId,c.scope,signatureText,authorName,actor.profileId,at);
          await tx.$queryRawUnsafe(`INSERT INTO "CrmReply"(id,"conversationId","requestId","actorKey","userId","profileId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,"messageId","createdAt","updatedAt") VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::uuid,$15::timestamptz,$15::timestamptz) RETURNING id`,signatureId,conversationId,signatureRequestId,actor.key,actor.userId,actor.profileId,authorName,signatureFingerprint,c.version,c.phoneNumberId,c.wabaId,c.contactId,signatureText,signatureMessageId,at);
          await audit(tx,actor,"REPLY_SIGNATURE_QUEUED",conversationId,{replyId:signatureId,parentReplyId:id});
        }
        if(welcome)await audit(tx,actor,"ADVISOR_WELCOME_QUEUED",conversationId,{replyId:id});
        await audit(tx,actor,"REPLY_QUEUED",conversationId,{replyId:id});return serializeReply(reply);
      },false,true);
    },
    /** Dedicated financial reservation, sharing the exact pilot lock/count and CrmReply ledger. */
    async mayPrepareFinancialConsent(guard:Readonly<FinancialConsentGuard>):Promise<boolean>{
      if(!options.pilotOnly)return false;
      return transact(async tx=>{
        await requireSchema(tx);const at=now(),config=readPilotConfig(at),scope=getMetaAttentionScope();
        if(!scope||!config.ids.includes(guard.conversationId)||config.paused.includes(guard.conversationId))return false;
        const [current]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmConversation" WHERE id=$1::uuid AND version=$2 AND "contactId"=$3 AND "deletedAt" IS NULL AND status<>'closed' AND "wabaId"=$4 AND "phoneNumberId"=$5 FOR UPDATE`,
          guard.conversationId,guard.sourceVersion,guard.recipient,scope.wabaId,scope.phoneNumberId);
        return Boolean(current)&&await pilotQuotaRemaining(tx,guard.conversationId,at,null,true)>=3;
      });
    },
    async reserveFinancialReply(binding:Readonly<FinancialTransportBinding>,authorize:FinancialReservationAuthority):Promise<FinancialTransportReservation|null>{
      if(!options.pilotOnly||options.holderDataLinkOnly||typeof authorize!=="function"||options.nativeReuseOnly&&binding.kind!=="financial-consent")throw new CrmError("Reserva financiera no habilitada.",403,"PILOT_SCOPE");
      return transact(async tx=>{
        await requireSchema(tx);const at=now(),config=readPilotConfig(at),conversationId=crmUuid(binding.conversationId),scope=getMetaAttentionScope();
        if(!scope||!config.ids.includes(conversationId)||config.paused.includes(conversationId))throw new CrmError("Conversación financiera fuera del piloto.",403,"PILOT_SCOPE");
        const [locked]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmConversation" WHERE id=$1::uuid AND "deletedAt" IS NULL AND "wabaId"=$2 AND "phoneNumberId"=$3 FOR UPDATE`,conversationId,scope.wabaId,scope.phoneNumberId);
        if(!locked)return null;
        const approved=await authorize(tx,binding,"reserve");if(!authorizedFinancialBinding(binding,approved))return null;
        await assertFinancialSource(tx,binding,at);
        const [existing]=await tx.$queryRawUnsafe<{replyId:string}[]>(`SELECT "replyId" FROM "CrmFinancialConsentTransport" WHERE "caseRef"=$1 AND kind=$2
          AND ($2<>'financial-continuation-link' OR "continuationRef"=$3) LIMIT 1`,binding.caseRef,binding.kind,binding.continuationEvidence?.continuationRef??null);
        if(existing)return null;
        const intent={conversationId,inboundMessageId:crmUuid(approved.inboundId),version:binding.sourceVersion,requestId:randomUUID(),text:binding.displayText};
        const actor=createPilotActor(config,intent),c=await loadConversation(tx,actor,conversationId,true);
        if(c.version!==intent.version||c.contactId!==binding.recipient||c.status==="closed"||!capability(c,at).canReply)return null;
        if(options.nativeReuseOnly)await assertNativeReuseMaySend(tx,config,intent,binding,at);
        else await assertPilotMaySend(tx,config,intent,at);
        // The complete protected path consumes three distinct attempts. Recheck each later stage too.
        if(binding.kind==="financial-consent"&&await pilotQuotaRemaining(tx,conversationId,at,null,true)<3)return null;
        const [unsettled]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmReply" WHERE "conversationId"=$1::uuid AND status IN ('queued','sending','uncertain') LIMIT 1`,conversationId);
        if(unsettled||await requiredWelcome(tx,actor,c,at,welcomeEnabled()))return null;
        const [source]=await tx.$queryRawUnsafe<MessageRow[]>(`SELECT * FROM "CrmMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid AND direction='inbound'`,intent.inboundMessageId,conversationId);
        if(!source?.wamid)return null;
        const [duplicate]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmReply" WHERE "actorKey"=$1 AND "conversationId"=$2::uuid AND "replyToWamid"=$3 LIMIT 1`,PILOT_ACTOR_KEY,conversationId,source.wamid);
        if(duplicate&&!options.nativeReuseOnly)return null;
        const id=randomUUID(),messageId=randomUUID(),leaseToken=randomUUID(),authorName=crmSignatureName(actor.name);
        const fingerprint="financial:"+hash({kind:binding.kind,caseRef:binding.caseRef,consentRef:binding.consentRef,payloadDigest:binding.payloadDigest});
        await tx.$queryRawUnsafe(`INSERT INTO "CrmMessage"(id,"conversationId",scope,direction,text,author,"sentAt","deliveryStatus","replyToWamid")
          VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5,$6::timestamptz,'queued',$7) RETURNING id`,messageId,conversationId,c.scope,binding.displayText,authorName,at,source.wamid);
        await tx.$queryRawUnsafe(`INSERT INTO "CrmReply"(id,"conversationId","requestId","actorKey","userId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,
          "replyToWamid","messageId","createdAt","updatedAt","leaseToken","leaseUntil",attempts)
          VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::uuid,$15::timestamptz,$15::timestamptz,$16::uuid,$17::timestamptz,1) RETURNING id`,
          id,conversationId,intent.requestId,PILOT_ACTOR_KEY,actor.userId,authorName,fingerprint,c.version,c.phoneNumberId,c.wabaId,c.contactId,binding.displayText,source.wamid,messageId,at,leaseToken,new Date(at.getTime()+CRM_REPLY_LEASE_MS));
        const refs=await insertFinancialBinding(tx,binding,id,intent.inboundMessageId,at);
        await audit(tx,actor,"FINANCIAL_REPLY_RESERVED",conversationId,{replyId:id,kind:binding.kind,caseRef:binding.caseRef},at);
        if(!c.lastInboundAt)throw new CrmError("Ventana financiera no disponible.",409,"WINDOW_CLOSED");
        return {binding:{...binding},leaseToken,...refs,attempt:{recipient:c.contactId,attemptId:id,lastInboundAt:iso(c.lastInboundAt),replyToId:source.wamid,
          cutoverConfirmed:process.env.CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED==="true"}};
      });
    },
    /** One protected holder-data delivery per exact case. The shared outbox is the durable
     * one-shot anchor; only a fixed redacted display and keyed request digest are persisted. */
    async reserveHolderDataLink(binding:HolderDataLinkBinding,authorize:HolderDataLinkAuthorize):Promise<HolderDataLinkReserveResult|null>{
      if(!holderPermitted(binding)||typeof authorize!=="function")return null;
      return transact(async tx=>{
        await requireSchema(tx);const at=now(),config=readPilotConfig(at),scope=getMetaAttentionScope(),intent=holderIntent(binding);
        if(!scope||!config.ids.includes(intent.conversationId)||config.paused.includes(intent.conversationId))return null;
        const actor=createPilotActor(config,intent),c=await loadConversation(tx,actor,intent.conversationId,true);
        if(c.version!==intent.version||c.status==="closed"||!capability(c,at).canReply||!c.lastInboundAt||!holderPermitted(binding))return null;
        const source=await authorize(tx,binding);
        if(!source||source.recipient!==c.contactId||!holderPermitted(binding))return null;
        const [prior]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "actorKey"=$1 AND "requestId"=$2::uuid FOR UPDATE`,PILOT_ACTOR_KEY,intent.requestId);
        if(prior){
          if(!matchesHolderReply(prior,binding,source,scope)||!prior.wamid||!prior.sendStartedAt||!prior.acceptedAt||
            !["accepted","sent","delivered","read"].includes(prior.status))return null;
          const message=await holderReplyMessage(tx,prior,scope);
          if(!message||message.wamid!==prior.wamid||message.deliveryStatus!==prior.status||
            !/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(prior.wamid)||new Date(prior.acceptedAt)<new Date(prior.sendStartedAt)||
            (prior.status!=="accepted"&&(!prior.deliveryAt||!message.deliveryAt||iso(prior.deliveryAt)!==iso(message.deliveryAt))))return null;
          return {receipt:{receiptRef:holderDataLinkReceiptRef(prior.id),status:prior.status as "accepted"|"sent"|"delivered"|"read",
            occurredAt:iso(prior.status==="accepted"?prior.acceptedAt:prior.deliveryAt??prior.acceptedAt)}};
        }
        await assertPilotMaySend(tx,config,intent,at);
        const [blocked]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmReply" WHERE "conversationId"=$1::uuid
          AND (status IN ('queued','sending','uncertain') OR ("actorKey"=$2 AND "replyToWamid"=$3)) LIMIT 1`,
          intent.conversationId,PILOT_ACTOR_KEY,source.inboundWamid);
        if(blocked||await requiredWelcome(tx,actor,c,at,welcomeEnabled()))return null;
        const id=randomUUID(),messageId=randomUUID(),leaseToken=randomUUID(),replyTo=strictWamid(source.inboundWamid);
        await tx.$queryRawUnsafe(`INSERT INTO "CrmMessage"(id,"conversationId",scope,direction,text,author,"sentAt","deliveryStatus","replyToWamid")
          VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5,$6::timestamptz,'queued',$7) RETURNING id`,
          messageId,c.id,c.scope,HOLDER_DATA_LINK_DISPLAY,HOLDER_DATA_LINK_AUTHOR,at,replyTo);
        await tx.$queryRawUnsafe(`INSERT INTO "CrmReply"(id,"conversationId","requestId","actorKey","userId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,
          "replyToWamid","messageId","createdAt","updatedAt","leaseToken","leaseUntil",attempts)
          VALUES($1::uuid,$2::uuid,$3::uuid,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13::uuid,$14::timestamptz,$14::timestamptz,$15::uuid,$16::timestamptz,1) RETURNING id`,
          id,c.id,intent.requestId,PILOT_ACTOR_KEY,HOLDER_DATA_LINK_AUTHOR,binding.fingerprint,c.version,c.phoneNumberId,c.wabaId,c.contactId,HOLDER_DATA_LINK_DISPLAY,
          replyTo,messageId,at,leaseToken,new Date(at.getTime()+CRM_REPLY_LEASE_MS));
        await audit(tx,actor,"HOLDER_DATA_LINK_RESERVED",c.id,{replyId:id,caseRef:binding.caseRef,purpose:"record-only"},at);
        return {reservation:{binding,leaseToken,attempt:{recipient:c.contactId,attemptId:id,lastInboundAt:iso(c.lastInboundAt),replyToId:replyTo,
          cutoverConfirmed:process.env.CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED==="true"}}};
      });
    },
    async markHolderDataLinkPosting(reservation:HolderDataLinkReservation,authorize:HolderDataLinkAuthorize){
      const {binding,attempt,leaseToken}=reservation;
      if(!holderPermitted(binding)||typeof authorize!=="function")throw new CrmError("Entrega protegida no autorizada.",403,"PILOT_SCOPE");
      return transact(async tx=>{
        await requireSchema(tx);const at=now(),scope=getMetaAttentionScope(),config=readPilotConfig(at),intent=holderIntent(binding);
        if(!scope)throw new CrmError("Entrega protegida no autorizada.",403,"PILOT_SCOPE");
        const c=await loadConversation(tx,createPilotActor(config,intent),intent.conversationId,true);
        const [row]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE id=$1::uuid FOR UPDATE`,crmUuid(attempt.attemptId));
        const source=await authorize(tx,binding),message=row?await holderReplyMessage(tx,row,scope):null;
        if(!holderPermitted(binding)||!source||c.contactId!==source.recipient||c.version!==intent.version||c.status==="closed"||
          !capability(c,at).canReply||!c.lastInboundAt||iso(c.lastInboundAt)!==attempt.lastInboundAt||
          !row||!message||!matchesHolderReply(row,binding,source,scope)||row.status!=="queued"||message.deliveryStatus!=="queued"||
          row.wamid||message.wamid||row.sendStartedAt||row.leaseToken!==crmUuid(leaseToken)||!row.leaseUntil||new Date(row.leaseUntil)<=at||
          attempt.recipient!==source.recipient||attempt.replyToId!==source.inboundWamid||!attempt.cutoverConfirmed||
          process.env.CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED!=="true")throw new CrmError("Entrega protegida no autorizada.",403,"PILOT_SCOPE");
        await assertPilotMaySend(tx,config,intent,at,row.messageId,row.id);
        const [blocked]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmReply" WHERE "conversationId"=$1::uuid AND id<>$4::uuid
          AND (status IN ('queued','sending','uncertain') OR ("actorKey"=$2 AND "replyToWamid"=$3)) LIMIT 1`,
          intent.conversationId,PILOT_ACTOR_KEY,source.inboundWamid,row.id);
        if(blocked)throw new CrmError("Entrega protegida no autorizada.",403,"PILOT_SCOPE");
        const [marked]=await tx.$queryRawUnsafe<{messageId:string}[]>(`UPDATE "CrmReply" SET status='sending',"sendStartedAt"=$2::timestamptz,"updatedAt"=$2::timestamptz
          WHERE id=$1::uuid AND "leaseToken"=$3::uuid AND status='queued' AND "sendStartedAt" IS NULL AND fingerprint=$4 RETURNING "messageId"`,
          row.id,at,leaseToken,binding.fingerprint);
        if(!marked||marked.messageId!==message.id)throw new CrmError("Entrega protegida no autorizada.",403,"PILOT_SCOPE");
        await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"='sending' WHERE id=$1::uuid RETURNING id`,message.id);
      });
    },
    async markFinancialPosting(reservation:Readonly<FinancialTransportReservation>,binding:Readonly<FinancialTransportBinding>,authorize:FinancialReservationAuthority){
      if(!options.pilotOnly||options.holderDataLinkOnly||!reservation.leaseToken)throw new CrmError("Reserva financiera no habilitada.",403,"PILOT_SCOPE");
      return transact(async tx=>{
        await requireSchema(tx);const at=now(),replyId=crmUuid(reservation.attempt.attemptId),lease=crmUuid(reservation.leaseToken);
        await assertFinancialOutboxBinding(tx,binding,replyId,lease,authorize,at,options.nativeReuseOnly===true);
        const [row]=await tx.$queryRawUnsafe<{messageId:string}[]>(`UPDATE "CrmReply" SET status='sending',"sendStartedAt"=$2::timestamptz,"updatedAt"=$2::timestamptz
          WHERE id=$1::uuid AND "leaseToken"=$3::uuid AND status='queued' AND "sendStartedAt" IS NULL AND fingerprint LIKE 'financial:%' RETURNING "messageId"`,replyId,at,lease);
        if(!row)throw new CrmError("Reserva financiera cambió antes del envío.",409,"PILOT_SCOPE");
        await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"='sending' WHERE id=$1::uuid RETURNING id`,row.messageId);
      });
    },
    async reconcileFinancialReturn(binding:Readonly<FinancialTransportBinding>,authorize:FinancialReservationAuthority):Promise<FinancialReturnReceipt|null>{
      if(!options.pilotOnly||binding.kind!=="financial-return"||!binding.returnEvidence)return null;
      return transact(async tx=>{
        await requireSchema(tx);const at=now(),config=readPilotConfig(at);
        if(!config.ids.includes(binding.conversationId)||config.paused.includes(binding.conversationId))return null;
        const evidence=binding.returnEvidence!;
        const [row]=await tx.$queryRawUnsafe<{receiptRef:string;messageRef:string;inboundId:string;sourceVersion:number;status:FinancialReturnReceipt["status"];acceptedAt:Date|string}[]>(`SELECT b."receiptRef",b."messageRef",b."inboundId",b."sourceVersion",r.status,r."acceptedAt"
          FROM "CrmFinancialConsentTransport" b JOIN "CrmReply" r ON r.id=b."replyId" JOIN "CrmConversation" c ON c.id=r."conversationId"
          WHERE b.kind='financial-return' AND b."caseRef"=$1 AND b."consentRef"=$2 AND r."conversationId"=$3::uuid AND r."contactId"=$4
            AND b."payloadDigest"=$5 AND b."displayText"=$6 AND b."returnEvidence"=$7::jsonb AND r.wamid IS NOT NULL AND r."acceptedAt" IS NOT NULL
            AND r.status IN ('accepted','sent','delivered','read') AND c."deletedAt" IS NULL
          FOR UPDATE OF c,r`,binding.caseRef,binding.consentRef,binding.conversationId,binding.recipient,binding.payloadDigest,binding.displayText,JSON.stringify(evidence));
        if(!row)return null;
        const approved=await authorize(tx,{...binding,sourceVersion:row.sourceVersion},"reconcile");
        if(!approved||approved.inboundId!==row.inboundId)return null;
        const {caseRef,scopeRef,consentRef,resultRef,resumeRef,bodyDigest}=evidence;
        return {caseRef,scopeRef,consentRef,resultRef,resumeRef,bodyDigest,receiptRef:row.receiptRef,status:row.status,messageRef:row.messageRef,sentAt:iso(row.acceptedAt)};
      });
    },
    reply:(actor:CrmActor,id:string,requestId:string)=>userTransaction(actor,async tx=>serializeReply(await loadReply(tx,actor,id,requestId))),
    getReply:(actor:CrmActor,id:string,requestId:string)=>userTransaction(actor,async tx=>{
      await loadConversation(tx,actor,id);
      const at=now(),key=crmUuid(requestId);
      const read=()=>tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "conversationId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid`,crmUuid(id),actor.key,key);
      let [row]=await read();
      if(!row)return null;
      if(row.leaseUntil&&new Date(row.leaseUntil)<=at&&['queued','sending'].includes(row.status)){
        await settleExpiredReplyLeases(tx,id,at,row.id);
        [row]=await read();
      }
      const canStartNew=row.status==='uncertain'&&at.getTime()-new Date(row.sendStartedAt??row.createdAt).getTime()>=CRM_REPLY_LEASE_MS;
      return {...serializeReply(row),canStartNew};
    }),
    async claimReply(actor:CrmActor,id:string,requestId:string) {return userTransaction(actor,async tx=>{let row=await loadReply(tx,actor,id,requestId,true);const c=await loadConversation(tx,actor,id,true),at=now();
      if(row.fingerprint.startsWith("financial:"))throw new CrmError("El envío requiere el carril financiero dedicado.",403,"PILOT_SCOPE");
      if(isPilotActor(actor)&&requestId!==requirePilotActor(actor,at).intent.requestId)throw new CrmError("Intento técnico no autorizado.",403,"PILOT_SCOPE");
      if(row.leaseUntil&&new Date(row.leaseUntil)<=at&&['queued','sending'].includes(row.status)){
        await settleExpiredReplyLeases(tx,id,at,row.id);
        row=await loadReply(tx,actor,id,requestId,true);
      }
      if(row.status!=='queued'||row.leaseUntil&&new Date(row.leaseUntil)>at)return {claimed:false,reply:{...serializeReply(row),leaseToken:null},lastInboundAt:c.lastInboundAt?iso(c.lastInboundAt):null};
      const [claimed]=await tx.$queryRawUnsafe<ReplyRow[]>(`UPDATE "CrmReply" SET "leaseToken"=$2::uuid,"leaseUntil"=$3::timestamptz,attempts=attempts+1,"updatedAt"=$4::timestamptz WHERE id=$1::uuid RETURNING *`,row.id,randomUUID(),new Date(at.getTime()+CRM_REPLY_LEASE_MS),at);
      return {claimed:true,reply:serializeReply(claimed),lastInboundAt:c.lastInboundAt?iso(c.lastInboundAt):null};
    },false,true);},
    async setUploadedMedia(actor:CrmActor,id:string,leaseToken:string,mediaId:string){if(!/^\d{5,30}$/.test(mediaId))throw new CrmError("Archivo Meta inválido.");return userTransaction(actor,async tx=>{const {row}=await ownedReply(tx,actor,id,leaseToken);if(row.status!=='queued'||row.sendStartedAt||!row.attachment)throw new CrmError("El envío no admite un archivo nuevo.",409);const [updated]=await tx.$queryRawUnsafe<ReplyRow[]>(`UPDATE "CrmReply" SET "uploadedMediaId"=$2,"updatedAt"=$3::timestamptz WHERE id=$1::uuid RETURNING *`,id,mediaId,now());return serializeReply(updated);});},
    async beforeSend(actor:CrmActor,id:string,leaseToken:string){return userTransaction(actor,async tx=>{
      const {row,conversation}=await ownedReply(tx,actor,id,leaseToken);
      if(row.fingerprint.startsWith("financial:"))throw new CrmError("El envío requiere el carril financiero dedicado.",403,"PILOT_SCOPE");
      if(row.status!=='queued'||row.sendStartedAt||conversation.version!==row.conversationVersion)throw new CrmError("La conversación cambió antes del envío.",409,"VERSION_CONFLICT");
      const can=capability(conversation,now());if(conversation.status==='closed'||!can.canReply&&!row.template)throw new CrmError(can.reason!,409,"WINDOW_CLOSED");
      if(isPilotActor(actor)){
        const {config,intent}=requirePilotActor(actor,now());
        const [source]=await tx.$queryRawUnsafe<{wamid:string|null}[]>(`SELECT wamid FROM "CrmMessage" WHERE id=$1::uuid AND "conversationId"=$2::uuid AND direction='inbound'`,intent.inboundMessageId,intent.conversationId);
        if(row.attachment||row.template||!source?.wamid||row.replyToWamid!==source.wamid||row.requestId!==intent.requestId||row.conversationVersion!==intent.version)
          throw new CrmError("Intento técnico no autorizado.",403,"PILOT_SCOPE");
        await assertPilotMaySend(tx,config,intent,now(),row.messageId,row.id);
      }
      if(row.template&&(row.attachment||compileMetaTemplate(row.template).text!==row.text))throw new CrmError("La plantilla guardada no coincide.",409);
      if(row.attachment&&['audio','sticker'].includes(row.attachment.kind)){
        const signatureId=row.attachment.signatureRequestId;
        if(!signatureId||signatureId!==crmSignatureRequestId(actor.key,row.requestId))throw new CrmError("El audio o sticker necesita una identificación válida de quien responde.",409,"SIGNATURE_REQUIRED");
        const [signature]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "actorKey"=$1 AND "conversationId"=$2::uuid AND "requestId"=$3::uuid FOR SHARE`,actor.key,row.conversationId,crmUuid(signatureId));
        if(!signature||signatureParentRequestId(signature)!==row.requestId||signature.authorName!==row.authorName||signature.phoneNumberId!==row.phoneNumberId||signature.wabaId!==row.wabaId||!['accepted','sent','delivered','read'].includes(signature.status)||!signature.acceptedAt||!signature.wamid)throw new CrmError("La identificación de quien responde aún no fue confirmada. Consulta el intento antes de enviar el archivo.",409,"SIGNATURE_NOT_CONFIRMED");
      }
      if(row.fingerprint.startsWith('signature:')){
        const parentId=signatureParentRequestId(row);
        if(!parentId||row.requestId!==crmSignatureRequestId(actor.key,parentId))throw new CrmError("La identificación del envío no es válida.",409,"SIGNATURE_PARENT_INVALID");
        const [parent]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "actorKey"=$1 AND "conversationId"=$2::uuid AND "requestId"=$3::uuid FOR SHARE`,actor.key,row.conversationId,parentId);
        if(!parent?.attachment||!['audio','sticker'].includes(parent.attachment.kind)||parent.attachment.signatureRequestId!==row.requestId||parent.status!=='queued'||parent.sendStartedAt||parent.authorName!==row.authorName||parent.phoneNumberId!==row.phoneNumberId||parent.wabaId!==row.wabaId)throw new CrmError("El archivo asociado ya no admite esta identificación.",409,"SIGNATURE_PARENT_INVALID");
      }
      await tx.$queryRawUnsafe(`UPDATE "CrmReply" SET status='sending',"sendStartedAt"=$2::timestamptz,"updatedAt"=$2::timestamptz WHERE id=$1::uuid RETURNING id`,id,now());
      await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"='sending' WHERE id=$1::uuid RETURNING id`,row.messageId);
    },false,true);},
    async acceptReply(id:string,leaseToken:string,providerId:string){strictWamid(providerId);return transact(async tx=>{const row=await systemReply(tx,id);if(row.wamid===providerId&&row.acceptedAt)return serializeReply(row);if(row.leaseToken!==crmUuid(leaseToken)||!row.sendStartedAt)throw new CrmError("Confirmación de envío no autorizada.",409);return accepted(tx,row,providerId);});},
    async failReply(id:string,leaseToken:string,input:{code:string;uncertain:boolean}) {return transact(async tx=>{const row=await systemReply(tx,id);if(row.acceptedAt||row.wamid)return serializeReply(row);if(row.leaseToken!==crmUuid(leaseToken))return {...serializeReply(row),leaseToken:null};const state=input.uncertain?'uncertain':'failed';
      const [updated]=await tx.$queryRawUnsafe<ReplyRow[]>(`UPDATE "CrmReply" SET status=$2,"errorCode"=$3,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$4::timestamptz WHERE id=$1::uuid RETURNING *`,id,state,safeCode(input.code),now());await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"=$2,"errorCode"=$3 WHERE id=$1::uuid RETURNING id`,row.messageId,state,safeCode(input.code));await audit(tx,row.actorKey,`REPLY_${state.toUpperCase()}`,row.conversationId,{replyId:id,code:safeCode(input.code)});return serializeReply(updated);
    });},
    async cancelReply(actor:CrmActor,id:string,requestId:string){return userTransaction(actor,async tx=>{
      const conversationId=crmUuid(id),parentRequestId=crmUuid(requestId);await loadConversation(tx,actor,conversationId,true);
      await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,`crm-reply:${actor.key}:${parentRequestId}`);
      const cancellation={action:'cancel_reply',conversationId,requestId:parentRequestId};
      const request=await requestLedger(tx,actor,parentRequestId,cancellation);
      const [identity]=await tx.$queryRawUnsafe<{conversationId:string}[]>(`SELECT "conversationId" FROM "CrmReply" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,actor.key,parentRequestId);
      if(identity&&identity.conversationId!==conversationId)throw new CrmError("El intento pertenece a otra conversación.",409,"IDEMPOTENCY_CONFLICT");
      const [row]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "conversationId"=$1::uuid AND "actorKey"=$2 AND "requestId"=$3::uuid FOR UPDATE`,conversationId,actor.key,parentRequestId);
      if(request.replay)return row?serializeReply(row):null;
      // A durable request ledger entry prevents a late original HTTP upload from
      // creating an outbox after the user cancelled an unconfirmed request.
      if(!row){await audit(tx,actor,'REPLY_CANCELLED_BEFORE_CREATE',conversationId,{requestId:parentRequestId},now());return null;}
      if(row.sendStartedAt||row.wamid||row.acceptedAt||['sending','uncertain'].includes(row.status)||row.fingerprint.startsWith('signature:'))throw new CrmError("El envío ya se inició. Consulta su estado.",409,"SEND_ALREADY_STARTED");
      if(row.attachment?.signatureRequestId){
        const [signature]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "actorKey"=$1 AND "conversationId"=$2::uuid AND "requestId"=$3::uuid FOR UPDATE`,actor.key,conversationId,crmUuid(row.attachment.signatureRequestId));
        if(!signature||signatureParentRequestId(signature)!==row.requestId)throw new CrmError("No se pudo verificar la identificación asociada al archivo.",409,"SIGNATURE_PARENT_INVALID");
        if(['sending','uncertain'].includes(signature.status))throw new CrmError("La identificación del envío aún está pendiente de confirmación. Consulta su estado antes de cancelar.",409,"SIGNATURE_PENDING");
        if(signature.status==='queued'){
          if(signature.sendStartedAt||signature.wamid||signature.acceptedAt)throw new CrmError("La identificación del envío ya se inició. Consulta su estado.",409,"SIGNATURE_PENDING");
          await tx.$queryRawUnsafe(`UPDATE "CrmReply" SET status='failed',"errorCode"='USER_CANCELLED',"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2::timestamptz WHERE id=$1::uuid RETURNING id`,signature.id,now());
          await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"='failed',"errorCode"='USER_CANCELLED' WHERE id=$1::uuid RETURNING id`,signature.messageId);
        }
      }
      const [updated]=await tx.$queryRawUnsafe<ReplyRow[]>(`UPDATE "CrmReply" SET status='failed',"errorCode"='USER_CANCELLED',"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2::timestamptz WHERE id=$1::uuid RETURNING *`,row.id,now());
      await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"='failed',"errorCode"='USER_CANCELLED' WHERE id=$1::uuid RETURNING id`,row.messageId);
      await audit(tx,actor,'REPLY_CANCELLED',conversationId,{replyId:row.id},now());return serializeReply(updated);
    });},
    async ingest(events:MetaWebhookEvents,financialHook?:FinancialIngestHook,financialLinkDigest?:FinancialLinkDigestResolver,continuationDigest?:FinancialLinkDigestResolver) {
      const s=events.scope;
      if(!s||!/^\d{5,30}$/.test(s.phoneNumberId)||!/^\d{5,30}$/.test(s.wabaId)||options.scope&&(s.phoneNumberId!==options.scope.phoneNumberId||s.wabaId!==options.scope.wabaId))throw new CrmError("Canal CRM no autorizado.",403,"SCOPE_MISMATCH");
      let activeAds:ReadonlySet<string>=new Set();
      if(activeCampaignAdIds){
        const adIds=[...new Set(events.messages.flatMap(({referral})=>referral?.sourceType==='ad'&&/^[1-9]\d{0,29}$/.test(referral.adId)?[referral.adId]:[]))];
        if(adIds.length){
          try{activeAds=await activeCampaignAdIds(adIds);}
          catch{console.warn("[CRM] No se pudo verificar en Meta el estado de las campañas entrantes.");}
        }
      }
      return transact(async tx=>{await requireSchema(tx);
      if(options.financialWebhookRole){
        const [identity]=await tx.$queryRawUnsafe<{valid:boolean}[]>(`SELECT session_user::text=$1 AND current_user::text='crm_financial_webhook'
          AND p.rolcanlogin AND NOT(p.rolinherit OR p.rolsuper OR p.rolcreaterole OR p.rolcreatedb OR p.rolreplication OR p.rolbypassrls)
          AND pg_has_role(session_user,'crm_financial_webhook','MEMBER') AND NOT pg_has_role(session_user,'crm_financial_authority_writer','MEMBER')
          AND NOT pg_has_role(session_user,'crm_financial_runtime','MEMBER') AS valid FROM pg_roles p WHERE p.rolname=session_user`,options.financialWebhookRole);
        if(identity?.valid!==true)throw new CrmError("Credencial de ingreso financiero no autorizada.",503,"FINANCIAL_WEBHOOK_ROLE");
      }
      await teamLock(tx);const scope=scopeKey(s);let received=0,echoed=0,statuses=0;
      const wasDeleted=async(wamid:string)=>{strictWamid(wamid);const [row]=await tx.$queryRawUnsafe<{fingerprint:string}[]>(`SELECT fingerprint FROM "CrmDeletedEvent" WHERE fingerprint=$1`,deletedEventFingerprint(scope,wamid));return Boolean(row);};
      async function contact(message:MetaInboundMessage) {
        if(!isMetaRecipient(message.from)||message.phone!==metaRecipientPhone(message.from)||message.userId&&!isMetaBusinessUserId(message.userId))throw new CrmError("Identidad de WhatsApp inválida.",403,"IDENTITY_MISMATCH");
        const aliases=[...new Set([message.from,...(message.userId?[message.userId]:[])])];
        const bound=await tx.$queryRawUnsafe<{conversationId:string}[]>(`SELECT DISTINCT "conversationId" FROM "CrmContactAlias" WHERE scope=$1 AND "contactId"=ANY($2::text[])`,scope,aliases);
        if(bound.length>1)throw new CrmError("Identidades de WhatsApp en conflicto; requiere revisión administrativa.",409,"IDENTITY_CONFLICT");
        let id=bound[0]?.conversationId;
        if(id){const [existing]=await tx.$queryRawUnsafe<{phone:string|null}[]>(`SELECT phone FROM "CrmConversation" WHERE id=$1::uuid FOR UPDATE`,id);if(existing?.phone&&message.phone&&existing.phone!==message.phone)throw new CrmError("Los identificadores de WhatsApp corresponden a teléfonos distintos.",409,"IDENTITY_CONFLICT");}
        let isNew=false;
        if(!id){const [created]=await tx.$queryRawUnsafe<{id:string}[]>(`INSERT INTO "CrmConversation"(scope,"phoneNumberId","wabaId","contactId",phone,name,"createdAt","updatedAt") VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$7::timestamptz) ON CONFLICT(scope,"contactId") DO NOTHING RETURNING id`,scope,s.phoneNumberId,s.wabaId,message.from,message.phone,crmText(message.name||message.phone||'Contacto WhatsApp',160),now());
          if(created){id=created.id;isNew=true;}else {const [existing]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmConversation" WHERE scope=$1 AND "contactId"=$2 FOR UPDATE`,scope,message.from);id=existing.id;}}
        for(const alias of aliases){const [prior]=await tx.$queryRawUnsafe<{conversationId:string}[]>(`SELECT "conversationId" FROM "CrmContactAlias" WHERE scope=$1 AND "contactId"=$2`,scope,alias);if(prior&&prior.conversationId!==id)throw new CrmError("Identidades en conflicto.",409,"IDENTITY_CONFLICT");await tx.$queryRawUnsafe(`INSERT INTO "CrmContactAlias"(scope,"contactId","conversationId") VALUES($1,$2,$3::uuid) ON CONFLICT DO NOTHING RETURNING "contactId"`,scope,alias,id);}
        return {id,isNew};
      }
      for(const message of events.messages){if(await wasDeleted(message.id))continue;const [existing]=await tx.$queryRawUnsafe<{id:string;conversationId:string}[]>(`SELECT id,"conversationId" FROM "CrmMessage" WHERE scope=$1 AND wamid=$2`,scope,message.id);
        if(existing){
          // A verified duplicate may reconcile a button whose dispatch was confirmed after first ingress.
          if(financialHook&&financialButtonCandidate(message))await financialHook(tx,existing.conversationId,existing.id,message,s);
          continue;
        }
        const at=new Date(message.timestamp);if(!Number.isFinite(at.getTime())||at.getTime()>now().getTime()+300000)throw new CrmError("Fecha de mensaje inválida.");const {id,isNew}=await contact(message);
        const [prior]=await tx.$queryRawUnsafe<{assigneeProfileId:number|null;status:string;closedAt:Date|string|null}[]>(`SELECT "assigneeProfileId",status,"closedAt" FROM "CrmConversation" WHERE id=$1::uuid FOR UPDATE`,id);
        const rejection=await templateRejection(tx,id,scope,message,at);
        const staysClosed=Boolean(rejection)||prior.status==='closed'&&prior.closedAt&&at<=new Date(prior.closedAt);
        if(prior.assigneeProfileId!==null&&!staysClosed&&!await assignmentTarget(tx,prior.assigneeProfileId,Boolean(options.financialWebhookRole))) {
          await cancelUnsent(tx,id,now(),'ADVISOR_REMOVED');
          await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET "assigneeProfileId"=NULL,"assigneeName"=NULL,"sedeId"=NULL WHERE id=$1::uuid RETURNING id`,id);
          await audit(tx,'system','INVALID_ADVISOR_UNASSIGNED',id,{previousProfileId:prior.assigneeProfileId},now());
        }
        const attachment=message.media?{kind:message.type,mediaId:message.media.id,mimeType:message.media.mimeType,fileName:message.media.fileName?redactFinancialCaptureText(message.media.fileName):null,sha256:message.media.sha256}:null;
        const [inbound]=await tx.$queryRawUnsafe<{id:string}[]>(`INSERT INTO "CrmMessage"("conversationId",scope,wamid,direction,text,"sentAt",attachment,"replyToWamid") VALUES($1::uuid,$2,$3,'inbound',$4,$5::timestamptz,$6::jsonb,$7) RETURNING id`,id,scope,message.id,crmText(redactFinancialCaptureText(message.text||message.media?.caption||''),16000,true),at,attachment?JSON.stringify(attachment):null,message.replyToId?strictWamid(message.replyToId):null);
        await captureAdReferral(tx,inbound.id,message,now());
        await tx.$queryRawUnsafe(`UPDATE "CrmConversation" SET name=COALESCE(NULLIF($2,''),name),phone=COALESCE(phone,$3),"lastInboundAt"=GREATEST("lastInboundAt",$4::timestamptz),"lastContactAt"=GREATEST("lastContactAt",$4::timestamptz),
          "waitingSince"=CASE WHEN $6::boolean THEN NULL WHEN status='closed' AND $4::timestamptz<="closedAt" THEN "waitingSince" WHEN $4::timestamptz>COALESCE((SELECT max(m."sentAt") FROM "CrmMessage" m WHERE m."conversationId"=$1::uuid AND m.direction='outbound' AND m."deliveryStatus" IN ('accepted','sent','delivered','read') AND ${substantiveReplySql('m')}),'-infinity'::timestamptz) THEN LEAST(COALESCE("waitingSince",$4::timestamptz),$4::timestamptz) ELSE "waitingSince" END,
          status=CASE WHEN $6::boolean THEN 'closed' WHEN status='closed' AND $4::timestamptz<="closedAt" THEN 'closed' WHEN "assigneeProfileId" IS NULL THEN 'pending' ELSE 'open' END,"closedAt"=CASE WHEN $6::boolean THEN GREATEST(COALESCE("closedAt",'-infinity'::timestamptz),$4::timestamptz) WHEN status='closed' AND $4::timestamptz<="closedAt" THEN "closedAt" ELSE NULL END,version=version+1,"updatedAt"=$5::timestamptz WHERE id=$1::uuid RETURNING id`,id,message.name?crmText(message.name,160):'',message.phone,at,now(),Boolean(rejection));
        if(rejection){await cancelUnsent(tx,id,now(),'TEMPLATE_REJECTED');await audit(tx,'system','CONVERSATION_TEMPLATE_REJECTED',id,{reason:'TEMPLATE_REJECTED',templateName:'retomar_conversacion_conectamos',language:'es_CO',originReplyId:rejection.replyId,originMessageId:rejection.messageId,inboundMessageId:inbound.id,buttonIndex:rejection.buttonIndex},now());}
        else if(activeCampaignAdIds&&message.referral?.sourceType==='ad'&&activeAds.has(message.referral.adId)&&!staysClosed&&prior.assigneeProfileId===null){
          const [previousAssignment]=isNew?[]:await tx.$queryRawUnsafe<{found:number}[]>(`SELECT 1 AS found FROM "CrmAudit"
            WHERE "conversationId"=$1::uuid AND action IN ('CONVERSATION_ASSIGN','ROUND_ROBIN_ASSIGNED','INVALID_ADVISOR_UNASSIGNED') LIMIT 1`,id);
          if(!previousAssignment)await assignPendingConversation(tx,id,now(),automaticAssignmentFrom,excludedProfileIds,'system',undefined,Boolean(options.financialWebhookRole));
        }else if(!activeCampaignAdIds&&isNew&&(assignmentAdIds===null||message.referral?.sourceType==='ad'&&assignmentAdIds.has(message.referral.adId))){
          await assignPendingConversation(tx,id,now(),automaticAssignmentFrom,excludedProfileIds,'system',undefined,Boolean(options.financialWebhookRole));
        }
        if(financialHook&&financialButtonCandidate(message))await financialHook(tx,id,inbound.id,message,s);
        received++;
      }
      for(const echo of events.echoes||[]){
        // Never use a protected holder URL to reconcile an echo or create a chat row.
        if(financialHolderDataLinkEcho(echo.text)||financialHolderDataLinkEcho(echo.media?.caption)||financialHolderDataLinkEcho(echo.media?.fileName))continue;
        if(await wasDeleted(echo.id))continue;const [existing]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmMessage" WHERE scope=$1 AND wamid=$2`,scope,echo.id);if(existing)continue;
        const [reply]=await tx.$queryRawUnsafe<ReplyRow[]>(`SELECT * FROM "CrmReply" WHERE "phoneNumberId"=$1 AND wamid=$2`,s.phoneNumberId,echo.id);if(reply){await accepted(tx,await systemReply(tx,reply.id),echo.id);continue;}
        if(echo.type==="text"&&echo.text===MATEO_AUTO_DRAFT&&!echo.media){
          // Reconcile only an exact Mateo automatic reply that already crossed its durable preflight.
          const candidates=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT r.id FROM "CrmReply" r JOIN "CrmMessage" m ON m.id=r."messageId"
            WHERE r."actorKey"=$1 AND r."authorName"=$2 AND r.text=$3 AND r."wabaId"=$4 AND r."phoneNumberId"=$5
            AND r."contactId"=$6 AND r.fingerprint LIKE 'mateo-auto:%' AND r.wamid IS NULL AND r."sendStartedAt" IS NOT NULL
            AND r.status IN ('sending','uncertain') AND m.scope=$7 AND m.direction='outbound' AND m.text=$3
            AND ($8::text IS NULL OR r."replyToWamid"=$8) LIMIT 2`,MATEO_AUTO_ACTOR,MATEO_AUTO_NAME,MATEO_AUTO_DRAFT,s.wabaId,s.phoneNumberId,echo.to,scope,echo.replyToId??null);
          if(candidates.length===1){
            const own=await systemReply(tx,candidates[0].id),sent=own.sendStartedAt?new Date(own.sendStartedAt).getTime():NaN,at=new Date(echo.timestamp).getTime();
            if(Number.isFinite(sent)&&Number.isFinite(at)&&Math.floor(at/1000)>=Math.floor(sent/1000)&&at<=now().getTime()+300000){
              if(!own.wamid&&echo.replyToId===own.replyToWamid&&own.status!=="failed"){await accepted(tx,own,echo.id);echoed++;continue;}
              if(own.wamid===echo.id||(!own.wamid&&!echo.replyToId))continue; // no context: await the verified provider receipt/status
            }
          }
        }
        const continuationLink=financialContinuationEcho(echo.text);
        const protectedLink=continuationLink??financialLinkEcho(echo.text);
        if(protectedLink){
          // Reconcile an authenticated early echo only with the exact reserved digest, line and recipient.
          // Without that evidence, suppress the token and await the provider acknowledgement/status.
          const digest=(continuationLink?continuationDigest:financialLinkDigest)?.(protectedLink);
          if(digest&&/^[a-f0-9]{64}$/.test(digest)){
            const [candidate]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT r.id FROM "CrmFinancialConsentTransport" b JOIN "CrmReply" r ON r.id=b."replyId"
              WHERE b.kind=$6 AND b."payloadDigest"=$1 AND r."phoneNumberId"=$2 AND r."wabaId"=$3 AND r."contactId"=$4
              AND r."sendStartedAt" IS NOT NULL AND r.wamid IS NULL AND r.status IN ('sending','uncertain') AND r."replyToWamid" IS NOT DISTINCT FROM $5::text`,
              digest,s.phoneNumberId,s.wabaId,echo.to,echo.replyToId??null,continuationLink?"financial-continuation-link":"financial-capture-link");
            if(candidate){
              const row=await systemReply(tx,candidate.id),at=new Date(echo.timestamp).getTime();
              if(!row.wamid&&row.sendStartedAt&&Math.floor(at/1000)>=Math.floor(new Date(row.sendStartedAt).getTime()/1000)&&at<=now().getTime()+300000){
                await accepted(tx,row,echo.id);echoed++;
              }
            }
          }
          continue;
        }
        const {id}=await contact({...echo,from:echo.to,name:null}),at=new Date(echo.timestamp);if(!Number.isFinite(at.getTime()))throw new CrmError("Fecha de mensaje inválida.");
        const attachment=echo.media?{kind:echo.type,mediaId:echo.media.id,mimeType:echo.media.mimeType,fileName:echo.media.fileName||null,sha256:echo.media.sha256}:null;
        await tx.$queryRawUnsafe(`INSERT INTO "CrmMessage"("conversationId",scope,wamid,direction,text,author,"sentAt",attachment,"replyToWamid") VALUES($1::uuid,$2,$3,'outbound',$4,'WhatsApp Business',$5::timestamptz,$6::jsonb,$7) RETURNING id`,id,scope,echo.id,crmText(redactFinancialCaptureText(echo.text||echo.media?.caption||''),16000,true),at,attachment?JSON.stringify(attachment):null,echo.replyToId?strictWamid(echo.replyToId):null);
        await tx.$queryRawUnsafe(`UPDATE "CrmConversation" c SET "lastContactAt"=GREATEST("lastContactAt",$2::timestamptz),"waitingSince"=${waitingSinceSql} WHERE c.id=$1::uuid RETURNING id`,id,at);echoed++;
      }
      for(const event of events.statuses){if(!await wasDeleted(event.id)&&await applyStatus(tx,s,event))statuses++;}
      return {received,echoed,statuses,ignored:events.ignored};
    });},
  };
  async function applyStatus(tx:CrmDb,s:MetaScope,event:MetaDeliveryStatus) {
    strictWamid(event.id);if(!['sent','delivered','read','failed'].includes(event.status))throw new CrmError("Estado de mensaje inválido.");
    const [found]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmReply" WHERE "phoneNumberId"=$1 AND (wamid=$2 OR (id::text=$3 AND wamid IS NULL AND "sendStartedAt" IS NOT NULL))`,s.phoneNumberId,event.id,event.requestId||'');
    if(found){const row=await systemReply(tx,found.id),aliases=await tx.$queryRawUnsafe<{contactId:string}[]>(`SELECT "contactId" FROM "CrmContactAlias" WHERE "conversationId"=$1::uuid AND scope=$2`,row.conversationId,scopeKey(s));const ids=aliases.map(a=>a.contactId);
      if(!ids.includes(row.contactId)||!ids.includes(event.recipient)&&!(event.userId&&ids.includes(event.userId)))throw new CrmError("Destinatario de confirmación no autorizado.",403,"RECIPIENT_MISMATCH");
      if(row.fingerprint.startsWith(HOLDER_DATA_LINK_FINGERPRINT)){
        const message=await holderReplyMessage(tx,row,s),eventAt=Date.parse(event.timestamp),started=row.sendStartedAt?new Date(row.sendStartedAt).getTime():NaN;
        if(row.wabaId!==s.wabaId||row.actorKey!==PILOT_ACTOR_KEY||!message||!row.sendStartedAt||!Number.isFinite(eventAt)||!Number.isFinite(started)||
          Math.floor(eventAt/1000)<Math.floor(started/1000)||eventAt>now().getTime()+300000||
          row.authorName!==HOLDER_DATA_LINK_AUTHOR||row.text!==HOLDER_DATA_LINK_DISPLAY||
          (!row.wamid&&(event.requestId!==row.id||!["sending","uncertain"].includes(row.status)))||
          (row.wamid!==null&&(row.wamid!==event.id||message.wamid!==event.id)))return false;
      }
      if(row.deliveryAt&&new Date(event.timestamp)<new Date(row.deliveryAt))return false;
      if(row.status==='failed'&&event.status==='sent'&&row.deliveryAt&&new Date(event.timestamp)<=new Date(row.deliveryAt))return false;
      if((!row.acceptedAt||row.status==='failed')&&event.status!=='failed')await accepted(tx,row,event.id);
      const next=event.status==='failed'?(rank[row.status]<3?'failed':row.status):(rank[event.status]>(rank[row.status]||0)?event.status:row.status);
      const code=next==='failed'?safeCode(String(event.errorCodes?.[0]||'PROVIDER_ERROR')):null;
      await tx.$queryRawUnsafe(`UPDATE "CrmReply" SET wamid=$6,status=$2,"deliveryAt"=$3::timestamptz,"errorCode"=$4,"updatedAt"=$5::timestamptz,"leaseToken"=NULL,"leaseUntil"=NULL WHERE id=$1::uuid RETURNING id`,row.id,next,event.timestamp,code,now(),event.id);
      await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET wamid=$5,"deliveryStatus"=$2,"deliveryAt"=$3::timestamptz,"errorCode"=$4 WHERE id=$1::uuid RETURNING id`,row.messageId,next,event.timestamp,code,event.id);
      if(next==='failed'){
        await tx.$queryRawUnsafe(`DELETE FROM "CrmResponseSample" WHERE "outboundMessageId"=$1::uuid RETURNING id`,row.messageId);
        await tx.$queryRawUnsafe(`UPDATE "CrmConversation" c SET "waitingSince"=${waitingSinceSql} WHERE c.id=$1::uuid RETURNING id`,row.conversationId);
      }return true;
    }
    const [identity]=await tx.$queryRawUnsafe<{id:string;conversationId:string}[]>(`SELECT m.id,m."conversationId" FROM "CrmMessage" m JOIN "CrmContactAlias" a ON a."conversationId"=m."conversationId" AND a.scope=m.scope AND (a."contactId"=$3 OR a."contactId"=$4) WHERE m.scope=$1 AND m.wamid=$2 AND m.direction='outbound' LIMIT 1`,scopeKey(s),event.id,event.recipient,event.userId||'');
    if(!identity)return false;
    await tx.$queryRawUnsafe(`SELECT id FROM "CrmConversation" WHERE id=$1::uuid FOR UPDATE`,identity.conversationId);
    const [message]=await tx.$queryRawUnsafe<(MessageRow&{deliveryAt:Date|string|null})[]>(`SELECT * FROM "CrmMessage" WHERE id=$1::uuid FOR UPDATE`,identity.id);
    if(!message||message.deliveryAt&&new Date(event.timestamp)<new Date(message.deliveryAt))return false;
    if(message.deliveryStatus==='failed'&&event.status==='sent'&&message.deliveryAt&&new Date(event.timestamp)<=new Date(message.deliveryAt))return false;
    const next=event.status==='failed'?(rank[message.deliveryStatus]<3?'failed':message.deliveryStatus):(rank[event.status]>rank[message.deliveryStatus]?event.status:message.deliveryStatus);
    await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"=$2,"deliveryAt"=$3::timestamptz,"errorCode"=$4 WHERE id=$1::uuid RETURNING id`,message.id,next,event.timestamp,next==='failed'?safeCode(String(event.errorCodes?.[0]||'PROVIDER_ERROR')):null);
    await tx.$queryRawUnsafe(`UPDATE "CrmConversation" c SET "waitingSince"=${waitingSinceSql} WHERE c.id=$1::uuid RETURNING id`,message.conversationId);
    return true;
  }
  return store;
}
export const crmStore=createCrmStore();
