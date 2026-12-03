import assert from 'node:assert/strict';
import { randomUUID,createHash } from 'node:crypto';
import test from 'node:test';
import {fixture,admin,advisor,other,migration,scope,templates} from './crm-test-helpers.mjs';
import {verifyCrmSchema} from '../scripts/verify-crm-schema.mjs';
async function assignFirst(f,actor=advisor){await f.store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});const c=(await f.list()).conversations[0];return (await f.act(admin,c.id,'assign',{profileId:actor.profileId})).conversation;}

test('additive migration is repeatable and real PostgreSQL enforces uniqueness/foreign keys/checks',async t=>{
  const f=await fixture(t);await f.db.exec(migration);assert.equal(await f.store.schemaReady(),true);
  assert.deepEqual(await verifyCrmSchema(f.db),{tables:16,triggers:3});
  await f.db.exec(`ALTER TABLE "CrmConversation" DROP COLUMN "customName"`);
  assert.equal(await f.store.schemaReady(),false);await assert.rejects(f.list(),{code:'SCHEMA_REQUIRED'});
  await f.db.exec(migration);assert.equal(await f.store.schemaReady(),true);assert.deepEqual(await verifyCrmSchema(f.db),{tables:16,triggers:3});
  await assert.rejects(f.db.query(`INSERT INTO "CrmAdvisor"("profileId") VALUES(999)`));
  await assert.rejects(f.db.query(`INSERT INTO "CrmConversation"(scope,"phoneNumberId","wabaId","contactId",name,status) VALUES('s','p','w','c','x','open')`));
  await assert.rejects(f.db.query(`INSERT INTO "CrmRoundRobin"(id) VALUES(2)`));
  assert.equal((await f.list()).total,0);
  await f.db.query(`INSERT INTO "CrmAudit"("actorKey",action) VALUES('system','TEST')`);
  await assert.rejects(f.db.query(`UPDATE "CrmAudit" SET action='changed'`));await assert.rejects(f.db.query(`DELETE FROM "CrmAudit"`));
});
test('concurrent inbound retries persist one pending conversation/message; only explicit assignment establishes a sticky owner',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);
  const first=f.inbound();await Promise.all(Array.from({length:4},()=>f.ingest([first])));
  await f.ingest([f.inbound('573000000002'),f.inbound('573000000003')]);
  const rows=(await f.list()).conversations.sort((a,b)=>a.contactId.localeCompare(b.contactId));
  assert.deepEqual(rows.map(c=>c.assigneeProfileId),[null,null,null]);
  await f.act(admin,rows[0].id,'assign',{profileId:10});await f.act(admin,rows[1].id,'assign',{profileId:11});await f.act(admin,rows[2].id,'assign',{profileId:10});
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmMessage"`)).rows[0].n,3);
  await f.store.presence(advisor,{available:false});await f.ingest([f.inbound(first.from)]);
  const again=(await f.list()).conversations.find(c=>c.contactId===first.from);assert.equal(again.id,rows[0].id);assert.equal(again.assigneeProfileId,10);
  const restarted=(await f.list(advisor)).conversations;assert.equal(restarted.length,2);assert.ok(restarted.every(c=>c.assigneeProfileId===10));
});
test('presence never drains pending work, and disabled/logged-out/inactive advisors cannot self-enrol',async t=>{
  const f=await fixture(t);await f.ingest([f.inbound()]);assert.equal((await f.list()).metrics.unassigned,1);assert.equal((await f.list(advisor)).total,0);
  await assert.rejects(f.store.presence(advisor,{available:true}),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmAdvisor"`)).rows[0].n,0);
  await f.connect(advisor);assert.equal((await f.list()).metrics.unassigned,1);
  f.advance(91000);await f.ingest([f.inbound('573000000002')]);assert.equal((await f.list()).metrics.unassigned,2);
  await f.store.presence(advisor,{available:true});assert.equal((await f.list()).metrics.unassigned,2);
  await f.store.setAdvisor(admin,{profileId:10,enabled:false});await f.ingest([f.inbound('573000000003')]);assert.equal((await f.list()).metrics.unassigned,3);
  await f.store.setAdvisor(admin,{profileId:10,enabled:true});await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"=NULL WHERE id=10`);
  await f.ingest([f.inbound('573000000004')]);assert.equal((await f.list()).metrics.unassigned,4);
  await assert.rejects(f.store.presence(advisor,{available:true}),{status:401});
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='advisor-a-session',activo=false WHERE id=10`);
  await f.ingest([f.inbound('573000000005')]);assert.equal((await f.list()).metrics.unassigned,5);
});
test('advisor cannot read another inbox, mutate assignment or access a reassigned conversation/media',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.store.setAdvisor(admin,{profileId:11,enabled:true});const bytes=Buffer.from('%PDF-1.4\n%%EOF');
  await f.ingest([f.inbound()]);const c=await assignFirst(f);
  await assert.rejects(f.store.detail(other,c.id),{status:404});await assert.rejects(f.list(advisor,{assigneeProfileId:11}),{status:403});
  await assert.rejects(f.act(advisor,c.id,'assign',{profileId:11}),{status:403});
  const queued=await f.store.queueReply(advisor,c.id,{version:c.version,requestId:randomUUID(),text:'Documento',attachment:{kind:'document',mimeType:'application/pdf',fileName:'prueba.pdf',bytes,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}});
  const persisted=await f.store.media(advisor,c.id,queued.messageId);assert.deepEqual(Buffer.from(persisted.bytes),bytes);
  await f.act(admin,c.id,'assign',{profileId:11});
  await assert.rejects(f.store.detail(advisor,c.id),{status:404});await assert.rejects(f.store.media(advisor,c.id,queued.messageId),{status:404});
  await assert.rejects(f.store.claimReply(advisor,c.id,queued.requestId),{status:404});assert.equal((await f.store.detail(other,c.id)).conversation.assigneeProfileId,11);
});
test('versioned mutations and request ledger preserve notes, tasks, tags and commercial conversion',async t=>{
  const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=await assignFirst(f);
  const change={action:'note',version:c.version,requestId:randomUUID(),text:'Nota persistente'};
  await f.store.mutate(advisor,c.id,change);await f.store.mutate(advisor,c.id,change);
  assert.equal((await f.store.detail(advisor,c.id)).notes.length,1);
  await assert.rejects(f.store.mutate(advisor,c.id,{...change,text:'Diferente'}),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(f.store.mutate(advisor,c.id,{action:'stage',stage:'venta_realizada',version:c.version,requestId:randomUUID()}),{code:'VERSION_CONFLICT'});
  // Preserve an existing freeform tag from before financial-only additions.
  await f.db.query(`UPDATE "CrmConversation" SET tags=ARRAY['Interesado']::text[] WHERE id=$1`,[c.id]);
  await f.act(advisor,c.id,'tags',{tags:['Interesado']});await f.act(advisor,c.id,'task',{text:'Llamar mañana',dueAt:'2026-11-29T15:00:00Z'});
  const task=(await f.store.detail(advisor,c.id)).tasks[0];await f.act(advisor,c.id,'complete_task',{taskId:task.id});
  const version=(await f.store.detail(advisor,c.id)).conversation.version;
  const reply=await f.store.queueReply(advisor,c.id,{version,requestId:randomUUID(),text:'Respuesta confirmada'}),claim=await f.store.claimReply(advisor,c.id,reply.requestId);
  await f.store.beforeSend(advisor,reply.id,claim.reply.leaseToken);await f.store.acceptReply(reply.id,claim.reply.leaseToken,'wamid.stage_conversion');
  await f.act(advisor,c.id,'stage',{stage:'venta_realizada'});const inbox=await f.list();assert.equal(inbox.metrics.sales,1);assert.equal(inbox.team[0].conversion,100);
  assert.ok((await f.store.detail(advisor,c.id)).tasks[0].completedAt);assert.equal(JSON.stringify(inbox).includes('advisor-a-session'),false);
  const requestId=randomUUID();await f.store.saveQuickReply(admin,{title:'Saludo',text:'Hola',requestId});await f.store.saveQuickReply(admin,{title:'Saludo',text:'Hola',requestId});assert.equal((await f.list()).quickReplies.filter(reply=>reply.title==='Saludo').length,1);
  await assert.rejects(f.store.saveQuickReply(advisor,{title:'No autorizado',text:'x',requestId:randomUUID()}),{status:403});
});
test('only a new inbound after closure reopens conversation and keeps owner; stale webhook and echo do not reopen',async t=>{
  const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=await assignFirst(f);f.advance(60000);await f.act(advisor,c.id,'status',{status:'closed'});
  await f.ingest([f.inbound(c.contactId,{timestamp:'2026-11-28T15:00:30Z'})]);assert.equal((await f.store.detail(advisor,c.id)).conversation.status,'closed');
  await f.ingest([],{echoes:[{...f.inbound(c.contactId),to:c.contactId,name:null}]});assert.equal((await f.store.detail(advisor,c.id)).conversation.status,'closed');
  f.advance(1000);await f.ingest([f.inbound(c.contactId)]);const reopened=(await f.store.detail(advisor,c.id)).conversation;assert.equal(reopened.status,'open');assert.equal(reopened.assigneeProfileId,10);
});
test('leased outbox is idempotent; rejects changed conversation/session and never blindly retries ambiguous send',async t=>{
  const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=await assignFirst(f),input={version:c.version,requestId:randomUUID(),text:'Respuesta'};
  const queued=await f.store.queueReply(advisor,c.id,input);assert.equal((await f.store.queueReply(advisor,c.id,input)).id,queued.id);
  await assert.rejects(f.store.queueReply(advisor,c.id,{...input,text:'Distinto'}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(await f.store.getReply(advisor,c.id,randomUUID()),null);
  const a=await f.store.claimReply(advisor,c.id,input.requestId);assert.equal(a.claimed,true);assert.equal((await f.store.claimReply(advisor,c.id,input.requestId)).claimed,false);
  await f.act(advisor,c.id,'note',{text:'Cambio'});await assert.rejects(f.store.beforeSend(advisor,queued.id,a.reply.leaseToken),{code:'VERSION_CONFLICT'});
  await f.store.failReply(queued.id,a.reply.leaseToken,{code:'VERSION_CONFLICT',uncertain:false});
  const current=(await f.store.detail(advisor,c.id)).conversation;const next=await f.store.queueReply(advisor,c.id,{...input,version:current.version,requestId:randomUUID()});const claim=await f.store.claimReply(advisor,c.id,next.requestId);
  await f.store.beforeSend(advisor,next.id,claim.reply.leaseToken);await f.store.failReply(next.id,claim.reply.leaseToken,{code:'TIMEOUT',uncertain:true});
  assert.equal((await f.store.claimReply(advisor,c.id,next.requestId)).claimed,false);assert.equal((await f.store.getReply(advisor,c.id,next.requestId)).status,'uncertain');
  await assert.rejects(f.store.cancelReply(advisor,c.id,next.requestId),{code:'SEND_ALREADY_STARTED'});
  await assert.rejects(f.store.queueReply(advisor,c.id,{...input,version:current.version,requestId:randomUUID()}),{code:'UNRESOLVED_SEND'});
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replacement-session' WHERE id=10`);await assert.rejects(f.store.authorize(advisor),{status:401});
});
test('consulting an expired lease before dispatch marks the attempt definitively unposted', async t => {
  const f = await fixture(t);
  await f.connect();
  await f.ingest([f.inbound()]);
  const conversation = await assignFirst(f);
  const input = {version: conversation.version, requestId: randomUUID(), text: 'Respuesta de prueba'};
  const original = await f.store.queueReply(advisor, conversation.id, input);
  const {reply: claim} = await f.store.claimReply(advisor, conversation.id, input.requestId);

  f.advance(119_999);
  assert.equal((await f.store.getReply(advisor, conversation.id, input.requestId)).status, 'queued');
  f.advance(2);
  const expired = await f.store.getReply(advisor, conversation.id, input.requestId);
  assert.equal(expired.status, 'failed');
  assert.equal(expired.errorCode, 'LEASE_EXPIRED_BEFORE_SEND');
  assert.equal(expired.sendStartedAt, null);
  assert.equal(expired.leaseToken, null);
  await assert.rejects(f.store.beforeSend(advisor, original.id, claim.leaseToken), {code: 'LEASE_EXPIRED'});
  const {messages} = await f.store.detail(advisor, conversation.id);
  assert.equal(messages.find(message => message.id === original.messageId).deliveryStatus, 'failed');
  assert.equal((await f.store.queueReply(advisor, conversation.id, {...input, requestId: randomUUID()})).status, 'queued');
});
test('an expired dispatched attempt stays uncertain while distinct text and a late verified receipt can proceed', async t => {
  const f = await fixture(t);
  await f.connect();
  await f.ingest([f.inbound()]);
  const conversation = await assignFirst(f);
  const input = {version: conversation.version, requestId: randomUUID(), text: 'Primera respuesta'};
  const original = await f.store.queueReply(advisor, conversation.id, input);
  const {reply: claim} = await f.store.claimReply(advisor, conversation.id, input.requestId);
  await f.store.beforeSend(advisor, original.id, claim.leaseToken);
  const distinct = {...input, text: 'Otra consulta', requestId: randomUUID()};

  f.advance(119_999);
  assert.equal((await f.store.getReply(advisor, conversation.id, input.requestId)).status, 'sending');
  await assert.rejects(f.store.queueReply(advisor, conversation.id, distinct), {code: 'UNRESOLVED_SEND'});
  f.advance(2);
  const expired = await f.store.getReply(advisor, conversation.id, input.requestId);
  assert.equal(expired.status, 'uncertain');
  assert.equal(expired.errorCode, 'LEASE_EXPIRED_AFTER_SEND');
  assert.ok(expired.sendStartedAt);
  assert.equal(expired.leaseToken, null);
  assert.equal((await f.store.claimReply(advisor, conversation.id, input.requestId)).claimed, false);
  await assert.rejects(f.store.queueReply(advisor, conversation.id, {...input, requestId: randomUUID()}), {code: 'UNCERTAIN_DUPLICATE'});
  const next = await f.store.queueReply(advisor, conversation.id, distinct);
  assert.notEqual(next.id, original.id);
  assert.equal(next.status, 'queued');

  await f.ingest([], {statuses: [{id: 'wamid.lease_delayed', recipient: conversation.contactId,
    timestamp: f.now().toISOString(), status: 'delivered', errorCodes: [], requestId: original.id}]});
  const reconciled = await f.store.getReply(advisor, conversation.id, input.requestId);
  assert.equal(reconciled.status, 'delivered');
  assert.equal(reconciled.wamid, 'wamid.lease_delayed');
  assert.equal((await f.store.getReply(advisor, conversation.id, distinct.requestId)).status, 'queued');
});
test('recent uncertainty blocks new attempts and the same signed file remains protected after the hold', async t => {
  const f = await fixture(t);
  await f.connect();
  await f.ingest([f.inbound()]);
  const conversation = await assignFirst(f);
  const bytes = Buffer.from('%PDF-1.4\n%%EOF');
  const attachment = {kind: 'document', mimeType: 'application/pdf', fileName: 'archivo.pdf', bytes,
    size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
  const input = {version: conversation.version, requestId: randomUUID(), text: 'Documento de prueba', attachment};
  const original = await f.store.queueReply(advisor, conversation.id, input);
  const {reply: claim} = await f.store.claimReply(advisor, conversation.id, input.requestId);
  await f.store.beforeSend(advisor, original.id, claim.leaseToken);
  await f.store.failReply(original.id, claim.leaseToken, {code: 'TIMEOUT', uncertain: true});

  f.advance(119_999);
  const distinct = {version: conversation.version, text: 'Confirmación por separado', requestId: randomUUID()};
  await assert.rejects(f.store.queueReply(advisor, conversation.id, distinct), {code: 'UNRESOLVED_SEND'});
  f.advance(2);
  await f.ingest([f.inbound(conversation.contactId)]);
  const {conversation: current} = await f.store.detail(advisor, conversation.id);
  await assert.rejects(f.store.queueReply(advisor, conversation.id, {...input, version: current.version, requestId: randomUUID()}),
    {code: 'UNCERTAIN_DUPLICATE'});
  assert.equal((await f.store.queueReply(advisor, conversation.id, {...distinct, version: current.version})).status, 'queued');
});
test('the current owner can send a distinct reply after an old owner’s dispatched attempt expires', async t => {
  const f = await fixture(t);
  await f.connect(advisor);
  await f.connect(other);
  await f.ingest([f.inbound()]);
  const conversation = await assignFirst(f);
  const input = {version: conversation.version, requestId: randomUUID(), text: 'Respuesta anterior'};
  const original = await f.store.queueReply(advisor, conversation.id, input);
  const {reply: claim} = await f.store.claimReply(advisor, conversation.id, input.requestId);
  await f.store.beforeSend(advisor, original.id, claim.leaseToken);
  const {conversation: reassigned} = await f.act(admin, conversation.id, 'assign', {profileId: other.profileId});
  const distinct = {version: reassigned.version, requestId: randomUUID(), text: 'Respuesta del nuevo asesor'};

  await assert.rejects(f.store.getReply(advisor, conversation.id, input.requestId), {status: 404});
  await assert.rejects(f.store.queueReply(other, conversation.id, distinct), {code: 'UNRESOLVED_SEND'});
  f.advance(120_001);
  const next = await f.store.queueReply(other, conversation.id, distinct);
  assert.equal(next.authorName, other.name);
  const {messages} = await f.store.detail(other, conversation.id);
  assert.equal(messages.find(message => message.id === original.messageId).deliveryStatus, 'uncertain');
});
test('verified delivery reconciles uncertain sends; failed callbacks never count as response or erase waiting',async t=>{
  const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=await assignFirst(f);
  f.advance(30000);
  const q=await f.store.queueReply(advisor,c.id,{version:c.version,requestId:randomUUID(),text:'Respuesta'}),claim=await f.store.claimReply(advisor,c.id,q.requestId);await f.store.beforeSend(advisor,q.id,claim.reply.leaseToken);
  const receipt={id:'wamid.outbound_test',recipient:c.contactId,timestamp:f.now().toISOString(),status:'failed',errorCodes:[131026],requestId:q.id};await f.ingest([],{statuses:[receipt]});
  let inbox=await f.list();assert.equal(inbox.metrics.attended,0);assert.equal(inbox.team[0].averageResponseSeconds,null);assert.ok((await f.store.detail(advisor,c.id)).conversation.waitingSince);
  assert.equal(inbox.team[0].activeAssigned,1);assert.equal(inbox.team[0].unansweredAssigned,1);
  await f.ingest([],{statuses:[{...receipt,status:'sent',timestamp:'2026-11-28T15:00:10Z',errorCodes:[]}]});assert.equal((await f.store.getReply(advisor,c.id,q.requestId)).status,'failed');assert.equal((await f.list()).metrics.attended,0);
  f.advance(30000);await f.ingest([],{statuses:[{...receipt,status:'delivered',timestamp:f.now().toISOString(),errorCodes:[]}]});
  inbox=await f.list();assert.equal(inbox.metrics.attended,1);assert.equal(inbox.team[0].averageResponseSeconds,30);assert.equal((await f.store.detail(advisor,c.id)).conversation.waitingSince,null);
  assert.equal(inbox.team[0].activeAssigned,1);assert.equal(inbox.team[0].unansweredAssigned,0);
  await f.ingest([],{statuses:[{...receipt,status:'read',timestamp:f.now().toISOString(),errorCodes:[]}]});assert.equal((await f.store.getReply(advisor,c.id,q.requestId)).status,'read');
  await assert.rejects(f.ingest([],{statuses:[{...receipt,recipient:'573999999999'}]}),{code:'RECIPIENT_MISMATCH'});
  await assert.rejects(f.store.ingest({scope:{...scope,wabaId:'44000000000001'},messages:[],statuses:[],ignored:0}),{code:'SCOPE_MISMATCH'});
});
test('new inbound remains unanswered after delayed ACK or historical business echo; later failed/success transitions restore metrics',async t=>{
  const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=await assignFirst(f);f.advance(30000);
  const q=await f.store.queueReply(advisor,c.id,{version:c.version,requestId:randomUUID(),text:'Respuesta anterior'}),claim=await f.store.claimReply(advisor,c.id,q.requestId);await f.store.beforeSend(advisor,q.id,claim.reply.leaseToken);
  f.advance(30000);const latest=f.inbound();await f.ingest([latest]);f.advance(30000);await f.store.acceptReply(q.id,claim.reply.leaseToken,'wamid.delayed_ack');
  assert.equal((await f.store.detail(advisor,c.id)).conversation.waitingSince,latest.timestamp);assert.equal((await f.list()).team[0].averageResponseSeconds,30);
  await f.ingest([],{echoes:[{...f.inbound(c.contactId,{timestamp:'2026-11-28T15:00:40Z'}),to:c.contactId,name:null}]});assert.equal((await f.store.detail(advisor,c.id)).conversation.waitingSince,latest.timestamp);
  const receipt={id:'wamid.delayed_ack',recipient:c.contactId,timestamp:f.now().toISOString(),status:'failed',errorCodes:[131026],requestId:q.id};await f.ingest([],{statuses:[receipt]});assert.equal((await f.list()).team[0].averageResponseSeconds,null);
  f.advance(1000);await f.ingest([],{statuses:[{...receipt,status:'delivered',timestamp:f.now().toISOString(),errorCodes:[]}]});assert.equal((await f.list()).team[0].averageResponseSeconds,30);assert.equal((await f.store.detail(advisor,c.id)).conversation.waitingSince,latest.timestamp);
});
test('closed unassigned conversations stay closed after historical inbound even with an available advisor',async t=>{
  const f=await fixture(t);await f.ingest([f.inbound()]);const c=(await f.list()).conversations[0];f.advance(30000);await f.act(admin,c.id,'status',{status:'closed'});await f.connect();
  await f.ingest([f.inbound(c.contactId,{timestamp:'2026-11-28T15:00:10Z'})]);const detail=await f.store.detail(admin,c.id);assert.equal(detail.conversation.status,'closed');assert.equal(detail.conversation.assigneeProfileId,null);
  f.advance(1000);await f.ingest([f.inbound(c.contactId)]);assert.equal((await f.store.detail(admin,c.id)).conversation.assigneeProfileId,null);
});
test('business scoped aliases bind one verified phone and reject identity conflicts',async t=>{
  const f=await fixture(t);const bsuid='CO.TEST1234567890';await f.ingest([f.inbound('573000000001',{userId:bsuid})]);
  await assert.rejects(f.ingest([f.inbound('573000000002',{userId:bsuid})]),{code:'IDENTITY_CONFLICT'});assert.equal((await f.list()).total,1);
});
test('session, profile role, site membership and site activation are revalidated inside transactions',async t=>{
  const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=await assignFirst(f);
  await f.db.query(`DELETE FROM "PerfilVendedorSede" WHERE "perfilVendedorId"=10`);await assert.rejects(f.store.detail(advisor,c.id),{status:403});
  await f.db.query(`INSERT INTO "PerfilVendedorSede"("perfilVendedorId","sedeId") VALUES(10,1)`);await f.db.query(`UPDATE "PerfilVendedor" SET tipo='FACTURADOR' WHERE id=10`);await assert.rejects(f.store.authorize(advisor),{status:403});
  await f.db.query(`UPDATE "PerfilVendedor" SET tipo='VENDEDOR' WHERE id=10`);await f.db.query(`UPDATE "Sede" SET activa=false WHERE id=1`);await assert.rejects(f.store.detail(advisor,c.id),{status:403});
});
test('approved template snapshot persists and may send outside 24h; free text and tampered snapshots remain blocked',async t=>{
  const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=await assignFirst(f);f.advance(86400001);await f.refreshSessions();
  await assert.rejects(f.store.queueReply(advisor,c.id,{version:c.version,requestId:randomUUID(),text:'Fuera de ventana'}),{code:'WINDOW_CLOSED'});
  const definition=templates.readMetaManualTemplate({id:'55000000000001',name:'seguimiento_conectamos',language:'es_CO',status:'APPROVED',category:'UTILITY',components:[{type:'BODY',text:'Hola {{1}}, su solicitud está en seguimiento.'}]});
  const snapshot={definition,parameters:{'body:1':'Cliente'}},text=templates.compileMetaTemplate(snapshot).text;
  await assert.rejects(f.store.queueReply(advisor,c.id,{version:c.version,requestId:randomUUID(),text:'Distinto',template:snapshot}));
  const q=await f.store.queueReply(advisor,c.id,{version:c.version,requestId:randomUUID(),text,template:snapshot});assert.deepEqual(q.template,snapshot);
  const claim=await f.store.claimReply(advisor,c.id,q.requestId);await f.store.beforeSend(advisor,q.id,claim.reply.leaseToken);await f.store.acceptReply(q.id,claim.reply.leaseToken,'wamid.approved_template');assert.equal((await f.store.detail(advisor,c.id)).messages.at(-1).text,text);
});
