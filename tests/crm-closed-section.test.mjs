import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {fixture,scope,admin,advisor,other,auditor,directAuditor,core} from './crm-test-helpers.mjs';

const filters=(extra={})=>({search:'',filter:'all',page:1,...extra});
async function setup(t){
  const f=await fixture(t);
  for(const actor of [advisor,other])await f.store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});
  return f;
}
async function customer(f,phone='573470007001',{owner=advisor,closed=false,name='Cliente secciones QA'}={}){
  const incoming=f.inbound(phone,{name});await f.ingest([incoming]);
  const pending=(await f.list()).conversations.find(row=>row.contactId===phone);
  if(owner)await f.act(admin,pending.id,'assign',{profileId:owner.profileId});
  if(closed)await f.act(admin,pending.id,'status',{status:'closed'});
  return {incoming,c:(await f.store.detail(admin,pending.id)).conversation};
}
async function reply(f,c){
  const current=(await f.store.detail(advisor,c.id)).conversation;
  const row=await f.store.queueReply(advisor,c.id,{requestId:randomUUID(),version:current.version,text:'Respuesta histórica conservada QA'});
  const claimed=await f.store.claimReply(advisor,c.id,row.requestId);
  await f.store.beforeSend(advisor,row.id,claimed.reply.leaseToken);
  await f.store.acceptReply(row.id,claimed.reply.leaseToken,`wamid.closed_section_${row.id}`);
}

test('active and closed sections filter before scoped totals and 40-row pagination while metrics and the legacy inbox remain global',async t=>{
  const f=await setup(t),definitions=[
    ...Array.from({length:43},()=>({owner:advisor,status:'open'})),...Array.from({length:47},()=>({owner:advisor,status:'closed'})),
    ...Array.from({length:4},()=>({owner:other,status:'open'})),...Array.from({length:3},()=>({owner:other,status:'closed'})),
    ...Array.from({length:2},()=>({owner:null,status:'pending'})),
  ];
  const messages=definitions.map((row,index)=>f.inbound(`57347007${String(index).padStart(4,'0')}`,{name:`Cliente paginado QA ${index}`,timestamp:new Date(f.now().getTime()-index*1000).toISOString()}));
  await f.store.ingest({scope,messages,statuses:[],ignored:0});
  // Explicit historical fixtures: SQL pagination is under test, not assignment.
  const mine=messages.filter((_,index)=>definitions[index].owner===advisor).map(row=>row.from),theirs=messages.filter((_,index)=>definitions[index].owner===other).map(row=>row.from),closed=messages.filter((_,index)=>definitions[index].status==='closed').map(row=>row.from);
  await f.db.query(`UPDATE "CrmConversation" SET "assigneeProfileId"=CASE WHEN "contactId"=ANY($1::text[]) THEN $2::integer WHEN "contactId"=ANY($3::text[]) THEN $4::integer ELSE NULL END,
    "assigneeName"=CASE WHEN "contactId"=ANY($1::text[]) THEN $5::text WHEN "contactId"=ANY($3::text[]) THEN $6::text ELSE NULL END,
    "sedeId"=CASE WHEN "contactId"=ANY($1::text[]) OR "contactId"=ANY($3::text[]) THEN 1 ELSE NULL END,
    status=CASE WHEN "contactId"=ANY($7::text[]) THEN 'closed' WHEN "contactId"=ANY($1::text[]) OR "contactId"=ANY($3::text[]) THEN 'open' ELSE 'pending' END,
    "closedAt"=CASE WHEN "contactId"=ANY($7::text[]) THEN $8::timestamptz ELSE NULL END`,[mine,advisor.profileId,theirs,other.profileId,advisor.name,other.name,closed,f.now()]);
  for(const [actor,counts] of [[advisor,{active:43,closed:47}],[admin,{active:49,closed:50}]]){
    const legacy=await f.list(actor);assert.equal(legacy.total,counts.active+counts.closed);
    const advisorCounts=({profileId,assigned,activeAssigned,unansweredAssigned})=>({profileId,assigned,activeAssigned,unansweredAssigned});
    const expectedCounts=[{profileId:advisor.profileId,assigned:90,activeAssigned:43,unansweredAssigned:43}];
    if(actor.central)expectedCounts.push({profileId:other.profileId,assigned:7,activeAssigned:4,unansweredAssigned:4});
    assert.deepEqual(legacy.team.map(advisorCounts),expectedCounts);
    for(const section of ['active','closed']){
      const pages=[];
      for(const page of [1,2,3]){
        const inbox=await f.list(actor,{section,page});assert.equal(inbox.total,counts[section]);assert.equal(inbox.pageSize,40);assert.deepEqual(inbox.metrics,legacy.metrics);
        assert.deepEqual(inbox.team.map(advisorCounts),expectedCounts);
        assert.ok(inbox.conversations.every(row=>section==='closed'?row.status==='closed':row.status!=='closed'));
        if(!actor.central)assert.ok(inbox.conversations.every(row=>row.assigneeProfileId===actor.profileId));
        pages.push(inbox.conversations);
      }
      assert.deepEqual(pages.map(rows=>rows.length),[40,counts[section]-40,0]);
      const ids=pages.flat().map(row=>row.id);assert.equal(new Set(ids).size,counts[section]);
      const expected=(await f.db.query(`SELECT id FROM "CrmConversation" WHERE ($1::boolean OR "assigneeProfileId"=$2) AND ${section==='closed'?"status='closed'":"status<>'closed'"} ORDER BY "lastContactAt" DESC NULLS LAST,id`,[actor.central,actor.profileId])).rows.map(row=>row.id);
      assert.deepEqual(ids,expected);
    }
    const board=await f.store.board(actor,filters({section:'closed'}));
    assert.equal(board.totalAll,legacy.total);assert.equal(board.columns.length,7);
  }
});

test('sections intersect existing search, status, tags and manager filters without widening an advisor scope',async t=>{
  const f=await setup(t),{c:ownOpen}=await customer(f),{c:ownClosed}=await customer(f,'573470007002',{closed:true,name:'Caso cerrado propio QA'}),
    {c:foreignClosed}=await customer(f,'573470007003',{owner:other,closed:true,name:'Caso cerrado ajeno QA'}),{c:pending}=await customer(f,'573470007004',{owner:null}),{c:unassignedClosed}=await customer(f,'573470007005',{owner:null,closed:true});
  await f.db.query(`UPDATE "CrmConversation" SET tags=ARRAY['Histórica de sección QA']::text[] WHERE id=ANY($1::uuid[])`,[[ownOpen.id,ownClosed.id]]);
  assert.equal((await f.list(advisor,{section:'closed'})).total,1);assert.equal((await f.list(advisor,{section:'active'})).total,1);
  assert.equal((await f.list(advisor,{section:'closed',filter:'open'})).total,0);assert.equal((await f.list(advisor,{section:'active',filter:'closed'})).total,0);
  assert.equal((await f.list(advisor,{section:'closed',tag:'Histórica de sección QA'})).conversations[0].id,ownClosed.id);
  await assert.rejects(f.list(advisor,{section:'closed',assigneeProfileId:other.profileId}),{status:403});
  for(const actor of [admin,auditor,directAuditor]){
    const closed=await f.list(actor,{section:'closed',search:'Caso cerrado'});assert.equal(closed.total,2);
    const selected=await f.list(actor,{section:'closed',assigneeProfileId:other.profileId});assert.equal(selected.total,1);assert.equal(selected.conversations[0].id,foreignClosed.id);
    assert.deepEqual(selected.team.map(({activeAssigned,unansweredAssigned})=>[activeAssigned,unansweredAssigned]),[[1,1],[0,0]]);
    assert.equal(selected.metrics.unassigned,2);
    assert.equal(selected.metrics.activeUnassigned,1);
    const free=await f.list(actor,{section:'closed',filter:'unassigned'});assert.equal(free.total,1);assert.equal(free.conversations[0].id,unassignedClosed.id);
    const active=await f.list(actor,{section:'active',filter:'unassigned'});assert.equal(active.total,1);assert.equal(active.conversations[0].id,pending.id);
    assert.equal(active.metrics.activeUnassigned,active.total);
  }
  assert.equal((await f.list(advisor,{section:'active'})).metrics.activeUnassigned,0);
  await f.act(admin,pending.id,'assign',{profileId:advisor.profileId});
  assert.equal((await f.list(admin,{section:'active'})).metrics.activeUnassigned,0);
});

test('retired advisors retain closed history as read-only and lose it only when a fresh inbound reopens the customer to pending',async t=>{
  const f=await setup(t),{c:closed}=await customer(f,'573470007001',{closed:true}),{c:open}=await customer(f,'573470007002');
  const before=await f.store.detail(advisor,closed.id);
  await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:false});
  assert.equal((await f.list(advisor,{section:'active'})).total,0);
  const history=await f.list(advisor,{section:'closed'});assert.equal(history.total,1);assert.equal(history.conversations[0].id,closed.id);
  assert.equal((await f.store.detail(advisor,closed.id)).permissions.manage,false);
  await assert.rejects(f.act(advisor,closed.id,'status',{status:'open'}),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  assert.equal((await f.store.detail(admin,open.id)).conversation.assigneeProfileId,null);
  f.advance(1000);const inbound=f.inbound(closed.contactId,{text:'Nuevo contacto tras el retiro QA'});await f.ingest([inbound]);
  assert.equal((await f.list(advisor,{section:'closed'})).total,0);await assert.rejects(f.store.detail(advisor,closed.id),{status:404});
  const pending=await f.store.detail(admin,closed.id);assert.equal(pending.conversation.status,'pending');assert.equal(pending.conversation.assigneeProfileId,null);
  assert.deepEqual(pending.messages.slice(0,before.messages.length),before.messages);assert.equal(pending.messages.at(-1).text,inbound.text);
  assert.ok((await f.list(auditor,{section:'active'})).conversations.some(row=>row.id===closed.id));
});

test('manual reopening moves the same conversation to active without losing messages, authors, notes, tasks or commercial fields',async t=>{
  const f=await setup(t),{c}=await customer(f);
  await reply(f,c);await f.act(advisor,c.id,'note',{text:'Nota histórica de cierre QA'});await f.act(advisor,c.id,'task',{text:'Tarea histórica de cierre QA'});
  await f.act(advisor,c.id,'rename',{name:'Nombre comercial conservado QA'});await f.act(advisor,c.id,'stage',{stage:'seguimiento_pendiente'});
  await f.db.query(`UPDATE "CrmConversation" SET tags=ARRAY['Legado de cierre QA']::text[] WHERE id=$1`,[c.id]);
  await f.act(advisor,c.id,'status',{status:'closed'});const before=await f.store.detail(advisor,c.id);
  assert.equal((await f.list(advisor,{section:'active'})).total,0);assert.equal((await f.list(advisor,{section:'closed'})).total,1);
  const input={action:'status',status:'open',version:before.conversation.version,requestId:randomUUID()};
  await f.store.mutate(advisor,c.id,input);await f.store.mutate(advisor,c.id,input);
  const after=await f.store.detail(advisor,c.id);assert.equal(after.conversation.status,'open');assert.equal(after.conversation.version,before.conversation.version+1);
  for(const key of ['id','contactId','phone','name','customName','stage','assigneeProfileId','assigneeName','tags'])assert.deepEqual(after.conversation[key],before.conversation[key]);
  for(const key of ['messages','notes','tasks'])assert.deepEqual(after[key],before[key]);
  assert.equal((await f.list(advisor,{section:'closed'})).total,0);assert.equal((await f.list(advisor,{section:'active'})).conversations[0].id,c.id);
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CrmConversation"`)).rows[0].n,1);
});

test('duplicate and delayed inbound webhooks do not reopen closed chats; a genuinely newer message reopens the same owner and orders it first',async t=>{
  const f=await setup(t),{c,incoming}=await customer(f);
  await f.store.presence(advisor,{available:false});f.advance(2000);await f.act(advisor,c.id,'status',{status:'closed'});
  const before=await f.store.detail(advisor,c.id);await f.ingest([incoming]);
  assert.equal((await f.store.detail(advisor,c.id)).conversation.version,before.conversation.version);
  const delayed=f.inbound(c.contactId,{timestamp:new Date(f.now().getTime()-1000).toISOString(),text:'Webhook anterior al cierre QA'});await f.ingest([delayed]);
  const held=await f.store.detail(advisor,c.id);assert.equal(held.conversation.status,'closed');assert.equal(held.messages.length,2);
  await customer(f,'573470007002');f.advance(1000);
  const fresh=f.inbound(c.contactId,{text:'Mensaje posterior al cierre QA'});await f.ingest([fresh]);
  const reopened=await f.store.detail(advisor,c.id);assert.equal(reopened.conversation.status,'open');assert.equal(reopened.conversation.assigneeProfileId,advisor.profileId);
  assert.equal(reopened.messages.length,3);assert.deepEqual(reopened.messages.slice(0,2),held.messages);
  assert.equal(reopened.conversation.lastContactAt,fresh.timestamp);assert.equal(reopened.conversation.lastInboundAt,fresh.timestamp);
  const active=await f.list(advisor,{section:'active'});assert.equal(active.total,2);assert.equal(active.conversations[0].id,c.id);
  assert.equal((await f.list(advisor,{section:'closed'})).total,0);
});

test('section parsing is strict and server reads still reject stale sessions and forged manager flags',async t=>{
  assert.equal(core.parseCrmFilters(new URLSearchParams()).section,undefined);
  for(const section of ['active','closed'])assert.equal(core.parseCrmFilters(new URLSearchParams({section})).section,section);
  for(const query of ['section=','section=all','section=CLOSED','section=active&section=closed','section[]=closed'])assert.throws(()=>core.parseCrmFilters(new URLSearchParams(query)),{status:400});
  const f=await setup(t);await customer(f);
  await assert.rejects(f.list(admin,{section:'invalid'}),{status:400});
  await assert.rejects(f.list({...advisor,central:true,role:'admin'},{section:'closed'}),{status:403});
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replaced-session' WHERE id=$1`,[advisor.profileId]);
  await assert.rejects(f.list(advisor,{section:'closed'}),{status:401});
});
