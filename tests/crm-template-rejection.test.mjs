import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHmac,randomUUID} from 'node:crypto';
import {createJiti} from 'jiti';
import {fixture,root,scope,admin,advisor,other,templates} from './crm-test-helpers.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createMetaAttentionAdapter}=await jiti.import('../lib/crm-meta.ts');
const env={CRM_WHATSAPP_APP_SECRET:'template-rejection-isolated-hmac',CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,
  CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,CRM_WHATSAPP_DISPLAY_PHONE:'+573999000001',CRM_WHATSAPP_GRAPH_API_VERSION:'v27.0'};
function definition(overrides={}){
  const result=templates.readMetaManualTemplate({id:'77000000000001',name:'retomar_conversacion_conectamos',language:'es_CO',status:'APPROVED',category:'MARKETING',parameter_format:'POSITIONAL',
    components:[{type:'BODY',text:'Asesor: {{1}}\n¿Deseas retomar tu conversación?'},{type:'BUTTONS',buttons:[{type:'QUICK_REPLY',text:'CONTINUAR'},{type:'QUICK_REPLY',text:'RECHAZAR'}]}],...overrides});
  assert.ok(result?.available);return result;
}
async function setup(t){
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);let sequence=0;
  const parser=createMetaAttentionAdapter({env,now:()=>f.now().getTime(),fetch:async()=>{throw Error('No external HTTP permitted in rejection QA');}});
  const raw=(messages,channel=scope)=>Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:channel.wabaId,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:channel.phoneNumberId},
    contacts:[...new Set(messages.map(message=>message.from))].map(wa_id=>({wa_id,profile:{name:'Contacto sintético de rechazo'}})),messages}}]}]}));
  const parse=(messages,channel=scope)=>{const bytes=raw(messages,channel),signature=`sha256=${createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(bytes).digest('hex')}`;return parser.parseWebhook(bytes,signature);};
  const parseValue=(field,value)=>{const body=JSON.parse(raw([])),change=body.entry[0].changes[0];change.field=field;change.value={...change.value,...value};const bytes=Buffer.from(JSON.stringify(body));return parser.parseWebhook(bytes,`sha256=${createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(bytes).digest('hex')}`);};
  const plain=(from,text='Consulta del cliente',at=f.now())=>({id:`wamid.rejection_${++sequence}`,from,timestamp:String(Math.floor(at.getTime()/1000)),type:'text',text:{body:text}});
  const ingest=messages=>f.store.ingest(parse(messages));
  const create=async(contact='573480009001',owner=advisor)=>{await ingest([plain(contact)]);const row=(await f.list(admin)).conversations.find(c=>c.contactId===contact);await f.act(admin,row.id,'assign',{profileId:owner.profileId});await f.act(admin,row.id,'stage',{stage:'en_estudio_credito'});return (await f.store.detail(admin,row.id)).conversation;};
  const send=async(c,d=definition(),owner=advisor)=>{
    const snapshot={definition:d,parameters:{'body:1':owner.name}},compiled=templates.compileMetaTemplate(snapshot),version=(await f.store.detail(owner,c.id)).conversation.version;
    const row=await f.store.queueReply(owner,c.id,{requestId:randomUUID(),version,text:compiled.text,template:snapshot}),claim=await f.store.claimReply(owner,c.id,row.requestId);
    assert.equal(claim.claimed,true);await f.store.beforeSend(owner,row.id,claim.reply.leaseToken);const wamid=`wamid.template_retomar_${++sequence}`;
    await f.store.acceptReply(row.id,claim.reply.leaseToken,wamid);
    const payload=index=>compiled.template.components.find(component=>component.type==='button'&&component.index===String(index)).parameters[0].payload;
    return {row,wamid,definition:d,payload};
  };
  const reject=(c,sent,{at=f.now(),label='RECHAZAR',payload=sent.payload(1),context=sent.wamid,...overrides}={})=>({id:`wamid.reject_${++sequence}`,from:c.contactId,timestamp:String(Math.floor(at.getTime()/1000)),type:'button',button:{text:label,payload},...(context?{context:{id:context,from:env.CRM_WHATSAPP_DISPLAY_PHONE.slice(1)}}:{}),...overrides});
  const c=await create();f.advance(25*3600000);await f.refreshSessions();const sent=await send(c);
  return {...f,parser,raw,parse,parseValue,plain,ingest,create,send,reject,c,sent};
}
const current=(f,id=f.c.id)=>f.store.detail(admin,id);
const closedAt=async(f,id=f.c.id)=>(await f.db.query('SELECT "closedAt" FROM "CrmConversation" WHERE id=$1',[id])).rows[0].closedAt;

test('authenticated RECHAZAR closes only the actual sent approved template conversation and preserves owner, sales stage and message history',async t=>{
  const f=await setup(t);await f.store.setAssignmentPolicy(admin,{mode:'automatic',version:1,requestId:randomUUID()});await f.store.presence(other,{available:true});
  const before=await current(f);f.advance(1000);const button=f.reject(f.c,f.sent),events=f.parse([button]);
  assert.equal(events.messages.length,1);assert.equal(events.messages[0].replyToId,f.sent.wamid);
  await f.store.ingest(events);const after=await current(f);
  assert.equal(after.conversation.status,'closed');assert.equal(after.conversation.version,before.conversation.version+1);assert.equal(new Date(await closedAt(f)).toISOString(),f.now().toISOString());
  for(const field of ['id','contactId','phone','assigneeProfileId','assigneeName','sedeId','stage'])assert.deepEqual(after.conversation[field],before.conversation[field]);
  assert.deepEqual(after.messages.slice(0,before.messages.length),before.messages);assert.equal(after.messages.at(-1).text,'RECHAZAR');assert.equal(after.messages.at(-1).replyTo.id,f.sent.row.messageId);
  assert.equal(after.conversation.waitingSince,null);
  assert.equal(after.messaging.canReply,false);assert.equal((await f.list(advisor,{section:'active'})).total,0);assert.equal((await f.list(advisor,{section:'closed'})).total,1);
  const audits=(await f.db.query(`SELECT metadata FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_TEMPLATE_REJECTED'`,[f.c.id])).rows;assert.equal(audits.length,1);
  for(const personal of [advisor.name,f.c.contactId,'Contacto sintético de rechazo'])assert.equal(JSON.stringify(audits[0].metadata).includes(personal),false);
  f.advance(2000);await f.store.ingest(f.parseValue('messages',{messages:[],statuses:[{id:f.sent.wamid,recipient_id:f.c.contactId,timestamp:String(Math.floor(f.now().getTime()/1000)),status:'delivered',biz_opaque_callback_data:f.sent.row.id}]}));
  await f.store.ingest(f.parseValue('smb_message_echoes',{messages:[],message_echoes:[{id:'wamid.late_business_echo',from:env.CRM_WHATSAPP_DISPLAY_PHONE.slice(1),to:f.c.contactId,timestamp:String(Math.floor((f.now().getTime()-3000)/1000)),type:'text',text:{body:'Seguimiento anterior al rechazo'}}]}));
  assert.equal((await current(f)).conversation.status,'closed');assert.equal((await current(f)).conversation.waitingSince,null);
});

test('CONTINUAR, typed RECHAZAR, missing context and a mismatched button payload remain normal inbound messages',async t=>{
  const f=await setup(t),before=await current(f);
  for(const create of [()=>f.reject(f.c,f.sent,{label:'CONTINUAR',payload:f.sent.payload(0)}),()=>({...f.plain(f.c.contactId,'RECHAZAR'),context:{id:f.sent.wamid}}),
    ()=>f.reject(f.c,f.sent,{context:null}),()=>f.reject(f.c,f.sent,{payload:f.sent.payload(0)}),()=>f.reject(f.c,f.sent,{payload:'unrelated-quick-reply'}),
    ()=>f.reject(f.c,f.sent,{type:'interactive',button:undefined,interactive:{type:'list_reply',list_reply:{id:f.sent.payload(1),title:'RECHAZAR'}}}),
    ()=>f.reject(f.c,f.sent,{type:'interactive',button:undefined,interactive:{type:'button_reply',button_reply:{id:f.sent.payload(1),title:'RECHAZAR'}}})]){
    f.advance(1000);await f.ingest([create()]);const after=await current(f);assert.equal(after.conversation.status,'open');assert.equal(await closedAt(f),null);assert.equal(after.conversation.stage,before.conversation.stage);assert.equal(after.conversation.assigneeProfileId,advisor.profileId);
  }
  assert.equal((await current(f)).messages.length,before.messages.length+7);
});

test('button authentication and template correlation do not cross business scope, recipient, language or a non-template message',async t=>{
  const f=await setup(t),foreign=await f.create('573480009002',other),otherSent=await f.send(foreign,definition(),other);f.advance(1000);
  await f.ingest([f.reject(f.c,otherSent)]);assert.equal((await current(f)).conversation.status,'open');assert.equal((await current(f,foreign.id)).conversation.status,'open');
  const wrongLanguage=await f.send(f.c,definition({id:'77000000000002',language:'es'}));f.advance(1000);await f.ingest([f.reject(f.c,wrongLanguage)]);assert.equal((await current(f)).conversation.status,'open');
  const anotherName=await f.send(f.c,definition({id:'77000000000003',name:'otra_plantilla_comercial'}));f.advance(1000);await f.ingest([f.reject(f.c,anotherName)]);assert.equal((await current(f)).conversation.status,'open');
  const version=(await current(f)).conversation.version,textReply=await f.store.queueReply(advisor,f.c.id,{requestId:randomUUID(),version,text:'Mensaje de seguimiento normal'}),claim=await f.store.claimReply(advisor,f.c.id,textReply.requestId);
  await f.store.beforeSend(advisor,textReply.id,claim.reply.leaseToken);await f.store.acceptReply(textReply.id,claim.reply.leaseToken,'wamid.not_a_template');f.advance(1000);
  await f.ingest([f.reject(f.c,f.sent,{context:'wamid.not_a_template'})]);assert.equal((await current(f)).conversation.status,'open');
  const text=f.plain(f.c.contactId,'RECHAZAR'),bytes=f.raw([text]);assert.throws(()=>f.parser.parseWebhook(bytes,`sha256=${'0'.repeat(64)}`),{code:'INVALID_SIGNATURE'});
  const scoped=f.parse([f.reject(f.c,f.sent)],{...scope,phoneNumberId:'22000000000999'});assert.equal(scoped.messages.length,0);await f.store.ingest(scoped);assert.equal((await current(f)).conversation.status,'open');
});

test('replayed rejection is idempotent and an older or duplicate webhook cannot close a chat reopened by a newer customer message',async t=>{
  const f=await setup(t);f.advance(1000);const at=f.now(),button=f.reject(f.c,f.sent);await f.ingest([button]);const closed=await current(f),date=await closedAt(f);
  await f.ingest([button]);assert.equal((await current(f)).conversation.version,closed.conversation.version);assert.deepEqual(await closedAt(f),date);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_TEMPLATE_REJECTED'`,[f.c.id])).rows[0].n,1);
  f.advance(2000);await f.ingest([f.plain(f.c.contactId,'Deseo continuar con la solicitud')]);const reopened=await current(f);assert.equal(reopened.conversation.status,'open');assert.equal(reopened.conversation.stage,'en_estudio_credito');assert.equal(reopened.conversation.assigneeProfileId,advisor.profileId);
  await f.ingest([button]);assert.equal((await current(f)).conversation.version,reopened.conversation.version);
  await f.ingest([f.reject(f.c,f.sent,{at})]);const delayed=await current(f);assert.equal(delayed.conversation.status,'open');assert.equal(await closedAt(f),null);assert.equal(delayed.conversation.lastInboundAt,reopened.conversation.lastInboundAt);
});

test('batched rejected and newer free-text interactions finish open regardless of webhook message order',async t=>{
  const f=await setup(t),secondChat=await f.create('573480009003'),secondSent=await f.send(secondChat);
  for(const [c,sent,reverse] of [[f.c,f.sent,false],[secondChat,secondSent,true]]){
    f.advance(3000);const older=new Date(f.now().getTime()-1000),button=f.reject(c,sent,{at:older}),latest=f.plain(c.contactId,'Mensaje más reciente: continuar');
    await f.ingest(reverse?[button,latest]:[latest,button]);const after=await current(f,c.id);
    assert.equal(after.conversation.status,'open');assert.equal(after.conversation.assigneeProfileId,advisor.profileId);assert.equal(after.conversation.stage,'en_estudio_credito');assert.equal(after.conversation.lastInboundAt,f.now().toISOString());assert.equal(await closedAt(f,c.id),null);
  }
});

test('an authenticated delayed customer choice survives later business sends and reassignment, preserving the current owner and stage',async t=>{
  const f=await setup(t);f.advance(1000);const decision=f.now(),button=f.reject(f.c,f.sent);f.advance(2000);
  await f.act(admin,f.c.id,'assign',{profileId:other.profileId});await f.send(f.c,definition(),other);const before=await current(f);f.advance(1000);
  await f.ingest([button]);const after=await current(f);assert.equal(after.conversation.status,'closed');assert.equal(after.conversation.assigneeProfileId,other.profileId);assert.equal(after.conversation.assigneeName,other.name);assert.equal(after.conversation.stage,before.conversation.stage);assert.equal(after.conversation.lastContactAt,before.conversation.lastContactAt);assert.equal(after.conversation.waitingSince,null);assert.equal(new Date(await closedAt(f)).toISOString(),decision.toISOString());
});

test('an explicit later manual reopening wins over the old rejection; genuine rejection revokes only queued pre-POST replies',async t=>{
  const f=await setup(t);f.advance(1000);const old=f.reject(f.c,f.sent);f.advance(1000);await f.act(admin,f.c.id,'status',{status:'closed'});f.advance(1000);await f.act(admin,f.c.id,'status',{status:'open'});
  await f.ingest([old]);assert.equal((await current(f)).conversation.status,'open');assert.equal(await closedAt(f),null);
  f.advance(1000);await f.ingest([f.plain(f.c.contactId,'Consulta posterior para atender')]);
  const version=(await current(f)).conversation.version,queued=await f.store.queueReply(advisor,f.c.id,{requestId:randomUUID(),version,text:'Respuesta todavía no enviada'}),claim=await f.store.claimReply(advisor,f.c.id,queued.requestId);assert.equal(claim.claimed,true);
  f.advance(1000);await f.ingest([f.reject(f.c,f.sent)]);const after=await current(f);assert.equal(after.conversation.status,'closed');
  const row=await f.store.getReply(advisor,f.c.id,queued.requestId);assert.equal(row.status,'failed');assert.equal(row.errorCode,'TEMPLATE_REJECTED');assert.equal(row.sendStartedAt,null);
  await assert.rejects(f.store.beforeSend(advisor,queued.id,claim.reply.leaseToken),{status:409});assert.equal(after.conversation.stage,'en_estudio_credito');assert.equal(after.conversation.assigneeProfileId,advisor.profileId);
});
