import "server-only";
import { readCrmBody } from "./crm-http";
import { verifyMfinDelivery } from "./crm-financial-envelope";
import type { FinancialCaptureLinkMessage } from "./crm-financial-consent-link";
import type { FinancialRuntime } from "./crm-financial-entrypoints";

export const FINANCIAL_LINK_ENDPOINT={channel:"finser-link-to-conectamos",path:"/api/mfin/finser-link"} as const;
const CASE=/^MFIN-[a-f0-9]{32}$/;
const CONSENT=/^MFIN-C-[a-f0-9]{32}$/;
const FORM=/^MFIN-F-[a-f0-9]{32}$/;
const REF=/^MFIN-D-[a-f0-9]{32}$/;
const json=(status:number,body:unknown)=>Response.json(body,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});

function payload(value:unknown):FinancialCaptureLinkMessage|null{
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==5||typeof v.caseRef!=="string"||!CASE.test(v.caseRef)||typeof v.consentRef!=="string"||!CONSENT.test(v.consentRef)||
    typeof v.formRef!=="string"||!FORM.test(v.formRef)||typeof v.link!=="string"||v.link.length>512||typeof v.expiresAt!=="string")return null;
  const time=Date.parse(v.expiresAt);
  if(!Number.isFinite(time)||new Date(time).toISOString()!==v.expiresAt)return null;
  return {caseRef:v.caseRef,consentRef:v.consentRef,formRef:v.formRef,link:v.link,expiresAt:v.expiresAt};
}

/** Production composition supplies authenticated authority. The URL is never included in this HTTP response. */
export function createFinancialLinkPost(context:()=>FinancialRuntime|null,now=()=>new Date()) {
  return async(request:Request)=> {
    const service=context();
    if(!service)return json(503,{error:"FINANCIAL_CAPTURE_DISABLED"});
    try{
      const url=new URL(request.url);
      if(url.search||url.hash)return json(401,{error:"UNAUTHORIZED"});
      const raw=await readCrmBody(request,16_384);
      const verified=verifyMfinDelivery(FINANCIAL_LINK_ENDPOINT,{method:request.method,path:url.pathname,headers:request.headers,body:raw},
        (_channel,keyId)=>service.resolveLinkKey(keyId),payload,now());
      if(!verified)return json(401,{error:"UNAUTHORIZED"});
      if(Date.parse(verified.payload.expiresAt)<=now().getTime())return json(409,{error:"LINK_NOT_AVAILABLE"});
      const result=await service.receiveLink(verified.payload);
      if(!result||!["accepted","sent","delivered","read"].includes(result.deliveryStatus)||!REF.test(result.deliveryRef))return json(409,{error:"LINK_NOT_AVAILABLE"});
      return json(200,{deliveryRef:result.deliveryRef,deliveryStatus:result.deliveryStatus});
    }catch{return json(503,{error:"FINANCIAL_LINK_UNAVAILABLE"});}
  };
}
