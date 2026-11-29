import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,admin,advisor,other,auditor,migration,core} from './crm-test-helpers.mjs';
import {verifyCrmSchema} from '../scripts/verify-crm-schema.mjs';
import {modules} from './invoice-payments-test-helpers.mjs';

async function chat(f,actor=advisor){
  await f.store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});
  await f.ingest([f.inbound()]);const c=(await f.list()).conversations[0];
  return (await f.act(admin,c.id,'assign',{profileId:actor.profileId})).conversation;
}
const snapshot=async(f,id)=>(await f.db.query(`SELECT version,"lastContactAt","lastInboundAt","waitingSince","updatedAt" FROM "CrmConversation" WHERE id=$1`,[id])).rows[0];

test('unread migration backfills historical messages without changing chat activity and is repeatable',async t=>{
  const f=await fixture(t);await f.ingest([f.inbound()]);const c=(await f.list()).conversations[0],before=await snapshot(f,c.id);
  await f.db.exec('DROP TABLE "CrmReadState"; ALTER TABLE "CrmMessage" DROP COLUMN "readSequence"');
  assert.equal(await f.store.schemaReady(),false);await f.db.exec(migration);assert.equal(await f.store.schemaReady(),true);
  assert.deepEqual(await snapshot(f,c.id),before);assert.deepEqual(await verifyCrmSchema(f.db),{tables:16,triggers:3});
  assert.equal((await f.list()).conversations[0].unreadCount,1);
  const detail=await f.store.detail(admin,c.id);await f.store.markRead(admin,c.id,detail.readThrough);
  const [state]=(await f.db.query('SELECT * FROM "CrmReadState"')).rows;
  await f.db.exec(migration);assert.deepEqual((await f.db.query('SELECT * FROM "CrmReadState"')).rows[0],state);
  await f.ingest([f.inbound(c.contactId)]);assert.equal((await f.store.detail(admin,c.id)).conversation.unreadCount,1);
  await assert.rejects(f.db.query(`UPDATE "CrmReadState" SET "readSequence"=-1`));
});

test('read state belongs to each authenticated actor and never changes unanswered, version or timeline',async t=>{
  const f=await fixture(t),c=await chat(f),detail=await f.store.detail(advisor,c.id),before=await snapshot(f,c.id);
  assert.equal(detail.conversation.unreadCount,1);assert.ok(detail.readThrough);assert.ok(detail.conversation.waitingSince);
  assert.deepEqual(await f.store.markRead(advisor,c.id,detail.readThrough),{ok:true,unreadCount:0});
  assert.equal((await f.store.detail(advisor,c.id)).conversation.unreadCount,0);
  assert.equal((await f.store.detail(admin,c.id)).conversation.unreadCount,1);
  assert.equal((await f.store.detail(auditor,c.id)).conversation.unreadCount,1);
  assert.equal((await f.list(advisor,{filter:'unread'})).total,0);assert.equal((await f.list(advisor,{filter:'unanswered'})).total,1);
  assert.equal((await f.list(advisor)).metrics.unread,0);assert.equal((await f.list(admin)).metrics.unread,1);
  const [personal]=(await f.db.query(`SELECT * FROM "CrmReadState" WHERE "actorKey"=$1`,[advisor.key])).rows;
  f.advance(1000);await f.store.markRead(advisor,c.id,detail.readThrough);
  assert.deepEqual((await f.db.query(`SELECT * FROM "CrmReadState" WHERE "actorKey"=$1`,[advisor.key])).rows[0],personal);
  assert.deepEqual(await snapshot(f,c.id),before);
});

test('visible boundary excludes racing inbounds, including late provider timestamps, and responses do not mark messages read',async t=>{
  const f=await fixture(t),c=await chat(f),opened=await f.store.detail(advisor,c.id);
  f.advance(1000);await f.ingest([f.inbound(c.contactId),f.inbound(c.contactId,{timestamp:'2026-11-28T14:00:00Z',text:'Mensaje tardío de prueba'})]);
  assert.deepEqual(await f.store.markRead(advisor,c.id,opened.readThrough),{ok:true,unreadCount:2});
  let detail=await f.store.detail(advisor,c.id);assert.notEqual(detail.readThrough,opened.readThrough);
  assert.equal(detail.messages.find(m=>m.id===detail.readThrough).text,'Mensaje tardío de prueba');
  const reply=await f.store.queueReply(advisor,c.id,{requestId:randomUUID(),version:detail.conversation.version,text:'Respuesta de prueba'}),claim=await f.store.claimReply(advisor,c.id,reply.requestId);
  await f.store.beforeSend(advisor,reply.id,claim.reply.leaseToken);await f.store.acceptReply(reply.id,claim.reply.leaseToken,'wamid.unread_fixture_reply');
  detail=await f.store.detail(advisor,c.id);assert.equal(detail.conversation.waitingSince,null);assert.equal(detail.conversation.unreadCount,2);
  await assert.rejects(f.store.markRead(advisor,c.id,reply.messageId),{code:'INVALID_READ_BOUNDARY'});
  await f.store.markRead(advisor,c.id,detail.readThrough);assert.equal((await f.store.detail(advisor,c.id)).conversation.unreadCount,0);
});

test('unread filtering intersects section and other filters before true counts and pagination, with actor scope',async t=>{
  const f=await fixture(t);await f.store.setAdvisor(admin,{profileId:10,enabled:true});
  await f.ingest(Array.from({length:90},(_,n)=>f.inbound(String(573100000000+n),{name:'Cliente de pruebas'})));
  const ids=(await f.db.query('SELECT id FROM "CrmConversation" ORDER BY id')).rows.map(c=>c.id);
  await f.db.query(`UPDATE "CrmConversation" SET "assigneeProfileId"=10,"assigneeName"='Asesor A',status='open',tags=ARRAY['Legado']`);
  await f.db.query(`UPDATE "CrmConversation" SET status='closed',"closedAt"=$2 WHERE id=ANY($1::uuid[])`,[ids.slice(0,45),f.now()]);
  for(const id of [...ids.slice(0,2),...ids.slice(45,48)])await f.store.markRead(admin,id,(await f.store.detail(admin,id)).readThrough);
  await f.db.query(`UPDATE "CrmConversation" SET name='Cliente % literal' WHERE id=$1`,[ids[48]]);
  for(const [section,total,remaining] of [['closed',43,3],['active',42,2]]){
    const first=await f.list(admin,{filter:'unread',section,assigneeProfileId:10,stage:'nuevo_cliente',tag:'Legado'}),second=await f.list(admin,{filter:'unread',section,page:2});
    assert.equal(first.total,total);assert.equal(first.conversations.length,40);assert.equal(second.total,total);assert.equal(second.conversations.length,remaining);
    assert.equal(new Set([...first.conversations,...second.conversations].map(c=>c.id)).size,total);assert.equal(first.metrics.unread,85);
    assert.ok(first.conversations.every(c=>c.unreadCount===1&&c.status===(section==='closed'?'closed':'open')));
  }
  assert.equal((await f.list(admin,{filter:'unread',search:'%'})).total,1);
  assert.equal((await f.list(admin,{filter:'unread',stage:'venta_realizada'})).total,0);
  assert.equal((await f.list(advisor,{filter:'unread'})).total,90);assert.equal((await f.list(other,{filter:'unread'})).total,0);
  await assert.rejects(f.list(advisor,{filter:'unread',assigneeProfileId:11}),{status:403});
  const board=await f.store.board(admin,{search:'',filter:'unread',page:1});assert.equal(board.totalAll,85);assert.ok(board.columns.flatMap(c=>c.conversations).every(c=>c.unreadCount===1));
});

test('read markers are monotonic across concurrent/older requests and survive session rotation without crossing actor boundaries',async t=>{
  const f=await fixture(t),c=await chat(f),first=(await f.store.detail(advisor,c.id)).readThrough;
  f.advance(1000);await f.ingest([f.inbound(c.contactId)]);const latest=(await f.store.detail(advisor,c.id)).readThrough;
  await Promise.all([f.store.markRead(advisor,c.id,latest),f.store.markRead(advisor,c.id,first),f.store.markRead(advisor,c.id,latest)]);
  assert.equal((await f.store.detail(advisor,c.id)).conversation.unreadCount,0);
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='new-valid-session' WHERE id=10`);
  await assert.rejects(f.store.markRead(advisor,c.id,latest),{status:401});
  const replacement={...advisor,sessionKey:'new-valid-session'};assert.equal((await f.store.detail(replacement,c.id)).conversation.unreadCount,0);
  await f.store.markRead(replacement,c.id,first);assert.equal((await f.store.detail(replacement,c.id)).conversation.unreadCount,0);
  assert.equal((await f.store.detail(admin,c.id)).conversation.unreadCount,2);
});

test('read follows current ownership and closed-history policy, validates boundary ownership, and purges with deleted history',async t=>{
  const f=await fixture(t),c=await chat(f);await f.store.setAdvisor(admin,{profileId:11,enabled:true});
  let detail=await f.store.detail(advisor,c.id);await assert.rejects(f.store.markRead(other,c.id,detail.readThrough),{status:404});
  await f.ingest([f.inbound('573099999999')]);const foreign=(await f.list()).conversations.find(row=>row.id!==c.id),foreignBoundary=(await f.store.detail(admin,foreign.id)).readThrough;
  await assert.rejects(f.store.markRead(advisor,c.id,foreignBoundary),{code:'INVALID_READ_BOUNDARY'});
  await f.act(admin,c.id,'assign',{profileId:11});await assert.rejects(f.store.markRead(advisor,c.id,detail.readThrough),{status:404});
  await f.act(admin,c.id,'status',{status:'closed'});await f.store.setAdvisor(admin,{profileId:11,enabled:false});
  detail=await f.store.detail(other,c.id);assert.equal(detail.permissions.manage,false);assert.deepEqual(await f.store.markRead(other,c.id,detail.readThrough),{ok:true,unreadCount:0});
  const beforeDelete=(await f.store.detail(admin,c.id)).conversation;await f.store.deleteConversation(auditor,c.id,{version:beforeDelete.version,requestId:randomUUID(),confirmation:'ELIMINAR'});
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CrmReadState" WHERE "conversationId"=$1`,[c.id])).rows[0].n,0);
  await assert.rejects(f.store.markRead(admin,c.id,detail.readThrough),{status:404});
});

test('read endpoint uses strict same-origin input and authenticated actor without accepting receipt or user overrides',async()=>{
  const id=randomUUID(),boundary=randomUUID(),session={id:2,sedeId:1,nombre:'Asesor de prueba',activo:true,rolNombre:'ADMIN',perfilTipo:'VENDEDOR',perfilId:10,sessionKey:'private-session'},calls=[];
  const loader=modules({}, {session,mocks:{'server-only':{},'@/lib/crm-storage':{crmStore:{async markRead(actor,conversationId,readThrough){calls.push({actor,conversationId,readThrough});return {ok:true,unreadCount:1};}}}}});
  const route=loader.load('app/api/crm/[id]/read/route.ts'),context={params:Promise.resolve({id})};
  const request=(body,origin='https://conectamos.test')=>new Request(`https://conectamos.test/api/crm/${id}/read`,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
  for(const body of [{readThrough:boundary,actorKey:'admin:1'},{readThrough:boundary,readAt:new Date().toISOString()},{readThrough:null},{}])assert.equal((await route.POST(request(body),context)).status,400);
  assert.equal((await route.POST(request({readThrough:boundary},'https://foreign.test'),context)).status,403);assert.equal(calls.length,0);
  const response=await route.POST(request({readThrough:boundary}),context);assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,unreadCount:1});
  assert.equal(calls[0].actor.key,'profile:10');assert.equal(calls[0].actor.central,false);assert.equal(calls[0].conversationId,id);assert.equal(calls[0].readThrough,boundary);
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  assert.equal(core.parseCrmFilters(new URLSearchParams('filter=unread&section=closed&stage=nuevo_cliente')).filter,'unread');
  assert.throws(()=>core.parseCrmFilters(new URLSearchParams('filter=unread&filter=all')));
});
