import "server-only";
import { readCrmBody } from "./crm-http";
import { verifyMfinDelivery } from "./crm-financial-envelope";
import type { FinancialContinuationMessage } from "./crm-financial-continuation";
import type { FinancialRuntime } from "./crm-financial-entrypoints";

export const FINANCIAL_CONTINUATION_ENDPOINT={channel:"finser-continuation-to-conectamos",path:"/api/mfin/finser-continuation"} as const;
const ref=(kind:string)=>new RegExp("^MFIN-"+(kind?kind+"-":"")+"[a-f0-9]{32}$");
const json=(status:number,body:unknown)=>Response.json(body,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
const fields=["caseRef","consentRef","continuationRef","draftRef","link","expiresAt"];
function payload(value:unknown):FinancialContinuationMessage|null{
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==fields.length||fields.some(key=>!Object.hasOwn(value,key)))return null;
  const v=value as FinancialContinuationMessage;
  for(const [key,kind] of [["caseRef",""],["consentRef","C"],["continuationRef","N"],["draftRef","B"]] as const)
    if(typeof v[key]!=="string"||!ref(kind).test(v[key]))return null;
  if(typeof v.link!=="string"||v.link.length>512||typeof v.expiresAt!=="string"||!Number.isFinite(Date.parse(v.expiresAt))||
    new Date(v.expiresAt).toISOString()!==v.expiresAt)return null;
  return v;
}
export function createFinancialContinuationPost(context:()=>FinancialRuntime|null,now=()=>new Date()){
  return async(request:Request)=>{
    const service=context();
    if(!service?.resolveContinuationKey||!service.receiveContinuation)return json(503,{error:"FINANCIAL_CONTINUATION_DISABLED"});
    try{
      const url=new URL(request.url);
      if(url.search||url.hash)return json(401,{error:"UNAUTHORIZED"});
      const raw=await readCrmBody(request,16384);
      const verified=verifyMfinDelivery(FINANCIAL_CONTINUATION_ENDPOINT,{method:request.method,path:url.pathname,headers:request.headers,body:raw},
        (_channel,id)=>service.resolveContinuationKey!(id),payload,now());
      if(!verified)return json(401,{error:"UNAUTHORIZED"});
      if(Date.parse(verified.payload.expiresAt)<=now().getTime())return json(409,{error:"CONTINUATION_BLOCKED"});
      const result=await service.receiveContinuation(verified.payload);
      if(!result||!["accepted","sent","delivered","read"].includes(result.deliveryStatus)||!ref("D").test(result.deliveryRef))
        return json(409,{error:"CONTINUATION_BLOCKED"});
      return json(200,{deliveryRef:result.deliveryRef,deliveryStatus:result.deliveryStatus});
    }catch{return json(503,{error:"CONTINUATION_UNAVAILABLE"});}
  };
}
