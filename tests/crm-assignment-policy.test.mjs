import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import test from 'node:test';
import {fixture,scope,admin,advisor,other,auditor,directAuditor} from './crm-test-helpers.mjs';

// Deliberately call real ingest directly: fixtures must never hide an assignment.
const ingest=(f,messages,extra={})=>f.store.ingest({scope,messages,statuses:[],ignored:0,...extra});
const add=(f,actor=advisor)=>f.store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});
async function create(f,contact='573000000001',owner=null){
  await ingest(f,[f.inbound(contact)]);
  const c=(await f.db.query(`SELECT id FROM "CrmConversation" WHERE "contactId"=$1`,[contact])).rows[0];
  if(owner)await f.act(admin,c.id,'assign',{profileId:owner.profileId});
  return (await f.store.detail(admin,c.id)).conversation;
}
async function accepted(f,c,actor=advisor){
  const row=await f.store.queueReply(actor,c.id,{version:c.version,requestId:randomUUID(),text:'Atención confirmada'}),claim=await f.store.claimReply(actor,c.id,row.requestId);
  await f.store.beforeSend(actor,row.id,claim.reply.leaseToken);await f.store.acceptReply(row.id,claim.reply.leaseToken,`wamid.policy_${row.id}`);return row;
}

test('new inbound, presence and adding members never auto-assign or drain pending conversations',async t=>{
  const f=await fixture(t);assert.equal((await f.list()).team.length,0);
  await ingest(f,Array.from({length:100},(_,i)=>f.inbound(`5738100${String(i).padStart(5,'0')}`)));
  await add(f);await add(f,other);await Promise.all([f.store.presence(advisor,{available:true}),f.store.presence(advisor,{available:true}),f.store.presence(other,{available:true})]);
  const rows=(await f.db.query(`SELECT status,"assigneeProfileId" FROM "CrmConversation"`)).rows;
  assert.equal(rows.length,100);assert.ok(rows.every(c=>c.status==='pending'&&c.assigneeProfileId===null));
  assert.equal((await f.list(advisor)).total,0);assert.equal((await f.list(other)).total,0);assert.equal((await f.list()).metrics.unassigned,100);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmAudit" WHERE action='ROUND_ROBIN_ASSIGNED'`)).rows[0].n,0);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmAdvisor"`)).rows[0].n,2);
});

test('administrators and auditors manage membership and manually assign every inbox; quick replies remain administrator only',async t=>{
  const f=await fixture(t);await add(f);await add(f,other);const a=await create(f),b=await create(f,'573000000002');
  for(const manager of [auditor,directAuditor]){
    const inbox=await f.list(manager);assert.equal(inbox.total,2);assert.equal(inbox.actor.role,'auditor');assert.equal(inbox.actor.canManageAdvisors,true);assert.equal(inbox.actor.canManageQuickReplies,false);
    await f.act(manager,a.id,'assign',{profileId:10});await f.act(manager,b.id,'assign',{profileId:11});
    const removed=await f.store.setAdvisor(manager,{profileId:10,enabled:false});assert.equal(removed.unassignedCount,1);assert.equal((await f.store.detail(manager,a.id)).conversation.assigneeProfileId,null);
    const added=await f.store.setAdvisor(manager,{profileId:10,enabled:true});assert.ok(added.team.some(entry=>entry.profileId===10));await f.act(manager,a.id,'assign',{profileId:10});
    await assert.rejects(f.store.saveQuickReply({...manager,role:'admin'},{title:'Sin permiso',text:'Texto',requestId:randomUUID()}),{status:403});
  }
  await assert.rejects(f.act(advisor,a.id,'assign',{profileId:11}),{status:403});await f.act(auditor,a.id,'assign',{profileId:11});
  assert.equal((await f.list(other)).total,2);await assert.rejects(f.store.detail(advisor,a.id),{status:404});
  await f.store.setAdvisor(admin,{profileId:10,enabled:false});assert.equal((await f.list()).team.length,1);
  await f.store.saveQuickReply(admin,{title:'Permitida',text:'Hola',requestId:randomUUID()});
  const quick=(await f.list()).quickReplies[0];await assert.rejects(f.store.deleteQuickReply(auditor,quick.id,randomUUID()),{status:403});
  await assert.rejects(f.list({...advisor,central:true,role:'admin'}),{status:403});
});

test('manual assignment requires active membership and a valid sede, including when the advisor is offline',async t=>{
  const f=await fixture(t),c=await create(f);await assert.rejects(f.act(admin,c.id,'assign',{profileId:10}),{code:'INVALID_ADVISOR'});
  await add(f);assert.equal((await f.list()).team[0].online,false);await f.act(admin,c.id,'assign',{profileId:10});
  assert.equal((await f.store.detail(advisor,c.id)).conversation.assigneeProfileId,10);
  await f.db.query(`UPDATE "PerfilVendedor" SET activo=false WHERE id=11`);await assert.rejects(add(f,other),{status:404});
  await assert.rejects(f.act(admin,c.id,'assign',{profileId:11}),{code:'INVALID_ADVISOR'});
  await f.db.query(`UPDATE "PerfilVendedor" SET activo=true WHERE id=11`);await add(f,other);await f.db.query(`DELETE FROM "PerfilVendedorSede" WHERE "perfilVendedorId"=11`);
  await assert.rejects(f.act(admin,c.id,'assign',{profileId:11}),{code:'INVALID_ADVISOR'});
});

test('returning clients preserve their valid manual owner while offline and webhook retries stay unique',async t=>{
  const f=await fixture(t);await add(f);await add(f,other);const c=await create(f,'573000000001',advisor),pending=await create(f,'573000000002');
  await f.store.presence(advisor,{available:false});await f.store.presence(other,{available:true});
  const message=f.inbound(c.contactId);await Promise.all([ingest(f,[message]),ingest(f,[message]),ingest(f,[message])]);
  const returned=(await f.store.detail(advisor,c.id)).conversation;assert.equal(returned.assigneeProfileId,10);assert.equal(returned.status,'open');
  const untouched=(await f.store.detail(admin,pending.id)).conversation;assert.equal(untouched.assigneeProfileId,null);assert.equal(untouched.status,'pending');
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmMessage" WHERE wamid=$1`,[message.id])).rows[0].n,1);
});

test('removal makes open chats pending, preserves users and closed authors, and forbids self-rejoining',async t=>{
  const f=await fixture(t);await add(f);await add(f,other);const open=await create(f,'573000000001',advisor),closed=await create(f,'573000000002',advisor);
  const sent=await accepted(f,closed);await f.act(advisor,closed.id,'status',{status:'closed'});
  const removed=await f.store.setAdvisor(admin,{profileId:10,enabled:false});assert.equal(removed.unassignedCount,1);
  const current=(await f.store.detail(admin,open.id)).conversation;assert.equal(current.status,'pending');assert.equal(current.assigneeProfileId,null);
  assert.equal((await f.list()).team.some(a=>a.profileId===10),false);assert.equal((await f.db.query(`SELECT activo FROM "PerfilVendedor" WHERE id=10`)).rows[0].activo,true);
  const history=await f.store.detail(advisor,closed.id);assert.equal(history.permissions.manage,false);assert.equal(history.messages.find(m=>m.id===sent.messageId).author,'Asesor A');
  await assert.rejects(f.store.detail(advisor,open.id),{status:404});await assert.rejects(f.store.presence(advisor,{available:true}),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  await assert.rejects(f.store.queueReply(advisor,closed.id,{version:history.conversation.version,requestId:randomUUID(),text:'Retirado'}),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  await assert.rejects(f.act(advisor,closed.id,'stage',{stage:'en_atencion'}),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  await assert.rejects(f.store.setAdvisor({...advisor,central:true,role:'admin'},{profileId:10,enabled:true}),{status:403});
  assert.equal((await f.store.setAdvisor(admin,{profileId:10,enabled:false})).unassignedCount,0);
  await f.act(auditor,closed.id,'status',{status:'open'});
  const reopened=(await f.store.detail(admin,closed.id)).conversation;assert.equal(reopened.status,'pending');assert.equal(reopened.assigneeProfileId,null);
  await assert.rejects(f.store.detail(advisor,closed.id),{status:404});
  await f.act(auditor,open.id,'assign',{profileId:11});assert.equal((await f.store.detail(other,open.id)).conversation.assigneeProfileId,11);
});

test('reopening a retired or inactive historical owner leaves the conversation pending without a replacement',async t=>{
  for(const mode of ['retired','inactive']){
    const f=await fixture(t);await add(f);await add(f,other);const c=await create(f,'573000000001',advisor);
    f.advance(1000);await f.act(advisor,c.id,'status',{status:'closed'});
    if(mode==='retired')await f.store.setAdvisor(admin,{profileId:10,enabled:false});else await f.db.query(`UPDATE "PerfilVendedor" SET activo=false WHERE id=10`);
    f.advance(1000);await ingest(f,[f.inbound(c.contactId)]);const reopened=(await f.store.detail(admin,c.id)).conversation;
    assert.equal(reopened.status,'pending');assert.equal(reopened.assigneeProfileId,null);assert.equal((await f.list(other)).total,0);
    if(mode==='retired')await assert.rejects(f.store.detail(advisor,c.id),{status:404});
  }
});

test('removal cancels leased unsent media and its auxiliary but preserves posted/uncertain attempts and author snapshots',async t=>{
  const f=await fixture(t);await add(f);await add(f,other);
  const queued=await create(f,'573000000001',advisor),sending=await create(f,'573000000002',advisor),uncertain=await create(f,'573000000003',advisor);
  const bytes=Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00fixture');
  const media=await f.store.queueReply(advisor,queued.id,{version:queued.version,requestId:randomUUID(),text:'',attachment:{kind:'audio',mimeType:'audio/mpeg',fileName:'prueba.mp3',bytes,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}});
  const lease=await f.store.claimReply(advisor,queued.id,media.requestId);assert.equal(lease.claimed,true);const posted=[];
  for(const c of [sending,uncertain]){
    const row=await f.store.queueReply(advisor,c.id,{version:c.version,requestId:randomUUID(),text:'Respuesta original'}),claim=await f.store.claimReply(advisor,c.id,row.requestId);
    await f.store.beforeSend(advisor,row.id,claim.reply.leaseToken);posted.push(row);
    if(c===uncertain)await f.store.failReply(row.id,claim.reply.leaseToken,{code:'ACK_PENDING',uncertain:true});
  }
  assert.equal((await f.store.setAdvisor(admin,{profileId:10,enabled:false})).unassignedCount,3);
  const rows=(await f.db.query(`SELECT id,status,"errorCode","authorName",text FROM "CrmReply"`)).rows,unsent=rows.filter(row=>!posted.some(p=>p.id===row.id));
  assert.equal(unsent.length,2);assert.ok(unsent.every(row=>row.status==='failed'&&row.errorCode==='ADVISOR_REMOVED'));
  assert.equal(rows.find(row=>row.id===posted[0].id).status,'sending');assert.equal(rows.find(row=>row.id===posted[1].id).status,'uncertain');
  assert.ok(rows.every(row=>row.authorName==='Asesor A'));assert.ok(rows.filter(row=>row.text).every(row=>row.text.startsWith('Asesor A:')));
  await assert.rejects(f.store.beforeSend(advisor,media.id,lease.reply.leaseToken),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  await f.act(auditor,queued.id,'assign',{profileId:11});const c=(await f.store.detail(other,queued.id)).conversation;
  await f.store.queueReply(other,c.id,{version:c.version,requestId:randomUUID(),text:'Nueva atención'});
  for(const [index,row] of posted.entries()){
    const contact=(await f.db.query(`SELECT "contactId" FROM "CrmConversation" WHERE id=$1`,[row.conversationId])).rows[0].contactId;
    const event={id:`wamid.retired_${index}`,requestId:row.id,recipient:contact,timestamp:f.now().toISOString(),status:'delivered',errorCodes:[]};
    await ingest(f,[],{statuses:[event]});await ingest(f,[],{statuses:[event]});
    assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmMessage" WHERE wamid=$1`,[event.id])).rows[0].n,1);
    assert.equal((await f.db.query(`SELECT "authorName" FROM "CrmReply" WHERE id=$1`,[row.id])).rows[0].authorName,'Asesor A');
    assert.equal((await f.store.detail(admin,row.conversationId)).conversation.assigneeProfileId,null);
  }
});

test('candidates and active roster are distinct; stale administrative public fields never elevate a changed role',async t=>{
  const f=await fixture(t),profileAdmin={...auditor,profileId:13,key:'profile:13',name:'Admin de perfil',role:'admin',sessionKey:'admin-profile-session'};
  const initial=await f.list(admin);assert.equal(initial.team.length,0);assert.deepEqual(initial.advisorCandidates.map(a=>a.profileId).sort(),[10,11]);
  await add(f);const after=await f.list(admin);assert.deepEqual(after.team.map(a=>a.profileId),[10]);assert.deepEqual(after.advisorCandidates.map(a=>a.profileId),[11]);
  const auditView=await f.list(auditor);assert.deepEqual(auditView.advisorCandidates.map(a=>a.profileId),[11]);assert.deepEqual(auditView.team.map(a=>a.profileId),[10]);
  assert.deepEqual((await f.list(advisor)).advisorCandidates,[]);
  await f.db.query(`UPDATE "PerfilVendedor" SET tipo='AUDITOR' WHERE id=13`);assert.equal((await f.list(profileAdmin)).actor.role,'auditor');
  await f.store.setAdvisor(profileAdmin,{profileId:11,enabled:true});
  await assert.rejects(f.store.saveQuickReply(profileAdmin,{title:'Sin permiso',text:'Texto',requestId:randomUUID()}),{status:403});
  await f.db.query(`UPDATE "PerfilVendedor" SET tipo='VENDEDOR' WHERE id=13`);
  await assert.rejects(f.store.setAdvisor(profileAdmin,{profileId:11,enabled:false}),{status:403});
  await f.db.query(`UPDATE "Usuario" SET "activeSessionKey"='replacement' WHERE id=3`);await assert.rejects(f.store.authorize(directAuditor),{status:401});
});

test('commercial conversion remains historical reporting and never controls assignment',async t=>{
  const f=await fixture(t);await add(f);await add(f,other);const c=await create(f,'573000000001',advisor);
  await accepted(f,c);await f.act(auditor,c.id,'stage',{stage:'venta_realizada'});
  let entry=(await f.list()).team.find(a=>a.profileId===10);assert.equal(entry.attended,1);assert.equal(entry.sales,1);assert.equal(entry.conversion,100);
  const pending=await create(f,'573000000002');assert.equal(pending.assigneeProfileId,null);await f.act(auditor,pending.id,'assign',{profileId:11});
  assert.equal((await f.store.detail(other,pending.id)).conversation.assigneeProfileId,11);
  await f.act(auditor,c.id,'assign',{profileId:11});entry=(await f.list()).team.find(a=>a.profileId===10);assert.equal(entry.sales,1);
  assert.equal((await f.list()).team.find(a=>a.profileId===11).sales,0);f.advance(31*86400000);await f.refreshSessions();
  entry=(await f.list()).team.find(a=>a.profileId===10);assert.equal(entry.attended,0);assert.equal(entry.sales,0);
});
