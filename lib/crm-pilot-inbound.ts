import "server-only";
import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { CrmError } from "./crm-core";
import { getMetaAttentionScope } from "./crm-meta";
import { PILOT_ACTOR_KEY, PILOT_HOLD_PATTERN, type PilotConfig, type PilotIntent } from "./crm-pilot-auth";
import type { CrmDb } from "./crm-storage";

export const PILOT_CUSTOMER_DAILY_LIMIT=10;
export const PILOT_GLOBAL_DAILY_LIMIT=50;
export const PILOT_WINDOW_MARGIN_MS=120_000;

type ProjectionRow={id:string;version:number;status:string;lastInboundAt:Date|string|null;
  inboundId:string|null;inboundAt:Date|string|null;inboundText:string|null;inboundWamid:string|null;hasAttachment:boolean|null;
  outboundId:string|null;outboundAt:Date|string|null;outboundStatus:string|null;outboundRequestId:string|null;hold:boolean};
export type PilotSlot={conversationId:string;version:number;messageId:string|null;at:string|null;text:string;canReply:boolean;windowExpiresAt:string|null;
  lastOutboundMessageId:string|null;lastOutboundAt:string|null;deliveryStatus?:string;lastOutboundRequestId?:string|null;
  dailyLimit?:number;dailyRemaining?:number};

const iso=(date:Date|string|null)=>date?new Date(date).toISOString():null;
function bogotaDayStart(now:Date) { return `${new Date(now.getTime()-5*3600000).toISOString().slice(0,10)}T05:00:00.000Z`; }

// Owner-authorized continuation of one existing conversation. The private
// binding never comes from a request. The exception expires at midnight Bogotá.
export function pilotCustomerDailyLimit(conversationId:string,now:Date):number {
  const day=bogotaDayStart(now).slice(0,10);
  const binding=process.env.MOVIL_PILOT_DAY_EXTENSION_SHA256;
  if(day!=="2026-12-25"||!binding||!/^[a-f0-9]{64}$/.test(binding))return PILOT_CUSTOMER_DAILY_LIMIT;
  const key=createHash("sha256").update(day+":"+conversationId.toLowerCase()).digest("hex");
  return key===binding?18:PILOT_CUSTOMER_DAILY_LIMIT;
}

export async function pilotQuotaRemaining(db:CrmDb,conversationId:string,now:Date,excludeReplyId:string|null,lock:boolean):Promise<number>{
  if(lock)await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,PILOT_ACTOR_KEY);
  const [row]=await db.$queryRawUnsafe<{total:number;customer:number}[]>(`SELECT count(*)::integer AS total,count(*) FILTER(WHERE "conversationId"=$2::uuid)::integer AS customer
    FROM "CrmReply" WHERE "actorKey"=$1 AND ("createdAt">=$3::timestamptz OR "sendStartedAt">=$3::timestamptz)
    AND ($4::uuid IS NULL OR id<>$4::uuid)`,PILOT_ACTOR_KEY,conversationId,bogotaDayStart(now),excludeReplyId);
  if(!row||!Number.isSafeInteger(row.customer)||!Number.isSafeInteger(row.total)||row.customer<0||row.total<row.customer)return 0;
  return Math.max(0,Math.min(pilotCustomerDailyLimit(conversationId,now)-row.customer,PILOT_GLOBAL_DAILY_LIMIT-row.total));
}

export async function pilotQuotaAvailable(db:CrmDb,conversationId:string,now:Date,excludeReplyId:string|null=null,lock=false):Promise<boolean>{
  return await pilotQuotaRemaining(db,conversationId,now,excludeReplyId,lock)>0;
}

/** Reads only one pre-authorized conversation and post-activation inbound text. */
async function readSlot(db:CrmDb,conversationId:string,config:PilotConfig,now:Date,excludedOutboundId:string|null=null,excludedReplyId:string|null=null,lockQuota=false):Promise<PilotSlot|null>{
  if(!config.ids.includes(conversationId))throw new CrmError("Conversación no autorizada.",403,"PILOT_SCOPE");
  const scope=getMetaAttentionScope();
  if(!scope)throw new CrmError("Canal comercial no configurado.",503,"PILOT_CHANNEL");
  const [row]=await db.$queryRawUnsafe<ProjectionRow[]>(`SELECT c.id,c.version,c.status,c."lastInboundAt",
    i.id AS "inboundId",i."sentAt" AS "inboundAt",i.text AS "inboundText",i.wamid AS "inboundWamid",i.attachment IS NOT NULL AS "hasAttachment",
    o.id AS "outboundId",o."sentAt" AS "outboundAt",o."deliveryStatus" AS "outboundStatus",r."requestId" AS "outboundRequestId",
    EXISTS(SELECT 1 FROM "CrmMessage" hold WHERE hold."conversationId"=c.id AND hold.direction='inbound'
      AND hold."createdAt">=$2::timestamptz AND hold."sentAt">=$2::timestamptz
      AND translate(lower(hold.text),'áéíóúñü','aeiounu')~$3) AS hold
    FROM "CrmConversation" c
    LEFT JOIN LATERAL(SELECT id,"sentAt",text,wamid,attachment FROM "CrmMessage" inbound
      WHERE inbound."conversationId"=c.id AND inbound.direction='inbound' AND inbound."createdAt">=$2::timestamptz AND inbound."sentAt">=$2::timestamptz
      ORDER BY inbound."readSequence" DESC LIMIT 1)i ON true
    LEFT JOIN LATERAL(SELECT id,"sentAt","deliveryStatus" FROM "CrmMessage" outbound
      WHERE outbound."conversationId"=c.id AND outbound.direction='outbound' AND ($6::uuid IS NULL OR outbound.id<>$6::uuid)
      ORDER BY outbound."sentAt" DESC,outbound."readSequence" DESC LIMIT 1)o ON true
    LEFT JOIN "CrmReply" r ON r."messageId"=o.id AND r."actorKey"=$7
    WHERE c.id=$1::uuid AND c."deletedAt" IS NULL AND c."phoneNumberId"=$4 AND c."wabaId"=$5`,conversationId,config.startsAt,PILOT_HOLD_PATTERN,scope.phoneNumberId,scope.wabaId,excludedOutboundId,PILOT_ACTOR_KEY);
  if(!row)return null;
  const expiry=row.lastInboundAt?new Date(new Date(row.lastInboundAt).getTime()+86_400_000):null;
  const inbound=iso(row.inboundAt),outbound=iso(row.outboundAt);
  const age=now.getTime()-Date.parse(inbound||"");
  const eligible=Boolean(row.inboundId&&row.inboundWamid&&inbound&&row.inboundText?.trim()&&row.inboundText.length<=1500&&!row.hasAttachment&&!row.hold&&row.status!=="closed"&&
    !config.paused.includes(conversationId)&&expiry&&expiry.getTime()>now.getTime()+PILOT_WINDOW_MARGIN_MS&&age>=0&&
    (!outbound||Date.parse(outbound)<Date.parse(inbound)));
  const dailyLimit=pilotCustomerDailyLimit(conversationId,now);
  const showAllowance=!lockQuota&&dailyLimit>PILOT_CUSTOMER_DAILY_LIMIT;
  const dailyRemaining=eligible||showAllowance?await pilotQuotaRemaining(db,conversationId,now,excludedReplyId,lockQuota):0;
  const canReply=eligible&&dailyRemaining>0;
  return {conversationId,version:row.version,messageId:row.inboundId,at:inbound,text:canReply?(row.inboundText||""):"",canReply,
    ...(showAllowance?{dailyLimit,dailyRemaining}:{}),
    windowExpiresAt:expiry?.toISOString()??null,lastOutboundMessageId:row.outboundId,lastOutboundAt:outbound,
    ...(row.outboundStatus?{deliveryStatus:row.outboundStatus}:{}),lastOutboundRequestId:row.outboundRequestId??null};
}

export async function readPilotSlots(config:PilotConfig,now=new Date(),db:CrmDb=prisma):Promise<PilotSlot[]>{
  // Never list the global inbox or return source contact identities.
  const slots=await Promise.all(config.ids.map(id=>readSlot(db,id,config,now)));
  return slots.filter((slot):slot is PilotSlot=>slot!==null);
}

/** Invoke inside the existing conversation write lock and keep the quota lock until commit. */
export async function assertPilotMaySend(db:CrmDb,config:PilotConfig,intent:PilotIntent,now:Date,excludedOutboundId:string|null=null,excludedReplyId:string|null=null):Promise<void>{
  const slot=await readSlot(db,intent.conversationId,config,now,excludedOutboundId,excludedReplyId,true);
  if(!slot||!slot.canReply||slot.messageId!==intent.inboundMessageId||slot.version!==intent.version)
    throw new CrmError("La entrada ya no es elegible para respuesta automática.",409,"PILOT_STALE_OR_BLOCKED");
}
