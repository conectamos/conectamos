import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createMetaAttentionAdapter, getMetaAttentionScope, type MetaScope } from "./crm-meta";
import { isMetaRecipient } from "./crm-meta-identity";

export const FINANCIAL_CONSENT_VERSION = "risk-finser-v1" as const;
export const FINANCIAL_CONSENT_ACT = "evaluate-financial-risk" as const;
export const FINANCIAL_REUSE_VERSION = "reuse-finser-v1" as const;
export const FINANCIAL_REUSE_ACT = "continue-existing-financing" as const;
export const APPROVED_FINANCIAL_POLICY="¿Autorizas a FINSER PAY S.A.S. a consultar tu información crediticia y financiera en DataCrédito Experian para evaluar la financiación de tu celular? Tu decisión es voluntaria.";
export const APPROVED_FINANCIAL_ACT_DIGEST="f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7";
export const APPROVED_FINANCIAL_REUSE_POLICY="¿Autorizas a FINSER PAY S.A.S. a utilizar tu evaluación de financiación vigente y los datos que nos suministres para completar tu solicitud de compra de celular? Tu decisión es voluntaria. Esta etapa no implica una nueva consulta a DataCrédito Experian";
export const APPROVED_FINANCIAL_REUSE_DIGEST="e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128";
export type FinancialConsentVersion=typeof FINANCIAL_CONSENT_VERSION|typeof FINANCIAL_REUSE_VERSION;
const YES_TITLE = "SÍ AUTORIZO";
const NO_TITLE = "NO AUTORIZO";
const DAY = 86_400_000;
const WINDOW_MARGIN = 120_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const CASE = /^MFIN-[a-f0-9]{32}$/;
const CONSENT = /^MFIN-C-[a-f0-9]{32}$/;
const HEX = /^[a-f0-9]{64}$/;
const WAMID = /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;
const BUTTON = /^fin-auth-(yes|no):[a-f0-9]{32}$/;
type Env = Record<string,string|undefined>;
type Dict = Record<string,unknown>;
type Sql = { $queryRawUnsafe<T = unknown>(sql:string,...params:unknown[]):Promise<T> };

export type FinancialConsentGuard = {
  caseRef:string; conversationId:string; recipient:string; scope:MetaScope; authorizedBy:string;
  caseVersion:number; sourceVersion:number; commercialConsentGranted:boolean; reviewAuthorized:boolean;
  canReply:boolean; authorizedUntil:string; windowExpiresAt:string;
};

export type FinancialConsentReceipt = {
  eventRef:string; caseRef:string; consentRef:string; consentVersion:FinancialConsentVersion;
  decision:"granted"|"denied"; occurredAt:string; actDigest:string; authorizationDigest:string;
};

type GateOptions = {
  enabled:boolean; referenceKey:string; caseRef:string; conversationId:string;
  policyText:string; approvedPolicyDigest:string; consentVersion?:FinancialConsentVersion; metaEnv?:Env; now?:()=>number;
};
type Interactive = { type:"button"; body:{text:string}; action:{buttons:[
  {type:"reply";reply:{id:string;title:string}}, {type:"reply";reply:{id:string;title:string}}
]}};
type Challenge = {
  caseRef:string; consentRef:string; conversationId:string; caseVersion:number; sourceVersion:number;
  scopeDigest:string; recipientDigest:string; actorDigest:string; consentVersion:string; act:string; policyText:string;
  actDigest:string; payloadDigest:string; yesButtonDigest:string; noButtonDigest:string;
  createdAt:Date|string; expiresAt:Date|string;
};
type Dispatch = { originalWamidDigest:string; acceptedAt:Date|string };
/** Internal only; do not log, serialize to a consumer, or accept from HTTP input. */
export type VerifiedFinancialButton = Readonly<{
  scope:Readonly<MetaScope>; recipient:string; buttonId:string; contextWamid:string; inboundWamid:string;
  decision:"granted"|"denied"; occurredAt:string;
}>;

const invalid=()=>new Error("La evidencia del carril financiero no está autorizada o es inválida.");
const sha=(value:unknown)=>createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
const opaque=()=>randomBytes(16).toString("hex");
const dict=(value:unknown):Dict=>value&&typeof value==="object"&&!Array.isArray(value)?value as Dict:{};
const list=(value:unknown):unknown[]=>Array.isArray(value)?value:[];
const maskEqual=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function timestamp(value:unknown):number {
  if(typeof value!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))throw invalid();
  const n=Date.parse(value);if(!Number.isFinite(n)||new Date(n).toISOString()!==value)throw invalid();return n;
}
function dateMs(value:Date|string):number { const n=new Date(value).getTime();if(!Number.isFinite(n))throw invalid();return n; }
function validVersion(value:unknown):value is number {return typeof value==="number"&&Number.isSafeInteger(value)&&value>0&&value<=2147483647;}
function policyText(text:unknown):string {
  if(typeof text!=="string"||!text.length||text.length>1024||text!==text.trim()||text!==text.normalize("NFC")||/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text))throw invalid();
  return text;
}

/** Pre-authorized policy fingerprint, different from the post-click authorization receipt. */
export function financialConsentPolicyDigest(text:string,version:FinancialConsentVersion=FINANCIAL_CONSENT_VERSION):string {
  if(version!==FINANCIAL_CONSENT_VERSION&&version!==FINANCIAL_REUSE_VERSION)throw invalid();
  const purpose=version===FINANCIAL_REUSE_VERSION?FINANCIAL_REUSE_ACT:FINANCIAL_CONSENT_ACT;
  return sha([purpose,version,policyText(text),YES_TITLE,NO_TITLE]);
}
export function approvedFinancialAct(digest:unknown){
  if(digest===APPROVED_FINANCIAL_ACT_DIGEST&&financialConsentPolicyDigest(APPROVED_FINANCIAL_POLICY)===digest)
    return {version:FINANCIAL_CONSENT_VERSION,purpose:FINANCIAL_CONSENT_ACT,text:APPROVED_FINANCIAL_POLICY,digest} as const;
  if(digest===APPROVED_FINANCIAL_REUSE_DIGEST&&financialConsentPolicyDigest(APPROVED_FINANCIAL_REUSE_POLICY,FINANCIAL_REUSE_VERSION)===digest)
    return {version:FINANCIAL_REUSE_VERSION,purpose:FINANCIAL_REUSE_ACT,text:APPROVED_FINANCIAL_REUSE_POLICY,digest} as const;
  return null;
}

/** Creates a scoped service object, not an HTTP endpoint. The service supplies an independently approved digest. */
export function createFinancialConsentGate(options:GateOptions) {
  const metaEnv={...(options.metaEnv??process.env)};
  const clock=options.now??Date.now;
  const version=options.consentVersion??FINANCIAL_CONSENT_VERSION,purpose=version===FINANCIAL_REUSE_VERSION?FINANCIAL_REUSE_ACT:FINANCIAL_CONSENT_ACT;
  if(!HEX.test(options.referenceKey)||!CASE.test(options.caseRef)||!UUID.test(options.conversationId)||
    !HEX.test(options.approvedPolicyDigest)||!maskEqual(financialConsentPolicyDigest(options.policyText,version),options.approvedPolicyDigest)||
    (version===FINANCIAL_REUSE_VERSION&&(options.policyText!==APPROVED_FINANCIAL_REUSE_POLICY||options.approvedPolicyDigest!==APPROVED_FINANCIAL_REUSE_DIGEST))||
    [metaEnv.CRM_WHATSAPP_APP_SECRET,metaEnv.MOVIL_PILOT_SERVICE_TOKEN,metaEnv.MOVIL_MATEO_TEST_TOKEN,metaEnv.MOVIL_MATEO_TEST_REFERENCE_KEY,
      metaEnv.MOVIL_MATEO_AUTO_TOKEN,metaEnv.MOVIL_MATEO_AUTO_REFERENCE_KEY].includes(options.referenceKey))throw invalid();
  const key=Buffer.from(options.referenceKey,"hex"), caseRef=options.caseRef, conversationId=options.conversationId;
  const text=options.policyText, actDigest=options.approvedPolicyDigest, enabled=options.enabled===true;
  const selected=getMetaAttentionScope(metaEnv);
  const verifiedEvents=new WeakSet<object>();
  const keyed=(domain:string,...parts:unknown[])=>createHmac("sha256",key).update(JSON.stringify([domain,...parts]),"utf8").digest("hex");
  const scopeDigest=(scope:MetaScope)=>keyed("scope",scope.wabaId,scope.phoneNumberId);
  const recipientDigest=(scope:MetaScope,recipient:string)=>keyed("recipient",scope.wabaId,scope.phoneNumberId,recipient);
  const wamidDigest=(scope:MetaScope,id:string)=>keyed("wamid",scope.wabaId,scope.phoneNumberId,id);
  const buttonDigest=(id:string)=>keyed("button",id);
  const actorDigest=(actor:string)=>keyed("actor",actor);
  function guard(authorized:FinancialConsentGuard,now:number,margin=WINDOW_MARGIN){
    if(!enabled||!selected||!authorized||!Number.isFinite(now)||authorized.caseRef!==caseRef||authorized.conversationId!==conversationId||
      authorized.scope?.wabaId!==selected.wabaId||authorized.scope?.phoneNumberId!==selected.phoneNumberId||!isMetaRecipient(authorized.recipient)||
      typeof authorized.authorizedBy!=="string"||!authorized.authorizedBy.trim()||authorized.authorizedBy.length>200||/[\u0000-\u001f\u007f]/.test(authorized.authorizedBy)||
      !validVersion(authorized.caseVersion)||!validVersion(authorized.sourceVersion)||authorized.commercialConsentGranted!==true||
      authorized.reviewAuthorized!==true||authorized.canReply!==true)throw invalid();
    const expiry=Math.min(timestamp(authorized.authorizedUntil),timestamp(authorized.windowExpiresAt));
    if(expiry<=now+margin)throw invalid();
    return {expires:Math.min(expiry,now+DAY),scopeDigest:scopeDigest(authorized.scope),recipientDigest:recipientDigest(authorized.scope,authorized.recipient),actorDigest:actorDigest(authorized.authorizedBy)};
  }
  function matchesChallenge(row:Challenge,authorized:FinancialConsentGuard,now:number,requireExactSourceVersion:boolean){
    const binding=guard(authorized,now,requireExactSourceVersion?WINDOW_MARGIN:0);
    return row.caseRef===caseRef&&row.conversationId===conversationId&&row.caseVersion===authorized.caseVersion&&
      (requireExactSourceVersion?row.sourceVersion===authorized.sourceVersion:row.sourceVersion<=authorized.sourceVersion)&&
      row.scopeDigest===binding.scopeDigest&&row.recipientDigest===binding.recipientDigest&&row.actorDigest===binding.actorDigest&&
      row.consentVersion===version&&row.act===purpose&&row.policyText===text&&row.actDigest===actDigest&&dateMs(row.expiresAt)>now;
  }
  async function lookup(db:Sql):Promise<Challenge|undefined>{
    const [row]=await db.$queryRawUnsafe<Challenge[]>(`SELECT * FROM public."CrmFinancialConsentChallenge" WHERE "caseRef"=$1 AND "conversationId"=$2::uuid`,caseRef,conversationId);
    return row;
  }
  async function prepare(db:Sql,authorized:FinancialConsentGuard){
    const now=clock(),binding=guard(authorized,now),consentRef="MFIN-C-"+opaque();
    const yesId="fin-auth-yes:"+opaque(),noId="fin-auth-no:"+opaque();
    const interactive:Interactive={type:"button",body:{text},action:{buttons:[
      {type:"reply",reply:{id:yesId,title:YES_TITLE}}, {type:"reply",reply:{id:noId,title:NO_TITLE}}
    ]}};
    const payloadDigest=sha(interactive);
    const rows=await db.$queryRawUnsafe<{consentRef:string}[]>(`INSERT INTO public."CrmFinancialConsentChallenge"
      ("caseRef","consentRef","conversationId","caseVersion","sourceVersion","scopeDigest","recipientDigest","actorDigest","consentVersion",act,"policyText","actDigest","payloadDigest","yesButtonDigest","noButtonDigest","createdAt","expiresAt")
      VALUES($1,$2,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::timestamptz,$17::timestamptz) ON CONFLICT DO NOTHING RETURNING "consentRef"`,
      caseRef,consentRef,conversationId,authorized.caseVersion,authorized.sourceVersion,binding.scopeDigest,binding.recipientDigest,binding.actorDigest,
      version,purpose,text,actDigest,payloadDigest,buttonDigest(yesId),buttonDigest(noId),new Date(now).toISOString(),new Date(binding.expires).toISOString());
    // A prepared or uncertain challenge is never automatically reissued.
    if(rows.length!==1||rows[0].consentRef!==consentRef)throw invalid();
    return {caseRef,consentRef,consentVersion:version,actDigest,interactive,payloadDigest};
  }
  /** Only a verified dedicated sender may call this with the original Meta acceptance receipt. */
  async function bindDispatch(db:Sql,authorized:FinancialConsentGuard,receipt:{consentRef:string;payloadDigest:string;originalWamid:string;recipient:string;acceptedAt:string}):Promise<boolean>{
    const now=clock();guard(authorized,now);
    if(!CONSENT.test(receipt.consentRef)||!HEX.test(receipt.payloadDigest)||!WAMID.test(receipt.originalWamid)||receipt.recipient!==authorized.recipient)throw invalid();
    const row=await lookup(db),accepted=timestamp(receipt.acceptedAt);
    if(!row||row.consentRef!==receipt.consentRef||row.payloadDigest!==receipt.payloadDigest||!matchesChallenge(row,authorized,now,true)||accepted<dateMs(row.createdAt)||accepted>now||accepted>=dateMs(row.expiresAt))throw invalid();
    const original=wamidDigest(authorized.scope,receipt.originalWamid);
    const result=await db.$queryRawUnsafe<{consentRef:string}[]>(`INSERT INTO public."CrmFinancialConsentDispatch" ("consentRef","originalWamidDigest","acceptedAt") VALUES($1,$2,$3::timestamptz) ON CONFLICT DO NOTHING RETURNING "consentRef"`,row.consentRef,original,receipt.acceptedAt);
    if(result.length===1)return true;
    const [prior]=await db.$queryRawUnsafe<Dispatch[]>(`SELECT "originalWamidDigest","acceptedAt" FROM public."CrmFinancialConsentDispatch" WHERE "consentRef"=$1`,row.consentRef);
    return !!prior&&prior.originalWamidDigest===original&&dateMs(prior.acceptedAt)===accepted;
  }
  /** Reuses the normal CRM Meta HMAC/identity verifier, preserving only the raw interactive discriminator. */
  function parseWebhook(raw:Uint8Array,signature:string|null):VerifiedFinancialButton[]{
    if(!enabled)return [];
    // Existing verified scope and sender matching: no request can supply a loose candidate directly.
    const verified=createMetaAttentionAdapter({env:metaEnv,now:clock}).parseWebhook(raw,signature);
    const parsed=dict(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)));
    const events:VerifiedFinancialButton[]=[];
    const verifiedById=new Map<string,{count:number;message:typeof verified.messages[number]}>();
    for(const message of verified.messages){
      const prior=verifiedById.get(message.id);
      verifiedById.set(message.id,{count:(prior?.count??0)+1,message});
    }
    if(parsed.object!=="whatsapp_business_account")return events;
    for(const entryValue of list(parsed.entry)){
      const entry=dict(entryValue);if(entry.id!==verified.scope.wabaId)continue;
      for(const changeValue of list(entry.changes)){
        const change=dict(changeValue),value=dict(change.value);
        if(change.field!=="messages"||value.messaging_product!=="whatsapp"||dict(value.metadata).phone_number_id!==verified.scope.phoneNumberId)continue;
        for(const rawMessage of list(value.messages)){
          const message=dict(rawMessage),interactive=dict(message.interactive),reply=dict(interactive.button_reply),context=dict(message.context);
          const id=reply.id,title=reply.title,sourceId=message.id,contextId=context.id;
          if(message.type!=="interactive"||interactive.type!=="button_reply"||message.text!==undefined||message.button!==undefined||interactive.list_reply!==undefined||
            typeof id!=="string"||!BUTTON.test(id)||typeof sourceId!=="string"||!WAMID.test(sourceId)||typeof contextId!=="string"||!WAMID.test(contextId)||sourceId===contextId)continue;
          const decision=id.startsWith("fin-auth-yes:")?"granted":"denied";
          if(title!==(decision==="granted"?YES_TITLE:NO_TITLE))continue;
          const parsedMessage=verifiedById.get(sourceId);
          const match=parsedMessage?.message;
          if(parsedMessage?.count!==1||!match||match.type!=="text"||match.text!==title||match.replyToId!==contextId)continue;
          const event=Object.freeze({scope:Object.freeze({...verified.scope}),recipient:match.from,buttonId:id,contextWamid:contextId,inboundWamid:sourceId,decision,occurredAt:match.timestamp});
          verifiedEvents.add(event);events.push(event);
        }
      }
    }
    return events;
  }
  /** Read-only routing correlation. Only a verified raw callback and the exact persisted
   * challenge/dispatch can select a segregated webhook transaction; this grants no consent. */
  async function matchesDispatchedButton(db:Sql,event:VerifiedFinancialButton):Promise<boolean>{
    if(!enabled||!selected||!verifiedEvents.has(event)||event.scope.wabaId!==selected.wabaId||event.scope.phoneNumberId!==selected.phoneNumberId)return false;
    let occurred:number;try{occurred=timestamp(event.occurredAt);}catch{return false;}
    const now=clock(),row=await lookup(db);
    if(!row||row.caseRef!==caseRef||row.conversationId!==conversationId||row.consentVersion!==version||row.act!==purpose||
      row.policyText!==text||row.actDigest!==actDigest||row.scopeDigest!==scopeDigest(event.scope)||row.recipientDigest!==recipientDigest(event.scope,event.recipient)||
      occurred>now||occurred>=dateMs(row.expiresAt)||now>=dateMs(row.expiresAt))return false;
    const clicked=buttonDigest(event.buttonId),expected=event.decision==="granted"?row.yesButtonDigest:row.noButtonDigest;
    if(!maskEqual(clicked,expected))return false;
    const [dispatch]=await db.$queryRawUnsafe<Dispatch[]>(`SELECT "originalWamidDigest","acceptedAt" FROM public."CrmFinancialConsentDispatch" WHERE "consentRef"=$1`,row.consentRef);
    return !!dispatch&&dispatch.originalWamidDigest===wamidDigest(event.scope,event.contextWamid)&&
      dispatch.originalWamidDigest!==wamidDigest(event.scope,event.inboundWamid)&&Math.floor(occurred/1000)>=Math.floor(dateMs(dispatch.acceptedAt)/1000);
  }
  /** Atomic append-only consume: the unique consent and inbound WAMID keys prevent concurrent double grants or a reversed decision. */
  async function recordDecision(db:Sql,authorized:FinancialConsentGuard,event:VerifiedFinancialButton):Promise<FinancialConsentReceipt|null>{
    if(!enabled||!verifiedEvents.has(event))return null;
    const now=clock();
    let occurred:number;try {guard(authorized,now,0);occurred=timestamp(event.occurredAt);}catch{return null;}
    if(event.scope.wabaId!==authorized.scope.wabaId||event.scope.phoneNumberId!==authorized.scope.phoneNumberId||event.recipient!==authorized.recipient||occurred>now)return null;
    const row=await lookup(db);
    if(!row||!matchesChallenge(row,authorized,now,false)||occurred>=dateMs(row.expiresAt))return null;
    const clicked=buttonDigest(event.buttonId),expected=event.decision==="granted"?row.yesButtonDigest:row.noButtonDigest;
    if(!maskEqual(clicked,expected))return null;
    const [dispatch]=await db.$queryRawUnsafe<Dispatch[]>(`SELECT "originalWamidDigest","acceptedAt" FROM public."CrmFinancialConsentDispatch" WHERE "consentRef"=$1`,row.consentRef);
    const original=wamidDigest(event.scope,event.contextWamid),inbound=wamidDigest(event.scope,event.inboundWamid);
    if(!dispatch||dispatch.originalWamidDigest!==original||original===inbound||Math.floor(occurred/1000)<Math.floor(dateMs(dispatch.acceptedAt)/1000))return null;
    const eventRef="MFIN-E-"+opaque();
    const authorizationDigest=sha(["financial-consent-decision-v1",eventRef,row.caseRef,row.consentRef,row.consentVersion,row.act,row.actDigest,row.payloadDigest,
      row.conversationId,row.caseVersion,row.sourceVersion,row.scopeDigest,row.recipientDigest,row.actorDigest,clicked,original,inbound,event.decision,event.occurredAt]);
    const result=await db.$queryRawUnsafe<{eventRef:string}[]>(`INSERT INTO public."CrmFinancialConsentDecision"
      ("consentRef","eventRef",decision,"buttonDigest","contextWamidDigest","inboundWamidDigest","occurredAt","recordedAt","authorizationDigest")
      VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,$9) ON CONFLICT DO NOTHING RETURNING "eventRef"`,
      row.consentRef,eventRef,event.decision,clicked,original,inbound,event.occurredAt,new Date(now).toISOString(),authorizationDigest);
    if(result.length!==1)return null;
    return {eventRef,caseRef:row.caseRef,consentRef:row.consentRef,consentVersion:version,decision:event.decision,occurredAt:event.occurredAt,actDigest:row.actDigest,authorizationDigest};
  }
  /** The caller must authenticate the consuming service. No listing or provider identifiers are returned. */
  async function readDecision(db:Sql):Promise<FinancialConsentReceipt|null>{
    if(!enabled)return null;
    const [row]=await db.$queryRawUnsafe<(Omit<FinancialConsentReceipt,"occurredAt">&{occurredAt:Date|string})[]>(`SELECT d."eventRef",c."caseRef",c."consentRef",c."consentVersion",d.decision,d."occurredAt",c."actDigest",d."authorizationDigest"
      FROM public."CrmFinancialConsentDecision" d JOIN public."CrmFinancialConsentChallenge" c ON c."consentRef"=d."consentRef" WHERE c."caseRef"=$1 AND c."conversationId"=$2::uuid
      AND c."consentVersion"=$3 AND c.act=$4 AND c."policyText"=$5 AND c."actDigest"=$6`,caseRef,conversationId,version,purpose,text,actDigest);
    return row?{eventRef:row.eventRef,caseRef:row.caseRef,consentRef:row.consentRef,consentVersion:row.consentVersion,decision:row.decision,occurredAt:new Date(dateMs(row.occurredAt)).toISOString(),actDigest:row.actDigest,authorizationDigest:row.authorizationDigest}:null;
  }
  return Object.freeze({actDigest,consentVersion:version,prepare,bindDispatch,parseWebhook,matchesDispatchedButton,recordDecision,readDecision});
}
