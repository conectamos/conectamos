import "server-only";
import {timingSafeEqual,type KeyObject} from "node:crypto";
import {PrismaClient} from "@/app/generated/prisma/client";
import {PrismaPg} from "@prisma/adapter-pg";
import {createMetaAttentionAdapter,getMetaAttentionScope,type MetaWebhookEvents} from "./crm-meta";
import {APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY,FINANCIAL_REUSE_ACT,FINANCIAL_REUSE_VERSION,createFinancialConsentGate} from "./crm-financial-consent";
import {createFinancialNativeConsentSender,type FinancialNativeConsentRuntime,type NativeConsentIssueReceipt,type NativeConsentRequest} from "./crm-financial-entrypoints";
import {createDurableNativeConsentOutbox} from "./crm-financial-outbox";
import {createFinancialAuthorityResolver,financialServiceRoleAllowed,readAuthorityPublicKey,type ResolvedFinancialAuthority} from "./crm-financial-authority";
import {createCrmStore,type CrmDatabase,type CrmDb} from "./crm-storage";
import {createFinancialIngestHook,financialButtonCandidate,type NativeReuseWebhookPartition} from "./crm-financial-webhook";
import {createFinancialDatabaseConnection} from "./crm-financial-db";
import {financialNativeReuseOnlyEnabled} from "./crm-financial-native-mode";
import {financialHolderDataLinkAttempted} from "./crm-financial-holder-data-link-mode";
import {PILOT_HOLD_PATTERN,readPilotConfig} from "./crm-pilot-auth";
import type {MfinSigningKey} from "./crm-financial-envelope";

const channels=["movil-consent-to-conectamos","conectamos-consent-issued-to-movil","movil-consent-poll-to-conectamos",
  "conectamos-consent-poll-to-movil","conectamos-consent-to-movil"] as const;
type Channel=typeof channels[number];
type Adapter=Pick<ReturnType<typeof createMetaAttentionAdapter>,"sendFinancialConsent">;
const casePattern=/^MFIN-[a-f0-9]{32}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hex=/^[a-f0-9]{64}$/;
const keyId=/^[A-Za-z0-9_-]{1,64}$/;

export type NativeReuseProvision={database:CrmDatabase;webhookDatabase:CrmDatabase;databaseRole:string;webhookRole:string;
  issuerKeyId:string;publicKey:KeyObject;referenceKey:string;recipientKey:string;keys:Readonly<Record<Channel,MfinSigningKey>>;
  env:NodeJS.ProcessEnv;adapter:Adapter;now?:()=>Date};
export type FinancialNativeReuseRuntime=FinancialNativeConsentRuntime&NativeReuseWebhookPartition&{nativeReuseOnly:true;nativeReuseCaseRef:string};

function validPins(env:NodeJS.ProcessEnv){
  return casePattern.test(env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF??"")&&uuid.test(env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID??"");
}
function separated(provision:NativeReuseProvision){
  const raw=[provision.referenceKey,provision.recipientKey];
  if(raw.some(value=>!hex.test(value))||new Set(raw).size!==raw.length)return false;
  const seen=raw.map(value=>Buffer.from(value,"hex"));
  const ordinary=[provision.env.CRM_WHATSAPP_APP_SECRET,provision.env.CRM_WHATSAPP_ACCESS_TOKEN,provision.env.MOVIL_PILOT_SERVICE_TOKEN,
    provision.env.MOVIL_MATEO_TEST_TOKEN,provision.env.MOVIL_MATEO_TEST_REFERENCE_KEY,provision.env.MOVIL_MATEO_AUTO_TOKEN,provision.env.MOVIL_MATEO_AUTO_REFERENCE_KEY];
  const matchesOrdinary=(value:Uint8Array)=>ordinary.some(secret=>!!secret&&(Buffer.from(value).toString("hex")===secret||
    Buffer.byteLength(secret,"utf8")===value.length&&timingSafeEqual(Buffer.from(secret,"utf8"),value)));
  if(seen.some(matchesOrdinary))return false;
  for(const channel of channels){
    const key=provision.keys[channel];
    if(!key||!keyId.test(key.id)||!(key.secret instanceof Uint8Array)||key.secret.length!==32||matchesOrdinary(key.secret)||seen.some(value=>timingSafeEqual(value,key.secret)))return false;
    seen.push(Buffer.from(key.secret));
  }
  return true;
}
function matchesIssue(resolved:ResolvedFinancialAuthority,request:NativeConsentRequest,now:Date){
  const s=resolved.snapshot;
  return s.operation.kind==="consent"&&request.caseRef===s.caseRef&&request.scopeRef===s.scopeRef&&request.authorityRef===s.authorityRef&&request.authorityVersion===s.authorityVersion&&
    request.actVersion===s.actVersion&&request.actorRef===s.actorRef&&request.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST&&s.actDigest===request.actDigest&&
    Date.parse(request.expiresAt)>now.getTime()&&Date.parse(request.expiresAt)<=Date.parse(s.expiresAt)&&now.getTime()-Date.parse(s.issuedAt)<=300_000&&Math.min(s.sessionRemaining,s.slotRemaining)>=3;
}

/** Independent acquisition capability. No general financial sender, downstream key or FINSER client. */
export function createFinancialNativeReuseRuntime(provision:NativeReuseProvision):FinancialNativeReuseRuntime|null{
  const {env,database:db,webhookDatabase}=provision,scope=getMetaAttentionScope(env),storeScope=getMetaAttentionScope();
  if(!financialNativeReuseOnlyEnabled(env)||!validPins(env)||!db||!webhookDatabase||!scope||!storeScope||scope.wabaId!==storeScope.wabaId||scope.phoneNumberId!==storeScope.phoneNumberId||
    !keyId.test(provision.issuerKeyId)||provision.publicKey.asymmetricKeyType!=="ed25519"||!keyId.test(provision.databaseRole)||!keyId.test(provision.webhookRole)||
    provision.databaseRole===provision.webhookRole||!separated(provision))return null;
  const caseRef=env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF!,conversationId=env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID!,scopeKey=scope.wabaId+":"+scope.phoneNumberId;
  const now=provision.now??(()=>new Date()),clock=()=>now().getTime();
  const active=()=>financialNativeReuseOnlyEnabled(env)&&env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF===caseRef&&env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID===conversationId;
  const pin={caseRef,conversationId,active};
  const resolver=createFinancialAuthorityResolver({issuerKeyId:provision.issuerKeyId,publicKey:provision.publicKey,recipientKey:Buffer.from(provision.recipientKey,"hex"),
    consentReferenceKey:Buffer.from(provision.referenceKey,"hex"),runtimeRole:provision.databaseRole,webhookRole:provision.webhookRole,now,env,
    reuseActEnabled:true,individualProofApproved:false,requireWebhookSchema:true,nativeReuseOnly:pin});
  const gate=createFinancialConsentGate({enabled:true,referenceKey:provision.referenceKey,caseRef,conversationId,policyText:APPROVED_FINANCIAL_REUSE_POLICY,
    approvedPolicyDigest:APPROVED_FINANCIAL_REUSE_DIGEST,consentVersion:FINANCIAL_REUSE_VERSION,metaEnv:env,now:clock});
  const outbox=createDurableNativeConsentOutbox(db,resolver.authorize,{...pin,active:()=>active()&&!financialHolderDataLinkAttempted(env)},now),sender=createFinancialNativeConsentSender(outbox,provision.adapter,clock);
  const store=createCrmStore(webhookDatabase,{now,scope,financialWebhookRole:provision.webhookRole});
  const key=(channel:Channel,id?:string)=>{const selected=provision.keys[channel];return active()&&(id===undefined||selected.id===id)?selected:null;};
  async function withdrawal(tx:CrmDb){
    let start:string;try{start=readPilotConfig(now(),env).startsAt;}catch{return true;}
    const [row]=await tx.$queryRawUnsafe<{blocked:boolean}[]>(`SELECT EXISTS(SELECT 1 FROM public."CrmMessage" hold WHERE hold."conversationId"=$1::uuid
      AND hold.scope=$2 AND hold.direction='inbound' AND hold."createdAt">=$3::timestamptz AND hold."sentAt">=$3::timestamptz
      AND translate(lower(hold.text),'áéíóúñü','aeiounu')~$4) AS blocked`,conversationId,scopeKey,start,PILOT_HOLD_PATTERN);
    return row?.blocked!==false;
  }
  async function correlate(events:MetaWebhookEvents,raw:Uint8Array,signature:string|null){
    const matched=new Set<string>();
    if(!active()||!events.messages.some(financialButtonCandidate))return matched;
    const verified=gate.parseWebhook(raw,signature);
    if(!verified.length||!await financialServiceRoleAllowed(db,"runtime",provision.databaseRole))return matched;
    const ids=new Set(events.messages.map(message=>message.id));
    for(const event of verified){if(active()&&ids.has(event.inboundWamid)&&await gate.matchesDispatchedButton(db,event))matched.add(event.inboundWamid);}
    return matched;
  }
  const runtime:FinancialNativeReuseRuntime={
    approvedActDigest:APPROVED_FINANCIAL_REUSE_DIGEST,reuseActEnabled:true,nativeReuseOnly:true,nativeReuseCaseRef:caseRef,
    resolveConsentIssueKey:id=>key("movil-consent-to-conectamos",id),signConsentIssueKey:()=>key("conectamos-consent-issued-to-movil"),
    issueConsent:async request=>{
      if(financialHolderDataLinkAttempted(env)||!active()||request.caseRef!==caseRef||request.actDigest!==APPROVED_FINANCIAL_REUSE_DIGEST)return null;
      const resolved=await db.$transaction(async tx=>{
        const found=await resolver.resolve(tx,{caseRef},"runtime",true);
        return found&&!await withdrawal(tx)?found:null;
      });
      if(financialHolderDataLinkAttempted(env)||!active()||!resolved||!matchesIssue(resolved,request,now()))return null;
      const [existing]=await db.$queryRawUnsafe<{consentRef:string}[]>(`SELECT c."consentRef" FROM public."CrmFinancialConsentChallenge" c
        JOIN public."CrmFinancialConsentDispatch" d ON d."consentRef"=c."consentRef"
        JOIN public."CrmFinancialConsentTransport" t ON t."consentRef"=c."consentRef" AND t.kind='financial-consent'
        JOIN public."CrmReply" r ON r.id=t."replyId" WHERE c."caseRef"=$1 AND c."conversationId"=$2::uuid AND c."actDigest"=$3 AND c."caseVersion"=$4
          AND c."consentVersion"=$5 AND c.act=$6 AND c."policyText"=$7 AND r.wamid IS NOT NULL AND r.status IN ('accepted','sent','delivered','read')`,
        caseRef,conversationId,APPROVED_FINANCIAL_REUSE_DIGEST,resolved.guard.caseVersion,FINANCIAL_REUSE_VERSION,FINANCIAL_REUSE_ACT,APPROVED_FINANCIAL_REUSE_POLICY);
      if(financialHolderDataLinkAttempted(env)||!active())return null;
      if(existing)return {caseRef,consentRef:existing.consentRef,actDigest:APPROVED_FINANCIAL_REUSE_DIGEST,status:"accepted"} satisfies NativeConsentIssueReceipt;
      if(resolved.guard.sourceVersion!==resolved.snapshot.sourceVersion||resolved.inboundId!==resolved.snapshot.inboundId)return null;
      return sender.sendConsent(db,gate,{...resolved.guard,authorizedUntil:request.expiresAt});
    },
    resolveConsentPollKey:id=>key("movil-consent-poll-to-conectamos",id),signConsentPollKey:()=>key("conectamos-consent-poll-to-movil"),signConsentReceiptKey:()=>key("conectamos-consent-to-movil"),
    pollConsent:async request=>{
      if(!active()||request.caseRef!==caseRef)return null;
      return db.$transaction(async tx=>{
        const resolved=await resolver.resolve(tx,{caseRef},"runtime",true);
        if(!resolved||resolved.snapshot.scopeRef!==request.scopeRef||!active())return null;
        const receipt=await gate.readDecision(tx);
        if(!receipt||receipt.consentRef!==request.consentRef||receipt.decision==="granted"&&await withdrawal(tx)||!active())return null;
        return receipt;
      });
    },
    webhookAuthority:async(tx,inbound)=>{
      if(!active()||inbound.conversationId!==conversationId)return null;
      const resolved=await resolver.resolve(tx,{conversationId},"webhook",true);
      if(!resolved||resolved.guard.recipient!==inbound.contactId||resolved.guard.sourceVersion!==inbound.version||resolved.inboundId!==inbound.messageId)return null;
      return {gate,guard:resolved.guard};
    },
    selectWebhookMessages:correlate,
    ingestSelectedWebhook:async(raw,signature,messageId)=>{
      if(!active())return false;
      const events=createMetaAttentionAdapter({env,now:clock}).parseWebhook(raw,signature),messages=events.messages.filter(message=>message.id===messageId);
      if(messages.length!==1||!(await correlate({...events,messages},raw,signature)).has(messageId)||!active())return false;
      const hook=createFinancialIngestHook(raw,signature,runtime.webhookAuthority,clock,async(tx,_current,event)=>
        active()&&(event.decision==="denied"||!await withdrawal(tx)));
      await store.ingest({...events,messages,statuses:[],echoes:[],ignored:0},hook);
      return true;
    },
  };
  return Object.freeze(runtime);
}

let installed:{url:string;webhookUrl:string;database:CrmDatabase;webhookDatabase:CrmDatabase}|undefined;
export function configuredFinancialNativeReuseRuntime(env=process.env):FinancialNativeReuseRuntime|null{
  if(!financialNativeReuseOnlyEnabled(env)||!validPins(env)||!env.CRM_FINANCIAL_ISSUER_KEY_ID||!env.CRM_FINANCIAL_ISSUER_PUBLIC_KEY||
    !env.CRM_FINANCIAL_DATABASE_ROLE||!env.CRM_FINANCIAL_WEBHOOK_ROLE)return null;
  const database=createFinancialDatabaseConnection(env,"runtime"),webhook=createFinancialDatabaseConnection(env,"webhook");
  if(!database||!webhook||database.databaseIdentity!==webhook.databaseIdentity)return null;
  const publicKey=readAuthorityPublicKey(env.CRM_FINANCIAL_ISSUER_PUBLIC_KEY);if(!publicKey)return null;
  const keys={} as Record<Channel,MfinSigningKey>;
  for(const channel of channels){
    const prefix="CRM_FINANCIAL_"+channel.toUpperCase().replaceAll("-","_"),id=env[prefix+"_KEY_ID"],secret=env[prefix+"_KEY_HEX"];
    if(!id||!secret||!hex.test(secret))return null;
    keys[channel]={id,secret:Buffer.from(secret,"hex")};
  }
  const meta=createMetaAttentionAdapter({env});
  const provision={databaseRole:env.CRM_FINANCIAL_DATABASE_ROLE,webhookRole:env.CRM_FINANCIAL_WEBHOOK_ROLE,issuerKeyId:env.CRM_FINANCIAL_ISSUER_KEY_ID,publicKey,
    referenceKey:env.CRM_FINANCIAL_REFERENCE_KEY??"",recipientKey:env.CRM_FINANCIAL_RECIPIENT_KEY??"",keys,env,adapter:{sendFinancialConsent:meta.sendFinancialConsent}};
  if(!separated({...provision,database:null as unknown as CrmDatabase,webhookDatabase:null as unknown as CrmDatabase}))return null;
  const {databaseIdentity:_,...dbConfig}=database,{databaseIdentity:__,...webhookConfig}=webhook,url=dbConfig.connectionString,webhookUrl=webhookConfig.connectionString;
  if(installed&&(installed.url!==url||installed.webhookUrl!==webhookUrl))return null;
  if(!installed)installed={url,webhookUrl,database:new PrismaClient({adapter:new PrismaPg(dbConfig)}),webhookDatabase:new PrismaClient({adapter:new PrismaPg(webhookConfig)})};
  return createFinancialNativeReuseRuntime({...provision,database:installed.database,webhookDatabase:installed.webhookDatabase});
}
