import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import ts from "typescript";
const nativeRequire=createRequire(import.meta.url),cache=new Map();
function load(name){if(cache.has(name))return cache.get(name);const exports={};cache.set(name,exports);
  const code=ts.transpileModule(readFileSync(new URL(`../lib/${name}.ts`,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function("require","exports","console",code)(id=>id==="server-only"||id==="@/lib/auth"||id==="@/lib/access-control"?{}:(id.startsWith("./crm-")||id.startsWith("./flow-fixture"))?load(id.slice(2)):nativeRequire(id),exports,{warn(){}});return exports;}
const {createCrmMessaging}=load("crm-messaging"),{CrmError}=load("crm-core"),{AttentionMetaError}=load("crm-meta");
const {crmSignedText}=load("crm-signature");
const requestId="00000000-0000-4000-8000-000000000001",conversationId="00000000-0000-4000-8000-000000000002",scope={phoneNumberId:"100000000001",wabaId:"200000000002"};
const actor={userId:1,profileId:9,key:"profile:9",name:"Asesor de prueba",central:false,sedeId:1,sessionKey:"private-session-key"};
const input={requestId,version:1,text:"Respuesta de prueba"},pdf=Buffer.from("%PDF-1.7\nfixture\n%%EOF\n");
function fixture(){
 const calls={queue:0,claim:0,post:0,upload:0,before:0,accept:0,fail:[],media:0},state={row:null};
 const store={
  async detail(){return {conversation:{version:1,status:"open"},permissions:{manage:true},messaging:{canReply:false}};},
  async queueReply(_actor,id,value){calls.queue++;state.row??={id:requestId,messageId:"00000000-0000-4000-8000-000000000003",template:value.template??null,conversationId:id,requestId:value.requestId,actorKey:actor.key,authorName:actor.name,conversationVersion:1,...scope,contactId:"12025550101",text:value.template?value.text:crmSignedText(_actor.name,value.text,value.attachment?1024:4096),attachment:value.attachment??null,uploadedMediaId:null,replyToWamid:value.replyToMessageId?"wamid.SOURCE":null,status:"queued",leaseToken:null,leaseUntil:null,sendStartedAt:null,acceptedAt:null,createdAt:"2026-11-28T15:00:00Z",updatedAt:"2026-11-28T15:00:00Z",wamid:null,errorCode:null,attempts:0,userId:1,profileId:9,fingerprint:"private-fingerprint"};return {...state.row};},
  async claimReply(){calls.claim++;if(state.row.leaseToken)return {claimed:false,reply:{...state.row},lastInboundAt:"2026-11-28T14:00:00Z"};state.row.leaseToken="private-lease-token";return {claimed:true,reply:{...state.row},lastInboundAt:"2026-11-28T14:00:00Z"};},
  async beforeSend(){calls.before++;},
  async setUploadedMedia(_actor,_id,_token,id){state.row.uploadedMediaId=id;return {...state.row};},
  async acceptReply(_id,_token,wamid){calls.accept++;state.row.status="accepted";state.row.wamid=wamid;state.row.acceptedAt="2026-11-28T15:01:00Z";return {...state.row};},
  async failReply(_id,_token,error){calls.fail.push(error);state.row.status=error.uncertain?"uncertain":"failed";state.row.errorCode=error.code;return {...state.row};},
  async getReply(){return state.row?{...state.row}:null;},async cancelReply(){return {cancelled:true};},
  async media(){calls.media++;return {...scope,bytes:pdf,mediaId:null,mimeType:"application/pdf",fileName:"prueba.pdf",kind:"document",sha256:createHash("sha256").update(pdf).digest("hex")};},
 };
 const adapter={status:()=>({configured:true,canSend:true,cutoverConfirmed:true}),
  async uploadMedia(value){calls.upload++;assert.equal(Buffer.from(value.bytes).toString(),pdf.toString());return {mediaId:"300000000003"};},
  async sendText(value,before){await before();calls.post++;return {providerMessageId:"wamid.SENT",recipient:value.recipient};},
  async sendMedia(value,before){await before();calls.post++;return {providerMessageId:"wamid.SENT",recipient:value.recipient};},
  async downloadMedia(){throw new Error("Unexpected provider download");},
 };
 return {calls,state,store,adapter,service:()=>createCrmMessaging(store,adapter,scope)};
}
test("confirmed text and repeated UUID expose a safe DTO and post once",async()=>{
 const f=fixture(),service=f.service();const sent=await service.send(actor,conversationId,input);assert.equal(sent.message.deliveryStatus,"accepted");assert.equal(sent.uncertain,false);
 await service.send(actor,conversationId,input);assert.equal(f.calls.post,1);assert.equal(f.calls.before,1);
 const result=await service.reply(actor,conversationId,requestId),encoded=JSON.stringify(result);
 for(const secret of ["private-session-key","private-lease-token","private-fingerprint","actorKey","contactId","phoneNumberId","bytes"])assert.equal(encoded.includes(secret),false);
});
test("an existing claim cannot dispatch a second provider POST",async()=>{
 const f=fixture();await f.store.queueReply(actor,conversationId,input);f.state.row.leaseToken="already-owned";
 const result=await f.service().send(actor,conversationId,input);assert.equal(result.uncertain,true);assert.equal(f.calls.post,0);
});
test("revocation at preflight blocks provider dispatch and is not reported as successful",async()=>{
 const f=fixture();f.store.beforeSend=async()=>{throw new CrmError("Revocado",403,"FORBIDDEN");};
 await assert.rejects(f.service().send(actor,conversationId,input),{status:403});assert.equal(f.calls.post,0);assert.equal(f.state.row.status,"failed");
});
test("lost acknowledgement becomes uncertain and retry only reads the durable attempt",async()=>{
 const f=fixture();f.adapter.sendText=async(_value,before)=>{await before();f.calls.post++;throw new AttentionMetaError("META_UNAVAILABLE","No confirmado",502,true);};
 const service=f.service(),result=await service.send(actor,conversationId,input);assert.equal(result.uncertain,true);
 await service.send(actor,conversationId,input);assert.equal(f.calls.post,1);assert.equal((await service.reply(actor,conversationId,requestId)).message.deliveryStatus,"uncertain");
});
test("database failure after provider acceptance remains uncertain without reposting",async()=>{
 const f=fixture();f.store.acceptReply=async()=>{throw new Error("database unavailable");};
 const result=await f.service().send(actor,conversationId,input);assert.equal(result.uncertain,true);assert.equal(f.calls.fail[0].code,"ACK_PENDING");assert.equal(f.calls.post,1);
});
test("paused integration rejects before queueing or touching the provider",async()=>{
 const f=fixture();f.adapter.status=()=>({canSend:false,cutoverConfirmed:false});
 await assert.rejects(f.service().send(actor,conversationId,input),{status:503});assert.equal(f.calls.queue,0);assert.equal(f.calls.post,0);
});
test("outbound durable attachment is rehashed and validated before upload",async()=>{
 const f=fixture(),attachment={bytes:pdf,mimeType:"application/pdf",kind:"document",fileName:"prueba.pdf",size:0,sha256:"untrusted hash"};
 await f.service().send(actor,conversationId,{...input,text:"Documento",attachment});assert.equal(f.calls.upload,1);assert.equal(f.calls.post,1);assert.equal(f.state.row.attachment.sha256,createHash("sha256").update(pdf).digest("hex"));
});
test("failed upload never becomes uncertain because no message was posted",async()=>{
 const f=fixture();f.adapter.uploadMedia=async()=>{throw new AttentionMetaError("META_UNAVAILABLE","Upload interrupted",502,false);};
 const result=await f.service().send(actor,conversationId,{...input,attachment:{bytes:pdf,mimeType:"application/pdf",kind:"document",fileName:"prueba.pdf"}});
 assert.equal(result.uncertain,false);assert.equal(result.message.deliveryStatus,"failed");assert.equal(f.calls.post,0);
});
test("invalid captions and disguised documents fail before persistence",async()=>{
 const f=fixture();await assert.rejects(f.service().send(actor,conversationId,{...input,text:"x".repeat(1025),attachment:{bytes:pdf,mimeType:"application/pdf",kind:"document",fileName:"prueba.pdf"}}),{status:400});
 await assert.rejects(f.service().send(actor,conversationId,{...input,attachment:{bytes:Buffer.from("malicious"),mimeType:"application/pdf",kind:"document",fileName:"prueba.pdf"}}),{status:415});assert.equal(f.calls.queue,0);
});
test("durable private media supports browser range without provider network",async()=>{
 const f=fixture(),result=await f.service().media(actor,conversationId,requestId,"bytes=0-3");assert.equal(result.status,206);assert.equal(Buffer.from(result.bytes).toString(),"%PDF");assert.equal(f.calls.media,2);
});
test("media revalidates authorization after network before returning private bytes",async()=>{
 const f=fixture();f.store.media=async()=>{f.calls.media++;if(f.calls.media>1)throw new CrmError("Reasignado",404);return {...scope,bytes:null,mediaId:"300000000003",mimeType:"application/pdf",fileName:"prueba.pdf",kind:"document"};};
 f.adapter.downloadMedia=async()=>({bytes:pdf,mimeType:"application/pdf",totalBytes:pdf.length,status:200});
 await assert.rejects(f.service().media(actor,conversationId,requestId),{status:404});assert.equal(f.calls.media,2);
});
test("foreign channel durable records cannot dispatch or download against this channel",async()=>{
 const f=fixture();await f.store.queueReply(actor,conversationId,input);f.state.row.phoneNumberId="999999999999";
 await assert.rejects(f.service().send(actor,conversationId,input),{code:"CHANNEL_SCOPE_MISMATCH"});assert.equal(f.calls.post,0);
});
test("durable media corruption is rejected before returning bytes",async()=>{
 const f=fixture();f.store.media=async()=>({...scope,bytes:pdf,mediaId:null,mimeType:"application/pdf",fileName:"prueba.pdf",kind:"document",sha256:"0".repeat(64)});
 await assert.rejects(f.service().media(actor,conversationId,requestId),{code:"MEDIA_HASH_MISMATCH"});
});

const {readMetaManualTemplate}=load("crm-meta-templates");
const templateDefinition=readMetaManualTemplate({id:"400000000004",name:"contacto_comercial",status:"APPROVED",category:"MARKETING",language:"es",parameter_format:"POSITIONAL",components:[{type:"BODY",text:"Hola {{1}}\nAsesor: {{2}}"}]});
const templateIntent={requestId,version:1,templateKey:templateDefinition.key,revision:templateDefinition.revision,parameters:{"body:1":"Cliente"},confirmed:true};
test("generic approved template uses durable outbox and sends outside service window",async()=>{
 const f=fixture();f.adapter.listManualTemplates=async()=>[templateDefinition];f.adapter.sendTemplate=async(value,before)=>{assert.equal(value.snapshot.parameters["body:1"],"Cliente");await before();f.calls.post++;return {providerMessageId:"wamid.TEMPLATE",recipient:value.recipient};};
 const original=f.store.claimReply;f.store.claimReply=async(...args)=>({...await original(...args),lastInboundAt:null});
 const service=f.service(),result=await service.sendTemplate(actor,conversationId,templateIntent);assert.equal(result.message.deliveryStatus,"accepted");assert.equal(f.state.row.text,`Hola Cliente\nAsesor: ${actor.name}`);assert.equal(result.message.id,f.state.row.messageId);
 await service.sendTemplate(actor,conversationId,templateIntent);assert.equal(f.calls.post,1);
 await assert.rejects(service.sendTemplate(actor,conversationId,{...templateIntent,parameters:{"body:1":"Otro"}}),{code:"IDEMPOTENCY_CONFLICT"});
});
test("catalogue revalidates access after provider read and returns own conversation version",async()=>{
 const f=fixture();f.adapter.listManualTemplates=async()=>[templateDefinition];let reads=0;
 f.store.detail=async()=>{reads++;return {conversation:{version:7,status:"open"},permissions:{manage:true}};};
 const result=await f.service().templates(actor,conversationId);assert.equal(reads,2);assert.equal(result.conversationVersion,7);assert.equal(result.canSend,true);assert.equal("providerId" in result.templates[0],false);
});
test("cancel exposes a public message and cannot leak private durable record",async()=>{
 const f=fixture();await f.store.queueReply(actor,conversationId,input);f.store.cancelReply=async()=>({...f.state.row,status:"failed"});
 const result=await f.service().cancel(actor,conversationId,requestId);assert.equal(result.cancelled,true);assert.equal(JSON.stringify(result).includes("private-fingerprint"),false);assert.equal(result.message.id,f.state.row.messageId);
});
