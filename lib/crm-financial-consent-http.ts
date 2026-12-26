import "server-only";
import { readCrmBody } from "./crm-http";
import { signMfinDelivery,verifyMfinDelivery,type MfinEndpoint } from "./crm-financial-envelope";
import { type FinancialNativeConsentRuntime,type NativeConsentRequest,type ConsentPollRequest } from "./crm-financial-entrypoints";
import { approvedFinancialAct,APPROVED_FINANCIAL_REUSE_DIGEST } from "./crm-financial-consent";

export const CONSENT_ISSUE_ENDPOINT={channel:"movil-consent-to-conectamos",path:"/api/mfin/financial-consent"} as const;
export const CONSENT_ISSUE_RECEIPT_ENDPOINT={channel:"conectamos-consent-issued-to-movil",path:CONSENT_ISSUE_ENDPOINT.path} as const;
export const CONSENT_POLL_ENDPOINT={channel:"movil-consent-poll-to-conectamos",path:"/api/mfin/financial-consent-poll"} as const;
export const CONSENT_POLL_RECEIPT_ENDPOINT={channel:"conectamos-consent-poll-to-movil",path:CONSENT_POLL_ENDPOINT.path} as const;
export const CONSENT_RECEIPT_ENDPOINT={channel:"conectamos-consent-to-movil",path:"/api/mfin/conectamos-consent"} as const;
const ref=(kind:string)=>new RegExp("^MFIN-"+(kind?kind+"-":"")+"[a-f0-9]{32}$");
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,fields:string[])=>Object.keys(v).length===fields.length&&fields.every(key=>Object.hasOwn(v,key));
const time=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const json=(status:number,error:string)=>Response.json({error},{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
function issue(value:unknown):NativeConsentRequest|null{
  if(!object(value)||!exact(value,["caseRef","scopeRef","authorityRef","authorityVersion","actVersion","actorRef","actDigest","expiresAt"]))return null;
  for(const [field,kind] of [["caseRef",""],["scopeRef","V"],["authorityRef","A"],["actorRef","O"]] as const)
    if(typeof value[field]!=="string"||!ref(kind).test(String(value[field])))return null;
  if(!Number.isSafeInteger(value.authorityVersion)||Number(value.authorityVersion)<1||!Number.isSafeInteger(value.actVersion)||Number(value.actVersion)<1||
    !approvedFinancialAct(value.actDigest)||!time(value.expiresAt))return null;
  return value as unknown as NativeConsentRequest;
}
function poll(value:unknown):ConsentPollRequest|null{
  if(!object(value)||!exact(value,["caseRef","consentRef","scopeRef"]))return null;
  for(const [field,kind] of [["caseRef",""],["consentRef","C"],["scopeRef","V"]] as const)
    if(typeof value[field]!=="string"||!ref(kind).test(String(value[field])))return null;
  return value as unknown as ConsentPollRequest;
}
function response(endpoint:MfinEndpoint,key:{id:string;secret:Uint8Array},payload:unknown,now:Date){
  const result=signMfinDelivery(endpoint,key,payload,now);
  result.headers.set("Cache-Control","no-store");result.headers.set("X-Content-Type-Options","nosniff");
  return new Response(Buffer.from(result.body),{status:200,headers:result.headers});
}
const validKey=(key:{id:string;secret:Uint8Array}|null)=>!!key&&/^[A-Za-z0-9_-]{1,64}$/.test(key.id)&&key.secret instanceof Uint8Array&&key.secret.length===32;

export function createFinancialConsentIssuePost(context:()=>FinancialNativeConsentRuntime|null,now=()=>new Date()){
  return async(request:Request)=>{
    const service=context();if(!service?.issueConsent||!service.resolveConsentIssueKey||!service.signConsentIssueKey)return json(503,"FINANCIAL_CONSENT_DISABLED");
    try{
      const url=new URL(request.url);
      if(url.search||url.hash)return json(401,"UNAUTHORIZED");
      const raw=await readCrmBody(request,16384);
      const verified=verifyMfinDelivery(CONSENT_ISSUE_ENDPOINT,{method:request.method,path:url.pathname,headers:request.headers,body:raw},
        (_channel,id)=>service.resolveConsentIssueKey!(id),issue,now());
      if(!verified)return json(401,"UNAUTHORIZED");
      if(service.nativeReuseOnly===true&&verified.payload.actDigest!==APPROVED_FINANCIAL_REUSE_DIGEST)return json(503,"FINANCIAL_RISK_DISABLED");
      if(service.nativeReuseOnly===true&&verified.payload.caseRef!==service.nativeReuseCaseRef)return json(409,"FINANCIAL_CONSENT_BLOCKED");
      if(verified.payload.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST&&service.reuseActEnabled!==true)return json(409,"FINANCIAL_CONSENT_BLOCKED");
      if(Date.parse(verified.payload.expiresAt)<=now().getTime())return json(409,"FINANCIAL_CONSENT_BLOCKED");
      const signing=service.signConsentIssueKey();if(!signing||!validKey(signing))return json(503,"FINANCIAL_CONSENT_DISABLED");
      const issued=await service.issueConsent(verified.payload);
      if(!issued||issued.caseRef!==verified.payload.caseRef||!ref("C").test(issued.consentRef)||issued.actDigest!==verified.payload.actDigest||issued.status!=="accepted")return json(409,"FINANCIAL_CONSENT_BLOCKED");
      return response(CONSENT_ISSUE_RECEIPT_ENDPOINT,signing,{caseRef:issued.caseRef,consentRef:issued.consentRef,actDigest:issued.actDigest,status:issued.status},now());
    }catch{return json(503,"FINANCIAL_CONSENT_UNAVAILABLE");}
  };
}

/** The pull response contains a nested authentic consent envelope for MOVIL's existing idempotent receiver. */
export function createFinancialConsentPollPost(context:()=>FinancialNativeConsentRuntime|null,now=()=>new Date()){
  return async(request:Request)=>{
    const service=context();if(!service?.pollConsent||!service.resolveConsentPollKey||!service.signConsentPollKey||!service.signConsentReceiptKey)return json(503,"FINANCIAL_CONSENT_POLL_DISABLED");
    try{
      const url=new URL(request.url);
      if(url.search||url.hash)return json(401,"UNAUTHORIZED");
      const raw=await readCrmBody(request,16384);
      const verified=verifyMfinDelivery(CONSENT_POLL_ENDPOINT,{method:request.method,path:url.pathname,headers:request.headers,body:raw},
        (_channel,id)=>service.resolveConsentPollKey!(id),poll,now());
      if(!verified)return json(401,"UNAUTHORIZED");
      if(service.nativeReuseOnly===true&&verified.payload.caseRef!==service.nativeReuseCaseRef)return json(409,"FINANCIAL_CONSENT_POLL_BLOCKED");
      const signing=service.signConsentPollKey(),receiptKey=service.signConsentReceiptKey();
      if(!signing||!validKey(signing)||!receiptKey||!validKey(receiptKey))return json(503,"FINANCIAL_CONSENT_POLL_DISABLED");
      const found=await service.pollConsent(verified.payload);
      if(found&&(found.caseRef!==verified.payload.caseRef||found.consentRef!==verified.payload.consentRef||
        approvedFinancialAct(found.actDigest)?.version!==found.consentVersion||found.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST&&service.reuseActEnabled!==true||
        service.nativeReuseOnly===true&&found.actDigest!==APPROVED_FINANCIAL_REUSE_DIGEST))return json(409,"FINANCIAL_CONSENT_POLL_BLOCKED");
      const delivery=found?signMfinDelivery(CONSENT_RECEIPT_ENDPOINT,receiptKey,found,now()):null;
      return response(CONSENT_POLL_RECEIPT_ENDPOINT,signing,{...verified.payload,event:delivery?{headers:Object.fromEntries(delivery.headers),body:Buffer.from(delivery.body).toString("utf8")}:null},now());
    }catch{return json(503,"FINANCIAL_CONSENT_POLL_UNAVAILABLE");}
  };
}
