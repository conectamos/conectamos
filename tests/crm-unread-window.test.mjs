import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,admin,advisor,auditor} from './crm-test-helpers.mjs';

async function create(t){const f=await fixture(t);await f.connect(advisor);await f.ingest([f.inbound()]);const c=(await f.list()).conversations[0];await f.act(admin,c.id,'assign',{profileId:advisor.profileId});return {...f,id:c.id};}
async function outgoing(f,count){await f.db.query(`INSERT INTO "CrmMessage"("conversationId",scope,wamid,direction,text,author,"sentAt","deliveryStatus") SELECT $1::uuid,$2,'wamid.window_out_'||n,'outbound','Respuesta sintética','Asesor A',$3::timestamptz+(n||' seconds')::interval,'sent' FROM generate_series(1,$4::integer) n`,[f.id,'33000000000001:22000000000001',f.now(),count]);}

test('opening a chat after more than 200 outbound messages includes its real inbound boundary and persists personal read state',async t=>{
  const f=await create(t);await outgoing(f,205);const before=await f.store.detail(advisor,f.id);
  assert.equal(before.messages.length,200);assert.equal(before.historyTruncated,true);assert.equal(before.conversation.unreadCount,1);assert.ok(before.readThrough);
  assert.ok(before.messages.some(message=>message.id===before.readThrough&&message.direction==='inbound'));
  for(let i=1;i<before.messages.length;i++)assert.ok(Date.parse(before.messages[i-1].sentAt)<=Date.parse(before.messages[i].sentAt));
  const timeline=(await f.db.query(`SELECT version,"lastContactAt","waitingSince","updatedAt" FROM "CrmConversation" WHERE id=$1`,[f.id])).rows[0];
  assert.deepEqual(await f.store.markRead(advisor,f.id,before.readThrough),{ok:true,unreadCount:0});
  const after=await f.store.detail(advisor,f.id);assert.equal(after.conversation.unreadCount,0);assert.equal(after.readThrough,before.readThrough);assert.deepEqual(after.messages,before.messages);
  assert.deepEqual((await f.db.query(`SELECT version,"lastContactAt","waitingSince","updatedAt" FROM "CrmConversation" WHERE id=$1`,[f.id])).rows[0],timeline);
  assert.equal((await f.store.detail(admin,f.id)).conversation.unreadCount,1);assert.equal((await f.store.detail(auditor,f.id)).conversation.unreadCount,1);
});

test('a late inbound outside the chronological window is included, while a later race remains unread until separately shown',async t=>{
  const f=await create(t),initial=await f.store.detail(advisor,f.id);await f.store.markRead(advisor,f.id,initial.readThrough);await outgoing(f,205);
  f.advance(1000);const late=f.inbound(initial.conversation.contactId,{timestamp:'2026-11-27T12:00:00Z',text:'Entrante tardío sintético'});await f.ingest([late]);
  const opened=await f.store.detail(advisor,f.id);assert.equal(opened.messages.length,200);assert.equal(opened.conversation.unreadCount,1);
  assert.equal(opened.messages.find(message=>message.id===opened.readThrough).text,late.text);
  await f.ingest([f.inbound(initial.conversation.contactId,{timestamp:'2026-11-26T12:00:00Z',text:'Carrera posterior sintética'})]);
  assert.deepEqual(await f.store.markRead(advisor,f.id,opened.readThrough),{ok:true,unreadCount:1});
  assert.equal((await f.list(advisor,{filter:'unread'})).total,1);assert.equal((await f.list(advisor)).metrics.unread,1);
  const newer=await f.store.detail(advisor,f.id);assert.notEqual(newer.readThrough,opened.readThrough);assert.equal(newer.messages.find(message=>message.id===newer.readThrough).text,'Carrera posterior sintética');
  await f.store.markRead(advisor,f.id,newer.readThrough);assert.equal((await f.list(advisor,{filter:'unread'})).total,0);assert.equal((await f.list(advisor)).metrics.unread,0);
});
