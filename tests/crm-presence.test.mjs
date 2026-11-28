import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,admin,advisor} from './crm-test-helpers.mjs';

async function member(f){return (await f.list(admin)).team.find(row=>row.profileId===advisor.profileId);}

test('adding a member never invents a connection; a fresh unavailable CRM pulse is connected but unavailable',async t=>{
  const f=await fixture(t);await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:true});
  let row=await member(f);assert.equal(row.online,false);assert.equal(row.available,false);
  const stored=(await f.db.query(`SELECT "lastSeenAt","sessionKey","userId","sedeId" FROM "CrmAdvisor" WHERE "profileId"=$1`,[advisor.profileId])).rows[0];
  assert.deepEqual(stored,{lastSeenAt:null,sessionKey:null,userId:null,sedeId:null});
  await f.store.presence(advisor,{available:false});row=await member(f);assert.equal(row.online,true);assert.equal(row.available,false);
  await f.store.presence(advisor,{available:true});row=await member(f);assert.equal(row.online,true);assert.equal(row.available,true);
  await f.store.presence(advisor,{available:false});row=await member(f);assert.equal(row.online,true);assert.equal(row.available,false);
  assert.equal((await f.list(admin)).total,0,'presence cannot create or assign conversations');
});

test('connection expires at 90s and a renewed CRM heartbeat does not bypass a replaced or idle platform session',async t=>{
  const f=await fixture(t);await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:true});
  await f.store.presence(advisor,{available:true});f.advance(89999);
  let row=await member(f);assert.equal(row.online,true);assert.equal(row.available,true);
  f.advance(1);row=await member(f);assert.equal(row.online,false);assert.equal(row.available,false);
  assert.equal((await f.db.query(`SELECT available FROM "CrmAdvisor" WHERE "profileId"=$1`,[advisor.profileId])).rows[0].available,true,'the preference alone cannot claim fresh presence');
  await f.store.presence(advisor,{available:true});row=await member(f);assert.equal(row.online,true);assert.equal(row.available,true);
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replacement-profile-session',"activeSessionLastSeenAt"=$1 WHERE id=$2`,[f.now(),advisor.profileId]);
  row=await member(f);assert.equal(row.online,false);assert.equal(row.available,false);
  await assert.rejects(f.store.presence(advisor,{available:true}),{status:401});
  const replacement={...advisor,sessionKey:'replacement-profile-session'};
  await f.store.presence(replacement,{available:false});row=await member(f);assert.equal(row.online,true);assert.equal(row.available,false);
  f.advance(3600000);
  // Keep the observing administrator active without renewing the advisor's session.
  await f.db.query(`UPDATE "Usuario" SET "activeSessionLastSeenAt"=$1 WHERE id=$2`,[f.now(),admin.userId]);
  row=await member(f);assert.equal(row.online,false);assert.equal(row.available,false);
  await assert.rejects(f.store.presence(replacement,{available:true}),{status:401});
});
