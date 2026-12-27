import "server-only";
import {timingSafeEqual} from "node:crypto";
import {PrismaClient} from "@/app/generated/prisma/client";
import {PrismaPg} from "@prisma/adapter-pg";
import {createMetaAttentionAdapter,getMetaAttentionScope} from "./crm-meta";
import {createFinancialAuthorityResolver,readAuthorityPublicKey} from "./crm-financial-authority";
import {createFinancialDatabaseConnection} from "./crm-financial-db";
import {createCrmStore,type CrmDatabase} from "./crm-storage";
import {financialHolderDataLinkEnabled} from "./crm-financial-holder-data-link-mode";
import {verifyPersistedHolderDataLinkConsent} from "./crm-financial-holder-data-link-guard";
import {HOLDER_DATA_LINK_MARKER,holderDataLinkBinding,holderDataLinkReceiptRef,type HolderDataLinkAuthorize} from "./crm-financial-holder-data-link-binding";
import {verifyHolderDataLinkAuthority,validateHolderDataLinkUrl,type FinancialHolderDataLinkService,type FinancialHolderDataLinkAuthorityConfig} from "./crm-financial-holder-data-link-http";
import {PILOT_HOLD_PATTERN,readPilotConfig} from "./crm-pilot-auth";
import type {MfinSigningKey} from "./crm-financial-envelope";

const casePattern=/^MFIN-[a-f0-9]{32}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const keyId=/^[A-Za-z0-9_-]{1,64}$/;
const hex=/^[a-f0-9]{64}$/;
const wamid=/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;
const prefix="CRM_FINANCIAL_HOLDER_DATA_LINK_";
type Adapter=Pick<ReturnType<typeof createMetaAttentionAdapter>,"sendText">;
export type HolderDataLinkProvision={database:CrmDatabase;databaseRole:string;nativeIssuerKeyId:string;nativeIssuerPublicKey:NonNullable<ReturnType<typeof readAuthorityPublicKey>>;
  nativeReferenceKey:string;recipientKey:string;referenceKey:string;requestKey:MfinSigningKey;receiptKey:MfinSigningKey;
  authority:FinancialHolderDataLinkAuthorityConfig;env:NodeJS.ProcessEnv;adapter:Adapter;now?:()=>Date};

function separated(p:HolderDataLinkProvision){
  const values=[p.referenceKey,p.nativeReferenceKey,p.recipientKey];
  if(values.some(value=>!hex.test(value)||/^0+$/.test(value))||new Set(values).size!==3)return false;
  const all=values.map(value=>Buffer.from(value,"hex"));
  const existing=Object.entries(p.env).filter(([name,value])=>value&&!name.startsWith(prefix)&&
    (name.startsWith("CRM_FINANCIAL_")&&name.endsWith("_KEY_HEX")||["CRM_WHATSAPP_APP_SECRET","CRM_WHATSAPP_ACCESS_TOKEN","MOVIL_PILOT_SERVICE_TOKEN",
      "MOVIL_MATEO_TEST_TOKEN","MOVIL_MATEO_TEST_REFERENCE_KEY","MOVIL_MATEO_AUTO_TOKEN","MOVIL_MATEO_AUTO_REFERENCE_KEY"].includes(name))).map(([,value])=>value!);
  const sameExisting=(value:Uint8Array)=>existing.some(secret=>Buffer.from(value).toString("hex")===secret||
    Buffer.byteLength(secret,"utf8")===value.length&&timingSafeEqual(Buffer.from(secret,"utf8"),value));
  if(sameExisting(all[0]))return false;
  if(!keyId.test(p.authority.keyId)||!keyId.test(p.nativeIssuerKeyId)||p.authority.keyId===p.nativeIssuerKeyId||
    p.nativeIssuerPublicKey.asymmetricKeyType!=="ed25519"||p.authority.publicKey.asymmetricKeyType!=="ed25519"||
    p.authority.publicKey.equals(p.nativeIssuerPublicKey)||!hex.test(p.authority.ownerApprovalDigest))return false;
  const ids=[p.authority.keyId,p.nativeIssuerKeyId];
  for(const key of [p.requestKey,p.receiptKey]){
    if(!key||!keyId.test(key.id)||ids.includes(key.id)||!(key.secret instanceof Uint8Array)||key.secret.length!==32||
      key.secret.every(byte=>byte===0)||sameExisting(key.secret)||all.some(value=>timingSafeEqual(value,key.secret)))return false;
    all.push(Buffer.from(key.secret));ids.push(key.id);
  }
  return true;
}

/** Independent one-shot record-only link. Never composes the generic financial sender. */
export function createFinancialHolderDataLinkRuntime(p:HolderDataLinkProvision):FinancialHolderDataLinkService|null{
  const {env,database,authority}=p,caseRef=env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF??"",conversationId=env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID??"";
  const scope=getMetaAttentionScope(env),storeScope=getMetaAttentionScope();
  if(!financialHolderDataLinkEnabled(env)||!casePattern.test(caseRef)||!uuid.test(conversationId)||!database||!scope||!storeScope||
    storeScope.wabaId!==scope.wabaId||storeScope.phoneNumberId!==scope.phoneNumberId||!keyId.test(p.databaseRole)||!separated(p))return null;
  const now=p.now??(()=>new Date()),active=()=>financialHolderDataLinkEnabled(env)&&caseRef===env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF&&
    conversationId===env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID;
  const resolver=createFinancialAuthorityResolver({issuerKeyId:p.nativeIssuerKeyId,publicKey:p.nativeIssuerPublicKey,recipientKey:Buffer.from(p.recipientKey,"hex"),
    consentReferenceKey:Buffer.from(p.nativeReferenceKey,"hex"),runtimeRole:p.databaseRole,webhookRole:"",now,env,
    reuseActEnabled:true,individualProofApproved:false,requireWebhookSchema:true,nativeReuseOnly:{caseRef,conversationId,active}});
  const store=createCrmStore(database,{now,scope,pilotOnly:true,holderDataLinkOnly:true});
  const unavailable=()=>new Error("No hay confirmación para la entrega protegida.");
  return Object.freeze({
    authority,
    resolveRequestKey:(id:string)=>active()&&id===p.requestKey.id?p.requestKey:null,
    signReceiptKey:()=>active()?p.receiptKey:null,
    async receiveHolderDataLink(request){
      if(!active()||request.body.caseRef!==caseRef||request.body.conversationId!==conversationId)return null;
      const body=structuredClone(request.body),proof=verifyHolderDataLinkAuthority(body,authority,now());
      if(!proof||proof.requestDigest!==request.requestDigest)return null;
      const binding=holderDataLinkBinding(proof,p.referenceKey);
      const authorize:HolderDataLinkAuthorize=async(tx,expected)=>{
        if(!active()||expected!==binding)return null;
        const checked=verifyHolderDataLinkAuthority(body,authority,now());
        if(!checked||checked.requestDigest!==proof.requestDigest)return null;
        const resolved=await resolver.resolve(tx,{caseRef},"runtime",true);
        if(!resolved)return null;
        // This is a fresh, separately signed operator permit. Local withdrawal and the
        // actual native decision remain mandatory even for an exact receipt replay.
        let start:string;try{start=readPilotConfig(now(),env).startsAt;}catch{return null;}
        const [hold]=await tx.$queryRawUnsafe<{blocked:boolean}[]>(`SELECT EXISTS(SELECT 1 FROM public."CrmMessage" hold WHERE hold."conversationId"=$1::uuid AND hold.scope=$2
          AND hold.direction='inbound' AND hold."createdAt">=$3::timestamptz AND hold."sentAt">=$3::timestamptz
          AND translate(lower(hold.text),'áéíóúñü','aeiounu')~$4) AS blocked`,conversationId,scope.wabaId+":"+scope.phoneNumberId,start,PILOT_HOLD_PATTERN);
        if(hold?.blocked!==false)return null;
        return verifyPersistedHolderDataLinkConsent(tx,checked,resolved,p.recipientKey,p.nativeReferenceKey,now());
      };
      const result=await store.reserveHolderDataLink(binding,authorize);
      if(!result)return null;
      if("receipt" in result)return result.receipt;
      const reservation=result.reservation,attempt=Object.freeze({...reservation.attempt});
      let posting=false;
      try{
        if(!validateHolderDataLinkUrl(body.link))throw unavailable();
        const receipt=await p.adapter.sendText({...attempt,text:HOLDER_DATA_LINK_MARKER+"\n"+body.link},async()=>{
          if(posting||!active()||!verifyHolderDataLinkAuthority(body,authority,now())||
            !validateHolderDataLinkUrl(body.link))throw unavailable();
          await store.markHolderDataLinkPosting(reservation,authorize);
          posting=true;
        });
        if(!posting||receipt.recipient!==attempt.recipient||!wamid.test(receipt.providerMessageId))throw unavailable();
        const row=await store.acceptReply(attempt.attemptId,reservation.leaseToken,receipt.providerMessageId);
        if(row.id!==attempt.attemptId||row.wamid!==receipt.providerMessageId||row.contactId!==attempt.recipient||
          row.fingerprint!==binding.fingerprint||!row.acceptedAt||!["accepted","sent","delivered","read"].includes(row.status))throw unavailable();
        const occurrence=row.status==="accepted"?row.acceptedAt:(row as typeof row&{deliveryAt?:Date|string}).deliveryAt;
        if(!occurrence)throw unavailable();
        return {receiptRef:holderDataLinkReceiptRef(row.id),status:row.status as "accepted"|"sent"|"delivered"|"read",
          occurredAt:new Date(occurrence).toISOString()};
      }catch{
        await store.failReply(attempt.attemptId,reservation.leaseToken,{code:posting?"HOLDER_DATA_LINK_ACK_PENDING":"HOLDER_DATA_LINK_BLOCKED",uncertain:posting});
        throw unavailable();
      }
    },
  } satisfies FinancialHolderDataLinkService);
}

let installed:{url:string;database:CrmDatabase}|undefined;
export function configuredFinancialHolderDataLinkRuntime(env=process.env):FinancialHolderDataLinkService|null{
  if(!financialHolderDataLinkEnabled(env))return null;
  const connection=createFinancialDatabaseConnection(env,"runtime"),nativeKey=readAuthorityPublicKey(env.CRM_FINANCIAL_ISSUER_PUBLIC_KEY??""),
    holderKey=readAuthorityPublicKey(env[prefix+"ISSUER_PUBLIC_KEY"]??"");
  if(!connection||!nativeKey||!holderKey||!env.CRM_FINANCIAL_DATABASE_ROLE)return null;
  const key=(name:string):MfinSigningKey|null=>{
    const id=env[prefix+name+"_KEY_ID"],value=env[prefix+name+"_KEY_HEX"];
    return id&&value&&hex.test(value)?{id,secret:Buffer.from(value,"hex")}:null;
  };
  const requestKey=key("REQUEST"),receiptKey=key("RECEIPT");
  if(!requestKey||!receiptKey)return null;
  const {databaseIdentity:_,...dbConfig}=connection,url=dbConfig.connectionString;
  const provision={env,databaseRole:env.CRM_FINANCIAL_DATABASE_ROLE,nativeIssuerKeyId:env.CRM_FINANCIAL_ISSUER_KEY_ID??"",nativeIssuerPublicKey:nativeKey,
    nativeReferenceKey:env.CRM_FINANCIAL_REFERENCE_KEY??"",recipientKey:env.CRM_FINANCIAL_RECIPIENT_KEY??"",referenceKey:env[prefix+"REFERENCE_KEY"]??"",
    requestKey,receiptKey,authority:{keyId:env[prefix+"ISSUER_KEY_ID"]??"",publicKey:holderKey,ownerApprovalDigest:env[prefix+"OWNER_APPROVAL_DIGEST"]??""}};
  if(installed&&installed.url!==url)return null;
  if(!installed)installed={url,database:new PrismaClient({adapter:new PrismaPg(dbConfig)})};
  const meta=createMetaAttentionAdapter({env});
  return createFinancialHolderDataLinkRuntime({...provision,database:installed.database,adapter:{sendText:meta.sendText}});
}
