import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {fixture,admin,advisor,other,auditor,directAuditor} from './crm-test-helpers.mjs';

const baseName='Nombre WhatsApp original QA',phone='573470009001';
const filters={search:'',filter:'all',page:1};
const rename=(c,name,extra={})=>({action:'rename',name,version:c.version,requestId:randomUUID(),...extra});
const cards=board=>board.columns.flatMap(column=>column.conversations);
async function customer(f,contact=phone,{owner=advisor,name=baseName,closed=false}={}){
  const incoming=f.inbound(contact,{name});await f.ingest([incoming]);
  const pending=(await f.list()).conversations.find(row=>row.contactId===contact);
  if(owner)await f.act(admin,pending.id,'assign',{profileId:owner.profileId});
  if(closed)await f.act(admin,pending.id,'status',{status:'closed'});
  return {incoming,c:(await f.store.detail(admin,pending.id)).conversation};
}
async function setup(t,options={}){
  const f=await fixture(t);
  for(const actor of [advisor,other])await f.store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});
  return {f,...await customer(f,phone,options)};
}
async function raw(f,id){return (await f.db.query(`SELECT * FROM "CrmConversation" WHERE id=$1`,[id])).rows[0];}

test('renaming normalizes a persistent visible override in detail, inbox and board without changing WhatsApp identity or ownership',async t=>{
  const {f,c}=await setup(t),before=await raw(f,c.id),custom='José Cliente comercial QA';
  const result=await f.store.mutate(advisor,c.id,rename(c,'  Jose\u0301\tCliente\n comercial\u0000  QA  '));
  assert.equal(result.conversation.name,custom);assert.equal(result.conversation.customName,custom);
  assert.equal(result.conversation.version,c.version+1);
  assert.equal((await f.list(advisor)).conversations[0].name,custom);
  assert.equal(cards(await f.store.board(advisor,filters))[0].name,custom);
  assert.equal(cards(await f.store.board(advisor,filters))[0].customName,custom);
  const after=await raw(f,c.id);assert.equal(after.name,baseName);assert.equal(after.customName,custom);
  for(const key of ['scope','phoneNumberId','wabaId','contactId','phone','assigneeProfileId','assigneeName','sedeId','status','stage'])assert.deepEqual(after[key],before[key],`${key} is independent from the customer label`);
  const audits=(await f.db.query(`SELECT metadata FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_RENAME'`,[c.id])).rows;
  assert.equal(audits.length,1);assert.equal(audits[0].metadata.customNameSet,true);
  assert.doesNotMatch(JSON.stringify(audits),/José|Cliente comercial|Nombre WhatsApp|previousName|"name"/);
});

test('new inbound events update the WhatsApp base while preserving the override, searchable by both names and phone; null restores the latest base',async t=>{
  const {f,c}=await setup(t),custom='Empresa visible comercial QA',latest='Nombre WhatsApp posterior QA';
  await f.store.mutate(advisor,c.id,rename(c,custom));
  f.advance(1000);await f.ingest([f.inbound(phone,{name:latest,text:'Nuevo mensaje real de fixture'})]);
  const incoming=(await f.store.detail(advisor,c.id)).conversation;
  assert.equal(incoming.name,custom);assert.equal(incoming.customName,custom);
  assert.equal((await raw(f,c.id)).name,latest);
  for(const search of [custom,latest,phone]){
    assert.equal((await f.list(advisor,{search})).total,1);
    assert.equal((await f.store.board(advisor,{...filters,search})).totalAll,1);
  }
  const reset=await f.store.mutate(advisor,c.id,rename(incoming,null));
  assert.equal(reset.conversation.name,latest);assert.equal(reset.conversation.customName,null);
  assert.equal((await f.list(advisor,{search:custom})).total,0);
  assert.equal((await f.store.board(advisor,{...filters,search:custom})).totalAll,0);
  assert.equal((await raw(f,c.id)).customName,null);
  const audit=(await f.db.query(`SELECT metadata FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_RENAME' ORDER BY "createdAt",id`,[c.id])).rows;
  assert.equal(audit.length,2);assert.equal(audit.filter(row=>row.metadata.customNameSet===false).length,1);
});

test('scoped advisors rename only their own customers; administrators and both auditor forms retain global access',async t=>{
  const {f,c}=await setup(t),{c:foreign}=await customer(f,'573470009002',{owner:other});
  await assert.rejects(f.store.mutate(advisor,foreign.id,rename(foreign,'Nombre no autorizado')),{status:404});
  await assert.rejects(f.store.mutate({...advisor,central:true,role:'admin'},foreign.id,rename(foreign,'Nombre suplantado')),{status:403});
  for(const [index,actor] of [admin,auditor,directAuditor].entries()){
    const current=(await f.store.detail(actor,foreign.id)).conversation;
    const result=await f.store.mutate(actor,foreign.id,rename(current,`Nombre del gestor ${index}`));
    assert.equal(result.conversation.name,`Nombre del gestor ${index}`);
  }
  await f.act(admin,c.id,'assign',{profileId:other.profileId});
  await assert.rejects(f.store.mutate(advisor,c.id,rename(c,'Intento del antiguo responsable')),{status:404});
  assert.equal((await f.store.detail(other,c.id)).conversation.customName,null);
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='sesion-reemplazada' WHERE id=$1`,[other.profileId]);
  const current=(await f.store.detail(admin,foreign.id)).conversation;
  await assert.rejects(f.store.mutate(other,foreign.id,rename(current,'Sesión inválida')),{status:401});
});

test('retired advisors retain a closed customer label as read-only history and cannot change or reset it',async t=>{
  const {f,c}=await setup(t,{closed:true});
  await f.store.mutate(advisor,c.id,rename(c,'Histórico personalizado QA'));
  await f.store.setAdvisor(auditor,{profileId:advisor.profileId,enabled:false});
  const history=await f.store.detail(advisor,c.id);
  assert.equal(history.conversation.name,'Histórico personalizado QA');assert.equal(history.permissions.manage,false);
  for(const name of ['Alteración tras retiro',null])await assert.rejects(f.store.mutate(advisor,c.id,rename(history.conversation,name)),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  f.advance(1000);await f.ingest([f.inbound(phone,{name:'Base reabierta QA'})]);
  await assert.rejects(f.store.detail(advisor,c.id),{status:404});
  const pending=(await f.store.detail(admin,c.id)).conversation;
  assert.equal(pending.status,'pending');assert.equal(pending.assigneeProfileId,null);assert.equal(pending.name,'Histórico personalizado QA');
  await f.store.mutate(auditor,c.id,rename(pending,null));
  assert.equal((await f.store.detail(admin,c.id)).conversation.name,'Base reabierta QA');
});

test('rename retries share their ledger result while competing versions, modified payloads and stale inbound snapshots conflict',async t=>{
  const {f,c}=await setup(t),change=rename(c,'Cambio idempotente QA');
  await Promise.all([f.store.mutate(advisor,c.id,change),f.store.mutate(advisor,c.id,change)]);
  let current=(await f.store.detail(advisor,c.id)).conversation;assert.equal(current.version,c.version+1);
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_RENAME'`,[c.id])).rows[0].n,1);
  await assert.rejects(f.store.mutate(advisor,c.id,{...change,name:'Otro contenido con el mismo UUID'}),{status:409});
  const results=await Promise.allSettled(['Competidor A QA','Competidor B QA'].map(name=>f.store.mutate(advisor,c.id,rename(current,name))));
  assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
  assert.equal(results.filter(row=>row.status==='rejected'&&row.reason.status===409).length,1);
  current=(await f.store.detail(advisor,c.id)).conversation;
  f.advance(1000);await f.ingest([f.inbound(phone,{name:'Base de otro evento QA'})]);
  await assert.rejects(f.store.mutate(advisor,c.id,rename(current,'Versión anterior al mensaje')),{status:409});
  await f.store.mutate(advisor,c.id,change);
  const after=(await f.store.detail(advisor,c.id)).conversation;
  assert.equal(after.name,current.name);assert.equal(after.version,current.version+1);
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_RENAME'`,[c.id])).rows[0].n,2);
});

test('rename rejects blank, overlong, malformed and extra fields without truncating or mutating any persisted state',async t=>{
  const {f,c}=await setup(t),before=await raw(f,c.id);
  const invalid=[rename(c,''),rename(c,' \t\n\u0000 '),rename(c,'\u200b\u200e'),rename(c,'\ud800'),rename(c,'X'.repeat(161)),rename(c,42),rename(c,{text:'Objeto inválido'}),rename(c,undefined),rename(c,'Cliente',{phone:'573470009099'}),rename(c,'Cliente',{version:0})];
  for(const input of invalid)await assert.rejects(f.store.mutate(advisor,c.id,input),{status:400});
  assert.deepEqual(await raw(f,c.id),before);
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_RENAME'`,[c.id])).rows[0].n,0);
  const boundary='X'.repeat(160),valid=await f.store.mutate(advisor,c.id,rename(c,boundary));
  assert.equal(valid.conversation.name,boundary);assert.equal(valid.conversation.customName.length,160);
});

test('literal wildcard and HTML-like names are stored as data and searched literally without widening customer scope',async t=>{
  const {f,c}=await setup(t),literal='<Cliente 100%_real> QA';
  await customer(f,'573470009003',{owner:other,name:'Cliente 100X real ajeno QA'});
  await f.store.mutate(advisor,c.id,rename(c,literal));
  for(const search of ['%','_',literal]){
    const own=await f.list(advisor,{search}),all=await f.store.board(admin,{...filters,search});
    assert.equal(own.total,1);assert.equal(own.conversations[0].id,c.id);
    assert.equal(all.totalAll,1);assert.equal(cards(all)[0].name,literal);
  }
  assert.equal((await raw(f,c.id)).customName,literal);
});

test('permanent deletion erases the custom name and no replay or fresh customer history inherits the override',async t=>{
  const {f,c,incoming}=await setup(t),custom='Nombre comercial privado borrable QA';
  await f.store.mutate(advisor,c.id,rename(c,custom));
  const current=(await f.store.detail(admin,c.id)).conversation;
  await f.store.deleteConversation(auditor,c.id,{version:current.version,requestId:randomUUID(),confirmation:'ELIMINAR'});
  const tombstone=await raw(f,c.id);assert.ok(tombstone.deletedAt);assert.equal(tombstone.customName,null);
  const retained={tombstone};
  for(const table of ['CrmAudit','CrmRequest','CrmDeletedEvent'])retained[table]=(await f.db.query(`SELECT * FROM "${table}"`)).rows;
  assert.equal(JSON.stringify(retained).includes(custom),false);
  await f.ingest([incoming]);assert.equal((await f.list()).total,0);
  f.advance(1000);await f.ingest([f.inbound(phone,{name:'Cliente nuevo tras eliminación QA'})]);
  const fresh=(await f.list()).conversations[0];assert.notEqual(fresh.id,c.id);
  assert.equal(fresh.name,'Cliente nuevo tras eliminación QA');assert.equal(fresh.customName,null);
  assert.equal(fresh.assigneeProfileId,null);assert.equal(fresh.status,'pending');
  assert.equal((await f.store.detail(admin,fresh.id)).messages.length,1);
});
