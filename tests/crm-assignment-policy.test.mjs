import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {fixture,admin,advisor,other,auditor,directAuditor} from './crm-test-helpers.mjs';

async function training(f,actor,{count=5,sales=0,prefix='5736100'}={}){
  const ids=[];
  for(let i=0;i<count;i++){
    const contact=`${prefix}${String(i).padStart(5,'0')}`;
    await f.ingest([f.inbound(contact)]);
    let conversation=(await f.db.query(`SELECT id FROM "CrmConversation" WHERE "contactId"=$1`,[contact])).rows[0];
    await f.act(admin,conversation.id,'assign',{profileId:actor.profileId});
    conversation=(await f.store.detail(actor,conversation.id)).conversation;
    const reply=await f.store.queueReply(actor,conversation.id,{requestId:randomUUID(),version:conversation.version,text:'Atención confirmada de prueba'});
    const claim=await f.store.claimReply(actor,conversation.id,reply.requestId);
    await f.store.beforeSend(actor,reply.id,claim.reply.leaseToken);
    await f.store.acceptReply(reply.id,claim.reply.leaseToken,`wamid.training_${reply.id}`);
    if(i<sales)await f.act(auditor,conversation.id,'stage',{stage:'venta_realizada'});
    ids.push(conversation.id);
  }
  return ids;
}
async function distribute(f,count=100,prefix='5738100'){
  const messages=Array.from({length:count},(_,i)=>f.inbound(`${prefix}${String(i).padStart(5,'0')}`));
  await f.ingest(messages);
  const rows=(await f.db.query(`SELECT "assigneeProfileId",count(*)::integer AS count FROM "CrmConversation" WHERE "contactId"=ANY($1::text[]) GROUP BY "assigneeProfileId"`,[messages.map(m=>m.from)])).rows;
  return {messages,counts:new Map(rows.map(r=>[r.assigneeProfileId,r.count]))};
}

test('administrators and auditors manage every inbox and assignment; advisor and quick reply enablement remain administrator only',async t=>{
  const f=await fixture(t);await f.ingest([f.inbound(),f.inbound('573000000002')]);
  const pending=(await f.list()).conversations;
  for(const actor of [auditor,directAuditor]){
    const inbox=await f.list(actor);assert.equal(inbox.total,2);assert.equal(inbox.actor.central,true);assert.equal(inbox.actor.role,'auditor');
    assert.equal(inbox.actor.canManageAdvisors,false);assert.equal(inbox.actor.canManageQuickReplies,false);assert.equal(inbox.team.length,2);
    assert.equal((await f.store.detail(actor,pending[0].id)).permissions.assign,true);
    await f.act(actor,pending[0].id,'assign',{profileId:10});
    await f.act(actor,pending[1].id,'assign',{profileId:11});
    assert.equal((await f.list(actor,{assigneeProfileId:11})).total,1);
    await assert.rejects(f.store.setAdvisor({...actor,role:'admin'}, {profileId:10,enabled:true}),{status:403});
    await assert.rejects(f.store.saveQuickReply({...actor,role:'admin'}, {title:'Bloqueada',text:'Sin permiso',requestId:randomUUID()}),{status:403});
  }
  await f.act(auditor,pending[0].id,'assign',{profileId:11});
  assert.equal((await f.list(advisor)).total,0);assert.equal((await f.list(other)).total,2);
  await assert.rejects(f.store.detail(advisor,pending[0].id),{status:404});
  await assert.rejects(f.act(other,pending[0].id,'assign',{profileId:10}),{status:403});
  await f.store.setAdvisor(admin,{profileId:10,enabled:true});
  await f.store.saveQuickReply(admin,{title:'Permitida',text:'Hola',requestId:randomUUID()});
  const quick=(await f.list(auditor)).quickReplies[0];await assert.rejects(f.store.deleteQuickReply(auditor,quick.id,randomUUID()),{status:403});
  await assert.rejects(f.list({...advisor,central:true,role:'admin'}),{status:403});
});

test('transaction role changes revoke administrative capabilities without trusting stale or forged public role fields',async t=>{
  const f=await fixture(t),profileAdmin={...auditor,profileId:13,key:'profile:13',name:'Admin de perfil',role:'admin',sessionKey:'admin-profile-session'};
  assert.equal((await f.list(profileAdmin)).actor.canManageAdvisors,true);
  await f.db.query(`UPDATE "PerfilVendedor" SET tipo='AUDITOR' WHERE id=13`);
  const changed=(await f.list(profileAdmin)).actor;assert.equal(changed.role,'auditor');assert.equal(changed.canManageAdvisors,false);
  await assert.rejects(f.store.setAdvisor(profileAdmin,{profileId:10,enabled:true}),{status:403});
  await f.db.query(`UPDATE "PerfilVendedor" SET activo=false WHERE id=14`);await assert.rejects(f.store.authorize(auditor),{status:403});
  await f.db.query(`UPDATE "Usuario" SET "activeSessionKey"='replacement' WHERE id=3`);await assert.rejects(f.store.authorize(directAuditor),{status:401});
});

test('100 assignments favor higher verified 30-day conversion with bounded turns and no starvation',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);
  await training(f,advisor,{count:10,sales:10,prefix:'5736100'});await training(f,other,{count:10,sales:0,prefix:'5736200'});
  const team=(await f.list(auditor)).team,high=team.find(a=>a.profileId===10),low=team.find(a=>a.profileId===11);
  assert.deepEqual([high.attended,high.sales,high.conversion,high.assignmentWeight],[10,10,100,5]);
  assert.deepEqual([low.attended,low.sales,low.conversion,low.assignmentWeight],[10,0,0,1]);
  assert.equal(high.conversionWindowDays,30);assert.equal(high.minimumConversionSample,5);
  const result=await distribute(f);assert.ok(result.counts.get(10)>result.counts.get(11));assert.ok(result.counts.get(11)>=16);
  assert.equal([...result.counts.values()].reduce((a,b)=>a+b,0),100);
  const sequence=(await f.db.query(`SELECT (a.metadata->>'profileId')::integer AS profile FROM "CrmAudit" a JOIN "CrmConversation" c ON c.id=a."conversationId" WHERE a.action='ROUND_ROBIN_ASSIGNED' AND c."contactId"=ANY($1::text[]) ORDER BY a.id`,[result.messages.map(m=>m.from)])).rows;
  let previous=null,run=0;for(const item of sequence){run=item.profile===previous?run+1:1;previous=item.profile;assert.ok(run<=(item.profile===10?5:1));}
  await f.store.presence(advisor,{available:false});const availableOnly=await distribute(f,12,'5738400');
  assert.equal(availableOnly.counts.get(11),12);assert.equal(availableOnly.counts.has(10),false,'conversion bonus never overrides availability');
});

test('without history 100 assignments remain equal RR, ineligible advisors are skipped, and retries preserve one sticky owner',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);
  const result=await distribute(f,100,'5738200');assert.equal(result.counts.get(10),50);assert.equal(result.counts.get(11),50);
  const first=result.messages[0],original=(await f.db.query(`SELECT id,"assigneeProfileId" FROM "CrmConversation" WHERE "contactId"=$1`,[first.from])).rows[0];
  await f.store.presence(advisor,{available:false});
  const sticky=f.inbound(first.from);await Promise.all([f.ingest([sticky]),f.ingest([sticky]),f.ingest([sticky])]);
  const retained=(await f.db.query(`SELECT id,"assigneeProfileId" FROM "CrmConversation" WHERE "contactId"=$1`,[first.from])).rows[0];assert.deepEqual(retained,original);
  await f.db.query(`UPDATE "PerfilVendedor" SET activo=false WHERE id=10`);
  const next=await distribute(f,12,'5738300');assert.equal(next.counts.get(11),12);assert.equal(next.counts.has(10),false);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS count FROM "CrmMessage" WHERE wamid=$1`,[sticky.id])).rows[0].count,1);
});

test('conversion keeps event owner, excludes unauthenticated or failed replies and expires old evidence',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);
  const ids=await training(f,advisor,{count:5,sales:5});await training(f,other,{count:5,sales:0,prefix:'5736200'});
  await f.act(auditor,ids[0],'assign',{profileId:11});await f.act(auditor,ids[0],'stage',{stage:'venta_realizada'});
  let team=(await f.list()).team;assert.equal(team.find(a=>a.profileId===10).sales,5);assert.equal(team.find(a=>a.profileId===11).sales,0);
  await f.ingest([f.inbound('573640000001')]);const row=(await f.db.query(`SELECT id FROM "CrmConversation" WHERE "contactId"='573640000001'`)).rows[0];await f.act(admin,row.id,'assign',{profileId:10});
  const current=(await f.store.detail(advisor,row.id)).conversation,q=await f.store.queueReply(advisor,row.id,{version:current.version,requestId:randomUUID(),text:'Fallido'}),claim=await f.store.claimReply(advisor,row.id,q.requestId);
  await f.store.failReply(q.id,claim.reply.leaseToken,{code:'REJECTED',uncertain:false});await f.act(admin,row.id,'stage',{stage:'venta_realizada'});
  team=(await f.list()).team;assert.equal(team.find(a=>a.profileId===10).attended,5);assert.equal(team.find(a=>a.profileId===10).sales,5);
  f.advance(31*86400000);await f.refreshSessions();team=(await f.list()).team;
  for(const entry of team){assert.equal(entry.attended,0);assert.equal(entry.sales,0);assert.equal(entry.assignmentWeight,1);}
});

test('legacy sale state without dated owner evidence is not fabricated into the conversion cohort',async t=>{
  const f=await fixture(t);await f.connect(advisor);const ids=await training(f,advisor,{count:5,sales:0});
  await f.db.query(`UPDATE "CrmConversation" SET stage='venta_realizada' WHERE id=ANY($1::uuid[])`,[ids]);
  let entry=(await f.list()).team.find(a=>a.profileId===10);assert.equal(entry.attended,5);assert.equal(entry.sales,0);assert.equal(entry.assignmentWeight,1);
  await f.act(auditor,ids[0],'stage',{stage:'venta_realizada'});entry=(await f.list()).team.find(a=>a.profileId===10);assert.equal(entry.sales,0,'saving the unchanged stage does not invent a new sale event');
  await f.act(auditor,ids[0],'stage',{stage:'en_atencion'});await f.act(auditor,ids[0],'stage',{stage:'venta_realizada'});
  entry=(await f.list()).team.find(a=>a.profileId===10);assert.equal(entry.sales,1);assert.equal(entry.conversion,20);
});
