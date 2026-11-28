import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import path from 'node:path';
import {createJiti} from 'jiti';
import {fixture,root,scope,admin,advisor,other} from './crm-test-helpers.mjs';

// Real provider parser/adapter, messaging service and PostgreSQL store together.
// The only replacement is provider HTTP: no real account, credentials or network.
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createMetaAttentionAdapter}=await jiti.import('../lib/crm-meta.ts');
const {createCrmMessaging}=await jiti.import('../lib/crm-messaging.ts');
const env={CRM_WHATSAPP_ACCESS_TOKEN:'integration-fixture-private-token',CRM_WHATSAPP_APP_SECRET:'integration-fixture-hmac-secret',
  CRM_WHATSAPP_VERIFY_TOKEN:'integration-fixture-verify-secret',CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,
  CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,CRM_WHATSAPP_DISPLAY_PHONE:'+573999000001',CRM_WHATSAPP_GRAPH_API_VERSION:'v25.0',
  CRM_WHATSAPP_SEND_ENABLED:'true',CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED:'true'};
const pdf=Buffer.from('%PDF-1.7\nIsolated integration fixture\n%%EOF\n');
const mediaId='44000000000001';
const json=body=>new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});
function webhook(value){return {object:'whatsapp_business_account',entry:[{id:scope.wabaId,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:scope.phoneNumberId},...value}}]}]};}
function signed(body){const bytes=Buffer.from(JSON.stringify(body));return [bytes,`sha256=${createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(bytes).digest('hex')}`];}
function transport(f,{dropAcknowledgement=false}={}){
  const calls=[],posts=[],uploads=[];
  const fetcher=async(raw,init)=>{
    const url=new URL(raw);calls.push({url,method:init.method});
    assert.equal(url.origin,'https://graph.facebook.com');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
    assert.equal(init.headers.Authorization,`Bearer ${env.CRM_WHATSAPP_ACCESS_TOKEN}`);assert.equal(url.searchParams.has('access_token'),false);
    if(init.method==='GET'&&url.pathname.endsWith(`/${scope.phoneNumberId}`))return json({id:scope.phoneNumberId,display_phone_number:env.CRM_WHATSAPP_DISPLAY_PHONE});
    if(init.method==='GET'&&url.pathname.endsWith('/phone_numbers'))return json({data:[{id:scope.phoneNumberId,display_phone_number:env.CRM_WHATSAPP_DISPLAY_PHONE}]});
    if(init.method==='POST'&&url.pathname.endsWith('/media')){
      assert.ok(init.body instanceof FormData);const file=init.body.get('file');assert.equal(file.type,'application/pdf');
      assert.deepEqual(Buffer.from(await file.arrayBuffer()),pdf);uploads.push(file.name);return json({id:mediaId});
    }
    if(init.method==='POST'&&url.pathname.endsWith('/messages')){
      const body=JSON.parse(init.body);posts.push(body);
      // Real beforeSend must have committed the actor-authorized durable lease
      // before the adapter reaches this one and only provider message POST.
      const row=(await f.db.query(`SELECT status,"sendStartedAt","actorKey","leaseToken" FROM "CrmReply" WHERE id=$1::uuid`,[body.biz_opaque_callback_data])).rows[0];
      assert.equal(row.status,'sending');assert.ok(row.sendStartedAt);assert.ok(row.leaseToken);assert.equal(row.actorKey,advisor.key);
      if(dropAcknowledgement)throw new Error('Controlled fixture lost acknowledgement');
      return json({messaging_product:'whatsapp',contacts:[{wa_id:body.to,input:body.to}],messages:[{id:`wamid.integration_sent_${posts.length}`}]});
    }
    throw new Error(`Unexpected isolated provider operation: ${init.method} ${url.pathname}`);
  };
  return {calls,posts,uploads,adapter:createMetaAttentionAdapter({env:{...env},now:()=>f.now().getTime(),fetch:fetcher})};
}
async function incoming(f,adapter,{contact='573000000001',id='wamid.integration_inbound_1',text='Quiero información'}={}){
  const body=webhook({contacts:[{wa_id:contact,profile:{name:'Contacto aislado'}}],messages:[{id,from:contact,timestamp:String(Math.floor(f.now().getTime()/1000)),type:'text',text:{body:text}}]});
  const events=adapter.parseWebhook(...signed(body));assert.equal(events.messages.length,1);return f.store.ingest(events);
}
async function delivery(f,adapter,{wamid,contact,attemptId,status='read'}){
  const body=webhook({statuses:[{id:wamid,recipient_id:contact,timestamp:String(Math.floor(f.now().getTime()/1000)),status,biz_opaque_callback_data:attemptId}]});
  const events=adapter.parseWebhook(...signed(body));assert.equal(events.statuses.length,1);return f.store.ingest(events);
}

test('signed inbound → persisted pending inbox → manual assignment → real sends → recovery → reassignment protection',async t=>{
  const f=await fixture(t),provider=transport(f),service=createCrmMessaging(f.store,provider.adapter,scope);
  await f.connect(advisor);await f.connect(other);
  await incoming(f,provider.adapter);await incoming(f,provider.adapter);
  await incoming(f,provider.adapter,{contact:'573000000002',id:'wamid.integration_inbound_2'});
  const inbox=await f.list(admin);assert.equal(inbox.total,2);
  let conversation=inbox.conversations.find(c=>c.contactId==='573000000001');assert.equal(conversation.assigneeProfileId,null);
  const second=inbox.conversations.find(c=>c.contactId==='573000000002');assert.equal(second.assigneeProfileId,null);
  assert.equal((await f.list(advisor)).total,0);
  await f.act(admin,conversation.id,'assign',{profileId:10});await f.act(admin,second.id,'assign',{profileId:11});
  conversation=(await f.store.detail(advisor,conversation.id)).conversation;
  const initial=await f.store.detail(advisor,conversation.id);assert.equal(initial.messages.length,1);
  assert.equal((await f.list(advisor)).total,1);await assert.rejects(f.store.detail(other,conversation.id),{status:404});
  f.advance(30000);
  const textInput={requestId:randomUUID(),version:conversation.version,text:'Hola, te ayudamos con tu solicitud.',replyToMessageId:initial.messages[0].id};
  const sent=await service.send(advisor,conversation.id,textInput);assert.equal(sent.message.deliveryStatus,'accepted');assert.equal(sent.uncertain,false);
  await service.send(advisor,conversation.id,textInput);assert.equal(provider.posts.length,1);
  assert.equal(provider.posts[0].context.message_id,'wamid.integration_inbound_1');assert.equal(provider.posts[0].text.body,`${advisor.name}:\n${textInput.text}`);
  assert.equal(sent.message.author,advisor.name);
  f.advance(1000);await delivery(f,provider.adapter,{wamid:'wamid.integration_sent_1',contact:conversation.contactId,attemptId:provider.posts[0].biz_opaque_callback_data});
  const recovered=await service.reply(advisor,conversation.id,textInput.requestId);assert.equal(recovered.message.deliveryStatus,'read');assert.equal(recovered.message.id,sent.message.id);
  const encoded=JSON.stringify(recovered);for(const secret of ['sessionKey','leaseToken','fingerprint','actorKey','bytes','integration-fixture-private-token'])assert.equal(encoded.includes(secret),false);
  const version=(await f.store.detail(advisor,conversation.id)).conversation.version;
  const documentInput={requestId:randomUUID(),version,text:'Documento de información',attachment:{bytes:pdf,mimeType:'application/pdf',kind:'document',fileName:'informacion.pdf',size:pdf.length,sha256:createHash('sha256').update(pdf).digest('hex')}};
  const document=await service.send(advisor,conversation.id,documentInput);assert.equal(document.message.deliveryStatus,'accepted');assert.equal(provider.uploads.length,1);
  assert.equal(provider.posts.length,2);assert.equal(provider.posts[1].document.id,mediaId);assert.equal(provider.posts[1].document.filename,'informacion.pdf');
  assert.equal(provider.posts[1].document.caption,`${advisor.name}:\n${documentInput.text}`);
  assert.equal(document.message.attachment.url,`/api/crm/${conversation.id}/messages/${document.message.id}/media`);
  const downloaded=await service.media(advisor,conversation.id,document.message.id);assert.deepEqual(Buffer.from(downloaded.bytes),pdf);assert.equal(downloaded.fileName,'informacion.pdf');
  assert.equal(provider.calls.filter(c=>c.method==='GET'&&c.url.pathname.endsWith(`/${mediaId}`)).length,0,'own durable bytes do not require provider download');
  f.advance(1000);await delivery(f,provider.adapter,{wamid:'wamid.integration_sent_2',contact:conversation.contactId,attemptId:provider.posts[1].biz_opaque_callback_data,status:'delivered'});
  const final=await f.store.detail(advisor,conversation.id);assert.equal(final.messages.length,3);assert.equal(final.messages.at(-1).deliveryStatus,'delivered');assert.equal(final.conversation.waitingSince,null);
  assert.equal((await f.list(advisor,{filter:'attended'})).total,1);assert.equal((await f.list()).team.find(a=>a.profileId===10).attended,1);
  await f.act(admin,conversation.id,'assign',{profileId:11});
  await assert.rejects(service.media(advisor,conversation.id,document.message.id),{status:404});
  await assert.rejects(service.send(advisor,conversation.id,{requestId:randomUUID(),version:final.conversation.version,text:'Sin autorización'}),{status:404});
  await assert.rejects(service.reply(advisor,conversation.id,documentInput.requestId),{status:404});
  assert.deepEqual(Buffer.from((await service.media(other,conversation.id,document.message.id)).bytes),pdf);assert.equal(provider.posts.length,2);
});

test('real adapter lost acknowledgement remains durable/uncertain until a signed callback reconciles it without reposting',async t=>{
  const f=await fixture(t),provider=transport(f,{dropAcknowledgement:true}),service=createCrmMessaging(f.store,provider.adapter,scope);
  await f.connect(advisor);await incoming(f,provider.adapter);const pending=(await f.list(admin)).conversations[0];
  assert.equal(pending.assigneeProfileId,null);await f.act(admin,pending.id,'assign',{profileId:10});const c=(await f.store.detail(advisor,pending.id)).conversation;
  const input={requestId:randomUUID(),version:c.version,text:'Respuesta con confirmación pendiente'};
  const result=await service.send(advisor,c.id,input);assert.equal(result.uncertain,true);assert.equal(result.message.deliveryStatus,'uncertain');assert.equal(provider.posts.length,1);
  await service.send(advisor,c.id,input);assert.equal(provider.posts.length,1);
  assert.equal((await service.reply(advisor,c.id,input.requestId)).message.deliveryStatus,'uncertain');
  f.advance(1000);await delivery(f,provider.adapter,{wamid:'wamid.integration_recovered_after_drop',contact:c.contactId,attemptId:provider.posts[0].biz_opaque_callback_data,status:'delivered'});
  const recovered=await service.reply(advisor,c.id,input.requestId);assert.equal(recovered.uncertain,false);assert.equal(recovered.message.deliveryStatus,'delivered');
  await service.send(advisor,c.id,input);assert.equal(provider.posts.length,1);
  assert.equal((await f.store.detail(advisor,c.id)).messages.length,2);assert.equal((await f.store.detail(advisor,c.id)).conversation.waitingSince,null);
});
