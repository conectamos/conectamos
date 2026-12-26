import "server-only";
import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { CrmError } from "./crm-core";
import { getMetaAttentionScope } from "./crm-meta";
import { PILOT_ACTOR_KEY, PILOT_HOLD_PATTERN, readPilotConfig, type PilotConfig, type PilotIntent } from "./crm-pilot-auth";
import { APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY,FINANCIAL_REUSE_ACT,FINANCIAL_REUSE_VERSION } from "./crm-financial-consent";
import { financialNativeReuseOnlyEnabled } from "./crm-financial-native-mode";
import type { FinancialTransportBinding } from "./crm-financial-entrypoints";
import { isMetaRecipient } from "./crm-meta-identity";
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
async function readSlot(db:CrmDb,conversationId:string,config:PilotConfig,now:Date,excludedOutboundId:string|null=null,excludedReplyId:string|null=null,lockQuota=false,additionalExcludedOutboundId:string|null=null):Promise<PilotSlot|null>{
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
      WHERE outbound."conversationId"=c.id AND outbound.direction='outbound' AND ($6::uuid IS NULL OR outbound.id<>$6::uuid) AND ($8::uuid IS NULL OR outbound.id<>$8::uuid)
      ORDER BY outbound."sentAt" DESC,outbound."readSequence" DESC LIMIT 1)o ON true
    LEFT JOIN "CrmReply" r ON r."messageId"=o.id AND r."actorKey"=$7
    WHERE c.id=$1::uuid AND c."deletedAt" IS NULL AND c."phoneNumberId"=$4 AND c."wabaId"=$5`,conversationId,config.startsAt,PILOT_HOLD_PATTERN,scope.phoneNumberId,scope.wabaId,excludedOutboundId,PILOT_ACTOR_KEY,additionalExcludedOutboundId);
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

/** The single reuse challenge may address a pending inbound or follow the confirmed
 * ordinary reply to that same inbound. Call only after verifying signed institutional
 * authority, under the conversation write lock. Earlier replies remain counted. */
export async function assertNativeReuseMaySend(db:CrmDb,config:PilotConfig,intent:PilotIntent,binding:Readonly<FinancialTransportBinding>,now:Date,
  excludedOutboundId:string|null=null,excludedReplyId:string|null=null):Promise<void>{
  const blocked=()=>new CrmError("La autorización nativa ya no es elegible para esta remisión.",409,"PILOT_STALE_OR_BLOCKED");
  const env=process.env,scope=getMetaAttentionScope(env),current=readPilotConfig(now,env);
  if(!financialNativeReuseOnlyEnabled(env)||!scope||binding.kind!=="financial-consent"||binding.returnEvidence||binding.linkDeliveryRef||binding.continuationEvidence||
    binding.caseRef!==env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF||!/^MFIN-[a-f0-9]{32}$/.test(binding.caseRef)||
    binding.conversationId!==env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID||intent.conversationId!==binding.conversationId||
    intent.version!==binding.sourceVersion||intent.text!==APPROVED_FINANCIAL_REUSE_POLICY||binding.displayText!==APPROVED_FINANCIAL_REUSE_POLICY||
    !isMetaRecipient(binding.recipient)||!config.ids.includes(intent.conversationId)||config.paused.includes(intent.conversationId)||
    config.startsAt!==current.startsAt||!current.ids.includes(intent.conversationId)||current.paused.includes(intent.conversationId)||
    (excludedOutboundId===null)!==(excludedReplyId===null))throw blocked();
  const previous=await db.$queryRawUnsafe<{replyId:string|null;messageId:string|null}[]>(`SELECT r.id AS "replyId",o.id AS "messageId"
    FROM public."CrmConversation" c
    JOIN LATERAL (SELECT i.id,i.scope,i.wamid,i."sentAt",i."createdAt",i."readSequence",i."deliveryStatus" FROM public."CrmMessage" i
      WHERE i."conversationId"=c.id AND i.direction='inbound' ORDER BY i."readSequence" DESC LIMIT 1) i ON true
    JOIN public."CrmFinancialConsentChallenge" h ON h."caseRef"=$5 AND h."consentRef"=$6 AND h."conversationId"=c.id
    JOIN public."CrmFinancialAuthorityRevision" a ON a."caseRef"=h."caseRef" AND a."conversationId"=c.id AND a.revision=1
    LEFT JOIN public."CrmReply" r ON r."conversationId"=c.id AND r."replyToWamid"=i.wamid AND r."actorKey"=$7 AND ($17::uuid IS NULL OR r.id<>$17::uuid)
    LEFT JOIN public."CrmMessage" o ON o.id=r."messageId" AND o."conversationId"=c.id AND o.direction='outbound'
    WHERE c.id=$1::uuid AND c.version=$2 AND c."contactId"=$3 AND c.scope=$8||':'||$9 AND c."wabaId"=$8 AND c."phoneNumberId"=$9
      AND c."deletedAt" IS NULL AND c."closedAt" IS NULL AND c.status<>'closed' AND i.id=$4::uuid AND i.scope=c.scope
      AND i."sentAt"=c."lastInboundAt" AND i."sentAt">=$10::timestamptz AND i."createdAt">=$10::timestamptz AND i."sentAt"<=$11::timestamptz
      AND length(i.wamid) BETWEEN 7 AND 506 AND i.wamid ~ '^wamid[.][A-Za-z0-9_+/=.-]+$' AND i."deliveryStatus" IN ('accepted','sent','delivered','read')
      AND h."sourceVersion"=$2 AND h."consentVersion"=$12 AND h.act=$13 AND h."actDigest"=$14 AND h."policyText"=$15 AND h."payloadDigest"=$16
      AND h."createdAt"<=$11::timestamptz AND h."expiresAt">$11::timestamptz
      AND a.snapshot->>'caseRef'=h."caseRef" AND a.snapshot->>'conversationId'=c.id::text AND a.snapshot->>'revision'='1'
      AND a.snapshot->>'sourceVersion'=$2::text AND a.snapshot->>'inboundId'=i.id::text AND a.snapshot->>'authorityVersion'=h."caseVersion"::text
      AND a.snapshot->>'actDigest'=$14 AND (NOT(a.snapshot?'consentVersion') OR a.snapshot->>'consentVersion'=$12) AND a.snapshot->'operation'->>'kind'='consent'
      AND (a.snapshot->>'issuedAt')::timestamptz>=i."sentAt" AND (a.snapshot->>'issuedAt')::timestamptz<=h."createdAt"
      AND NOT EXISTS(SELECT 1 FROM public."CrmFinancialAuthorityRevision" newer WHERE newer."caseRef"=a."caseRef" AND newer.revision>a.revision)
      AND NOT EXISTS(SELECT 1 FROM public."CrmFinancialConsentDecision" d WHERE d."consentRef"=h."consentRef")
      AND NOT EXISTS(SELECT 1 FROM public."CrmFinancialConsentDispatch" d WHERE d."consentRef"=h."consentRef")
      AND (r.id IS NOT NULL OR EXISTS(
        SELECT 1 FROM public."CrmReply" prior
        JOIN public."CrmMessage" po ON po.id=prior."messageId" AND po."conversationId"=c.id AND po.direction='outbound'
        JOIN public."CrmMessage" pi ON pi."conversationId"=c.id AND pi.scope=c.scope AND pi.direction='inbound' AND pi.wamid=prior."replyToWamid"
        WHERE prior."conversationId"=c.id AND prior."actorKey"=$7 AND prior.fingerprint ~ '^[a-f0-9]{64}$' AND prior."userId"=0 AND prior."profileId" IS NULL
          AND prior."conversationVersion"<$2 AND prior."contactId"=c."contactId" AND prior."phoneNumberId"=c."phoneNumberId" AND prior."wabaId"=c."wabaId"
          AND prior.attachment IS NULL AND prior.template IS NULL AND prior.status IN ('accepted','sent','delivered','read')
          AND prior."sendStartedAt" IS NOT NULL AND prior."acceptedAt" IS NOT NULL AND prior."acceptedAt">=prior."sendStartedAt" AND prior."acceptedAt"<=(a.snapshot->>'issuedAt')::timestamptz
          AND po.scope=c.scope AND po."replyToWamid"=pi.wamid AND po.wamid=prior.wamid AND length(prior.wamid) BETWEEN 7 AND 506 AND prior.wamid ~ '^wamid[.][A-Za-z0-9_+/=.-]+$'
          AND length(pi.wamid) BETWEEN 7 AND 506 AND pi.wamid ~ '^wamid[.][A-Za-z0-9_+/=.-]+$' AND pi."sentAt">=$10::timestamptz AND pi."createdAt">=$10::timestamptz
          AND pi."readSequence"<po."readSequence" AND pi."sentAt"<=po."sentAt" AND po."readSequence"<i."readSequence" AND po."sentAt"<i."sentAt" AND po."sentAt"<=(a.snapshot->>'issuedAt')::timestamptz
          AND po."deliveryStatus" IN ('accepted','sent','delivered','read')
          AND NOT EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" t WHERE t."replyId"=prior.id)
          AND NOT EXISTS(SELECT 1 FROM public."CrmReply" duplicate WHERE duplicate."conversationId"=c.id AND duplicate.id<>prior.id AND duplicate."replyToWamid"=pi.wamid)
          AND NOT EXISTS(SELECT 1 FROM public."CrmMessage" later WHERE later."conversationId"=c.id AND later.direction='outbound' AND later.id<>po.id
            AND ($18::uuid IS NULL OR later.id<>$18::uuid) AND (later."readSequence">po."readSequence" OR later."sentAt">po."sentAt"))
      ))
      AND (r.id IS NULL OR (r.fingerprint ~ '^[a-f0-9]{64}$' AND r."userId"=0 AND r."profileId" IS NULL AND r."conversationVersion"=$2
      AND r."contactId"=c."contactId" AND r."phoneNumberId"=c."phoneNumberId" AND r."wabaId"=c."wabaId" AND r.attachment IS NULL AND r.template IS NULL
      AND r.status IN ('accepted','sent','delivered','read') AND r."sendStartedAt" IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r."acceptedAt">=r."sendStartedAt" AND r."acceptedAt"<=(a.snapshot->>'issuedAt')::timestamptz
      AND o.scope=c.scope AND o."replyToWamid"=i.wamid AND o.wamid=r.wamid AND length(r.wamid) BETWEEN 7 AND 506 AND r.wamid ~ '^wamid[.][A-Za-z0-9_+/=.-]+$'
      AND o."deliveryStatus" IN ('accepted','sent','delivered','read') AND o."readSequence">i."readSequence" AND o."sentAt">=i."sentAt" AND o."sentAt"<=(a.snapshot->>'issuedAt')::timestamptz))
      AND NOT EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" t WHERE t."replyId"=r.id OR (t."caseRef"=h."caseRef" AND t.kind='financial-consent' AND ($17::uuid IS NULL OR t."replyId"<>$17::uuid)))
      AND NOT EXISTS(SELECT 1 FROM public."CrmReply" other WHERE other."conversationId"=c.id AND (r.id IS NULL OR other.id<>r.id) AND ($17::uuid IS NULL OR other.id<>$17::uuid)
        AND (other."replyToWamid"=i.wamid OR other.status IN ('queued','sending','uncertain')))
      AND NOT EXISTS(SELECT 1 FROM public."CrmMessage" later WHERE later."conversationId"=c.id AND later.direction='outbound'
        AND ($18::uuid IS NULL OR later.id<>$18::uuid)
        AND ((r.id IS NULL AND (later."readSequence">i."readSequence" OR later."sentAt">=i."sentAt"))
          OR (r.id IS NOT NULL AND later.id<>o.id AND (later."readSequence">o."readSequence" OR later."sentAt">o."sentAt"))))
      AND ($17::uuid IS NULL OR EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" own
        JOIN public."CrmReply" pending ON pending.id=own."replyId" JOIN public."CrmMessage" m ON m.id=pending."messageId"
        WHERE pending.id=$17::uuid AND m.id=$18::uuid AND pending."conversationId"=c.id AND m."conversationId"=c.id AND m.direction='outbound'
          AND pending."actorKey"=$7 AND pending."contactId"=c."contactId" AND pending."phoneNumberId"=c."phoneNumberId" AND pending."wabaId"=c."wabaId"
          AND pending."replyToWamid"=i.wamid AND pending.status='queued' AND pending."sendStartedAt" IS NULL AND pending.wamid IS NULL AND pending.fingerprint LIKE 'financial:%'
          AND pending."conversationVersion"=$2 AND pending.text=$15 AND m.scope=c.scope AND m.text=$15 AND m.wamid IS NULL AND m."replyToWamid"=i.wamid AND m."deliveryStatus"='queued'
          AND own."caseRef"=h."caseRef" AND own."consentRef"=h."consentRef" AND own.kind='financial-consent' AND own."inboundId"=i.id AND own."sourceVersion"=$2 AND own."payloadDigest"=$16 AND own."displayText"=$15))
    LIMIT 2`,intent.conversationId,intent.version,binding.recipient,intent.inboundMessageId,binding.caseRef,binding.consentRef,PILOT_ACTOR_KEY,
    scope.wabaId,scope.phoneNumberId,current.startsAt,now,FINANCIAL_REUSE_VERSION,FINANCIAL_REUSE_ACT,APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY,
    binding.payloadDigest,excludedReplyId,excludedOutboundId);
  if(previous.length!==1)throw blocked();
  if(previous[0].replyId===null&&previous[0].messageId===null){
    await assertPilotMaySend(db,current,intent,now,excludedOutboundId,excludedReplyId);
    if(await pilotQuotaRemaining(db,intent.conversationId,now,excludedReplyId,true)<3)throw blocked();
    return;
  }
  if(!previous[0].replyId||!previous[0].messageId)throw blocked();
  const slot=await readSlot(db,intent.conversationId,current,now,previous[0].messageId,excludedReplyId,true,excludedOutboundId);
  if(!slot||!slot.canReply||slot.messageId!==intent.inboundMessageId||slot.version!==intent.version||
    await pilotQuotaRemaining(db,intent.conversationId,now,excludedReplyId,true)<3)throw blocked();
}
