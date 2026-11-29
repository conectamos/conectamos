import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createJiti} from 'jiti';
import {fixture,adapter,root,admin,advisor,auditor,directAuditor,migration} from './crm-test-helpers.mjs';
import {verifyCrmSchema} from '../scripts/verify-crm-schema.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createCrmGroupsStore}=await jiti.import('../lib/crm-groups-storage.ts');
const groupScope={wabaId:'88000000000001',phoneNumberId:'99000000000001',groupId:'Y2FwaV9ncm91cDphLWZpeHR1cmU=',name:'Grupo de pruebas aislado'};
const anotherScope={...groupScope,groupId:'Y2FwaV9ncm91cDphbm90aGVy'};
async function setup(t){
  const f=await fixture(t),store=createCrmGroupsStore(adapter(f.db),f.now);let sequence=0;
  const incoming=(overrides={})=>({wamid:`wamid.group_fixture_${++sequence}`,author:'Participante de pruebas',participantId:'CO.123456789012345',text:'Consulta de grupo',sentAt:f.now().toISOString(),...overrides});
  const ingest=(messages=[],extra={})=>store.ingest({scope:groupScope,messages,statuses:[],availability:[],...extra});
  return {...f,groups:store,incoming,groupIngest:ingest};
}

test('groups additive schema is repeatable, strictly verified and isolated from individual messages',async t=>{
  const f=await setup(t);await f.db.exec(migration);assert.deepEqual(await verifyCrmSchema(f.db),{tables:16,triggers:3});
  await f.groupIngest([f.incoming()]);assert.equal((await f.list()).total,0);
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM "CrmMessage"')).rows[0].n,0);
  await assert.rejects(f.db.query(`INSERT INTO "CrmGroupMessage"("groupRecordId",direction,author,text,"sentAt","deliveryStatus","participantId") VALUES($1,'inbound','Prueba','x',now(),'sent','CO.test')`,[randomUUID()]));
  await assert.rejects(f.db.query(`UPDATE "CrmGroup" SET status='inventado'`));
  await f.db.exec('ALTER TABLE "CrmGroupMessage" DROP COLUMN "postStartedAt"');
  await assert.rejects(f.groups.inbox(admin,groupScope,false),{code:'SCHEMA_REQUIRED'});
  await assert.rejects(verifyCrmSchema(f.db));
});

test('groups enforce verified roles, selected profiles, sessions and membership even without configuration',async t=>{
  const f=await setup(t);
  assert.deepEqual(await f.groups.inbox(admin,null,false),{configured:false,group:null,messages:[],hasMore:false});
  assert.equal((await f.groups.inbox(admin,{...groupScope,groupId:'opaque.~@example'},false)).configured,true);
  await assert.rejects(f.groups.inbox(admin,{...groupScope,groupId:'..'},false),{code:'GROUP_NOT_CONFIGURED'});
  await assert.rejects(f.groups.inbox(advisor,null,false),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  await f.connect();await f.groups.authorize(advisor);await f.groups.authorize(auditor);await f.groups.authorize(directAuditor);
  await assert.rejects(f.groups.authorize({...advisor,central:true}),{status:403});
  await assert.rejects(f.groups.authorize({...advisor,profileId:12,key:'profile:12',sessionKey:'facturador-session'}),{status:403});
  await f.store.setAdvisor(auditor,{profileId:10,enabled:false});
  await assert.rejects(f.groups.inbox(advisor,groupScope,true),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  await f.db.query(`UPDATE "Usuario" SET "activeSessionKey"='replaced' WHERE id=1`);
  await assert.rejects(f.groups.inbox(admin,null,false),{status:401});
});

test('group inbound retries deduplicate by exact scope; ordered history is bounded without creating customer chats',async t=>{
  const f=await setup(t),first=f.incoming();
  await Promise.all(Array.from({length:4},()=>f.groupIngest([first])));
  let inbox=await f.groups.inbox(admin,groupScope,true);assert.equal(inbox.messages.length,1);assert.equal(inbox.group.id,groupScope.groupId);assert.equal(inbox.group.canSend,true);
  assert.equal(inbox.messages[0].author,first.author);assert.equal(Object.hasOwn(inbox.messages[0],'participantId'),false);
  await f.groupIngest([first],{scope:anotherScope});assert.equal((await f.groups.inbox(admin,anotherScope,true)).messages.length,1);
  for(let n=0;n<104;n++){f.advance(1000);await f.groupIngest([f.incoming({text:`Mensaje ${n}`})]);}
  inbox=await f.groups.inbox(admin,groupScope,true);assert.equal(inbox.messages.length,100);assert.equal(inbox.hasMore,true);
  assert.equal(inbox.messages[0].text,'Mensaje 4');assert.equal(inbox.messages.at(-1).text,'Mensaje 103');
  assert.equal((await f.groups.inbox(admin,anotherScope,true)).messages.length,1);
  assert.equal((await f.list()).total,0);
  assert.equal(JSON.stringify(inbox).includes('session'),false);
});

test('send claims are durable, signed once and scoped; retries preserve authors across name changes and never claim twice',async t=>{
  const f=await setup(t);await f.connect();await f.groupIngest([f.incoming()]);
  const request=randomUUID(),claims=await Promise.all(Array.from({length:3},()=>f.groups.startSend(advisor,groupScope,request,'Hola al grupo',true)));
  assert.equal(claims.filter(c=>c.shouldSend).length,1);assert.equal(new Set(claims.map(c=>c.message.id)).size,1);
  const message=claims[0].message;assert.equal(message.text,'Asesor A:\nHola al grupo');assert.equal(message.author,'Asesor A');
  const replay=await f.groups.startSend({...advisor,name:'Nombre actualizado'},groupScope,request,'Hola al grupo',false);
  assert.equal(replay.shouldSend,false);assert.deepEqual(replay.message,message);
  assert.deepEqual(await f.groups.attempt(advisor,groupScope,request),message);
  assert.equal(await f.groups.attempt(admin,groupScope,request),null);
  assert.equal(await f.groups.attempt(advisor,anotherScope,request),null);
  await assert.rejects(f.groups.startSend(advisor,groupScope,request,'Otro mensaje',true),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(f.groups.startSend(advisor,groupScope,randomUUID(),'x'.repeat(4096),true),{code:'SIGNED_TEXT_TOO_LONG'});
  await f.groups.beforeSend(advisor,groupScope,message.id);
  await assert.rejects(f.groups.beforeSend(advisor,groupScope,message.id),{code:'SEND_ALREADY_STARTED'});
  const accepted=await f.groups.finishSend(groupScope,message.id,{status:'accepted',wamid:'wamid.group_outbound_fixture'});assert.equal(accepted.deliveryStatus,'accepted');
  await f.groupIngest([f.incoming()],{scope:anotherScope});
  await assert.rejects(f.groups.beforeSend(advisor,anotherScope,message.id),{status:404});
  assert.equal((await f.groups.startSend(advisor,anotherScope,request,'Hola al grupo',true)).shouldSend,true);
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM "CrmReply"')).rows[0].n,0);
});

test('window uses any participant inbound and expires at 24 hours; disabled, suspended and deleted groups cannot send',async t=>{
  const f=await setup(t);
  assert.equal((await f.groups.inbox(admin,groupScope,true)).group.canSend,false);
  await assert.rejects(f.groups.startSend(admin,groupScope,randomUUID(),'Prueba',true),{code:'GROUP_WINDOW_CLOSED'});
  await f.groupIngest([f.incoming()]);
  await assert.rejects(f.groups.startSend(admin,groupScope,randomUUID(),'Prueba',false),{code:'GROUP_SEND_DISABLED'});
  f.advance(86400000);await f.refreshSessions();
  await assert.rejects(f.groups.startSend(admin,groupScope,randomUUID(),'Prueba',true),{code:'GROUP_WINDOW_CLOSED'});
  await f.groupIngest([f.incoming({participantId:'CO.99999999999',author:'Otro participante'})]);
  const claim=await f.groups.startSend(auditor,groupScope,randomUUID(),'Respuesta del auditor',true);assert.equal(claim.message.text,'Auditor de pruebas:\nRespuesta del auditor');
  await f.groupIngest([],{availability:[{status:'suspended',sentAt:f.now().toISOString()}]});
  await assert.rejects(f.groups.beforeSend(auditor,groupScope,claim.message.id),{code:'GROUP_SUSPENDED'});
  await f.groupIngest([],{availability:[{status:'active',sentAt:new Date(f.now().getTime()-1000).toISOString()}]});assert.equal((await f.groups.inbox(admin,groupScope,true)).group.canSend,false);
  f.advance(1000);await f.groupIngest([],{availability:[{status:'active',sentAt:f.now().toISOString()}]});assert.equal((await f.groups.inbox(admin,groupScope,true)).group.canSend,true);
  f.advance(1000);await f.groupIngest([],{availability:[{status:'deleted',sentAt:f.now().toISOString()}]});
  f.advance(1000);await f.groupIngest([f.incoming()],{availability:[{status:'active',sentAt:f.now().toISOString()}]});
  await assert.rejects(f.groups.startSend(admin,groupScope,randomUUID(),'Prueba',true),{code:'GROUP_DELETED'});
});

test('preflight revalidates membership and sessions after the claim; stale or revoked attempts never authorize a POST',async t=>{
  const f=await setup(t);await f.connect();await f.groupIngest([f.incoming()]);
  const claim=await f.groups.startSend(advisor,groupScope,randomUUID(),'Respuesta',true);
  await f.store.setAdvisor(auditor,{profileId:10,enabled:false});await assert.rejects(f.groups.beforeSend(advisor,groupScope,claim.message.id),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  assert.equal((await f.db.query(`SELECT "postStartedAt" FROM "CrmGroupMessage" WHERE id=$1`,[claim.message.id])).rows[0].postStartedAt,null);
  await f.groups.finishSend(groupScope,claim.message.id,{status:'failed'});
  await f.connect();const next=await f.groups.startSend(advisor,groupScope,randomUUID(),'Otra respuesta',true);
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replaced' WHERE id=10`);await assert.rejects(f.groups.beforeSend(advisor,groupScope,next.message.id),{status:401});
  await f.groups.finishSend(groupScope,next.message.id,{status:'failed'});
  const expired=await f.groups.startSend(admin,groupScope,randomUUID(),'Otra respuesta',true);f.advance(120000);
  await assert.rejects(f.groups.beforeSend(admin,groupScope,expired.message.id),{code:'SEND_ALREADY_STARTED'});
  assert.equal((await f.groups.inbox(admin,groupScope,true)).messages.find(m=>m.id===expired.message.id).deliveryStatus,'uncertain');
});

test('signed callbacks reconcile uncertain sends and racing delivery never regresses; callback reference requires an actual POST',async t=>{
  const f=await setup(t);await f.groupIngest([f.incoming()]);
  const request=randomUUID(),claim=await f.groups.startSend(admin,groupScope,request,'Prueba',true),id=claim.message.id;
  const status=(value,overrides={})=>({wamid:'wamid.group_delivery_fixture',status:value,sentAt:f.now().toISOString(),reference:id,...overrides});
  await f.groupIngest([],{statuses:[status('read')]});assert.equal((await f.groups.inbox(admin,groupScope,true)).messages.find(m=>m.id===id).deliveryStatus,'sending');
  await assert.rejects(f.groups.finishSend(groupScope,id,{status:'accepted',wamid:'wamid.group_delivery_fixture'}),{code:'GROUP_RECEIPT_MISMATCH'});
  await f.groups.beforeSend(admin,groupScope,id);await f.groups.finishSend(groupScope,id,{status:'uncertain'});
  assert.equal((await f.groups.startSend(admin,groupScope,request,'Prueba',true)).shouldSend,false);
  assert.equal((await f.groups.attempt(admin,groupScope,request)).deliveryStatus,'uncertain');
  f.advance(1000);await f.groupIngest([],{statuses:[status('read')]});
  assert.equal((await f.groups.finishSend(groupScope,id,{status:'accepted',wamid:'wamid.group_delivery_fixture'})).deliveryStatus,'read');
  f.advance(1000);await f.groupIngest([],{statuses:[status('sent'),status('failed')]});
  assert.equal((await f.groups.finishSend(groupScope,id,{status:'uncertain'})).deliveryStatus,'read');
  await assert.rejects(f.groups.finishSend(groupScope,id,{status:'accepted',wamid:'wamid.other_delivery_fixture'}),{code:'GROUP_RECEIPT_MISMATCH'});
  const second=await f.groups.startSend(admin,groupScope,randomUUID(),'Segunda prueba',true);await f.groups.beforeSend(admin,groupScope,second.message.id);
  await f.groups.finishSend(groupScope,second.message.id,{status:'accepted',wamid:'wamid.fallback_fixture'});
  await f.groupIngest([],{statuses:[status('delivered',{wamid:'wamid.fallback_fixture',reference:null})]});
  assert.equal((await f.groups.inbox(admin,groupScope,true)).messages.find(m=>m.id===second.message.id).deliveryStatus,'delivered');
});

test('duplicates notify nothing, writes emit content-free group invalidations and invalid batches roll back atomically',async t=>{
  const f=await setup(t),base=adapter(f.db),trace=[];
  const groups=createCrmGroupsStore({...base,$transaction:fn=>base.$transaction(tx=>fn({$queryRawUnsafe(sql,...values){trace.push({sql,values});return tx.$queryRawUnsafe(sql,...values);}}))},f.now);
  const event=f.incoming(),batch={scope:groupScope,messages:[event],statuses:[],availability:[]};
  await groups.ingest(batch);assert.equal(trace.filter(v=>v.sql.includes('pg_notify')).length,1);
  trace.length=0;await groups.ingest(batch);assert.equal(trace.filter(v=>v.sql.includes('pg_notify')).length,0);
  await assert.rejects(groups.ingest({...batch,messages:[f.incoming(),f.incoming({wamid:'bad'})]}));
  assert.equal((await groups.inbox(admin,groupScope,true)).messages.length,1);
  trace.length=0;
  const claim=await groups.startSend(admin,groupScope,randomUUID(),'Prueba',true);const notice=trace.find(v=>v.sql.includes('pg_notify'));
  assert.match(notice.sql,/\{"kind":"groups"\}/);assert.deepEqual(notice.values,[]);assert.equal(notice.sql.includes(claim.message.text),false);
  const order=trace.map(v=>v.sql),permission=order.findIndex(sql=>sql.includes('FROM "Usuario"')),
    groupLock=order.findIndex(sql=>sql.includes('pg_advisory_xact_lock'));
  assert.ok(permission>=0&&groupLock>permission);
});
