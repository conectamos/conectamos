import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createJiti} from 'jiti';
import path from 'node:path';
import {fixture,createCrmStore,adapter,root,scope,admin,advisor,other,auditor,migration,templates} from './crm-test-helpers.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {CRM_ADVISOR_WELCOME_TEXT,CRM_PURCHASE_THANKS_TEXT,CRM_WELCOME_QUICK_REPLY_ID,CRM_THANKS_QUICK_REPLY_ID,renderCrmQuickReply}=await jiti.import('../lib/crm-quick-replies.ts');
const {readCrmReply}=await jiti.import('../lib/crm-http.ts');
const exactWelcome='¡Hola! 👋 Gracias por comunicarse con CONECTAMOS.\n\nMi nombre es {nombre_asesor} y será un gusto atenderle y brindarle la mejor asesoría.\n\n📱 ¿En qué podemos ayudarle hoy?';
const exactThanks='¡Gracias por elegirnos! ❤️\n\nEn *CONECTAMOS* estamos felices de haber sido parte de tu compra.\n\nSoy *{nombre_asesor}* y ha sido un placer atenderte. Recuerda que puedes contar con nosotros siempre que lo necesites.\n\n¡Esperamos verte pronto! 📱\n\n*CONECTAMOS*\nConectamos con tu mundo y lo solucionamos.';
async function setup(t){
  const f=await fixture(t),policy=createCrmStore(adapter(f.db),{now:f.now,scope,advisorWelcomeRequired:true}),baseline=createCrmStore(adapter(f.db),{now:f.now,scope,advisorWelcomeRequired:false});
  await f.store.setAdvisor(admin,{profileId:10,enabled:true});await f.ingest([f.inbound()]);const pending=(await f.list()).conversations[0];
  const c=(await f.act(admin,pending.id,'assign',{profileId:10})).conversation;
  const input=(text,extra={})=>({version:c.version,requestId:randomUUID(),text,...extra});
  const accept=async(store,row,wmid='wamid.welcome_fixture')=>{const claim=await store.claimReply(advisor,c.id,row.requestId);await store.beforeSend(advisor,row.id,claim.reply.leaseToken);return store.acceptReply(row.id,claim.reply.leaseToken,wmid);};
  return {...f,policy,baseline,c,input,accept};
}

test('approved quick reply seeds preserve exact user text, formatting and placeholder, without overwriting later edits',async t=>{
  const f=await setup(t),replies=(await f.list()).quickReplies;
  assert.equal(CRM_ADVISOR_WELCOME_TEXT,exactWelcome);assert.equal(CRM_PURCHASE_THANKS_TEXT,exactThanks);
  assert.equal(replies.find(r=>r.id===CRM_WELCOME_QUICK_REPLY_ID).text,exactWelcome);
  assert.equal(replies.find(r=>r.id===CRM_THANKS_QUICK_REPLY_ID).text,exactThanks);
  assert.equal(replies.find(r=>r.id===CRM_WELCOME_QUICK_REPLY_ID).title,'Bienvenida');
  assert.equal(replies.find(r=>r.id===CRM_THANKS_QUICK_REPLY_ID).title,'Agradecimiento por compra');
  assert.equal(renderCrmQuickReply('Hola {nombre_asesor} / {nombre_asesor}','  Jose\u0301\n Asesor '),'Hola José Asesor / José Asesor');
  assert.equal(renderCrmQuickReply('Hola {nombre_asesor}',"Agente $& $'"),"Hola Agente $& $'");
  await f.store.saveQuickReply(admin,{id:CRM_THANKS_QUICK_REPLY_ID,title:'Agradecimiento por compra',text:'Texto editado por administración',requestId:randomUUID()});
  await f.db.exec(migration);assert.equal((await f.list()).quickReplies.find(r=>r.id===CRM_THANKS_QUICK_REPLY_ID).text,'Texto editado por administración');
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CrmQuickReply" WHERE id=ANY($1::uuid[])`,[[CRM_WELCOME_QUICK_REPLY_ID,CRM_THANKS_QUICK_REPLY_ID]])).rows[0].n,2);
});

test('required welcome is a visible human action only for an active advisor; new text/files cannot bypass it',async t=>{
  const f=await setup(t),detail=await f.policy.detail(advisor,f.c.id);
  assert.deepEqual(detail.welcome,{text:renderCrmQuickReply(exactWelcome,advisor.name)});
  assert.equal((await f.baseline.detail(advisor,f.c.id)).welcome,null);
  assert.equal((await f.policy.detail(admin,f.c.id)).welcome,null);assert.equal((await f.policy.detail(auditor,f.c.id)).welcome,null);
  await assert.rejects(f.policy.queueReply(advisor,f.c.id,f.input('Una respuesta distinta')),{code:'WELCOME_REQUIRED'});
  const bytes=Buffer.from('%PDF-1.7\nwelcome-test\n%%EOF');
  await assert.rejects(f.policy.queueReply(advisor,f.c.id,f.input('',{attachment:{kind:'document',mimeType:'application/pdf',fileName:'prueba.pdf',bytes,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}})),{code:'WELCOME_REQUIRED'});
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM "CrmReply"')).rows[0].n,0);
  assert.equal((await f.policy.detail(advisor,f.c.id)).messages.length,1);
  await f.act(admin,f.c.id,'status',{status:'closed'});await f.store.setAdvisor(admin,{profileId:10,enabled:false});
  const historical=await f.policy.detail(advisor,f.c.id);assert.equal(historical.permissions.manage,false);assert.equal(historical.welcome,null);
});

test('browser multipart welcome unlocks a JPEG and the purchase thank-you for an assigned advisor', async t => {
  const f = await setup(t);

  async function parseDraft(text, file) {
    const detail = await f.policy.detail(advisor, f.c.id);
    const form = new FormData();
    form.set('requestId', randomUUID());
    form.set('version', String(detail.conversation.version));
    form.set('text', text);
    if (file) form.set('file', file);
    return readCrmReply(new Request('https://conectamos.test/messages', { method: 'POST', body: form }));
  }

  const detail = await f.policy.detail(advisor, f.c.id);
  const welcomeInput = await parseDraft(detail.welcome.text);
  assert.match(welcomeInput.text, /\r\n\r\n/);
  const welcome = await f.policy.queueReply(advisor, f.c.id, welcomeInput);
  assert.equal(welcome.authorName, advisor.name);
  assert.equal(welcome.text.replaceAll('\r\n', '\n'), `${advisor.name}:\n${detail.welcome.text}`);
  assert.equal((await f.policy.queueReply(advisor, f.c.id, welcomeInput)).id, welcome.id);
  await f.accept(f.policy, welcome);

  const jpeg = Uint8Array.from([255, 216, 255, 17, 18, 19, 255, 217]);
  const photoInput = await parseDraft('', new File([jpeg], 'foto.jpg', { type: 'image/jpeg' }));
  const photo = await f.policy.queueReply(advisor, f.c.id, photoInput);
  assert.equal(photo.authorName, advisor.name);
  assert.equal(photo.text, `${advisor.name}:`);
  assert.equal(photo.attachment?.kind, 'image');
  assert.equal(photoInput.attachment.mimeType, 'image/jpeg');
  assert.deepEqual(photoInput.attachment.bytes, jpeg);
  await f.accept(f.policy, photo, 'wamid.multipart_photo_fixture');

  const thanksText = renderCrmQuickReply(exactThanks, advisor.name);
  const thanks = await f.policy.queueReply(advisor, f.c.id, await parseDraft(thanksText));
  assert.equal(thanks.text.replaceAll('\r\n', '\n'), `${advisor.name}:\n${thanksText}`);
  await f.accept(f.policy, thanks, 'wamid.multipart_thanks_fixture');
  assert.equal((await f.policy.detail(advisor, f.c.id)).welcome, null);
});

test('one durable welcome serializes concurrent requests, keeps the authenticated name on retries and unlocks normal replies after ACK',async t=>{
  const f=await setup(t),input=f.input(exactWelcome),attempts=await Promise.all(Array.from({length:3},()=>f.policy.queueReply(advisor,f.c.id,input)));
  assert.equal(new Set(attempts.map(r=>r.id)).size,1);const welcome=attempts[0];
  assert.equal(welcome.authorName,advisor.name);assert.equal(welcome.text,`${advisor.name}:\n${renderCrmQuickReply(exactWelcome,advisor.name)}`);
  const replay=await f.policy.queueReply({...advisor,name:'Nombre actualizado'},f.c.id,input);assert.equal(replay.text,welcome.text);assert.equal(replay.authorName,advisor.name);
  await assert.rejects(f.policy.queueReply(advisor,f.c.id,{...input,text:'Otro texto'}),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(f.policy.queueReply(advisor,f.c.id,f.input(exactWelcome)),{code:'UNRESOLVED_SEND'});
  await f.accept(f.policy,welcome);assert.equal((await f.policy.detail(advisor,f.c.id)).welcome,null);
  const thanks=await f.policy.queueReply(advisor,f.c.id,f.input(exactThanks));
  assert.equal(thanks.text,`${advisor.name}:\n${renderCrmQuickReply(exactThanks,advisor.name)}`);assert.equal(thanks.text.includes('{nombre_asesor}'),false);
  await f.accept(f.policy,thanks,'wamid.welcome_thanks_fixture');
  await f.act(admin,f.c.id,'status',{status:'closed'});await f.act(admin,f.c.id,'status',{status:'open'});
  await f.store.setAdvisor(admin,{profileId:11,enabled:true});await f.act(admin,f.c.id,'assign',{profileId:11});
  assert.equal((await f.policy.detail(other,f.c.id)).welcome,null);
  const audits=(await f.db.query(`SELECT metadata FROM "CrmAudit" WHERE action='ADVISOR_WELCOME_QUEUED'`)).rows;
  assert.equal(audits.length,1);assert.deepEqual(audits[0].metadata,{replyId:welcome.id});
});

test('a failed welcome remains required, while an uncertain POST cannot be repeated or bypassed with another request',async t=>{
  const f=await setup(t),first=await f.policy.queueReply(advisor,f.c.id,f.input(exactWelcome)),claim=await f.policy.claimReply(advisor,f.c.id,first.requestId);
  await f.policy.failReply(first.id,claim.reply.leaseToken,{code:'PREPOST_FIXTURE',uncertain:false});
  assert.ok((await f.policy.detail(advisor,f.c.id)).welcome);
  const input=f.input(exactWelcome),second=await f.policy.queueReply(advisor,f.c.id,input),next=await f.policy.claimReply(advisor,f.c.id,second.requestId);
  await f.policy.beforeSend(advisor,second.id,next.reply.leaseToken);await f.policy.failReply(second.id,next.reply.leaseToken,{code:'ACK_FIXTURE',uncertain:true});
  assert.equal((await f.policy.queueReply(advisor,f.c.id,input)).status,'uncertain');
  await assert.rejects(f.policy.queueReply(advisor,f.c.id,f.input('No se puede saltar la confirmación')),{code:'UNRESOLVED_SEND'});
  assert.ok((await f.policy.detail(advisor,f.c.id)).welcome);
});

test('historical real outbound and business-app echo prevent a repeated welcome; an auxiliary signature does not',async t=>{
  const f=await setup(t),historic=await f.baseline.queueReply(advisor,f.c.id,f.input('Respuesta histórica'));
  await f.accept(f.baseline,historic);assert.equal((await f.policy.detail(advisor,f.c.id)).welcome,null);
  await f.ingest([f.inbound('573010000002')]);const second=(await f.list()).conversations.find(c=>c.id!==f.c.id);
  await f.act(admin,second.id,'assign',{profileId:10});
  await f.ingest([],{echoes:[{...f.inbound(second.contactId),to:second.contactId,name:null,text:'Respuesta histórica desde el teléfono'}]});
  assert.equal((await f.policy.detail(advisor,second.id)).welcome,null);
  await f.ingest([f.inbound('573010000003')]);const third=(await f.list()).conversations.find(c=>![f.c.id,second.id].includes(c.id));await f.act(admin,third.id,'assign',{profileId:10});
  const bytes=Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00audio-fixture');
  await f.baseline.queueReply(advisor,third.id,{version:(await f.baseline.detail(advisor,third.id)).conversation.version,requestId:randomUUID(),text:'',attachment:{kind:'audio',mimeType:'audio/mpeg',fileName:'prueba.mp3',bytes,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}});
  const [header]=(await f.db.query(`SELECT * FROM "CrmReply" WHERE "conversationId"=$1 AND fingerprint LIKE 'signature:%'`,[third.id])).rows;
  const claim=await f.baseline.claimReply(advisor,third.id,header.requestId);await f.baseline.beforeSend(advisor,header.id,claim.reply.leaseToken);await f.baseline.acceptReply(header.id,claim.reply.leaseToken,'wamid.auxiliary_welcome_fixture');
  assert.ok((await f.policy.detail(advisor,third.id)).welcome);
});

test('legacy persisted attempts replay before welcome policy and retain literal payloads after feature activation',async t=>{
  const f=await setup(t),input=f.input('Hola {nombre_asesor}'),row=await f.baseline.queueReply(advisor,f.c.id,input),legacyText=`${advisor.name}:\nHola {nombre_asesor}`;
  const fingerprint=createHash('sha256').update(JSON.stringify({conversationId:f.c.id,version:input.version,text:legacyText,attachment:null,replyToMessageId:null,template:null})).digest('hex');
  await f.db.query(`UPDATE "CrmReply" SET text=$2,fingerprint=$3 WHERE id=$1`,[row.id,legacyText,fingerprint]);
  await f.db.query(`UPDATE "CrmMessage" SET text=$2 WHERE id=$1`,[row.messageId,legacyText]);
  const replay=await f.policy.queueReply(advisor,f.c.id,input);assert.equal(replay.id,row.id);assert.equal(replay.text,legacyText);
  await f.accept(f.policy,replay);assert.equal((await f.policy.detail(advisor,f.c.id)).welcome,null);
});

test('approved signed templates outside the service window remain valid and welcome never opens the Meta window',async t=>{
  const f=await setup(t);
  const definition=templates.readMetaManualTemplate({id:'77700000000001',name:'retomar_conversacion',status:'APPROVED',language:'es_CO',category:'UTILITY',parameter_format:'POSITIONAL',components:[{type:'BODY',text:'Asesor: {{1}}\nPodemos continuar tu consulta.'}]}),snapshot={definition,parameters:{'body:1':advisor.name}};
  assert.ok(definition);const compiled=templates.compileMetaTemplate(snapshot),input=f.input(compiled.text,{template:snapshot});
  await assert.rejects(f.policy.queueReply(advisor,f.c.id,input),{code:'WELCOME_REQUIRED'});
  f.advance(25*3600000);await f.refreshSessions();
  assert.equal((await f.policy.detail(advisor,f.c.id)).welcome,null);
  await assert.rejects(f.policy.queueReply(advisor,f.c.id,f.input(exactWelcome)),{code:'WINDOW_CLOSED'});
  const queued=await f.policy.queueReply(advisor,f.c.id,input);
  await f.accept(f.policy,queued);f.advance(1000);await f.ingest([f.inbound(f.c.contactId)]);
  assert.equal((await f.policy.detail(advisor,f.c.id)).welcome,null);
});
