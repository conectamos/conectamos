import "server-only";
import {readCrmBody} from "./crm-http";
import type {CrmDatabase} from "./crm-storage";
import type {MetaScope,createMetaAttentionAdapter} from "./crm-meta";
import {createMateoAutoStore} from "./mateo-auto-store";
import {MATEO_AUTO_DRAFT,MateoAutoError,readMateoAutoConfig,sameMateoAutoConfig,parseMateoAutoRequest,type Env} from "./mateo-auto-contract";

type Provider=Pick<ReturnType<typeof createMetaAttentionAdapter>,"sendText"|"status">;
const json=(body:unknown,status=200)=>{
  const res=Response.json(body,{status,headers:{"Cache-Control":"private, no-store, max-age=0",Vary:"Authorization","X-Content-Type-Options":"nosniff"}});
  if(status===405)res.headers.set("Allow","GET, POST");
  return res;
};
const unavailable=(status:number)=>json({event:null,receipt:null},status);

export async function handleMateoAuto(request:Request,deps:{db:CrmDatabase;env:Env;scope:MetaScope|null;provider:Provider;now?:()=>Date}){
  const now=deps.now??(()=>new Date());
  try{
    const config=readMateoAutoConfig(request,deps.env);
    if(!config)return unavailable(200);
    const scope=deps.scope;
    if(!scope||!/^\d{5,30}$/.test(scope.phoneNumberId)||!/^\d{5,30}$/.test(scope.wabaId))return unavailable(503);
    const cutover=deps.provider.status();
    const store=createMateoAutoStore(deps.db,scope,now,deps.env.CRM_ADVISOR_WELCOME_REQUIRED==="true",cutover.canSend&&cutover.cutoverConfirmed);
    const current=()=>sameMateoAutoConfig(config,readMateoAutoConfig(request,deps.env));
    if(request.method==="GET"){
      const snapshot=await store.read(config);
      return current()?json(snapshot):unavailable(503);
    }
    const contentType=request.headers.get("content-type")?.toLowerCase().split(";")[0].trim();
    if(contentType!=="application/json")return unavailable(400);
    const raw=await readCrmBody(request,4096);
    let value:unknown;
    try{const body=new TextDecoder("utf-8",{fatal:true}).decode(raw);value=JSON.parse(body);
      if(JSON.stringify(value)!==body)return unavailable(400);}catch{return unavailable(400);}
    const input=parseMateoAutoRequest(value);
    if(!input)return unavailable(400);
    if(!current())return unavailable(409);
    const reserved=await store.reserve(config,input,current);
    if(reserved.receipt)return json({receipt:reserved.receipt});
    const reservation=reserved.reservation;
    if(!reservation)return unavailable(409);
    let posting=false;
    try{
      const result=await deps.provider.sendText({...reservation.attempt,text:MATEO_AUTO_DRAFT},async()=>{
        if(posting)throw new MateoAutoError(409);
        await store.beforePosting(config,reservation,current);
        posting=true;
      });
      if(!posting)throw new MateoAutoError(409);
      await store.accept(reservation,result);
    }catch{
      // Never retry a provider POST or reclaim the lease. Ordinary signed provider callbacks may reconcile it.
      await store.fail(reservation,posting);
    }
    const final=await store.read(config);
    return final.receipt?json({receipt:final.receipt}):unavailable(503);
  }catch(error){
    return unavailable(error instanceof MateoAutoError?error.status:503);
  }
}
