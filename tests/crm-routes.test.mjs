import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {modules} from "./invoice-payments-test-helpers.mjs";
const id="11111111-1111-4111-8111-111111111111",requestId="22222222-2222-4222-8222-222222222222";
const admin={id:1,sedeId:1,nombre:"Administración de prueba",activo:true,rolNombre:"ADMIN",perfilTipo:"ADMINISTRADOR",perfilId:11,sessionKey:"private-session"};
const seller={...admin,id:2,rolNombre:"VENDEDOR",perfilTipo:"VENDEDOR",perfilId:22,nombre:"Asesor de prueba"};
const auditor={...admin,id:3,rolNombre:"AUDITOR",perfilTipo:"AUDITOR",perfilId:33,nombre:"Auditor de prueba"};
const context={params:Promise.resolve({id,messageId:requestId})};
const post=(path,body={},origin="https://conectamos.test")=>new Request(`https://conectamos.test${path}`,{method:"POST",headers:{origin,"sec-fetch-site":"same-origin","content-type":"application/json"},body:JSON.stringify(body)});
function setup(session=admin,changes={}){
 const calls={inbox:[],board:[],mutations:[],detail:[],send:[],resume:[],cancel:[],presence:[],advisors:[],ingest:[]};let loader;
 const store={
  async inbox(actor){calls.inbox.push(actor);return {conversations:[],total:0,actor:{userId:actor.userId,profileId:actor.profileId}};},
  async board(actor,filters){calls.board.push({actor,filters});return {schemaReady:true,columns:[],totals:{},totalAll:0,pageSize:20};},
  async mutate(actor,conversationId,input){calls.mutations.push({actor,conversationId,input});},
  async detail(actor,conversationId){calls.detail.push({actor,conversationId});return {conversation:{id:conversationId,version:1,status:"open"},permissions:{manage:true,canSend:true},messaging:{canReply:true}};},
  async presence(actor,input){calls.presence.push({actor,input});return {available:input.available};},
  async setAdvisor(actor,input){calls.advisors.push({actor,input});if(!actor.central)throw new (loader.load("lib/crm-core.ts").CrmError)("Solo administración",403);return {enabled:input.enabled};},
  async ingest(events){calls.ingest.push(events);},...changes.store,
 };
 const messaging={
  async send(actor,conversationId,input){calls.send.push({actor,conversationId,input});return {message:{id,text:input.text},uncertain:false};},
  async resume(actor,conversationId,requestId){calls.resume.push({actor,conversationId,requestId});return {message:{id},uncertain:false};},
  async reply(){return {message:null,uncertain:false};},async cancel(actor,conversationId,requestId){calls.cancel.push({actor,conversationId,requestId});return {cancelled:true};},
  async templates(){return {templates:[],canSend:false,reason:"Pendiente",conversationVersion:1};},...changes.messaging,
 };
 loader=modules({}, {session,mocks:{"server-only":{},"@/lib/crm-storage":{crmStore:store},"@/lib/crm-messaging":{crmMessaging:messaging},...changes.mocks}});
 return {loader,calls,store,messaging};
}
test("CRM endpoints reject missing sessions and unsupported roles before loading customer data",async()=>{
 for(const session of [null,{...seller,activo:false},...['SUPERVISOR_TIENDA','AUDITOR','BODEGA','FACTURADOR'].map(perfilTipo=>({...seller,perfilTipo}))]){
  const f=setup(session),route=f.loader.load("app/api/crm/route.ts"),response=await route.GET(new Request("https://conectamos.test/api/crm"));
  assert.equal(response.status,session===null?401:403);assert.equal(f.calls.inbox.length,0);
 }
});
test("advisor, administrator and auditor API access uses only the authenticated personal profile",async()=>{
 for(const session of [seller,admin,auditor]){
  const f=setup(session),route=f.loader.load("app/api/crm/route.ts"),response=await route.GET(new Request("https://conectamos.test/api/crm?filter=all"));assert.equal(response.status,200);
  assert.equal(f.calls.inbox[0].profileId,session.perfilId);assert.equal(f.calls.inbox[0].central,session!==seller);
  assert.equal((await response.text()).includes("private-session"),false);
 }
});

test("board denies unauthenticated or unsupported profiles before reading columns",async()=>{
 for(const session of [null,{...seller,perfilTipo:'FACTURADOR'},{...seller,perfilTipo:'VENDEDOR',activo:false}]){
  const f=setup(session),route=f.loader.load("app/api/crm/board/route.ts"),response=await route.GET(new Request("https://conectamos.test/api/crm/board?stage=venta_realizada&page=2"));
  assert.equal(response.status,session===null?401:403);assert.equal(f.calls.board.length,0);
 }
});

test("board uses authenticated actor and strict per-column query filters without accepting role overrides",async()=>{
 for(const session of [seller,admin,auditor]){
  const f=setup(session),route=f.loader.load("app/api/crm/board/route.ts"),response=await route.GET(new Request("https://conectamos.test/api/crm/board?stage=venta_realizada&page=2&search=Cliente&filter=open&tag=Interesado"));
  assert.equal(response.status,200);assert.equal(f.calls.board[0].actor.profileId,session.perfilId);assert.equal(f.calls.board[0].actor.central,session!==seller);
  assert.deepEqual(f.calls.board[0].filters,{search:'Cliente',filter:'open',page:2,stage:'venta_realizada',tag:'Interesado'});
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  for(const query of ['role=admin','stage=venta_realizada&stage=nuevo_cliente','stage=inventado','page=-1']){
   assert.equal((await route.GET(new Request(`https://conectamos.test/api/crm/board?${query}`))).status,400);
  }
  assert.equal(f.calls.board.length,1);
 }
});
test("cross-origin writes fail before store mutations even with administrator session",async()=>{
 const f=setup(),route=f.loader.load("app/api/crm/presence/route.ts"),response=await route.POST(post("/api/crm/presence",{available:true},"https://foreign.test"));
 assert.equal(response.status,403);assert.equal(f.calls.presence.length,0);
});

test("rename PATCH uses the authenticated actor and normalized versioned input without returning the customer name",async()=>{
 for(const session of [seller,admin,auditor]){
  const f=setup(session),route=f.loader.load("app/api/crm/[id]/route.ts"),body={action:'rename',name:' Cliente\nRenombrado ',version:4,requestId};
  const request=value=>new Request(`https://conectamos.test/api/crm/${id}`,{method:'PATCH',headers:{origin:'https://conectamos.test','content-type':'application/json'},body:JSON.stringify(value)});
  const response=await route.PATCH(request(body),context);assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});
  assert.equal(f.calls.mutations[0].actor.profileId,session.perfilId);assert.equal(f.calls.mutations[0].conversationId,id);assert.deepEqual(f.calls.mutations[0].input,{...body,name:'Cliente Renombrado'});
  assert.equal((await route.PATCH(request({...body,role:'admin'}),context)).status,400);assert.equal(f.calls.mutations.length,1);
 }
});
test("availability request cannot override actor, profile or administrative permission",async()=>{
 const f=setup(seller),route=f.loader.load("app/api/crm/presence/route.ts");
 const invalid=await route.POST(post("/api/crm/presence",{available:true,profileId:11,central:true}));assert.equal(invalid.status,400);assert.equal(f.calls.presence.length,0);
 const valid=await route.POST(post("/api/crm/presence",{available:true}));assert.equal(valid.status,200);assert.equal(f.calls.presence[0].actor.profileId,22);
});
test("team management rejects advisors including a selected seller under an auditor login",async()=>{
 for(const session of [seller,{...seller,rolNombre:'AUDITOR'}]){
  const f=setup(session),route=f.loader.load("app/api/crm/advisors/route.ts"),response=await route.PATCH(new Request("https://conectamos.test/api/crm/advisors",{method:"PATCH",headers:{origin:"https://conectamos.test","content-type":"application/json"},body:JSON.stringify({profileId:11,enabled:true})}));
  assert.equal(response.status,403);assert.equal(f.calls.advisors.length,0);
 }
});

test("administrator and auditor can add/remove roster members and actor overrides are rejected",async()=>{
 for(const session of [admin,auditor]){
 const f=setup(session),route=f.loader.load("app/api/crm/advisors/route.ts");
 for(const enabled of [true,false]){
  const response=await route.PATCH(new Request("https://conectamos.test/api/crm/advisors",{method:"PATCH",headers:{origin:"https://conectamos.test","content-type":"application/json"},body:JSON.stringify({profileId:22,enabled})}));
  assert.equal(response.status,200);assert.equal(f.calls.advisors.at(-1).actor.profileId,session.perfilId);assert.deepEqual(f.calls.advisors.at(-1).input,{profileId:22,enabled});
 }
 const spoofed=await route.PATCH(new Request("https://conectamos.test/api/crm/advisors",{method:"PATCH",headers:{origin:"https://conectamos.test","content-type":"application/json"},body:JSON.stringify({profileId:22,enabled:true,central:true})}));
 assert.equal(spoofed.status,400);assert.equal(f.calls.advisors.length,2);
 }
});

test("auditor team permission does not grant quick reply administration",async()=>{
 const f=setup(auditor),route=f.loader.load("app/api/crm/quick-replies/route.ts");
 assert.equal((await route.POST(post("/api/crm/quick-replies",{title:'Sin permiso',text:'Texto',requestId}))).status,403);
});

test("removed advisor may read closed history but cannot upload or resume from it",async()=>{
 const f=setup(seller,{store:{async detail(){return {permissions:{manage:false}};}}}),route=f.loader.load("app/api/crm/[id]/messages/route.ts");
 for(const type of ["application/json","multipart/form-data; boundary=fixture"]){
  const request=new Request(`https://conectamos.test/api/crm/${id}/messages`,{method:"POST",headers:{origin:"https://conectamos.test","content-type":type}});
  let reads=0;Object.defineProperty(request,"body",{get(){reads++;throw new Error("Must not parse read-only history upload");}});
  const response=await route.POST(request,context);assert.equal(response.status,403);assert.equal((await response.json()).code,"CRM_ADVISOR_NOT_IN_TEAM");assert.equal(reads,0);
 }
 assert.equal(f.calls.send.length,0);assert.equal(f.calls.resume.length,0);
});
test("unauthorized media upload is rejected before reading the submitted bytes",async()=>{
 const f=setup(seller);f.store.detail=async()=>{throw new (f.loader.load("lib/crm-core.ts").CrmError)("No encontrada",404);};
 const route=f.loader.load("app/api/crm/[id]/messages/route.ts"),request=new Request(`https://conectamos.test/api/crm/${id}/messages`,{method:"POST",headers:{origin:"https://conectamos.test","content-type":"multipart/form-data; boundary=fixture"}});
 let reads=0;Object.defineProperty(request,"body",{get(){reads++;throw new Error("Must not read unauthorized upload");}});
 const response=await route.POST(request,context);assert.equal(response.status,404);assert.equal(reads,0);assert.equal(f.calls.send.length,0);
});
test("multipart send and recovery preserve request UUID and never accept actor spoofing",async()=>{
 const f=setup(seller),route=f.loader.load("app/api/crm/[id]/messages/route.ts"),form=new FormData();form.set("requestId",requestId);form.set("version","1");form.set("text","Mensaje de prueba");
 const response=await route.POST(new Request(`https://conectamos.test/api/crm/${id}/messages`,{method:"POST",headers:{origin:"https://conectamos.test"},body:form}),context);
 assert.equal(response.status,200);assert.equal(f.calls.send[0].input.requestId,requestId);assert.equal(f.calls.send[0].actor.profileId,22);
 const recovery=await route.GET(new Request(`https://conectamos.test/api/crm/${id}/messages?requestId=${requestId}&requestId=${requestId}`),context);assert.equal(recovery.status,400);
});
test("cancel requires same-origin authenticated UUID body and never accepts actor fields",async()=>{
 const f=setup(seller),route=f.loader.load("app/api/crm/[id]/messages/route.ts");
 const invalid=await route.DELETE(new Request(`https://conectamos.test/api/crm/${id}/messages`,{method:"DELETE",headers:{origin:"https://conectamos.test","content-type":"application/json"},body:JSON.stringify({requestId,actorKey:"admin:1"})}),context);assert.equal(invalid.status,400);assert.equal(f.calls.cancel.length,0);
 const response=await route.DELETE(new Request(`https://conectamos.test/api/crm/${id}/messages`,{method:"DELETE",headers:{origin:"https://conectamos.test","content-type":"application/json"},body:JSON.stringify({requestId})}),context);assert.equal(response.status,200);assert.equal(f.calls.cancel[0].actor.profileId,22);
 assert.deepEqual(await response.json(),{cancelled:true,ok:true});
});

test("resume accepts only the persisted request UUID and never reads a file or accepts actor/content overrides",async()=>{
 const f=setup(seller),route=f.loader.load("app/api/crm/[id]/messages/route.ts");
 const response=await route.POST(post(`/api/crm/${id}/messages`,{action:"resume",requestId}),context);
 assert.equal(response.status,200);assert.equal(f.calls.resume.length,1);assert.equal(f.calls.resume[0].actor.profileId,seller.perfilId);
 assert.equal(f.calls.resume[0].requestId,requestId);assert.equal(f.calls.send.length,0);
 for(const body of [{requestId},{action:"send",requestId},{action:"resume",requestId,text:"Alterado"},{action:"resume",requestId,actorKey:"admin:1"},{action:"resume",requestId,version:1},{action:"resume",requestId:"invalid"}]){
  const invalid=await route.POST(post(`/api/crm/${id}/messages`,body),context);assert.equal(invalid.status,400);
 }
 assert.equal(f.calls.resume.length,1);assert.equal(f.calls.send.length,0);
 f.messaging.resume=async()=>({message:{id},uncertain:true});assert.equal((await route.POST(post(`/api/crm/${id}/messages`,{action:"resume",requestId}),context)).status,202);
});

test("resume enforces origin, session and conversation access before reading its JSON body",async()=>{
 const f=setup(seller),route=f.loader.load("app/api/crm/[id]/messages/route.ts");
 assert.equal((await route.POST(post(`/api/crm/${id}/messages`,{action:"resume",requestId},"https://foreign.test"),context)).status,403);assert.equal(f.calls.resume.length,0);
 f.store.detail=async()=>{throw new (f.loader.load("lib/crm-core.ts").CrmError)("Reasignada",404);};
 const request=post(`/api/crm/${id}/messages`,{action:"resume",requestId});let reads=0;
 Object.defineProperty(request,"body",{get(){reads++;throw new Error("Unauthorized resume body must not be read");}});
 assert.equal((await route.POST(request,context)).status,404);assert.equal(reads,0);assert.equal(f.calls.resume.length,0);
 const anonymous=setup(null);assert.equal((await anonymous.loader.load("app/api/crm/[id]/messages/route.ts").POST(post(`/api/crm/${id}/messages`,{action:"resume",requestId}),context)).status,401);assert.equal(anonymous.calls.resume.length,0);
});
test("template routes require personal session and explicit valid template confirmation",async()=>{
 const f=setup(null),route=f.loader.load("app/api/crm/[id]/templates/route.ts");assert.equal((await route.GET(new Request("https://conectamos.test"),context)).status,401);
 const signed=setup(seller),templateRoute=signed.loader.load("app/api/crm/[id]/templates/route.ts");assert.equal((await templateRoute.POST(post(`/api/crm/${id}/templates`,{confirmed:false}),context)).status,400);
});
test("webhook requires authentic signature and persists only the isolated business scope",async t=>{
 const env={CRM_WHATSAPP_PHONE_NUMBER_ID:"100000000001",CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:"200000000002",CRM_WHATSAPP_DISPLAY_PHONE:"+12025550100",CRM_WHATSAPP_APP_SECRET:"isolated-route-signing-secret"};
 const prior=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);t.after(()=>{for(const [key,value]of Object.entries(prior)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
 const f=setup(null),route=f.loader.load("app/api/integraciones/crm/whatsapp/route.ts"),body={object:"whatsapp_business_account",entry:[{id:env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID,changes:[{field:"messages",value:{messaging_product:"whatsapp",metadata:{phone_number_id:env.CRM_WHATSAPP_PHONE_NUMBER_ID},messages:[{id:"wamid.ROUTE_FIXTURE",from:"12025550101",timestamp:String(Date.now()/1000|0),type:"text",text:{body:"Consulta de prueba"}}]}}]}]};
 const request=(payload,valid=true)=>{const raw=JSON.stringify(payload),signature=`sha256=${createHmac("sha256",valid?env.CRM_WHATSAPP_APP_SECRET:"wrong-secret").update(raw).digest("hex")}`;return new Request("https://conectamos.test/api/integraciones/crm/whatsapp",{method:"POST",headers:{"content-type":"application/json","x-hub-signature-256":signature},body:raw});};
 assert.equal((await route.POST(request(body,false))).status,401);assert.equal(f.calls.ingest.length,0);
 assert.equal((await route.POST(request(body))).status,200);assert.equal(f.calls.ingest.length,1);assert.equal(f.calls.ingest[0].scope.wabaId,env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID);
 body.entry[0].id="999999999999";assert.equal((await route.POST(request(body))).status,200);assert.equal(f.calls.ingest.length,1);
});
test("webhook persistence failure returns failure instead of acknowledging lost messages",async t=>{
 const env={CRM_WHATSAPP_PHONE_NUMBER_ID:"100000000001",CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:"200000000002",CRM_WHATSAPP_DISPLAY_PHONE:"+12025550100",CRM_WHATSAPP_APP_SECRET:"isolated-route-signing-secret"};
 const prior=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);t.after(()=>{for(const[key,value]of Object.entries(prior)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
 const f=setup(null,{store:{ingest:async()=>{throw new Error("private-database-detail");}}}),route=f.loader.load("app/api/integraciones/crm/whatsapp/route.ts"),raw=JSON.stringify({object:"whatsapp_business_account",entry:[{id:env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID,changes:[{field:"messages",value:{messaging_product:"whatsapp",metadata:{phone_number_id:env.CRM_WHATSAPP_PHONE_NUMBER_ID},messages:[{id:"wamid.ROUTE_FAILURE",from:"12025550101",timestamp:String(Date.now()/1000|0),type:"text",text:{body:"Consulta"}}]}}]}]});
 const response=await route.POST(new Request("https://conectamos.test/api/integraciones/crm/whatsapp",{method:"POST",headers:{"content-type":"application/json","x-hub-signature-256":`sha256=${createHmac("sha256",env.CRM_WHATSAPP_APP_SECRET).update(raw).digest("hex")}`},body:raw}));
 assert.equal(response.status,500);assert.equal((await response.text()).includes("private-database-detail"),false);
});
