import "server-only";
import { createHash, timingSafeEqual, verify, type KeyObject } from "node:crypto";
import { readCrmBody } from "./crm-http";
import { signMfinDelivery, verifyMfinDelivery, type MfinSigningKey } from "./crm-financial-envelope";

export const HOLDER_DATA_LINK_ENDPOINT={channel:"movil-holder-data-link-to-conectamos",path:"/api/mfin/holder-data-link"} as const;
export const HOLDER_DATA_LINK_RECEIPT_ENDPOINT={channel:"conectamos-holder-data-link-receipt-to-movil",path:HOLDER_DATA_LINK_ENDPOINT.path} as const;
const authorityDomain="conectamos-holder-data-link-authority-v1\n";
const authorityPurpose="holder-data-link-record-only" as const;
const maxAuthorityAge=120_000;
const maxLinkLifetime=20*60_000;
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const keyId=/^[A-Za-z0-9_-]{1,64}$/;
const ref=(kind:string)=>new RegExp("^MFIN-"+(kind?kind+"-":"")+"[a-f0-9]{32}$");
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value)&&
  [Object.prototype,null].includes(Object.getPrototypeOf(value));
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>plain(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const timestamp=(value:unknown):value is string=>typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const digest=(value:unknown):value is string=>typeof value==="string"&&hex.test(value);
const positive=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
const allowance=(value:unknown):value is number=>positive(value)&&value<=50;
const isUuid=(value:unknown):value is string=>typeof value==="string"&&uuid.test(value);
const isRef=(kind:string,value:unknown):value is string=>typeof value==="string"&&ref(kind).test(value);

export type FinancialHolderDataLinkAuthorityPayload={
  version:1;purpose:typeof authorityPurpose;requestDigest:string;inboundId:string;issuedAt:string;expiresAt:string;
  sessionRemaining:number;slotRemaining:number;ownerApprovalDigest:string;
};
export type FinancialHolderDataLinkAuthority={keyId:string;payload:FinancialHolderDataLinkAuthorityPayload;signature:string};
export type FinancialHolderDataLinkRequest={
  version:1;requestRef:string;caseRef:string;scopeRef:string;actorRef:string;consentRef:string;consentEventRef:string;
  authorizationDigest:string;archiveRef:string;archiveSubmissionDigest:string;sourceVersion:number;conversationId:string;
  recipientDigest:string;inviteReceiptRef:string;link:string;expiresAt:string;authority:FinancialHolderDataLinkAuthority;
};
export type FinancialHolderDataLinkUnsigned=Omit<FinancialHolderDataLinkRequest,"authority">;
export type VerifiedFinancialHolderDataLink={body:FinancialHolderDataLinkRequest;authority:FinancialHolderDataLinkAuthorityPayload;requestDigest:string};
export type FinancialHolderDataLinkAuthorityConfig={keyId:string;publicKey:KeyObject;ownerApprovalDigest:string};
export type FinancialHolderDataLinkAccepted={receiptRef:string;status:"accepted"|"sent"|"delivered"|"read";occurredAt:string};
export type FinancialHolderDataLinkReceipt=FinancialHolderDataLinkAccepted&{
  version:1;requestRef:string;caseRef:string;scopeRef:string;inviteReceiptRef:string;requestDigest:string;
};
export type FinancialHolderDataLinkService={
  resolveRequestKey:(id:string)=>MfinSigningKey|null;
  signReceiptKey:()=>MfinSigningKey|null;
  authority:FinancialHolderDataLinkAuthorityConfig;
  receiveHolderDataLink:(request:VerifiedFinancialHolderDataLink)=>Promise<FinancialHolderDataLinkAccepted|null>;
};

const unsignedFields=["version","requestRef","caseRef","scopeRef","actorRef","consentRef","consentEventRef","authorizationDigest","archiveRef",
  "archiveSubmissionDigest","sourceVersion","conversationId","recipientDigest","inviteReceiptRef","link","expiresAt"] as const;
const authorityFields=["version","purpose","requestDigest","inboundId","issuedAt","expiresAt","sessionRemaining","slotRemaining","ownerApprovalDigest"] as const;
const statusValues=["accepted","sent","delivered","read"] as const;

function canonical(value:unknown):string{
  if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
  if(plain(value))return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonical(value[key])).join(",")+"}";
  return JSON.stringify(value);
}
const archiveRefFor=(caseRef:string,consentEventRef:string)=>"MFIN-E-"+createHash("sha256")
  .update(canonical(["finser-consent-archive-v1",caseRef,consentEventRef]),"utf8").digest("hex").slice(0,32);

/** Only the official FINSER holder-data endpoint and a canonical opaque 256-bit fragment are allowed. */
export function validateHolderDataLinkUrl(value:unknown):value is string{
  if(typeof value!=="string")return false;
  const match=/^https:\/\/finserpay\.com\/precalificacion\/movil-ai\/datos#([A-Za-z0-9_-]{43})$/.exec(value);
  if(!match)return false;
  try{
    const token=Buffer.from(match[1],"base64url");
    return token.length===32&&token.toString("base64url")===match[1]&&!token.every(byte=>byte===0);
  }catch{return false;}
}

function parseAuthority(value:unknown):FinancialHolderDataLinkAuthority|null{
  if(!exact(value,["keyId","payload","signature"])||typeof value.keyId!=="string"||!keyId.test(value.keyId)||
    typeof value.signature!=="string"||!/^[A-Za-z0-9_-]{86}$/.test(value.signature)||!exact(value.payload,authorityFields))return null;
  const claim=value.payload;
  if(claim.version!==1||claim.purpose!==authorityPurpose||!digest(claim.requestDigest)||!isUuid(claim.inboundId)||
    !timestamp(claim.issuedAt)||!timestamp(claim.expiresAt)||!allowance(claim.sessionRemaining)||!allowance(claim.slotRemaining)||
    !digest(claim.ownerApprovalDigest)||Date.parse(claim.expiresAt)<=Date.parse(claim.issuedAt)||
    Date.parse(claim.expiresAt)-Date.parse(claim.issuedAt)>maxAuthorityAge)return null;
  return value as unknown as FinancialHolderDataLinkAuthority;
}

/** Exact wire schema. The holder URL remains in memory and is never projected to a receipt. */
export function parseFinancialHolderDataLink(value:unknown):FinancialHolderDataLinkRequest|null{
  if(!exact(value,[...unsignedFields,"authority"])||value.version!==1||
    !isRef("E",value.requestRef)||!isRef("",value.caseRef)||!isRef("V",value.scopeRef)||!isRef("O",value.actorRef)||
    !isRef("C",value.consentRef)||!isRef("E",value.consentEventRef)||!isRef("E",value.archiveRef)||!isRef("E",value.inviteReceiptRef)||
    value.archiveRef!==archiveRefFor(value.caseRef,value.consentEventRef)||
    !digest(value.authorizationDigest)||!digest(value.archiveSubmissionDigest)||!digest(value.recipientDigest)||
    !positive(value.sourceVersion)||!isUuid(value.conversationId)||!validateHolderDataLinkUrl(value.link)||!timestamp(value.expiresAt)||
    !parseAuthority(value.authority))return null;
  return value as unknown as FinancialHolderDataLinkRequest;
}

/** The independent institutional signature commits all request semantics, including the exact link. */
export function holderDataLinkRequestDigest(body:FinancialHolderDataLinkUnsigned|FinancialHolderDataLinkRequest):string{
  const unsigned=Object.fromEntries(unsignedFields.map(field=>[field,body[field]]));
  return createHash("sha256").update(canonical(unsigned),"utf8").digest("hex");
}
export function holderDataLinkAuthoritySigningBytes(payload:FinancialHolderDataLinkAuthorityPayload):Buffer{
  return Buffer.from(authorityDomain+canonical(payload),"utf8");
}

/** Reuse this at reservation and posting. It is deliberately separate from transport authentication. */
export function verifyHolderDataLinkAuthority(body:FinancialHolderDataLinkRequest,config:FinancialHolderDataLinkAuthorityConfig,now=new Date()):VerifiedFinancialHolderDataLink|null{
  try{
    if(!parseFinancialHolderDataLink(body)||!config||!keyId.test(config.keyId)||!digest(config.ownerApprovalDigest)||
      config.publicKey.type!=="public"||config.publicKey.asymmetricKeyType!=="ed25519"||!Number.isFinite(now.getTime()))return null;
    const signed=body.authority,claim=signed.payload,instant=now.getTime(),issued=Date.parse(claim.issuedAt),expires=Date.parse(claim.expiresAt);
    const requestDigest=holderDataLinkRequestDigest(body);
    const linkExpires=Date.parse(body.expiresAt);
    if(signed.keyId!==config.keyId||claim.requestDigest!==requestDigest||claim.ownerApprovalDigest!==config.ownerApprovalDigest||
      issued>instant||instant-issued>maxAuthorityAge||expires<=instant||expires>linkExpires||linkExpires<=instant||
      linkExpires-instant>maxLinkLifetime)return null;
    const signature=Buffer.from(signed.signature,"base64url");
    if(signature.length!==64||signature.toString("base64url")!==signed.signature||
      !verify(null,holderDataLinkAuthoritySigningBytes(claim),config.publicKey,signature))return null;
    return {body,authority:claim,requestDigest};
  }catch{return null;}
}

function validKey(key:MfinSigningKey|null|undefined):key is MfinSigningKey{
  return !!key&&keyId.test(key.id)&&key.secret instanceof Uint8Array&&key.secret.length===32&&!key.secret.every(byte=>byte===0);
}
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(status:number,error:string)=>Response.json({error},{status,headers});

/** Dedicated endpoint. Disabled requests are rejected before body/access, and only a signed opaque receipt leaves the route. */
export function createFinancialHolderDataLinkPost(context:()=>FinancialHolderDataLinkService|null,now=()=>new Date()){
  return async(request:Request):Promise<Response>=>{
    try{
      const service=context();
      if(!service?.resolveRequestKey||!service.signReceiptKey||!service.receiveHolderDataLink||!service.authority)return json(503,"HOLDER_DATA_LINK_DISABLED");
      const url=new URL(request.url);
      if(url.search||url.hash)return json(401,"UNAUTHORIZED");
      const raw=await readCrmBody(request,16_384);
      let ingressKey:MfinSigningKey|null=null;
      const verified=verifyMfinDelivery(HOLDER_DATA_LINK_ENDPOINT,{method:request.method,path:url.pathname,headers:request.headers,body:raw},
        (_channel,id)=>{
          const selected=service.resolveRequestKey(id);
          if(!validKey(selected)||selected.id!==id)return null;
          ingressKey=selected;
          return selected;
        },parseFinancialHolderDataLink,now());
      if(!verified||!ingressKey)return json(401,"UNAUTHORIZED");
      const proof=verifyHolderDataLinkAuthority(verified.payload,service.authority,now());
      if(!proof)return json(409,"HOLDER_DATA_LINK_BLOCKED");
      const responseKey=service.signReceiptKey();
      const requestKey=ingressKey as MfinSigningKey;
      if(!validKey(responseKey)||new Set([requestKey.id,responseKey.id,service.authority.keyId]).size!==3||
        timingSafeEqual(requestKey.secret,responseKey.secret))return json(503,"HOLDER_DATA_LINK_DISABLED");
      const result=await service.receiveHolderDataLink(proof);
      const receivedAt=now();
      if(!result||!isRef("E",result.receiptRef)||!statusValues.includes(result.status)||!timestamp(result.occurredAt)||
        Date.parse(result.occurredAt)>receivedAt.getTime()||Date.parse(result.occurredAt)>Date.parse(proof.body.expiresAt))return json(409,"HOLDER_DATA_LINK_BLOCKED");
      const {requestRef,caseRef,scopeRef,inviteReceiptRef}=proof.body;
      const payload:FinancialHolderDataLinkReceipt={version:1,requestRef,caseRef,scopeRef,inviteReceiptRef,receiptRef:result.receiptRef,
        requestDigest:proof.requestDigest,status:result.status,occurredAt:result.occurredAt};
      const response=signMfinDelivery(HOLDER_DATA_LINK_RECEIPT_ENDPOINT,responseKey,payload,receivedAt);
      for(const [key,value] of Object.entries(headers))response.headers.set(key,value);
      return new Response(Buffer.from(response.body),{status:200,headers:response.headers});
    }catch{return json(503,"HOLDER_DATA_LINK_UNAVAILABLE");}
  };
}
