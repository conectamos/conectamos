import "server-only";
import {createHmac,createPublicKey,verify,type KeyObject} from "node:crypto";
import type {CrmDb} from "./crm-storage";
import {approvedFinancialAct,APPROVED_FINANCIAL_ACT_DIGEST,APPROVED_FINANCIAL_REUSE_DIGEST,FINANCIAL_REUSE_VERSION,type FinancialConsentGuard} from "./crm-financial-consent";
import type {FinancialReturnEvidence,FinancialTransportBinding} from "./crm-financial-entrypoints";
import type {FinancialContinuationPermit} from "./crm-financial-continuation";
import {readPilotConfig} from "./crm-pilot-auth";
import {getMetaAttentionScope} from "./crm-meta";

const ref=(kind:string)=>new RegExp("^MFIN-"+(kind?kind+"-":"")+"[a-f0-9]{32}$");
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(key=>Object.hasOwn(v,key));
const date=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v?Date.parse(v):NaN;
const positive=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const digest=(v:unknown)=>typeof v==="string"&&hex.test(v);
export function canonicalFinancialAuthority(v:unknown):string{
  if(Array.isArray(v))return "["+v.map(canonicalFinancialAuthority).join(",")+"]";
  if(object(v))return "{"+Object.keys(v).sort().map(key=>JSON.stringify(key)+":"+canonicalFinancialAuthority(v[key])).join(",")+"}";
  return JSON.stringify(v);
}
export const financialAuthoritySigningBytes=(snapshot:unknown)=>Buffer.from("conectamos-financial-authority-v1\n"+canonicalFinancialAuthority(snapshot),"utf8");
export const financialRecipientDigest=(key:Uint8Array,conversationId:string,waba:string,line:string,recipient:string)=>
  createHmac("sha256",key).update(JSON.stringify(["financial-recipient-binding-v1",conversationId,waba,line,recipient]),"utf8").digest("hex");

type Operation={kind:"consent"}|{kind:"capture-link";consentRef:string;formRef:string;authorizationDigest:string}|
  {kind:"continuation-link";consentRef:string;permit:FinancialContinuationPermit}|
  {kind:"return";evidence:FinancialReturnEvidence}|{kind:"revoked"};
export type FinancialAuthoritySnapshot={
  caseRef:string;revision:number;conversationId:string;scopeRef:string;recipientDigest:string;actorRef:string;authorityRef:string;authorityVersion:number;actVersion:number;
  actDigest:string;consentVersion?:typeof FINANCIAL_REUSE_VERSION;historicalRiskConsentDigest?:string;referralDigest:string;sourceVersion:number;inboundId:string;issuedAt:string;expiresAt:string;commercialConsentGranted:true;
  reviewAuthorized:true;holdActive:true;sessionRemaining:number;slotRemaining:number;operation:Operation;
};
const fields=["caseRef","revision","conversationId","scopeRef","recipientDigest","actorRef","authorityRef","authorityVersion","actVersion","actDigest",
  "referralDigest","sourceVersion","inboundId","issuedAt","expiresAt","commercialConsentGranted","reviewAuthorized","holdActive","sessionRemaining","slotRemaining","operation"];
export function parseFinancialAuthority(value:unknown):FinancialAuthoritySnapshot|null{
  if(!object(value))return null;
  const reuse=value.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST;
  const optional=reuse?["consentVersion","historicalRiskConsentDigest"].filter(key=>Object.hasOwn(value,key)):[];
  if(!exact(value,[...fields,...optional])||
    (reuse&&Object.hasOwn(value,"consentVersion")&&value.consentVersion!==FINANCIAL_REUSE_VERSION)||
    typeof value.caseRef!=="string"||!ref("").test(value.caseRef)||typeof value.conversationId!=="string"||
    !uuid.test(value.conversationId)||typeof value.inboundId!=="string"||!uuid.test(value.inboundId)||!positive(value.revision)||!positive(value.sourceVersion)||
    !positive(value.authorityVersion)||!positive(value.actVersion)||typeof value.actorRef!=="string"||!ref("O").test(value.actorRef)||
    typeof value.authorityRef!=="string"||!ref("A").test(value.authorityRef)||typeof value.scopeRef!=="string"||!ref("V").test(value.scopeRef)||
    !approvedFinancialAct(value.actDigest)||!digest(value.recipientDigest)||!digest(value.referralDigest)||
    value.commercialConsentGranted!==true||value.reviewAuthorized!==true||value.holdActive!==true||
    !Number.isSafeInteger(value.sessionRemaining)||Number(value.sessionRemaining)<0||Number(value.sessionRemaining)>50||
    !Number.isSafeInteger(value.slotRemaining)||Number(value.slotRemaining)<0||Number(value.slotRemaining)>50||
    !Number.isFinite(date(value.issuedAt))||!Number.isFinite(date(value.expiresAt))||date(value.expiresAt)<=date(value.issuedAt)||
    date(value.expiresAt)-date(value.issuedAt)>86_400_000||!object(value.operation))return null;
  const op=value.operation;
  const historical=value.historicalRiskConsentDigest;
  const historicalProof=(authorizationDigest:unknown)=>!reuse||digest(historical)&&historical!==authorizationDigest&&
    historical!==APPROVED_FINANCIAL_ACT_DIGEST&&historical!==APPROVED_FINANCIAL_REUSE_DIGEST;
  if(op.kind==="consent"||op.kind==="revoked"){if(!exact(op,["kind"])||Object.hasOwn(value,"historicalRiskConsentDigest"))return null;}
  else if(op.kind==="capture-link"){if(reuse||!exact(op,["kind","consentRef","formRef","authorizationDigest"])||typeof op.consentRef!=="string"||!ref("C").test(op.consentRef)||
    typeof op.formRef!=="string"||!ref("F").test(op.formRef)||!digest(op.authorizationDigest))return null;}
  else if(op.kind==="continuation-link"){
    if(!exact(op,["kind","consentRef","permit"])||typeof op.consentRef!=="string"||!ref("C").test(op.consentRef)||!object(op.permit))return null;
    const p=op.permit;
    if(!exact(p,["operation","continuationRef","draftRef","actDigest","authorizationDigest","source","draftBindingDigest","holderBindingDigest","assessmentBindingDigest"])||
      p.operation!=="financial-continuation-link"||typeof p.continuationRef!=="string"||!ref("N").test(p.continuationRef)||typeof p.draftRef!=="string"||!ref("B").test(p.draftRef)||
      p.actDigest!==value.actDigest||!digest(p.authorizationDigest)||!["capture-flow","institutional-existing"].includes(String(p.source))||reuse&&p.source!=="institutional-existing"||!historicalProof(p.authorizationDigest)||
      ![p.draftBindingDigest,p.holderBindingDigest,p.assessmentBindingDigest].every(digest))return null;
  }else if(op.kind==="return"){
    if(!exact(op,["kind","evidence"])||!object(op.evidence))return null;
    const e=op.evidence;
    if(!exact(e,["caseRef","scopeRef","consentRef","resultRef","resumeRef","authorityRef","authorityVersion","actVersion","actorRef","actDigest","authorizationDigest","bodyDigest","expiresAt"])||
      e.caseRef!==value.caseRef||e.scopeRef!==value.scopeRef||e.authorityRef!==value.authorityRef||e.authorityVersion!==value.authorityVersion||
      e.actVersion!==value.actVersion||e.actorRef!==value.actorRef||e.actDigest!==value.actDigest||!digest(e.authorizationDigest)||!digest(e.bodyDigest)||!historicalProof(e.authorizationDigest)||
      typeof e.consentRef!=="string"||!ref("C").test(e.consentRef)||typeof e.resultRef!=="string"||!ref("R").test(e.resultRef)||typeof e.resumeRef!=="string"||!ref("U").test(e.resumeRef)||
      !Number.isFinite(date(e.expiresAt))||date(e.expiresAt)>date(value.expiresAt))return null;
  }else return null;
  return value as unknown as FinancialAuthoritySnapshot;
}

type SnapshotRow={snapshot:unknown;signature:string;issuerKeyId:string;caseRef:string;conversationId:string;revision:number};
type CurrentRow={id:string;version:number;contactId:string;wabaId:string;phoneNumberId:string;lastInboundAt:Date|string;inboundId:string};
export type ResolvedFinancialAuthority={snapshot:FinancialAuthoritySnapshot;guard:FinancialConsentGuard;inboundId:string};
export type AuthorityOptions={issuerKeyId:string;publicKey:KeyObject;recipientKey:Uint8Array;consentReferenceKey:Uint8Array;runtimeRole:string;webhookRole:string;now:()=>Date;env:NodeJS.ProcessEnv;
  reuseActEnabled?:boolean;individualProofApproved?:boolean;requireWebhookSchema?:boolean;nativeReuseOnly?:Readonly<{caseRef:string;conversationId:string;active:()=>boolean}>};
function authoritySignature(snapshot:FinancialAuthoritySnapshot,signature:string):Buffer|null{
  if(snapshot.actDigest!==APPROVED_FINANCIAL_REUSE_DIGEST)return /^[a-f0-9]{128}$/.test(signature)?Buffer.from(signature,"hex"):null;
  if(!/^[A-Za-z0-9_-]{86}$/.test(signature))return null;
  const raw=Buffer.from(signature,"base64url");
  return raw.length===64&&raw.toString("base64url")===signature?raw:null;
}
export async function financialReuseSchemaReady(tx:CrmDb):Promise<boolean>{
  const [present]=await tx.$queryRawUnsafe<{ready:boolean}[]>(`SELECT to_regprocedure('public.crm_financial_reuse_ready()') IS NOT NULL AS ready`);
  if(present?.ready!==true)return false;
  const [status]=await tx.$queryRawUnsafe<{ready:boolean}[]>(`SELECT public.crm_financial_reuse_ready() AS ready`);
  return status?.ready===true;
}
export function readAuthorityPublicKey(base64:string):KeyObject|null{
  try{const bytes=Buffer.from(base64,"base64");if(bytes.toString("base64")!==base64)return null;
    const key=createPublicKey({key:bytes,format:"der",type:"spki"});return key.asymmetricKeyType==="ed25519"?key:null;
  }catch{return null;}
}

export async function financialServiceRoleAllowed(tx:CrmDb,kind:"runtime"|"webhook",expectedLogin:string){
    const group=kind==="runtime"?"crm_financial_runtime":"crm_financial_webhook",other=kind==="runtime"?"crm_financial_webhook":"crm_financial_runtime";
    const [role]=await tx.$queryRawUnsafe<{role:string;login:string;safe:boolean;member:boolean;otherMember:boolean;canRead:boolean;canWrite:boolean;writerMember:boolean}[]>(`SELECT current_user::text role,session_user::text login,
      (p.rolcanlogin AND NOT(p.rolinherit OR p.rolsuper OR p.rolcreaterole OR p.rolcreatedb OR p.rolreplication OR p.rolbypassrls)) AS safe,
      pg_has_role(session_user,$1,'MEMBER') AS member,pg_has_role(session_user,$2,'MEMBER') AS "otherMember",
      has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','SELECT') AS "canRead",
      (has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','INSERT') OR has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','UPDATE')
      OR has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','DELETE') OR has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','TRUNCATE')
      OR has_any_column_privilege(current_user,'public."CrmFinancialAuthorityRevision"','INSERT,UPDATE')) AS "canWrite",
      (pg_has_role(session_user,'crm_financial_authority_writer','MEMBER') OR pg_has_role(current_user,'crm_financial_authority_writer','MEMBER')) AS "writerMember"
      FROM pg_roles p WHERE p.rolname=session_user`,group,other);
    return role?.role===group&&role.login===expectedLogin&&role.safe===true&&role.member===true&&role.otherMember===false&&role.canRead===true&&role.canWrite===false&&role.writerMember===false;
}

export function createFinancialAuthorityResolver(options:AuthorityOptions){
  async function resolve(tx:CrmDb,selector:{caseRef:string}|{conversationId:string},kind:"runtime"|"webhook",allowNewInbound=false):Promise<ResolvedFinancialAuthority|null>{
    const narrow=options.nativeReuseOnly;
    if(narrow&&(!narrow.active()||("caseRef" in selector?selector.caseRef!==narrow.caseRef:selector.conversationId!==narrow.conversationId)))return null;
    if(!await financialServiceRoleAllowed(tx,kind,kind==="runtime"?options.runtimeRole:options.webhookRole))return null;
    const now=options.now(),scope=getMetaAttentionScope(options.env);let config;
    try{config=readPilotConfig(now,options.env);}catch{return null;}
    if(!scope)return null;
    let conversationId="conversationId" in selector?selector.conversationId:null;
    if(!conversationId&&"caseRef" in selector){const [row]=await tx.$queryRawUnsafe<{conversationId:string}[]>(`SELECT "conversationId" FROM public."CrmFinancialAuthorityRevision" WHERE "caseRef"=$1 ORDER BY revision DESC LIMIT 1`,selector.caseRef);conversationId=row?.conversationId??null;}
    if(!conversationId||narrow&&conversationId!==narrow.conversationId||!config.ids.includes(conversationId)||config.paused.includes(conversationId))return null;
    // Lock authority revision insertion and current CRM source in the same transaction.
    const [locked]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM public."CrmConversation" WHERE id=$1::uuid AND "deletedAt" IS NULL FOR UPDATE`,conversationId);
    if(!locked)return null;
    await tx.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,"crm-financial-authority:"+conversationId);
    const rows=await tx.$queryRawUnsafe<SnapshotRow[]>(`SELECT DISTINCT ON ("caseRef") "caseRef","conversationId",revision,"issuerKeyId",snapshot,signature
      FROM public."CrmFinancialAuthorityRevision" WHERE "conversationId"=$1::uuid ORDER BY "caseRef",revision DESC`,conversationId);
    // A conversation cannot have two live grants. A revoked/stale record never authorizes a different case.
    const valid=rows.flatMap(row=>{
      const snapshot=parseFinancialAuthority(row.snapshot);
      const signature=snapshot?authoritySignature(snapshot,row.signature):null;
      if(!snapshot||snapshot.caseRef!==row.caseRef||snapshot.conversationId!==row.conversationId||snapshot.revision!==row.revision||row.issuerKeyId!==options.issuerKeyId||
        !signature||!verify(null,financialAuthoritySigningBytes(snapshot),options.publicKey,signature)||
        snapshot.operation.kind==="revoked"||date(snapshot.issuedAt)>now.getTime()||date(snapshot.expiresAt)<=now.getTime())return [];
      return [snapshot];
    });
    if(valid.length!==1)return null;
    const snapshot=valid[0];
    if("caseRef" in selector&&selector.caseRef!==snapshot.caseRef)return null;
    const reuse=snapshot.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST;
    if(narrow&&(!narrow.active()||!reuse||snapshot.operation.kind!=="consent"||snapshot.revision!==1||snapshot.caseRef!==narrow.caseRef||snapshot.conversationId!==narrow.conversationId))return null;
    if(reuse&&options.reuseActEnabled!==true||(reuse||options.requireWebhookSchema)&&!await financialReuseSchemaReady(tx)||
      options.individualProofApproved===false&&(!reuse||snapshot.operation.kind!=="consent"||
        snapshot.caseRef!==options.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF||snapshot.conversationId!==options.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID))return null;
    const [current]=await tx.$queryRawUnsafe<CurrentRow[]>(`SELECT c.id,c.version,c."contactId",c."wabaId",c."phoneNumberId",c."lastInboundAt",latest.id AS "inboundId"
      FROM public."CrmConversation" c JOIN LATERAL(SELECT m.id FROM public."CrmMessage" m WHERE m."conversationId"=c.id AND m.direction='inbound'
        ORDER BY m."readSequence" DESC LIMIT 1) latest ON true
      WHERE c.id=$1::uuid AND c."deletedAt" IS NULL AND c.status<>'closed' AND c."wabaId"=$2 AND c."phoneNumberId"=$3 FOR UPDATE OF c`,conversationId,scope.wabaId,scope.phoneNumberId);
    if(!current||financialRecipientDigest(options.recipientKey,conversationId,scope.wabaId,scope.phoneNumberId,current.contactId)!==snapshot.recipientDigest)return null;
    const op=snapshot.operation;
    if(op.kind==="capture-link"||op.kind==="continuation-link"||op.kind==="return"){
      const consentRef=op.kind==="return"?op.evidence.consentRef:op.consentRef;
      const authorizationDigest=op.kind==="return"?op.evidence.authorizationDigest:op.kind==="continuation-link"?op.permit.authorizationDigest:op.authorizationDigest;
      const keyed=(domain:string,...parts:string[])=>createHmac("sha256",options.consentReferenceKey).update(JSON.stringify([domain,...parts]),"utf8").digest("hex");
      const [consent]=await tx.$queryRawUnsafe<{valid:boolean}[]>(`SELECT true AS valid FROM public."CrmFinancialConsentChallenge" c
        JOIN public."CrmFinancialConsentDecision" d ON d."consentRef"=c."consentRef"
        WHERE c."caseRef"=$1 AND c."conversationId"=$2::uuid AND c."consentRef"=$3 AND c."caseVersion"=$4 AND c."actDigest"=$5
        AND c."actorDigest"=$6 AND c."scopeDigest"=$7 AND c."recipientDigest"=$8 AND d.decision='granted' AND d."authorizationDigest"=$9 AND c."expiresAt">$10::timestamptz`,
        snapshot.caseRef,conversationId,consentRef,snapshot.authorityVersion,snapshot.actDigest,keyed("actor",snapshot.actorRef),keyed("scope",scope.wabaId,scope.phoneNumberId),
        keyed("recipient",scope.wabaId,scope.phoneNumberId,current.contactId),authorizationDigest,now);
      if(!consent)return null;
    }
    const expiry=new Date(new Date(current.lastInboundAt).getTime()+86_400_000).getTime();
    if(!Number.isFinite(expiry)||expiry<=now.getTime()||(!allowNewInbound&&(current.version!==snapshot.sourceVersion||current.inboundId!==snapshot.inboundId))||
      (allowNewInbound&&current.version<snapshot.sourceVersion))return null;
    return {snapshot,inboundId:current.inboundId,guard:{caseRef:snapshot.caseRef,conversationId,recipient:current.contactId,scope,authorizedBy:snapshot.actorRef,
      caseVersion:snapshot.authorityVersion,sourceVersion:current.version,commercialConsentGranted:true,reviewAuthorized:true,canReply:true,
      authorizedUntil:snapshot.expiresAt,windowExpiresAt:new Date(expiry).toISOString()}};
  }
  async function authorize(tx:CrmDb,binding:Readonly<FinancialTransportBinding>,phase:"reserve"|"posting"|"reconcile"){
    const narrow=options.nativeReuseOnly;
    if(narrow&&(!narrow.active()||binding.kind!=="financial-consent"||binding.caseRef!==narrow.caseRef||binding.conversationId!==narrow.conversationId||phase==="reconcile"))return null;
    const resolved=await resolve(tx,{caseRef:binding.caseRef},"runtime",phase==="reconcile");
    if(!resolved||resolved.guard.conversationId!==binding.conversationId||resolved.guard.recipient!==binding.recipient||
      (phase!=="reconcile"&&resolved.guard.sourceVersion!==binding.sourceVersion))return null;
    const {snapshot,inboundId}=resolved,op=snapshot.operation;
    if(phase!=="reconcile"&&options.now().getTime()-date(snapshot.issuedAt)>300_000)return null;
    if(phase!=="reconcile"&&Math.min(snapshot.sessionRemaining,snapshot.slotRemaining)<(binding.kind==="financial-consent"?3:1))return null;
    if(binding.kind==="financial-consent"&&op.kind==="consent"){
      const configured=approvedFinancialAct(snapshot.actDigest);
      if(!configured)return null;
      const [proof]=await tx.$queryRawUnsafe<{valid:boolean}[]>(`SELECT true AS valid FROM public."CrmFinancialConsentChallenge" WHERE "caseRef"=$1 AND "consentRef"=$2
        AND "conversationId"=$3::uuid AND "caseVersion"=$4 AND "sourceVersion"=$5 AND "consentVersion"=$6 AND act=$7 AND "actDigest"=$8
        AND "policyText"=$9 AND "payloadDigest"=$10`,binding.caseRef,binding.consentRef,binding.conversationId,snapshot.authorityVersion,binding.sourceVersion,
        configured.version,configured.purpose,snapshot.actDigest,configured.text,binding.payloadDigest);
      return proof?.valid===true?{inboundId}:null;
    }
    if(binding.kind==="financial-capture-link"&&op.kind==="capture-link"&&binding.consentRef===op.consentRef){
      const [row]=await tx.$queryRawUnsafe<{formRef:string;authorizationDigest:string}[]>(`SELECT "formRef","authorizationDigest" FROM public."CrmFinancialConsentLinkDelivery" WHERE "caseRef"=$1 AND "consentRef"=$2 AND "deliveryRef"=$3`,binding.caseRef,binding.consentRef,binding.linkDeliveryRef);
      return row?.formRef===op.formRef&&row.authorizationDigest===op.authorizationDigest?{inboundId}:null;
    }
    if(binding.kind==="financial-continuation-link"&&op.kind==="continuation-link"&&binding.consentRef===op.consentRef&&binding.continuationEvidence){
      const {deliveryRef:_,expiresAt:__,...permit}=binding.continuationEvidence;
      return canonicalFinancialAuthority(permit)===canonicalFinancialAuthority(op.permit)?{inboundId,continuationPermit:op.permit}:null;
    }
    if(binding.kind==="financial-return"&&op.kind==="return"&&canonicalFinancialAuthority(binding.returnEvidence)===canonicalFinancialAuthority(op.evidence))return {inboundId:phase==="reconcile"?snapshot.inboundId:inboundId};
    return null;
  }
  return {resolve,authorize};
}
