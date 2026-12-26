import "server-only";
import {timingSafeEqual,type KeyObject} from "node:crypto";
import {PrismaClient} from "@/app/generated/prisma/client";
import {PrismaPg} from "@prisma/adapter-pg";
import {createMetaAttentionAdapter,getMetaAttentionScope} from "./crm-meta";
import {approvedFinancialAct,APPROVED_FINANCIAL_ACT_DIGEST,APPROVED_FINANCIAL_REUSE_DIGEST,createFinancialConsentGate} from "./crm-financial-consent";
import {createFinancialConsentLinkGuard} from "./crm-financial-consent-link";
import {createFinancialContinuationGuard} from "./crm-financial-continuation";
import {createFinancialLinkDigestResolver,createFinancialContinuationDigestResolver} from "./crm-financial-link-redaction";
import {createDurableFinancialOutbox} from "./crm-financial-outbox";
import {createFinancialSender,type FinancialRuntime,type NativeConsentRequest,type NativeConsentIssueReceipt,type FinancialReturnEvidence} from "./crm-financial-entrypoints";
import {canonicalFinancialAuthority,createFinancialAuthorityResolver,readAuthorityPublicKey,type ResolvedFinancialAuthority} from "./crm-financial-authority";
import {createCrmStore,type CrmDatabase} from "./crm-storage";
import {createFinancialIngestHook,financialWebhookBatch} from "./crm-financial-webhook";
import {createFinancialDatabaseConnection} from "./crm-financial-db";
import type {MfinSigningKey} from "./crm-financial-envelope";

const channels=["movil-consent-to-conectamos","conectamos-consent-issued-to-movil","movil-consent-poll-to-conectamos",
  "conectamos-consent-poll-to-movil","conectamos-consent-to-movil","finser-link-to-conectamos","finser-continuation-to-conectamos",
  "movil-return-to-conectamos","conectamos-return-receipt-to-movil"] as const;
type Channel=typeof channels[number];
type Adapter=Pick<ReturnType<typeof createMetaAttentionAdapter>,"sendFinancialConsent"|"sendText">;
export type FinancialServerProvision={enabled:boolean;mode:"institutional"|"fixture";origin:string;database:CrmDatabase;databaseRole:string;webhookDatabase?:CrmDatabase;webhookRole:string;
  issuerKeyId:string;publicKey:KeyObject;referenceKey:string;recipientKey:string;linkKey:string;continuationKey:string;keys:Readonly<Record<Channel,MfinSigningKey>>;
  approvals:{institutional:boolean;privacy:boolean;dispatch:boolean;individualProof:boolean};env:NodeJS.ProcessEnv;adapter:Adapter;now?:()=>Date};
const hex=/^[a-f0-9]{64}$/;
const keyId=/^[A-Za-z0-9_-]{1,64}$/;
function separated(provision:FinancialServerProvision){
  const raw=[provision.referenceKey,provision.recipientKey,provision.linkKey,provision.continuationKey];
  if(raw.some(key=>!hex.test(key)))return false;
  const seen=raw.map(value=>Buffer.from(value,"hex"));
  if(new Set(raw).size!==raw.length)return false;
  const excluded=[provision.env.CRM_WHATSAPP_APP_SECRET,provision.env.CRM_WHATSAPP_ACCESS_TOKEN,provision.env.MOVIL_PILOT_SERVICE_TOKEN,
    provision.env.MOVIL_MATEO_TEST_TOKEN,provision.env.MOVIL_MATEO_TEST_REFERENCE_KEY,provision.env.MOVIL_MATEO_AUTO_TOKEN,provision.env.MOVIL_MATEO_AUTO_REFERENCE_KEY];
  const matchesOrdinary=(value:Uint8Array)=>excluded.some(secret=>!!secret&&(Buffer.from(value).toString("hex")===secret||
    Buffer.byteLength(secret,"utf8")===value.length&&timingSafeEqual(Buffer.from(secret,"utf8"),value)));
  if(seen.some(matchesOrdinary))return false;
  for(const channel of channels){
    const key=provision.keys[channel];
    if(!key||!keyId.test(key.id)||!(key.secret instanceof Uint8Array)||key.secret.length!==32||
      matchesOrdinary(key.secret)||seen.some(value=>timingSafeEqual(value,key.secret)))return false;
    seen.push(Buffer.from(key.secret));
  }
  return true;
}
function originAllowed(provision:FinancialServerProvision){
  try{const url=new URL(provision.origin);return url.origin===provision.origin&&url.protocol==="https:"&&
    (provision.mode==="institutional"?url.origin==="https://finserpay.com":url.hostname.endsWith(".invalid"));}
  catch{return false;}
}
function matchesIssue(resolved:ResolvedFinancialAuthority,request:NativeConsentRequest,now:Date){
  const s=resolved.snapshot;
  return s.operation.kind==="consent"&&request.caseRef===s.caseRef&&request.scopeRef===s.scopeRef&&request.authorityRef===s.authorityRef&&request.authorityVersion===s.authorityVersion&&
    request.actVersion===s.actVersion&&request.actorRef===s.actorRef&&request.actDigest===s.actDigest&&
    Date.parse(request.expiresAt)>now.getTime()&&Date.parse(request.expiresAt)<=Date.parse(s.expiresAt)&&now.getTime()-Date.parse(s.issuedAt)<=300_000&&
    Math.min(s.sessionRemaining,s.slotRemaining)>=3;
}

/** Server composition; no remote call or database operation happens at construction. */
export function createFinancialServerRuntime(provision:FinancialServerProvision):FinancialRuntime|null{
  const configuredScope=getMetaAttentionScope(provision.env),storeScope=getMetaAttentionScope();
  const reuseActEnabled=provision.env.CRM_FINANCIAL_REUSE_ACT_ENABLED==="true";
  const consentOnlyScope=/^MFIN-[a-f0-9]{32}$/.test(provision.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF??"")&&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(provision.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID??"");
  if(provision.enabled!==true||provision.approvals?.institutional!==true||provision.approvals.privacy!==true||provision.approvals.dispatch!==true||
    (provision.approvals.individualProof!==true&&(!reuseActEnabled||!consentOnlyScope))||!originAllowed(provision)||!separated(provision)||!configuredScope||!storeScope||
    configuredScope.wabaId!==storeScope.wabaId||configuredScope.phoneNumberId!==storeScope.phoneNumberId||
    provision.publicKey.asymmetricKeyType!=="ed25519"||!keyId.test(provision.issuerKeyId)||!keyId.test(provision.databaseRole)||!keyId.test(provision.webhookRole)||
    provision.databaseRole===provision.webhookRole||provision.mode==="institutional"&&!provision.webhookDatabase)return null;
  const now=provision.now??(()=>new Date()),clock=()=>now().getTime(),db=provision.database;
  const resolver=createFinancialAuthorityResolver({issuerKeyId:provision.issuerKeyId,publicKey:provision.publicKey,recipientKey:Buffer.from(provision.recipientKey,"hex"),consentReferenceKey:Buffer.from(provision.referenceKey,"hex"),
    runtimeRole:provision.databaseRole,webhookRole:provision.webhookRole,now,env:provision.env,reuseActEnabled,individualProofApproved:provision.approvals.individualProof===true,
    requireWebhookSchema:provision.mode==="institutional"});
  const sender=createFinancialSender(createDurableFinancialOutbox(db,resolver.authorize,now),provision.adapter,clock);
  const key=(channel:Channel,id?:string)=>{const selected=provision.keys[channel];return id===undefined||selected.id===id?selected:null;};
  const gateFor=(resolved:ResolvedFinancialAuthority)=>{
    const act=approvedFinancialAct(resolved.snapshot.actDigest);
    if(!act)throw Error("Acto financiero no autorizado.");
    return createFinancialConsentGate({enabled:true,referenceKey:provision.referenceKey,caseRef:resolved.guard.caseRef,
      conversationId:resolved.guard.conversationId,policyText:act.text,approvedPolicyDigest:act.digest,consentVersion:act.version,metaEnv:provision.env,now:clock});
  };
  const resolve=(caseRef:string,allowNew=false)=>db.$transaction(tx=>resolver.resolve(tx,{caseRef},"runtime",allowNew));
  const sameCurrent=(a:ResolvedFinancialAuthority,b:ResolvedFinancialAuthority|null)=>!!b&&a.snapshot.revision===b.snapshot.revision&&
    canonicalFinancialAuthority(a.snapshot)===canonicalFinancialAuthority(b.snapshot)&&a.guard.sourceVersion===b.guard.sourceVersion&&a.inboundId===b.inboundId;
  const receiptFor=(resolved:ResolvedFinancialAuthority)=>db.$transaction(tx=>gateFor(resolved).readDecision(tx));
  const webhookStore=provision.webhookDatabase?createCrmStore(provision.webhookDatabase,{scope:configuredScope,now,financialWebhookRole:provision.webhookRole}):null;
  const runtime:FinancialRuntime={
    approvedActDigest:APPROVED_FINANCIAL_ACT_DIGEST,reuseActEnabled,
    ingestWebhook:webhookStore?async(raw,signature)=>{
      const events=createMetaAttentionAdapter({env:provision.env,now:clock}).parseWebhook(raw,signature);
      if(!financialWebhookBatch(events,raw))throw Error("Lote financiero no autorizado.");
      await webhookStore.ingest(events,createFinancialIngestHook(raw,signature,runtime.webhookAuthority,clock),runtime.linkEchoDigest,runtime.continuationEchoDigest);
    }:undefined,
    webhookAuthority:async(tx,inbound)=>{
      const resolved=await resolver.resolve(tx,{conversationId:inbound.conversationId},"webhook",true);
      if(!resolved||resolved.snapshot.operation.kind!=="consent"||resolved.guard.recipient!==inbound.contactId||resolved.guard.sourceVersion!==inbound.version||resolved.inboundId!==inbound.messageId)return null;
      return {gate:gateFor(resolved),guard:resolved.guard};
    },
    resolveConsentIssueKey:id=>key("movil-consent-to-conectamos",id),
    signConsentIssueKey:()=>key("conectamos-consent-issued-to-movil"),
    issueConsent:async request=>{
      const resolved=await resolve(request.caseRef,true);
      if(!resolved||!matchesIssue(resolved,request,now()))return null;
      const act=approvedFinancialAct(request.actDigest);
      if(!act)return null;
      // An already confirmed challenge has a stable reference; do not send it again.
      const [existing]=await db.$queryRawUnsafe<{consentRef:string}[]>(`SELECT c."consentRef" FROM public."CrmFinancialConsentChallenge" c
        JOIN public."CrmFinancialConsentDispatch" d ON d."consentRef"=c."consentRef"
        JOIN public."CrmFinancialConsentTransport" t ON t."consentRef"=c."consentRef" AND t.kind='financial-consent'
        JOIN public."CrmReply" r ON r.id=t."replyId" WHERE c."caseRef"=$1 AND c."conversationId"=$2::uuid AND c."actDigest"=$3 AND c."caseVersion"=$4
          AND c."consentVersion"=$5 AND c.act=$6 AND c."policyText"=$7
          AND r.wamid IS NOT NULL AND r.status IN ('accepted','sent','delivered','read')`,request.caseRef,resolved.guard.conversationId,request.actDigest,resolved.guard.caseVersion,act.version,act.purpose,act.text);
      if(existing)return {caseRef:request.caseRef,consentRef:existing.consentRef,actDigest:request.actDigest,status:"accepted"} satisfies NativeConsentIssueReceipt;
      if(resolved.guard.sourceVersion!==resolved.snapshot.sourceVersion||resolved.inboundId!==resolved.snapshot.inboundId)return null;
      return sender.sendConsent(db,gateFor(resolved),{...resolved.guard,authorizedUntil:request.expiresAt});
    },
    resolveConsentPollKey:id=>key("movil-consent-poll-to-conectamos",id),
    signConsentPollKey:()=>key("conectamos-consent-poll-to-movil"),
    signConsentReceiptKey:()=>key("conectamos-consent-to-movil"),
    pollConsent:async request=>db.$transaction(async tx=>{
      const resolved=await resolver.resolve(tx,{caseRef:request.caseRef},"runtime",true);
      if(!resolved||resolved.snapshot.scopeRef!==request.scopeRef)return null;
      const receipt=await gateFor(resolved).readDecision(tx);
      return receipt?.consentRef===request.consentRef?receipt:null;
    }),
    resolveLinkKey:id=>key("finser-link-to-conectamos",id),
    linkEchoDigest:createFinancialLinkDigestResolver(provision.origin,provision.linkKey),
    receiveLink:async message=>{
      const resolved=await resolve(message.caseRef);
      if(!resolved||resolved.snapshot.operation.kind!=="capture-link"||resolved.snapshot.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST)return null;
      const op=resolved.snapshot.operation,receipt=await receiptFor(resolved);
      if(!receipt||receipt.decision!=="granted"||receipt.consentRef!==message.consentRef||op.consentRef!==message.consentRef||op.formRef!==message.formRef||
        op.authorizationDigest!==receipt.authorizationDigest||Date.parse(message.expiresAt)>Date.parse(resolved.snapshot.expiresAt))return null;
      const gate=createFinancialConsentLinkGuard({enabled:true,origin:provision.origin,referenceKey:provision.linkKey,caseRef:message.caseRef,consentRef:message.consentRef,
        formRef:message.formRef,actDigest:receipt.actDigest,authorizationDigest:receipt.authorizationDigest,authorize:async()=>sameCurrent(resolved,await resolve(message.caseRef)),now:clock});
      return sender.sendLink(db,gate,resolved.guard,provision.origin,provision.linkKey,message);
    },
    resolveContinuationKey:id=>key("finser-continuation-to-conectamos",id),
    continuationEchoDigest:createFinancialContinuationDigestResolver(provision.origin,provision.continuationKey),
    receiveContinuation:async message=>{
      const resolved=await resolve(message.caseRef);
      if(!resolved||resolved.snapshot.operation.kind!=="continuation-link")return null;
      const op=resolved.snapshot.operation,permit=op.permit,receipt=await receiptFor(resolved);
      if(!receipt||receipt.decision!=="granted"||receipt.consentRef!==message.consentRef||op.consentRef!==message.consentRef||permit.continuationRef!==message.continuationRef||
        permit.draftRef!==message.draftRef||permit.authorizationDigest!==receipt.authorizationDigest||Date.parse(message.expiresAt)>Date.parse(resolved.snapshot.expiresAt))return null;
      const gate=createFinancialContinuationGuard({enabled:true,origin:provision.origin,referenceKey:provision.continuationKey,caseRef:message.caseRef,consentRef:message.consentRef,
        ...permit,authorize:async()=>sameCurrent(resolved,await resolve(message.caseRef))?permit:null,now:clock});
      return sender.sendContinuation(db,gate,resolved.guard,provision.origin,provision.continuationKey,message);
    },
    resolveReturnKey:id=>key("movil-return-to-conectamos",id),
    signReturnKey:()=>key("conectamos-return-receipt-to-movil"),
    receiveReturn:async request=>{
      const resolved=await resolve(request.caseRef,true);
      if(!resolved||resolved.snapshot.operation.kind!=="return")return null;
      const {body:_,...evidence}=request,expected:FinancialReturnEvidence=resolved.snapshot.operation.evidence;
      if(canonicalFinancialAuthority(evidence)!==canonicalFinancialAuthority(expected))return null;
      return sender.sendReturn(resolved.guard,request);
    },
  };
  return Object.freeze(runtime);
}

let installed:{url:string;webhookUrl:string;database:CrmDatabase;webhookDatabase:CrmDatabase}|undefined;
/** Production entrypoint. Missing explicit private configuration leaves all financial routes off. */
export function configuredFinancialRuntime(env=process.env):FinancialRuntime|null{
  if(env.CRM_FINANCIAL_CAPTURE_ENABLED!=="true"||env.CRM_FINANCIAL_INSTALLATION_APPROVED!=="true")return null;
  const dbConnection=createFinancialDatabaseConnection(env,"runtime"),webhookConnection=createFinancialDatabaseConnection(env,"webhook");
  if(!dbConnection||!webhookConnection||dbConnection.databaseIdentity!==webhookConnection.databaseIdentity||
    !env.CRM_FINANCIAL_DATABASE_ROLE||!env.CRM_FINANCIAL_WEBHOOK_ROLE||!env.CRM_FINANCIAL_ISSUER_KEY_ID||!env.CRM_FINANCIAL_ISSUER_PUBLIC_KEY)return null;
  const publicKey=readAuthorityPublicKey(env.CRM_FINANCIAL_ISSUER_PUBLIC_KEY);if(!publicKey)return null;
  const keys={} as Record<Channel,MfinSigningKey>;
  for(const channel of channels){
    const prefix="CRM_FINANCIAL_"+channel.toUpperCase().replaceAll("-","_"),id=env[prefix+"_KEY_ID"],secret=env[prefix+"_KEY_HEX"];
    if(!id||!secret||!hex.test(secret))return null;
    keys[channel]={id,secret:Buffer.from(secret,"hex")};
  }
  const provision={enabled:true,mode:"institutional" as const,origin:env.CRM_FINANCIAL_FINSER_ORIGIN??"",databaseRole:env.CRM_FINANCIAL_DATABASE_ROLE,
    webhookRole:env.CRM_FINANCIAL_WEBHOOK_ROLE,issuerKeyId:env.CRM_FINANCIAL_ISSUER_KEY_ID,publicKey,referenceKey:env.CRM_FINANCIAL_REFERENCE_KEY??"",
    recipientKey:env.CRM_FINANCIAL_RECIPIENT_KEY??"",linkKey:env.CRM_FINANCIAL_LINK_DIGEST_KEY??"",continuationKey:env.CRM_FINANCIAL_CONTINUATION_DIGEST_KEY??"",
    keys,approvals:{institutional:env.CRM_FINANCIAL_INSTITUTIONAL_APPROVED==="true",privacy:env.CRM_FINANCIAL_PRIVACY_APPROVED==="true",
      dispatch:env.CRM_FINANCIAL_DISPATCH_APPROVED==="true",individualProof:env.CRM_FINANCIAL_SOURCE_PROOF_APPROVED==="true"},env,adapter:createMetaAttentionAdapter({env})};
  if(!provision.approvals.institutional||!provision.approvals.privacy||!provision.approvals.dispatch||
    (!provision.approvals.individualProof&&env.CRM_FINANCIAL_REUSE_ACT_ENABLED!=="true")||!originAllowed({...provision,database:null as unknown as CrmDatabase})||!separated({...provision,database:null as unknown as CrmDatabase}))return null;
  const {databaseIdentity:_,...databaseConfig}=dbConnection,{databaseIdentity:__,...webhookConfig}=webhookConnection;
  const url=databaseConfig.connectionString,webhookUrl=webhookConfig.connectionString;
  if(installed&&(installed.url!==url||installed.webhookUrl!==webhookUrl))return null; // rotation requires a controlled process restart
  if(!installed)installed={url,webhookUrl,database:new PrismaClient({adapter:new PrismaPg(databaseConfig)}),webhookDatabase:new PrismaClient({adapter:new PrismaPg(webhookConfig)})};
  return createFinancialServerRuntime({...provision,database:installed.database,webhookDatabase:installed.webhookDatabase});
}
