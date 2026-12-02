import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixture,admin,advisor,other,auditor,directAuditor,core,migration,createCrmStore,adapter,scope} from './crm-test-helpers.mjs';
import {verifyCrmSchema} from '../scripts/verify-crm-schema.mjs';
import {modules} from './invoice-payments-test-helpers.mjs';

async function change(f,mode,actor=admin,input={}) {
  const current=(await f.list()).assignmentPolicy;
  return f.store.setAssignmentPolicy(actor,{mode,version:current.version,requestId:randomUUID(),...input});
}
const chats=async f=>(await f.db.query(`SELECT * FROM "CrmConversation" ORDER BY "contactId"`)).rows;

test('assignment migration is additive, defaults manual, preserves chosen mode/cursor and strictly verifies new columns',async t=>{
  const f=await fixture(t),initial=(await f.list()).assignmentPolicy;
  assert.equal(initial.mode,'manual');assert.equal(initial.version,1);
  await change(f,'automatic');await f.db.query(`UPDATE "CrmRoundRobin" SET "lastProfileId"=10 WHERE id=1`);
  await f.db.exec(migration);assert.equal((await f.list()).assignmentPolicy.mode,'automatic');
  assert.equal((await f.db.query(`SELECT "lastProfileId" FROM "CrmRoundRobin" WHERE id=1`)).rows[0].lastProfileId,10);
  assert.deepEqual(await verifyCrmSchema(f.db),{tables:16,triggers:3});
  await assert.rejects(f.db.query(`UPDATE "CrmRoundRobin" SET mode='invented'`));
  await assert.rejects(f.db.query(`UPDATE "CrmRoundRobin" SET version=0`));
  await f.db.exec(`ALTER TABLE "CrmRoundRobin" DROP COLUMN mode`);
  assert.equal(await f.store.schemaReady(),false);await assert.rejects(f.list(),{code:'SCHEMA_REQUIRED'});
  await assert.rejects(verifyCrmSchema(f.db),/CrmRoundRobin.mode/);
  await f.db.exec(migration);assert.equal(await f.store.schemaReady(),true);
});

test('administrator-only policy is versioned/idempotent, audited and DB-revalidated, without any pending backlog assignment',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);
  await f.ingest([f.inbound()]);const original=(await chats(f))[0],requestId=randomUUID();
  for(const actor of [advisor,auditor,directAuditor])await assert.rejects(change(f,'automatic',actor),{status:403});
  const input={mode:'automatic',version:1,requestId};
  const first=await f.store.setAssignmentPolicy(admin,input),replay=await f.store.setAssignmentPolicy(admin,input);
  assert.equal(first.ok,true);assert.deepEqual(first,replay);assert.equal(first.assignmentPolicy.version,2);
  await assert.rejects(f.store.setAssignmentPolicy(admin,{...input,mode:'manual'}),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(change(f,'manual',admin,{version:1}),{code:'VERSION_CONFLICT'});
  const race=await Promise.allSettled([change(f,'manual',admin),change(f,'manual',admin)]);
  assert.equal(race.filter(row=>row.status==='fulfilled').length,1);assert.equal(race.find(row=>row.status==='rejected').reason.code,'VERSION_CONFLICT');
  await change(f,'automatic');await f.store.presence(advisor,{available:true});
  assert.equal((await chats(f))[0].assigneeProfileId,null);
  await f.ingest([f.inbound(original.contactId)]);assert.equal((await chats(f))[0].assigneeProfileId,null);
  const audit=(await f.db.query(`SELECT metadata FROM "CrmAudit" WHERE action='ASSIGNMENT_POLICY_CHANGED'`)).rows;
  assert.equal(audit.length,3);assert.deepEqual(audit[0].metadata,{previousMode:'manual',mode:'automatic'});
  await f.db.query(`UPDATE "Usuario" SET "activeSessionKey"='replaced' WHERE id=1`);
  await assert.rejects(change(f,'manual'),{code:'SESSION_EXPIRED'});
});

test('scheduled automatic mode begins at the configured instant, persists once and keeps later manual changes',async t=>{
  const f=await fixture(t),startsAt=new Date(f.now().getTime()+1000);
  await f.db.query(`UPDATE "CrmRoundRobin" SET "updatedAt"=$1 WHERE id=1`,[f.now()]);
  await f.connect(advisor);await f.connect(other);
  const scheduled=createCrmStore(adapter(f.db),{now:f.now,scope,automaticAssignmentFrom:startsAt.toISOString().replace('.000','')});
  const list=()=>scheduled.inbox(admin,{search:'',filter:'all',page:1});
  const ingest=(contact)=>scheduled.ingest({scope,messages:[f.inbound(contact)],statuses:[],ignored:0});

  f.advance(999);assert.equal((await list()).assignmentPolicy.mode,'manual');
  await ingest('573010000001');
  f.advance(1);assert.equal((await list()).assignmentPolicy.mode,'automatic');
  await ingest('573010000002');await ingest('573010000003');
  assert.deepEqual((await chats(f)).map(row=>row.assigneeProfileId),[null,10,11]);
  assert.equal((await f.list()).assignmentPolicy.mode,'automatic');
  assert.equal((await f.list()).assignmentPolicy.version,2);
  const audit=(await f.db.query(`SELECT "actorKey",metadata FROM "CrmAudit" WHERE action='ASSIGNMENT_POLICY_CHANGED'`)).rows;
  assert.deepEqual(audit,[{actorKey:'system',metadata:{previousMode:'manual',mode:'automatic',scheduledFor:startsAt.toISOString()}}]);

  await scheduled.setAssignmentPolicy(admin,{mode:'manual',version:2,requestId:randomUUID()});
  f.advance(1000);await ingest('573010000004');
  assert.equal((await list()).assignmentPolicy.mode,'manual');
  assert.deepEqual((await chats(f)).map(row=>row.assigneeProfileId),[null,10,11,null]);
});

test('admin can save manual mode after the deadline before any new chat activates scheduled distribution',async t=>{
  const f=await fixture(t),startsAt=f.now();
  await f.db.query(`UPDATE "CrmRoundRobin" SET "updatedAt"=$1 WHERE id=1`,[new Date(startsAt.getTime()-1000)]);
  await f.connect(advisor);
  const scheduled=createCrmStore(adapter(f.db),{now:f.now,scope,automaticAssignmentFrom:startsAt.toISOString()});
  const saved=await scheduled.setAssignmentPolicy(admin,{mode:'manual',version:1,requestId:randomUUID()});
  assert.equal(saved.assignmentPolicy.mode,'manual');
  assert.equal(saved.assignmentPolicy.version,2);
  await scheduled.ingest({scope,messages:[f.inbound()],statuses:[],ignored:0});
  assert.equal((await chats(f))[0].assigneeProfileId,null);
});

test('a configured ad list assigns only new chats with a matching Meta ad referral',async t=>{
  const f=await fixture(t),approvedAd='350004400000011',otherAd='350004400000022';
  await f.connect(advisor);await change(f,'automatic');
  const makeStore=automaticAssignmentAdIds=>createCrmStore(adapter(f.db),{now:f.now,scope,automaticAssignmentAdIds});
  const ingest=(store,messages)=>store.ingest({scope,messages,statuses:[],ignored:0});
  const restricted=makeStore(` ${approvedAd},invalid `),contact=index=>`57388011110${index}`;
  const referred=(index,adId,sourceType='ad')=>({...f.inbound(contact(index)),referral:{sourceType,adId}});
  await ingest(restricted,[f.inbound(contact(1)),referred(2,otherAd),referred(3,approvedAd,'post'),referred(4,approvedAd)]);
  await ingest(restricted,[referred(1,approvedAd),referred(4,otherAd)]);
  await ingest(makeStore('invalid'),[referred(5,approvedAd)]);
  assert.deepEqual((await chats(f)).map(row=>row.assigneeProfileId),[null,null,null,advisor.profileId,null]);
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "CrmAudit" WHERE action='ROUND_ROBIN_ASSIGNED'`)).rows[0].n,1);
});

test('active campaign mode supersedes a static ad list, requires a fresh referral and preserves manual ownership',async t=>{
  const f=await fixture(t),first='350004400000011',second='350004400000022',paused='350004400000033';
  await f.db.exec(readFileSync(new URL('../scripts/apply-marketing-referrals.sql',import.meta.url),'utf8'));
  await f.connect(advisor);await f.connect(other);await change(f,'automatic');
  const checked=[],store=createCrmStore(adapter(f.db),{scope,now:f.now,automaticAssignmentAdIds:paused,
    activeCampaignAdIds:async ids=>{checked.push(ids);return new Set(ids.filter(id=>id===first||id===second));}});
  const ingest=messages=>store.ingest({scope,messages,statuses:[],ignored:0});
  const contact=index=>`57388011110${index}`;
  const referred=(index,adId,sourceType='ad')=>({...f.inbound(contact(index)),referral:{sourceType,adId}});
  const original=referred(2,first);
  await ingest([f.inbound(contact(1)),original,referred(3,second),referred(4,paused),referred(5,first,'post')]);
  assert.deepEqual(checked,[[first,second,paused]]);
  assert.deepEqual((await chats(f)).map(row=>row.assigneeProfileId),[null,10,11,null,null]);
  await ingest([original,referred(1,first)]);
  assert.equal((await chats(f))[0].assigneeProfileId,10);
  const previouslyAssigned=(await chats(f))[1];
  await f.act(admin,previouslyAssigned.id,'assign',{profileId:null});
  await ingest([referred(2,first),referred(3,first)]);
  assert.deepEqual((await chats(f)).map(row=>row.assigneeProfileId),[10,null,11,null,null]);
});

test('campaign backlog only distributes attributed pending chats, using current status and exclusions',async t=>{
  const f=await fixture(t),active='350004400000011',paused='350004400000033';
  await f.db.exec(readFileSync(new URL('../scripts/apply-marketing-referrals.sql',import.meta.url),'utf8'));
  await f.connect(advisor);await f.connect(other);
  const contact=index=>`57388011110${index}`;
  const referred=(index,adId=active)=>({...f.inbound(contact(index)),referral:{sourceType:'ad',adId}});
  const envKey='CRM_AUTOMATIC_ASSIGNMENT_EXCLUDED_PROFILE_IDS',before=process.env[envKey];
  t.after(()=>{if(before===undefined)delete process.env[envKey];else process.env[envKey]=before;});
  process.env[envKey]=String(advisor.profileId);
  let unavailable=true,lookups=0;
  const store=createCrmStore(adapter(f.db),{scope,now:f.now,activeCampaignAdIds:async ids=>{
    lookups++;
    if(unavailable)throw new Error('Meta unavailable');
    return new Set(ids.filter(id=>id===active));
  }});
  const originalWarn=console.warn;
  try{
    console.warn=()=>{};
    await store.ingest({scope,messages:[referred(1)],statuses:[],ignored:0});
  }finally{console.warn=originalWarn;}
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "MarketingCrmReferral"`)).rows[0].n,1);
  await f.ingest([f.inbound(contact(2)),referred(3,paused),referred(4),referred(5),referred(6)]);
  const rows=await chats(f);
  await f.act(admin,rows[3].id,'status',{status:'closed'});
  await f.act(admin,rows[4].id,'assign',{profileId:advisor.profileId});
  await createCrmStore(adapter(f.db),{now:f.now}).ingest({scope:{phoneNumberId:'22000000000002',wabaId:scope.wabaId},messages:[referred(7)],statuses:[],ignored:0});
  await assert.rejects(store.assignPendingCampaignConversations(auditor),{code:'CRM_ASSIGNMENT_MANUAL'});
  assert.equal(lookups,1);
  await change(f,'automatic');
  await assert.rejects(store.assignPendingCampaignConversations(advisor),{status:403});
  await assert.rejects(store.assignPendingCampaignConversations(auditor),{code:'CRM_CAMPAIGNS_UNAVAILABLE'});
  unavailable=false;
  assert.deepEqual(await store.assignPendingCampaignConversations(auditor),{assigned:2,considered:2});
  assert.deepEqual((await chats(f)).map(row=>row.assigneeProfileId),[11,null,null,null,10,11,null]);
  assert.deepEqual(await store.assignPendingCampaignConversations(admin),{assigned:0,considered:0});
  const audit=(await f.db.query(`SELECT "actorKey" FROM "CrmAudit" WHERE action='ROUND_ROBIN_ASSIGNED'`)).rows;
  assert.deepEqual(audit,[{actorKey:auditor.key},{actorKey:auditor.key}]);
});

test('automatic round robin rotates evenly, keeps cursor across store recreation and deduplicates simultaneous inbound retries',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);await change(f,'automatic');
  const duplicate=f.inbound('573880000000');await Promise.all([f.ingest([duplicate]),f.ingest([duplicate]),f.ingest([duplicate])]);
  await f.ingest(Array.from({length:99},(_,i)=>f.inbound(`57388${String(i+1).padStart(7,'0')}`)));
  const rows=await chats(f);assert.equal(rows.length,100);
  assert.equal(rows.filter(row=>row.assigneeProfileId===10).length,50);assert.equal(rows.filter(row=>row.assigneeProfileId===11).length,50);
  assert.ok(rows.every(row=>row.status==='open'&&row.sedeId===1));
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "CrmAudit" WHERE action='ROUND_ROBIN_ASSIGNED'`)).rows[0].n,100);
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "CrmMessage" WHERE wamid=$1`,[duplicate.id])).rows[0].n,1);
  const fresh=createCrmStore(adapter(f.db),{now:f.now,scope}),next=f.inbound('573889999999');
  await fresh.ingest({scope,messages:[next],statuses:[],ignored:0});
  assert.equal((await f.db.query(`SELECT "assigneeProfileId" FROM "CrmConversation" WHERE "contactId"=$1`,[next.from])).rows[0].assigneeProfileId,10);
  await assert.rejects(f.store.detail(other,rows.find(row=>row.assigneeProfileId===10).id),{status:404});
});

test('automatic assignment prioritizes available online advisors, then rotates among disconnected members',async t=>{
  const f=await fixture(t);
  await f.connect(advisor);
  await f.store.setAdvisor(admin,{profileId:other.profileId,enabled:true});
  await change(f,'automatic');
  async function assignSequence(contacts){
    await f.ingest(contacts.map(contact=>f.inbound(contact)));
    return (await chats(f)).filter(row=>contacts.includes(row.contactId)).map(row=>[row.assigneeProfileId,row.sedeId]);
  }
  assert.deepEqual(await assignSequence(['573890000001','573890000002']),[[10,1],[10,1]]);
  await f.store.presence(advisor,{available:false});
  assert.deepEqual(await assignSequence(['573890000003']),[[11,1]]);
  await f.connect(other);await f.store.presence(other,{available:false});
  assert.deepEqual(await assignSequence(['573890000004']),[[null,null]]);
  f.advance(90_000);
  assert.deepEqual(await assignSequence(['573890000005','573890000006','573890000007']),[[10,1],[11,1],[10,1]]);
  assert.equal((await chats(f)).find(row=>row.contactId==='573890000004').assigneeProfileId,null);
});

test('automatic assignment can fall back after expiry or revocation of presence',async t=>{
  const f=await fixture(t);await f.connect(advisor);await change(f,'automatic');
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replaced' WHERE id=10`);
  await f.ingest([f.inbound('573890000001')]);
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"=$1,"activeSessionLastSeenAt"=$2 WHERE id=10`,[advisor.sessionKey,new Date(f.now().getTime()-3_600_000)]);
  await f.ingest([f.inbound('573890000002')]);
  assert.deepEqual((await chats(f)).map(row=>row.assigneeProfileId),[10,10]);
  const assigned=(await f.db.query(`SELECT count(*)::integer n FROM "CrmAudit" WHERE action='ROUND_ROBIN_ASSIGNED'`)).rows[0];
  assert.equal(assigned.n,2);
});

test('configured profile exclusions apply to automatic assignments online and offline',async t=>{
  const f=await fixture(t);
  await f.connect(advisor);
  await f.store.setAdvisor(admin,{profileId:other.profileId,enabled:true});
  await change(f,'automatic');
  const existing=f.inbound('573890000001');
  await f.ingest([existing]);
  assert.equal((await chats(f))[0].assigneeProfileId,advisor.profileId);

  const envKey='CRM_AUTOMATIC_ASSIGNMENT_EXCLUDED_PROFILE_IDS',before=process.env[envKey];
  t.after(()=>{if(before===undefined)delete process.env[envKey];else process.env[envKey]=before;});
  process.env[envKey]=' 10,10,invalid,0,-11,+11,0x0B,1.1e1,2147483648 ';
  const store=createCrmStore(adapter(f.db),{now:f.now,scope});
  const inbox=()=>store.inbox(admin,{search:'',filter:'all',page:1});
  const ingest=(contact)=>store.ingest({scope,messages:[f.inbound(contact)],statuses:[],ignored:0});
  const member=(await inbox()).team.find(row=>row.profileId===advisor.profileId);
  assert.equal(member?.enabled,true);
  assert.equal(member?.online,true);
  assert.equal(member?.available,true);

  await ingest('573890000002');
  f.advance(90_000);
  await ingest('573890000003');
  await ingest(existing.from);
  const rows=await chats(f);
  assert.deepEqual(rows.map(row=>row.assigneeProfileId),[advisor.profileId,other.profileId,other.profileId]);

  await store.mutate(admin,rows[2].id,{action:'assign',profileId:advisor.profileId,version:rows[2].version,requestId:randomUUID()});
  assert.equal((await chats(f))[2].assigneeProfileId,advisor.profileId);

  process.env[envKey]='10,11';
  const allExcluded=createCrmStore(adapter(f.db),{now:f.now,scope});
  await allExcluded.ingest({scope,messages:[f.inbound('573890000004')],statuses:[],ignored:0});
  const pending=(await chats(f))[3];
  assert.equal(pending.status,'pending');
  assert.equal(pending.assigneeProfileId,null);
});

test('automatic assignment excludes connected unavailable, inactive, retired and invalid-sede members and never later drains pending',async t=>{
  const f=await fixture(t);await f.connect(advisor);await change(f,'automatic');let sequence=0;
  async function expectPending(){const message=f.inbound(`57389000${String(++sequence).padStart(4,'0')}`);await f.ingest([message]);const row=(await f.db.query(`SELECT status,"assigneeProfileId" FROM "CrmConversation" WHERE "contactId"=$1`,[message.from])).rows[0];assert.equal(row.status,'pending');assert.equal(row.assigneeProfileId,null);}
  await f.store.presence(advisor,{available:false});await expectPending();await f.store.presence(advisor,{available:true});
  f.advance(90_000);
  await f.db.query(`UPDATE "PerfilVendedor" SET activo=false WHERE id=10`);await expectPending();await f.db.query(`UPDATE "PerfilVendedor" SET activo=true WHERE id=10`);
  await f.db.query(`UPDATE "Usuario" SET activo=false WHERE id=2`);await expectPending();await f.db.query(`UPDATE "Usuario" SET activo=true,"rolId"=2 WHERE id=2`);
  await expectPending();await f.db.query(`UPDATE "Usuario" SET "rolId"=1 WHERE id=2`);
  await f.db.query(`UPDATE "CrmAdvisor" SET "sedeId"=2 WHERE "profileId"=10`);await expectPending();await f.store.presence(advisor,{available:true});
  f.advance(90_000);
  await f.db.query(`DELETE FROM "PerfilVendedorSede" WHERE "perfilVendedorId"=10`);await expectPending();await f.db.query(`INSERT INTO "PerfilVendedorSede"("perfilVendedorId","sedeId") VALUES(10,1)`);
  await f.store.setAdvisor(admin,{profileId:10,enabled:false});await expectPending();await f.connect(advisor);
  assert.ok((await chats(f)).every(row=>row.assigneeProfileId===null));
  const next=f.inbound('573899999999');await f.ingest([next]);assert.equal((await chats(f)).find(row=>row.contactId===next.from).assigneeProfileId,10);
  assert.ok((await chats(f)).filter(row=>row.contactId!==next.from).every(row=>row.assigneeProfileId===null));
});

test('manual overrides and valid owners survive automatic mode, offline returns, explicit unassignment and closed/rejected histories',async t=>{
  const f=await fixture(t);await f.connect(advisor);await f.connect(other);await change(f,'automatic');await f.ingest([f.inbound()]);
  const c=(await chats(f))[0];await f.act(auditor,c.id,'assign',{profileId:11});await f.store.presence(other,{available:false});
  await f.ingest([f.inbound(c.contactId)]);assert.equal((await chats(f))[0].assigneeProfileId,11);
  await f.act(auditor,c.id,'assign',{profileId:null});await f.ingest([f.inbound(c.contactId)]);assert.equal((await chats(f))[0].assigneeProfileId,null);
  await f.act(admin,c.id,'assign',{profileId:11});await f.act(admin,c.id,'status',{status:'closed'});
  const closed=(await chats(f))[0];await f.ingest([f.inbound(c.contactId,{timestamp:new Date(f.now().getTime()-1000).toISOString()})]);assert.equal((await chats(f))[0].status,'closed');
  f.advance(1000);await f.ingest([f.inbound(c.contactId)]);assert.equal((await chats(f))[0].assigneeProfileId,11);assert.equal((await chats(f))[0].status,'open');
  await f.act(admin,c.id,'status',{status:'closed'});await f.store.setAdvisor(admin,{profileId:11,enabled:false});f.advance(1000);await f.ingest([f.inbound(c.contactId)]);
  assert.equal((await chats(f))[0].status,'pending');assert.equal((await chats(f))[0].assigneeProfileId,null);
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "CrmAudit" WHERE action='ROUND_ROBIN_ASSIGNED'`)).rows[0].n,1);
  assert.equal(closed.stage,(await chats(f))[0].stage);
});

test('automatic assignment preserves the authenticated presence sede when an advisor goes offline',async t=>{
  const f=await fixture(t);
  await f.db.query(`INSERT INTO "Usuario" VALUES(4,'Acceso otra sede',true,2,1,'other-base-session',$1::timestamptz)`,[f.now()]);
  await f.db.query(`INSERT INTO "PerfilVendedorSede"("perfilVendedorId","sedeId") VALUES(11,2)`);
  const branchAdvisor={...other,userId:4,sedeId:2};await f.connect(branchAdvisor);await change(f,'automatic');
  await f.ingest([f.inbound('573899999991')]);const c=(await chats(f))[0];assert.equal(c.assigneeProfileId,11);assert.equal(c.sedeId,2);
  assert.equal((await f.store.detail(branchAdvisor,c.id)).conversation.id,c.id);await assert.rejects(f.store.detail(advisor,c.id),{status:404});
  f.advance(90_000);await f.ingest([f.inbound('573899999992')]);
  const offline=(await chats(f)).find(row=>row.contactId==='573899999992');
  assert.equal(offline.assigneeProfileId,11);assert.equal(offline.sedeId,2);
  await f.db.query(`UPDATE "Sede" SET activa=false WHERE id=2`);await f.ingest([f.inbound('573899999993')]);
  assert.equal((await chats(f)).find(row=>row.contactId==='573899999993').assigneeProfileId,null);
});

test('mode parser and route enforce exact body, origin and selected administrator profile before invoking the store',async()=>{
  const requestId=randomUUID(),input={mode:'automatic',version:1,requestId};assert.deepEqual(core.parseCrmAssignmentPolicy(input),input);
  for(const invalid of [null,[],{...input,mode:'round_robin'},{...input,mode:{toString:'automatic'}},{...input,version:'1'},{...input,version:0},{...input,requestId:'bad'},{...input,actor:'admin'}])assert.throws(()=>core.parseCrmAssignmentPolicy(invalid),{status:400});
  const base={id:1,sedeId:1,nombre:'Admin',activo:true,rolNombre:'ADMIN',sessionKey:'private'};
  for(const session of [null,base,{...base,perfilId:10,perfilTipo:'VENDEDOR'},{...base,rolNombre:'AUDITOR'}]){
    const calls=[],loader=modules({}, {session,mocks:{'server-only':{},'@/lib/crm-storage':{crmStore:{async setAssignmentPolicy(actor,body){calls.push({actor,body});return {ok:true};}}}}});
    const route=loader.load('app/api/crm/assignment-policy/route.ts');
    const make=(body=input,origin='https://conectamos.test')=>new Request('https://conectamos.test/api/crm/assignment-policy',{method:'PATCH',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
    const response=await route.PATCH(make());assert.equal(response.status,session===base?200:session===null?401:403);
    assert.equal(calls.length,session===base?1:0);
    if(session===base){assert.deepEqual(calls[0].body,input);assert.equal((await route.PATCH(make(input,'https://foreign.test'))).status,403);assert.equal((await route.PATCH(make({...input,mode:'bad'}))).status,400);assert.equal(calls.length,1);}
  }
});
