import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {fixture,scope,admin,advisor,other,auditor,directAuditor,core,adapter,createCrmStore} from './crm-test-helpers.mjs';

const financials=['Financiera Alfa QA','Financiera Beta QA','Financiera Gamma QA'];
const legacy=['Etiqueta libre histórica QA','Financiera retirada histórica QA','  Histórica con espacios QA  '];
const longName=`Financiera comercial de nombre extenso QA ${'Departamento regional de atención '.repeat(7).trim()}`;
const filters={search:'',filter:'all',page:1};
const change=(c,tags,extra={})=>({action:'tags',tags,version:c.version,requestId:randomUUID(),...extra});
async function catalog(f,rows=financials.map(nombre=>({nombre,tipo:'FINANCIERA'}))){
  // Same domain table as the application. Created only in this isolated PGlite DB.
  await f.db.exec(`CREATE TABLE "CatalogoPersonalVenta"(id serial PRIMARY KEY,tipo text NOT NULL,nombre text NOT NULL,"nombreNormalizado" text NOT NULL,
    "aplicaIntermediacion" boolean NOT NULL DEFAULT false,"porcentajeIntermediacion" double precision NOT NULL DEFAULT 0,
    "createdAt" timestamptz NOT NULL DEFAULT now(),"updatedAt" timestamptz NOT NULL DEFAULT now(),UNIQUE(tipo,"nombreNormalizado"));`);
  for(const row of rows)await addFinancial(f,row.nombre,row.tipo);
}
async function addFinancial(f,name,tipo='FINANCIERA'){
  return (await f.db.query(`INSERT INTO "CatalogoPersonalVenta"(tipo,nombre,"nombreNormalizado","aplicaIntermediacion","porcentajeIntermediacion") VALUES($1,$2,$3,true,9.75) RETURNING id,nombre`,[tipo,name,name.replace(/\s+/g,' ').trim().toUpperCase()])).rows[0];
}
async function customer(f,phone='573470008001',owner=advisor){
  await f.ingest([f.inbound(phone)]);const pending=(await f.list()).conversations.find(row=>row.contactId===phone);
  if(owner)await f.act(admin,pending.id,'assign',{profileId:owner.profileId});
  return (await f.store.detail(admin,pending.id)).conversation;
}
async function setup(t,{withCatalog=true,rows}={}){
  const f=await fixture(t);
  if(withCatalog)await catalog(f,rows);
  for(const actor of [advisor,other])await f.store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});
  return {f,c:await customer(f)};
}
async function persisted(f,id){return (await f.db.query(`SELECT tags,version FROM "CrmConversation" WHERE id=$1`,[id])).rows[0];}
function safeCatalogFailure(inbox){
  assert.deepEqual(inbox.tagOptions,[]);assert.equal(typeof inbox.tagOptionsError,'string');assert.ok(inbox.tagOptionsError.length);
  assert.doesNotMatch(inbox.tagOptionsError,/CatalogoPersonalVenta|SELECT |relation |column |stack|42703|42P01/i);
}

test('financial tag options come only from current FINANCIERA rows, expose names and IDs only, and never seed a fallback catalog',async t=>{
  const rows=[{tipo:'JALADOR',nombre:'Persona comercial QA'},{tipo:'FINANCIERA',nombre:financials[0]},{tipo:'CERRADOR',nombre:'Cierre comercial QA'},{tipo:'FINANCIERA',nombre:financials[1]}];
  const {f}=await setup(t,{rows});
  for(const actor of [advisor,admin,auditor,directAuditor]){
    const inbox=await f.list(actor);assert.equal(inbox.tagOptionsError,null);
    assert.deepEqual(inbox.tagOptions.map(row=>row.name).sort(),financials.slice(0,2).sort());
    for(const option of inbox.tagOptions){assert.equal(typeof option.id,'number');assert.ok(option.id>0);assert.deepEqual(Object.keys(option).sort(),['id','name']);}
  }
  const added=await addFinancial(f,financials[2]);
  assert.ok((await f.list(advisor)).tagOptions.some(row=>row.id===added.id&&row.name===financials[2]));
  await f.db.query(`DELETE FROM "CatalogoPersonalVenta" WHERE tipo='FINANCIERA'`);
  const empty=await f.list(advisor);assert.deepEqual(empty.tagOptions,[]);assert.equal(empty.tagOptionsError,null);
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CatalogoPersonalVenta"`)).rows[0].n,2);
});

test('new tags must match a current financial name exactly, deduplicate repeated names and reject free text atomically',async t=>{
  const {f,c}=await setup(t);
  const tagged=await f.store.mutate(advisor,c.id,change(c,[financials[0],financials[0],financials[1]]));
  assert.deepEqual(tagged.conversation.tags,financials.slice(0,2));
  const before=await persisted(f,c.id);
  for(const name of ['Texto libre nuevo QA',financials[0].toLowerCase(),'Persona comercial QA']){
    await assert.rejects(f.store.mutate(advisor,c.id,change(tagged.conversation,[...tagged.conversation.tags,name])),{status:409,code:'INVALID_FINANCIAL_TAG'});
    assert.deepEqual(await persisted(f,c.id),before);
  }
  const valid=await f.store.mutate(advisor,c.id,change(tagged.conversation,[...tagged.conversation.tags,financials[2]]));
  assert.deepEqual(valid.conversation.tags,financials);
});

test('real catalog names longer than 160 characters persist and filter in full without truncation or the former 40-character limit',async t=>{
  assert.ok(longName.length>160);
  const {f,c}=await setup(t,{rows:[{tipo:'FINANCIERA',nombre:longName}]});
  assert.equal((await f.list(advisor)).tagOptions[0].name,longName);
  const tagged=await f.store.mutate(advisor,c.id,change(c,[longName]));
  assert.deepEqual(tagged.conversation.tags,[longName]);assert.deepEqual((await persisted(f,c.id)).tags,[longName]);
  const parsed=core.parseCrmFilters(new URLSearchParams({tag:longName}));assert.equal(parsed.tag,longName);
  const inbox=await f.list(advisor,{tag:longName}),board=await f.store.board(advisor,{...filters,tag:longName});
  assert.equal(inbox.total,1);assert.equal(board.totalAll,1);
  assert.deepEqual(inbox.conversations[0].tags,[longName]);
  assert.equal((await f.list(advisor,{tag:longName.slice(0,40)})).total,0);
});

test('historical labels remain untouched when adding current financial tags and remain removable after their catalog disappears',async t=>{
  const {f,c}=await setup(t);
  await f.db.query(`UPDATE "CrmConversation" SET tags=$2::text[] WHERE id=$1`,[c.id,legacy]);
  const historical=(await f.store.detail(advisor,c.id)).conversation;
  assert.deepEqual(historical.tags,legacy);
  const mixed=await f.store.mutate(advisor,c.id,change(historical,[...legacy,financials[0]]));
  assert.deepEqual(mixed.conversation.tags,[...legacy,financials[0]]);
  await f.db.query(`DROP TABLE "CatalogoPersonalVenta"`);
  const keep=await f.store.mutate(advisor,c.id,change(mixed.conversation,[legacy[1],financials[0]]));
  assert.deepEqual(keep.conversation.tags,[legacy[1],financials[0]]);
  const clear=await f.store.mutate(advisor,c.id,change(keep.conversation,[]));assert.deepEqual(clear.conversation.tags,[]);
  const failure=await f.list(advisor);safeCatalogFailure(failure);assert.equal(failure.conversations.length,1);
  assert.deepEqual(failure.conversations[0].tags,[]);
});

test('real catalog SQL failures recover their transaction, preserve conversation history and fail closed only for new labels',async t=>{
  const {f,c}=await setup(t,{withCatalog:false});
  await f.db.query(`UPDATE "CrmConversation" SET tags=$2::text[] WHERE id=$1`,[c.id,legacy]);
  for(const state of ['missing table','malformed table']){
    if(state==='malformed table')await f.db.exec(`CREATE TABLE "CatalogoPersonalVenta"(id integer PRIMARY KEY,tipo text)`);
    const inbox=await f.list(advisor);safeCatalogFailure(inbox);assert.equal(inbox.total,1);assert.deepEqual(inbox.conversations[0].tags,legacy);
    const detail=await f.store.detail(advisor,c.id);assert.equal(detail.messages.length,1);assert.deepEqual(detail.conversation.tags,legacy);
    const before=await persisted(f,c.id);
    await assert.rejects(f.store.mutate(advisor,c.id,change(detail.conversation,[...legacy,financials[0]])),{status:503,code:'FINANCIAL_TAG_CATALOG_UNAVAILABLE'});
    assert.deepEqual(await persisted(f,c.id),before);
    await f.act(advisor,c.id,'note',{text:`Nota conservada con ${state}`});
    const after=await f.store.detail(advisor,c.id);assert.equal(after.messages.length,1);assert.deepEqual(after.conversation.tags,legacy);
  }
  const current=(await f.store.detail(advisor,c.id)).conversation;
  await f.store.mutate(advisor,c.id,change(current,[legacy[0]]));
  assert.deepEqual((await f.store.detail(advisor,c.id)).conversation.tags,[legacy[0]]);
  assert.equal((await f.store.detail(advisor,c.id)).notes.length,2);
});

test('tag mutations revalidate advisor ownership, database roles, sessions and retired read-only membership',async t=>{
  const {f,c}=await setup(t),foreign=await customer(f,'573470008002',other);
  await assert.rejects(f.store.mutate(advisor,foreign.id,change(foreign,[financials[0]])),{status:404});
  await assert.rejects(f.store.mutate({...advisor,central:true,role:'admin'},foreign.id,change(foreign,[financials[0]])),{status:403});
  for(const actor of [admin,auditor,directAuditor]){
    const current=(await f.store.detail(actor,foreign.id)).conversation;
    await f.store.mutate(actor,foreign.id,change(current,[financials[0]]));
  }
  await f.act(advisor,c.id,'status',{status:'closed'});await f.store.setAdvisor(auditor,{profileId:advisor.profileId,enabled:false});
  const historical=await f.store.detail(advisor,c.id);assert.equal(historical.permissions.manage,false);
  await assert.rejects(f.store.mutate(advisor,c.id,change(historical.conversation,[financials[0]])),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replaced-session' WHERE id=$1`,[other.profileId]);
  await assert.rejects(f.list(other),{status:401});
});

test('an acknowledged tag retry remains idempotent after catalog deletion while a new attempt cannot add the retired financial tag',async t=>{
  const {f,c}=await setup(t),input=change(c,[financials[0]]);
  await f.store.mutate(advisor,c.id,input);await f.db.query(`DELETE FROM "CatalogoPersonalVenta" WHERE nombre=$1`,[financials[0]]);
  const replay=await f.store.mutate(advisor,c.id,input);
  assert.equal(replay.conversation.version,c.version+1);assert.deepEqual(replay.conversation.tags,[financials[0]]);
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_TAGS'`,[c.id])).rows[0].n,1);
  const fresh=await customer(f,'573470008003',advisor);
  await assert.rejects(f.store.mutate(advisor,fresh.id,change(fresh,[financials[0]])),{status:409,code:'INVALID_FINANCIAL_TAG'});
  const removed=await f.store.mutate(advisor,c.id,change(replay.conversation,[]));
  await assert.rejects(f.store.mutate(advisor,c.id,change(removed.conversation,[financials[0]])),{code:'INVALID_FINANCIAL_TAG'});
  assert.deepEqual((await persisted(f,c.id)).tags,[]);
});

test('tag writes lock catalog rows at validation, enforce versions and the 15-tag cap, and roll back rejected changes',async t=>{
  const {f,c}=await setup(t),trace=[],base=adapter(f.db);
  const traced={...base,$transaction:run=>base.$transaction(tx=>run({$queryRawUnsafe:async(sql,...values)=>{trace.push({sql,values});return tx.$queryRawUnsafe(sql,...values);}}))};
  const store=createCrmStore(traced,{scope,now:f.now});
  await store.mutate(advisor,c.id,change(c,[financials[0]]));
  assert.ok(trace.some(entry=>/FROM\s+"CatalogoPersonalVenta"/.test(entry.sql)&&/FOR SHARE/.test(entry.sql)),'new labels are validated with a row share lock so a concurrent catalog deletion waits');
  const current=(await f.store.detail(advisor,c.id)).conversation;
  const results=await Promise.allSettled(financials.slice(1).map(name=>f.store.mutate(advisor,c.id,change(current,[financials[0],name]))));
  assert.equal(results.filter(row=>row.status==='fulfilled').length,1);assert.equal(results.filter(row=>row.status==='rejected'&&row.reason.status===409).length,1);
  const latest=(await f.store.detail(advisor,c.id)).conversation,before=await persisted(f,c.id);
  await assert.rejects(f.store.mutate(advisor,c.id,change(latest,Array.from({length:16},(_,index)=>`Etiqueta ${index}`))),{status:400});
  await assert.rejects(f.store.mutate(advisor,c.id,change(latest,[...latest.tags,'Etiqueta inválida nueva'])),{code:'INVALID_FINANCIAL_TAG'});
  assert.deepEqual(await persisted(f,c.id),before);
});

test('catalog bigint and string IDs serialize as safe numbers; invalid IDs fail closed without aborting CRM reads or writes',async t=>{
  const {f,c}=await setup(t);await f.db.query(`ALTER TABLE "CatalogoPersonalVenta" ALTER COLUMN id TYPE bigint`);
  const base=adapter(f.db);
  const mapped=convert=>createCrmStore({...base,$transaction:run=>base.$transaction(tx=>run({$queryRawUnsafe:async(sql,...values)=>{
    const rows=await tx.$queryRawUnsafe(sql,...values);
    return /FROM\s+"CatalogoPersonalVenta"/.test(sql)?rows.map(row=>({...row,id:convert(row.id)})):rows;
  }}))},{scope,now:f.now});
  for(const convert of [id=>BigInt(id),id=>String(id)]){
    const inbox=await mapped(convert).inbox(advisor,filters);
    assert.equal(inbox.tagOptionsError,null);assert.deepEqual(inbox.tagOptions.map(row=>row.name),financials);
    assert.ok(inbox.tagOptions.every(row=>Number.isSafeInteger(row.id)&&row.id>0));assert.doesNotThrow(()=>JSON.stringify(inbox));
  }
  for(const invalid of ['invalid-id',0,9007199254740993n]){
    const store=mapped(()=>invalid),inbox=await store.inbox(advisor,filters);safeCatalogFailure(inbox);
    assert.equal(inbox.total,1);assert.equal(inbox.conversations[0].id,c.id);assert.doesNotThrow(()=>JSON.stringify(inbox));
    const before=await persisted(f,c.id);
    await assert.rejects(store.mutate(advisor,c.id,change(c,[financials[0]])),{status:503,code:'FINANCIAL_TAG_CATALOG_UNAVAILABLE'});
    assert.deepEqual(await persisted(f,c.id),before);
  }
});
