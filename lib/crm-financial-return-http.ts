import "server-only";
import { createHash } from "node:crypto";
import { readCrmBody } from "./crm-http";
import { signMfinDelivery,verifyMfinDelivery } from "./crm-financial-envelope";
import { type FinancialRuntime,type FinancialReturnRequest,type FinancialReturnReceipt } from "./crm-financial-entrypoints";
import { approvedFinancialAct,APPROVED_FINANCIAL_REUSE_DIGEST } from "./crm-financial-consent";

export const FINANCIAL_RETURN_ENDPOINT={channel:"movil-return-to-conectamos",path:"/api/mfin/financial-return"} as const;
export const FINANCIAL_RETURN_RECEIPT_ENDPOINT={channel:"conectamos-return-receipt-to-movil",path:FINANCIAL_RETURN_ENDPOINT.path} as const;
const ref=(kind:string)=>new RegExp("^MFIN-"+(kind?kind+"-":"")+"[a-f0-9]{32}$");
const hex=/^[a-f0-9]{64}$/;
const keys=["caseRef","scopeRef","consentRef","resultRef","resumeRef","authorityRef","authorityVersion","actVersion","actorRef","actDigest","authorizationDigest","body","bodyDigest","expiresAt"];
const validDate=(value:unknown)=>typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const json=(status:number,error:string)=>Response.json({error},{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
const positive=new Set(["accepted","sent","delivered","read"]);

export function parseFinancialReturnRequest(value:unknown):FinancialReturnRequest|null{
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key)))return null;
  const r=value as FinancialReturnRequest;
  for(const [key,kind] of [["caseRef",""],["scopeRef","V"],["consentRef","C"],["resultRef","R"],["resumeRef","U"],["authorityRef","A"],["actorRef","O"]] as const)
    if(typeof r[key]!=="string"||!ref(kind).test(r[key]))return null;
  if(!Number.isSafeInteger(r.authorityVersion)||r.authorityVersion<1||!Number.isSafeInteger(r.actVersion)||r.actVersion<1||
    !approvedFinancialAct(r.actDigest)||typeof r.authorizationDigest!=="string"||!hex.test(r.authorizationDigest)||
    r.authorizationDigest===r.actDigest||typeof r.body!=="string"||!r.body.trim()||r.body!==r.body.trim()||r.body.length>420||
    r.body!==r.body.normalize("NFC")||/[\u0000-\u001f\u007f]/.test(r.body)||/https?:\/\/|www\.|\d{8,}|c[eé]dula|contrase[nñ]a|datos bancarios|c[oó]digo de seguridad/i.test(r.body)||
    typeof r.bodyDigest!=="string"||r.bodyDigest!==createHash("sha256").update(r.body,"utf8").digest("hex")||!validDate(r.expiresAt))return null;
  return r;
}

function receipt(value:FinancialReturnReceipt|null,request:FinancialReturnRequest,now:Date):FinancialReturnReceipt|null{
  if(!value||!positive.has(value.status)||!ref("E").test(value.receiptRef)||!value.messageRef||!ref("M").test(value.messageRef)||
    !value.sentAt||!validDate(value.sentAt)||Date.parse(value.sentAt)>now.getTime()||Date.parse(value.sentAt)>=Date.parse(request.expiresAt))return null;
  const {caseRef,scopeRef,consentRef,resultRef,resumeRef,bodyDigest}=request;
  if(caseRef!==value.caseRef||scopeRef!==value.scopeRef||consentRef!==value.consentRef||resultRef!==value.resultRef||resumeRef!==value.resumeRef||bodyDigest!==value.bodyDigest)return null;
  return {caseRef,scopeRef,consentRef,resultRef,resumeRef,bodyDigest,receiptRef:value.receiptRef,status:value.status,messageRef:value.messageRef,sentAt:value.sentAt};
}

export function createFinancialReturnPost(context:()=>FinancialRuntime|null,now=()=>new Date()){
  return async(request:Request)=>{
    const authority=context();
    if(!authority?.resolveReturnKey||!authority.signReturnKey||!authority.receiveReturn)return json(503,"FINANCIAL_RETURN_DISABLED");
    try{
      const url=new URL(request.url),raw=await readCrmBody(request,16384);
      if(url.search||url.hash)return json(401,"UNAUTHORIZED");
      const verified=verifyMfinDelivery(FINANCIAL_RETURN_ENDPOINT,{method:request.method,path:url.pathname,headers:request.headers,body:raw},
        (_channel,keyId)=>authority.resolveReturnKey!(keyId),parseFinancialReturnRequest,now());
      if(!verified)return json(401,"UNAUTHORIZED");
      if(verified.payload.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST&&authority.reuseActEnabled!==true)return json(409,"FINANCIAL_RETURN_BLOCKED");
      if(Date.parse(verified.payload.expiresAt)<=now().getTime())return json(409,"FINANCIAL_RETURN_BLOCKED");
      // Resolve the reply-signing key before any reservation/provider action.
      const signingKey=authority.signReturnKey();
      if(!signingKey||!(signingKey.secret instanceof Uint8Array)||signingKey.secret.length!==32||!/^[a-zA-Z0-9_-]{1,64}$/.test(signingKey.id))return json(503,"FINANCIAL_RETURN_DISABLED");
      const signed=receipt(await authority.receiveReturn(verified.payload),verified.payload,now());
      if(!signed)return json(409,"FINANCIAL_RETURN_BLOCKED");
      const delivery=signMfinDelivery(FINANCIAL_RETURN_RECEIPT_ENDPOINT,signingKey,signed,now());
      delivery.headers.set("Cache-Control","no-store");delivery.headers.set("X-Content-Type-Options","nosniff");
      return new Response(Buffer.from(delivery.body),{status:200,headers:delivery.headers});
    }catch{return json(503,"FINANCIAL_RETURN_UNAVAILABLE");}
  };
}
