import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {fixture,admin,advisor,other} from './crm-test-helpers.mjs';

const audioBytes=Buffer.concat([Buffer.from('OggS'),Buffer.alloc(24),Buffer.from('OpusHead'),Buffer.alloc(24)]);
const attachment=()=>({kind:'audio',mimeType:'audio/ogg',fileName:'audio.ogg',bytes:audioBytes,size:audioBytes.length,sha256:createHash('sha256').update(audioBytes).digest('hex')});
async function setup(t){const f=await fixture(t);await f.connect(advisor);await f.store.setAdvisor(admin,{profileId:other.profileId,enabled:true});await f.ingest([f.inbound()]);const pending=(await f.list()).conversations[0];const c=(await f.act(admin,pending.id,'assign',{profileId:advisor.profileId})).conversation;return {...f,c};}
async function queuedAudio(f){return f.store.queueReply(advisor,f.c.id,{requestId:randomUUID(),version:f.c.version,text:'',attachment:attachment()});}

test('audio requires its own confirmed header; header ACK/callback does not count attention, response time or cleared waiting',async t=>{
  const f=await setup(t),audio=await queuedAudio(f),header=await f.store.getReply(advisor,f.c.id,audio.attachment.signatureRequestId);
  assert.ok(header.fingerprint.startsWith(`signature:${audio.requestId}:`));assert.match(audio.fingerprint,/^[a-f0-9]{64}$/);
  const audioClaim=await f.store.claimReply(advisor,f.c.id,audio.requestId);
  await assert.rejects(f.store.beforeSend(advisor,audio.id,audioClaim.reply.leaseToken),{code:'SIGNATURE_NOT_CONFIRMED'});
  const headerClaim=await f.store.claimReply(advisor,f.c.id,header.requestId);await f.store.beforeSend(advisor,header.id,headerClaim.reply.leaseToken);
  await f.store.failReply(header.id,headerClaim.reply.leaseToken,{code:'ACK_LOST',uncertain:true});
  await assert.rejects(f.store.cancelReply(advisor,f.c.id,audio.requestId),{code:'SIGNATURE_PENDING'});
  assert.equal((await f.db.query(`SELECT count(*)::integer AS count FROM "CrmRequest" WHERE "actorKey"=$1`,[advisor.key])).rows[0].count,0,'a rejected cancellation leaves no advisor tombstone; the administrator assignment retains its own ledger');
  await f.ingest([],{statuses:[{id:'wamid.signature_callback',recipient:f.c.contactId,timestamp:f.now().toISOString(),status:'delivered',errorCodes:[],requestId:header.id}]});
  const inbox=await f.list();assert.equal(inbox.metrics.attended,0);assert.equal(inbox.team[0].attended,0);assert.equal(inbox.team[0].averageResponseSeconds,null);
  assert.equal((await f.list(advisor,{filter:'attended'})).total,0);assert.equal((await f.store.detail(advisor,f.c.id)).conversation.waitingSince,f.c.waitingSince);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS count FROM "CrmResponseSample"`)).rows[0].count,0);
  f.advance(30000);await f.store.beforeSend(advisor,audio.id,audioClaim.reply.leaseToken);await f.store.acceptReply(audio.id,audioClaim.reply.leaseToken,'wamid.actual_audio');
  const answered=await f.list();assert.equal(answered.metrics.attended,1);assert.equal(answered.team[0].attended,1);assert.equal(answered.team[0].averageResponseSeconds,30);
  assert.equal((await f.store.detail(advisor,f.c.id)).conversation.waitingSince,null);
  const samples=(await f.db.query(`SELECT "outboundMessageId" FROM "CrmResponseSample"`)).rows;assert.deepEqual(samples.map(s=>s.outboundMessageId),[audio.messageId]);
});

test('cancelling a queued audio atomically cancels its header including preflight leases and unblocks future sends',async t=>{
  const f=await setup(t),audio=await queuedAudio(f),header=await f.store.getReply(advisor,f.c.id,audio.attachment.signatureRequestId);
  const headerClaim=await f.store.claimReply(advisor,f.c.id,header.requestId),audioClaim=await f.store.claimReply(advisor,f.c.id,audio.requestId);
  const cancelled=await f.store.cancelReply(advisor,f.c.id,audio.requestId);assert.equal(cancelled.status,'failed');
  assert.equal((await f.store.getReply(advisor,f.c.id,header.requestId)).status,'failed');
  await assert.rejects(f.store.beforeSend(advisor,header.id,headerClaim.reply.leaseToken),{status:409});
  await assert.rejects(f.store.beforeSend(advisor,audio.id,audioClaim.reply.leaseToken),{status:409});
  assert.equal((await f.store.cancelReply(advisor,f.c.id,audio.requestId)).id,audio.id);
  const fresh=await f.store.queueReply(advisor,f.c.id,{requestId:randomUUID(),version:f.c.version,text:'Nuevo intento autorizado'});assert.equal(fresh.status,'queued');
  const ledger=(await f.db.query(`SELECT fingerprint FROM "CrmRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`,[advisor.key,audio.requestId])).rows[0];assert.match(ledger.fingerprint,/^[a-f0-9]{64}$/);assert.equal(ledger.fingerprint.startsWith('signature:'),false);
});

test('cancelling a request absent from outbox persists a standard-hash tombstone and blocks a late original upload',async t=>{
  const f=await setup(t),requestId=randomUUID();assert.equal(await f.store.cancelReply(advisor,f.c.id,requestId),null);assert.equal(await f.store.cancelReply(advisor,f.c.id,requestId),null);
  await assert.rejects(f.store.queueReply(advisor,f.c.id,{requestId,version:f.c.version,text:'Llegó tarde'}),{code:'SEND_CANCELLED'});
  assert.equal((await f.db.query(`SELECT count(*)::integer AS count FROM "CrmReply"`)).rows[0].count,0);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS count FROM "CrmMessage"`)).rows[0].count,1);
  const audits=(await f.db.query(`SELECT count(*)::integer AS count FROM "CrmAudit" WHERE action='REPLY_CANCELLED_BEFORE_CREATE'`)).rows[0];assert.equal(audits.count,1);
});

test('reassignment revokes queued media/header and allows the new advisor to send; replaced sessions never reach preflight',async t=>{
  const f=await setup(t),audio=await queuedAudio(f),header=await f.store.getReply(advisor,f.c.id,audio.attachment.signatureRequestId);
  const claim=await f.store.claimReply(advisor,f.c.id,header.requestId);await f.act(admin,f.c.id,'assign',{profileId:11});
  await assert.rejects(f.store.beforeSend(advisor,header.id,claim.reply.leaseToken),{status:404});
  const states=(await f.db.query(`SELECT status,"errorCode" FROM "CrmReply" WHERE "conversationId"=$1::uuid`,[f.c.id])).rows;assert.ok(states.every(s=>s.status==='failed'&&s.errorCode==='ASSIGNMENT_CHANGED'));
  const current=(await f.store.detail(other,f.c.id)).conversation,q=await f.store.queueReply(other,f.c.id,{requestId:randomUUID(),version:current.version,text:'Atiende el nuevo asesor'});assert.equal(q.status,'queued');
  const currentClaim=await f.store.claimReply(other,f.c.id,q.requestId);await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replacement-session' WHERE id=11`);
  await assert.rejects(f.store.beforeSend(other,q.id,currentClaim.reply.leaseToken),{status:401});
});

test('a posted or uncertain media attempt survives reassignment and is never silently cancelled',async t=>{
  const f=await setup(t),q=await f.store.queueReply(advisor,f.c.id,{requestId:randomUUID(),version:f.c.version,text:'Respuesta en tránsito'}),claim=await f.store.claimReply(advisor,f.c.id,q.requestId);
  await f.store.beforeSend(advisor,q.id,claim.reply.leaseToken);await f.store.failReply(q.id,claim.reply.leaseToken,{code:'ACK_LOST',uncertain:true});await f.act(admin,f.c.id,'assign',{profileId:11});
  const stored=(await f.db.query(`SELECT status,"sendStartedAt" FROM "CrmReply" WHERE id=$1::uuid`,[q.id])).rows[0];assert.equal(stored.status,'uncertain');assert.ok(stored.sendStartedAt);
});
