import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {fixture,adapter,root} from './crm-test-helpers.mjs';
import {modules} from './invoice-payments-test-helpers.mjs';

const migration=readFileSync(`${root}/scripts/apply-marketing-schema.sql`,'utf8');
const metaEnv={MARKETING_META_BUSINESS_ID:'55000000000001',MARKETING_META_AD_ACCOUNT_ID:'66000000000001',MARKETING_META_ACCESS_TOKEN:'store-offline-marketing-token',MARKETING_META_GRAPH_API_VERSION:'v27.0'};
const adminSession={id:1,perfilId:null,perfilTipo:null,rolNombre:'ADMIN',nombre:'Admin QA',sedeId:1},sellerSession={id:2,perfilId:10,perfilTipo:'VENDEDOR',rolNombre:'ADMIN',nombre:'Acceso sede',perfilNombre:'Asesor QA',sedeId:1};
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const windowRange=(days=3)=>({since:new Date(Date.parse(today())-(days-1)*86400000).toISOString().slice(0,10),until:today()});
function snapshot(range){return {range,syncedAt:new Date().toISOString(),account:{id:`act_${metaEnv.MARKETING_META_AD_ACCOUNT_ID}`,accountId:metaEnv.MARKETING_META_AD_ACCOUNT_ID,businessId:metaEnv.MARKETING_META_BUSINESS_ID,name:'Cuenta sintética aislada',currency:'COP',timezoneName:'America/Bogota',accountStatus:1},objects:[],insights:[{level:'ad',objectId:'99000000000001',adId:'99000000000001',campaignId:'77000000000001',adsetId:'88000000000001',name:'Anuncio sintético QA',since:range.since,until:range.until,currency:'COP',breakdowns:{},spendCop:60000,conversationsStarted:15,costPerConversationCop:4000,attributionSetting:'7d_click,1d_view'}]};}
async function setup(t,{configured=false,install=true,provider,campaignProvider}={}){
  const f=await fixture(t),keys=[...Object.keys(metaEnv),'MARKETING_META_PAGE_ID','MARKETING_META_INSTAGRAM_ID','MARKETING_META_CAMPAIGN_ACCESS_TOKEN','MARKETING_OPENAI_API_KEY'],prior=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  for(const key of keys)delete process.env[key];if(configured)Object.assign(process.env,metaEnv);
  t.after(()=>{for(const [key,value]of Object.entries(prior)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
  if(install)await f.db.exec(migration);
  const db=adapter(f.db),meta={},calls=[];let session=adminSession;
  const loader=modules(db,{mocks:{'server-only':{},'./prisma':db,'./auth':{getSessionUser:async()=>session},'./marketing-meta':meta}});
  Object.assign(meta,loader.load('lib/marketing-meta.ts'),{createMarketingMetaAdapter:()=>({
    async snapshot(range){calls.push(range);return provider?provider(range,meta):snapshot(range);},
    ...campaignProvider,
  })});
  const store=loader.load('lib/marketing-store.ts'),access=loader.load('lib/marketing-access.ts'),types=loader.load('lib/marketing-types.ts'),domain=loader.load('lib/marketing-domain.ts');
  const admin=await access.marketingAccessFor(adminSession),draft=domain.parseMarketingDraft(types.IPHONE_TOLIMA_DRAFT);
  const task=(action,input,requestId=randomUUID())=>store.marketingTask(requestId,action,input);
  return {...f,store,access,types,domain,admin,draft,task,calls,meta,loader,configure(){Object.assign(process.env,metaEnv);},setSession(next){session=next;}};
}

test('marketing migration is additive and repeatable, keeps existing CRM rows and enforces append-only audit',async t=>{
  const f=await setup(t,{install:false}),range=windowRange();
  await f.ingest([f.inbound()]);const original=(await f.list()).conversations[0];
  const before=await f.store.marketingOverview(f.admin,range);assert.equal(before.schemaReady,false);assert.equal(before.snapshot,null);assert.equal(before.integration.status,'not_configured');
  await f.db.exec(migration);const task=f.task('draft',{input:f.draft});await f.store.saveMarketingDraft(f.admin,task,f.draft,null,null);
  const saved=(await f.db.query('SELECT * FROM "MarketingDraft"')).rows[0],audit=(await f.db.query('SELECT * FROM "MarketingAudit"')).rows[0];
  await f.db.exec(migration);assert.deepEqual((await f.db.query('SELECT * FROM "MarketingDraft"')).rows[0],saved);assert.deepEqual((await f.db.query('SELECT * FROM "MarketingAudit"')).rows[0],audit);assert.equal((await f.list()).conversations[0].id,original.id);
  await assert.rejects(f.db.query('UPDATE "MarketingAudit" SET action=$2 WHERE id=$1',[audit.id,'Alterado']));await assert.rejects(f.db.query('DELETE FROM "MarketingAudit" WHERE id=$1',[audit.id]));
  assert.equal((await f.store.marketingOverview(f.admin,range)).schemaReady,true);await assert.rejects(f.db.query('INSERT INTO "MarketingSettings"(id) VALUES(2)'));
});

test('shared local drafts persist once per request and edit version and reject UUID payload reuse or stale edits without leaking pending ledger rows',async t=>{
  const f=await setup(t),request=f.task('draft',{input:f.draft});await Promise.all([f.store.saveMarketingDraft(f.admin,request,f.draft,null,null),f.store.saveMarketingDraft(f.admin,request,f.draft,null,null)]);
  let rows=(await f.db.query('SELECT * FROM "MarketingDraft"')).rows;assert.equal(rows.length,1);assert.deepEqual(rows[0].input,f.draft);assert.equal(rows[0].version,1);
  assert.equal((await f.db.query('SELECT status FROM "MarketingRequest"')).rows[0].status,'complete');assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingAudit"')).rows[0].n,1);
  const changed={...f.draft,headline:'Título revisado'};await assert.rejects(f.store.saveMarketingDraft(f.admin,f.task('draft',{input:changed},request.id),changed,null,null),{status:409});
  const edit={id:rows[0].id,version:1},update=f.task('draft',{input:changed,edit});await f.store.saveMarketingDraft(f.admin,update,changed,null,edit);await f.store.saveMarketingDraft(f.admin,update,changed,null,edit);
  rows=(await f.db.query('SELECT * FROM "MarketingDraft"')).rows;assert.equal(rows[0].version,2);assert.equal(rows[0].input.headline,changed.headline);
  const stale=f.task('draft',{input:f.draft,edit});await assert.rejects(f.store.saveMarketingDraft(f.admin,stale,f.draft,null,edit),{status:409});assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingRequest" WHERE "requestId"=$1',[stale.id])).rows[0].n,0);
  const foreign={key:'user:2:profile:10',name:'Asesor QA',capabilities:{canDraft:true,canSync:false,canManageRules:false,canAnalyze:false,canManageAccess:false}};
  await f.store.saveMarketingDraft(foreign,f.task('draft',{input:f.draft}),f.draft,null,{...edit,version:2});assert.equal((await f.db.query('SELECT version FROM "MarketingDraft"')).rows[0].version,3);
});

test('selected-profile grants stay independent of the base administrator login and unconfigured views contain no invented Meta or sales metrics',async t=>{
  const f=await setup(t),range=windowRange();f.setSession(sellerSession);assert.equal(await f.access.marketingAccessFor(sellerSession),null);await assert.rejects(f.access.getMarketingAccess(),{status:403});
  const key=f.access.marketingActorKey(2,10);await f.db.query('INSERT INTO "MarketingAccess"("actorKey","userId","profileId","canDraft","grantedBy") VALUES($1,2,10,true,$2)',[key,f.admin.key]);
  const actor=await f.access.getMarketingAccess();assert.equal(actor.key,key);assert.equal(actor.capabilities.canDraft,true);assert.equal(actor.capabilities.canManageAccess,false);assert.equal(actor.capabilities.canSync,false);assert.throws(()=>f.access.assertMarketingCapability(actor,'canSync'),{status:403});
  await f.store.saveMarketingDraft(actor,f.task('draft',{input:f.draft}),f.draft,null,null);const view=await f.store.marketingOverview(actor,range);assert.equal(view.drafts.length,1);assert.equal(view.drafts[0].status,'draft');assert.equal(view.integration.configured,false);assert.equal(view.snapshot,null);assert.equal(view.commercial.attributedConversations,null);assert.equal(view.simulation,null);assert.deepEqual(view.grants,[]);
  f.configure();const awaiting=await f.store.marketingOverview(actor,range);assert.equal(awaiting.integration.status,'awaiting_sync');assert.equal(awaiting.integration.accountId,metaEnv.MARKETING_META_AD_ACCOUNT_ID);assert.equal(awaiting.snapshot,null);
  await f.db.query('DELETE FROM "MarketingAccess" WHERE "actorKey"=$1',[key]);await assert.rejects(f.access.getMarketingAccess(),{status:403});assert.equal(f.calls.length,0);
});

test('a read-only grant cannot POST any Marketing mutation and even administrators must pass same-origin CSRF checks',async t=>{
  const f=await setup(t),key=f.access.marketingActorKey(2,10);await f.db.query('INSERT INTO "MarketingAccess"("actorKey","userId","profileId","grantedBy") VALUES($1,2,10,$2)',[key,f.admin.key]);f.setSession(sellerSession);
  const route=f.loader.load('app/api/marketing-ia/route.ts'),payload={draft:{input:f.draft},sync:{},rules:{rules:f.types.MARKETING_DEFAULT_RULES},simulate:{},analyze:{question:'¿Cómo van mis campañas?'},access:{userId:2,profileId:10,permissions:null}},request=(action,origin='https://conectamos.test')=>new Request('https://conectamos.test/api/marketing-ia',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({action,requestId:randomUUID(),range:windowRange(),...payload[action]})});
  assert.equal((await route.GET(new Request('https://conectamos.test/api/marketing-ia'))).status,200);
  for(const action of ['draft','sync','rules','simulate','analyze','access'])assert.equal((await route.POST(request(action))).status,403,action);
  f.setSession(adminSession);assert.equal((await route.POST(request('draft','https://foreign.invalid'))).status,403);
  for(const table of ['MarketingDraft','MarketingRequest','MarketingAudit','MarketingSync'])assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "${table}"`)).rows[0].n,0);
  assert.equal(f.calls.length,0);
});

test('campaign controls require the central administrator and acknowledge only the requested account and campaign',async t=>{
  const accountId=metaEnv.MARKETING_META_AD_ACCOUNT_ID,campaignId='77000000000001';
  const changes=[],reads=[];
  const state={id:campaignId,status:'PAUSED',effectiveStatus:'PAUSED',observedAt:new Date().toISOString()};
  const f=await setup(t,{configured:true,campaignProvider:{campaignState:input=>{reads.push(input);return state;},changeCampaignState:input=>{
    changes.push(input);return {outcome:'confirmed',campaign:{...state,status:input.status,effectiveStatus:input.status}};
  }}});
  const route=f.loader.load('app/api/marketing-ia/campaign-state/route.ts');
  const path='https://conectamos.app/api/marketing-ia/campaign-state';
  const query=new URLSearchParams({campaignId,accountId});
  const requestId=randomUUID(),input={campaignId,accountId,requestId,expectedStatus:'ACTIVE',status:'PAUSED'};
  const post=(body=input,origin='https://conectamos.app')=>route.POST(new Request(path,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}));
  const get=()=>route.GET(new Request(`${path}?${query}`));

  assert.equal((await f.store.marketingOverview(f.admin,windowRange())).integration.stateChangeConfigured,false);
  process.env.MARKETING_META_CAMPAIGN_ACCESS_TOKEN='isolated-campaign-writer-token';
  assert.equal((await f.store.marketingOverview(f.admin,windowRange())).integration.stateChangeConfigured,true);
  assert.equal((await post(input,'https://foreign.invalid')).status,403);
  assert.equal((await post({...input,accountId:'66000000000999'})).status,409);
  assert.equal((await post({...input,campaignId:'77000000000001/photos'})).status,400);
  assert.equal((await post({...input,daily_budget:50000})).status,400);
  assert.equal((await post({...input,status:'ARCHIVED'})).status,400);
  assert.equal((await post({...input,status:'ACTIVE'})).status,400);
  f.setSession(null);
  assert.equal((await post()).status,401);
  f.setSession(sellerSession);
  await f.db.query('INSERT INTO "MarketingAccess" ("actorKey","userId","profileId","canSync","grantedBy") VALUES ($1,2,10,true,$2)', ['user:2:profile:10','user:1:profile:none']);
  assert.equal((await post()).status,403);
  assert.equal((await get()).status,403);
  assert.equal(changes.length,0);
  assert.equal(reads.length,0);
  f.setSession(adminSession);
  assert.deepEqual(await (await post()).json(),{accountId,campaign:state,confirmed:true});
  assert.deepEqual(await (await post()).json(),{accountId,campaign:state,confirmed:true});
  assert.equal((await post({...input,expectedStatus:'PAUSED',status:'ACTIVE'})).status,409);
  assert.equal(changes.length,1);
  assert.equal(reads.length,1);
  assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingAudit"')).rows[0].n,1);
});

test('pending campaign state persists only after confirmed Meta readback and survives loading other periods without changing metric timestamps',async t=>{
  const accountId=metaEnv.MARKETING_META_AD_ACCOUNT_ID,campaignId='77000000000001',observedAt=new Date().toISOString();
  const old=new Date(Date.now()-60000).toISOString();
  const saved=range=>({...snapshot(range),syncedAt:old,catalogueStartedAt:old,objects:[
    {id:campaignId,level:'campaign',name:'Campaña aislada',status:'ACTIVE',effectiveStatus:'ACTIVE'},
    {id:campaignId,level:'adset',name:'Conjunto aislado',status:'ACTIVE',effectiveStatus:'ACTIVE'},
  ]});
  let state={id:campaignId,status:'ACTIVE',effectiveStatus:'ACTIVE',observedAt};
  const f=await setup(t,{configured:true,provider:saved,campaignProvider:{campaignState:()=>state,changeCampaignState:()=>({outcome:'pending'})}});
  const first=windowRange(),second=windowRange(7);
  for(const range of [first,second])await f.store.syncMarketing(f.admin,f.task('sync',{range}),range);
  const input={accountId,campaignId,expectedStatus:'ACTIVE',status:'PAUSED'};
  const path='https://conectamos.app/api/marketing-ia/campaign-state';
  const query=new URLSearchParams({campaignId,accountId});
  const route=f.loader.load('app/api/marketing-ia/campaign-state/route.ts');
  const reply=await route.POST(new Request(path,{method:'POST',headers:{origin:'https://conectamos.app','content-type':'application/json'},body:JSON.stringify({...input,requestId:randomUUID()})}));
  assert.equal(reply.status,202);
  assert.deepEqual(await reply.json(),{accountId,campaignId,confirmed:false});
  const get=async()=>(await route.GET(new Request(`${path}?${query}`))).json();
  assert.equal((await get()).campaign.status,'ACTIVE');
  assert.equal((await f.store.marketingOverview(f.admin,first)).snapshot.objects[0].status,'ACTIVE');
  state={...state,status:'PAUSED',effectiveStatus:'PAUSED'};
  assert.equal((await get()).campaign.status,'PAUSED');
  for(const range of [first,second]){
    const view=await f.store.marketingOverview(f.admin,range);
    assert.equal(view.snapshot.objects[0].effectiveStatus,'PAUSED');
    assert.equal(view.snapshot.objects[1].effectiveStatus,'ACTIVE');
    assert.equal(view.snapshot.insights[0].spendCop,60000);
    assert.equal(view.snapshot.syncedAt,old);
    assert.equal(view.integration.lastSyncedAt,old);
  }
  const audit=(await f.db.query('SELECT action,details FROM "MarketingAudit" WHERE details->>\'campaignId\'=$1 ORDER BY "createdAt"',[campaignId])).rows;
  assert.deepEqual(audit.map(row=>row.action),['Cambio de campaña pendiente en Meta','Estado de campaña confirmado en Meta']);
  assert.equal(audit[1].details.status,'PAUSED');
  assert.equal(audit[1].details.accountId,accountId);
  assert.equal(audit[1].details.businessId,metaEnv.MARKETING_META_BUSINESS_ID);
});

test('media bytes are durable, deduplicated per actor and shared only through an existing draft',async t=>{
  const f=await setup(t),bytes=Buffer.from([137,80,78,71,13,10,26,10]),actor={...f.admin,key:'user:2:profile:10',capabilities:{...f.admin.capabilities,canManageAccess:false}};
  const first=await f.store.saveMarketingMedia(f.admin,'image/png',bytes),second=await f.store.saveMarketingMedia(f.admin,'image/png',bytes);assert.equal(first,second);assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingMedia"')).rows[0].n,1);
  await assert.rejects(f.store.readMarketingMedia(actor,first),{status:404});await assert.rejects(f.store.saveMarketingDraft(actor,f.task('draft',{input:f.draft}),f.draft,first,null),{status:404});
  await f.store.saveMarketingDraft(f.admin,f.task('draft',{input:f.draft}),f.draft,first,null);assert.deepEqual(Buffer.from((await f.store.readMarketingMedia(actor,first)).bytes),bytes);assert.equal((await f.store.marketingOverview(f.admin,windowRange())).drafts[0].mediaId,first);assert.equal(f.calls.length,0);
});

test('read-only sync stores a complete scoped snapshot once, releases its lease and rejects a simultaneous claimant without persisting its pending task',async t=>{
  const f=await setup(t,{configured:true}),range=windowRange(),task=f.task('sync',{range});await f.store.syncMarketing(f.admin,task,range);await f.store.syncMarketing(f.admin,task,range);assert.equal(f.calls.length,1);
  const view=await f.store.marketingOverview(f.admin,range);assert.equal(view.integration.status,'ready');assert.equal(view.snapshot.account.accountId,metaEnv.MARKETING_META_AD_ACCOUNT_ID);assert.deepEqual(view.snapshot.range,range);assert.equal(view.snapshot.insights[0].spendCop,60000);assert.equal(JSON.stringify(view).includes(metaEnv.MARKETING_META_ACCESS_TOKEN),false);
  const sync=(await f.db.query('SELECT * FROM "MarketingSync"')).rows[0];assert.equal(sync.leaseId,null);assert.equal(sync.leaseUntil,null);assert.ok(sync.lastSyncedAt);
  await f.db.query('UPDATE "MarketingSync" SET "leaseId"=$2,"leaseUntil"=now()+interval \'5 minutes\' WHERE "accountId"=$1',[metaEnv.MARKETING_META_AD_ACCOUNT_ID,randomUUID()]);const busy=f.task('sync',{range,attempt:'busy'});
  await assert.rejects(f.store.syncMarketing(f.admin,busy,range),{status:409});assert.equal(f.calls.length,1);assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingRequest" WHERE "requestId"=$1',[busy.id])).rows[0].n,0);
});

test('failed sync preserves the previous snapshot, sanitizes errors and backs off without automatically repeating the provider read',async t=>{
  let fail=false;const f=await setup(t,{configured:true,provider:(range,meta)=>{if(fail)throw new meta.MarketingMetaError('META_RATE_LIMIT','private provider fixture token',503,true,90000);return snapshot(range);}}),range=windowRange();
  await f.store.syncMarketing(f.admin,f.task('sync',{range}),range);const original=(await f.db.query('SELECT * FROM "MarketingSnapshot"')).rows[0];fail=true;
  const failed=f.task('sync',{range,attempt:'failure'});await assert.rejects(f.store.syncMarketing(f.admin,failed,range),{status:502});assert.equal(f.calls.length,2);assert.deepEqual((await f.db.query('SELECT * FROM "MarketingSnapshot"')).rows[0],original);
  const state=(await f.db.query('SELECT * FROM "MarketingSync"')).rows[0];assert.equal(state.leaseId,null);assert.ok(state.nextRetryAt>new Date());assert.equal(state.lastError.includes('private'),false);assert.equal((await f.db.query('SELECT status FROM "MarketingRequest" WHERE "requestId"=$1',[failed.id])).rows[0].status,'failed');
  await assert.rejects(f.store.syncMarketing(f.admin,f.task('sync',{range,attempt:'too-soon'}),range),{status:409});assert.equal(f.calls.length,2);const view=await f.store.marketingOverview(f.admin,range);assert.equal(view.integration.status,'error');assert.equal(JSON.stringify(view).includes('private provider fixture token'),false);assert.ok(view.snapshot);
});

test('rule previews require the exact saved evaluation window and are idempotently audited and invalidated when policy changes',async t=>{
  const f=await setup(t,{configured:true}),range=windowRange(30),window=windowRange(3);await f.store.syncMarketing(f.admin,f.task('sync',{range}),range);
  await assert.rejects(f.store.simulateMarketing(f.admin,f.task('simulate',{range}),range),{status:409});assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingSimulation"')).rows[0].n,0);
  await f.store.syncMarketing(f.admin,f.task('sync',{range:window}),window);const task=f.task('simulate',{range});await f.store.simulateMarketing(f.admin,task,range);await f.store.simulateMarketing(f.admin,task,range);
  assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingSimulation"')).rows[0].n,1);const view=await f.store.marketingOverview(f.admin,range);assert.equal(view.simulation.decisions[0].outcome,'would_pause');assert.equal(view.simulation.decisions[0].costPerConversationCop,4000);
  const rules={...f.types.MARKETING_DEFAULT_RULES,maxCostPerConversationCop:5000},update=f.task('rules',{rules});await f.store.saveMarketingRules(f.admin,update,rules);await f.store.saveMarketingRules(f.admin,update,rules);const changed=await f.store.marketingOverview(f.admin,range);assert.deepEqual(changed.rules,rules);assert.equal(changed.simulation,null);assert.equal(f.calls.length,2);
});

test('rotating the business with the same account hides prior snapshots and simulations and blocks export without another provider call',async t=>{
  const f=await setup(t,{configured:true}),range=windowRange(3);
  await f.store.syncMarketing(f.admin,f.task('sync',{range}),range);
  await f.store.simulateMarketing(f.admin,f.task('simulate',{range}),range);
  const before=await f.store.marketingOverview(f.admin,range);assert.equal(before.integration.status,'ready');assert.ok(before.snapshot);assert.ok(before.simulation);assert.equal((await f.store.marketingReport(range)).account.businessId,metaEnv.MARKETING_META_BUSINESS_ID);assert.equal(f.calls.length,1);
  process.env.MARKETING_META_BUSINESS_ID='55000000000999';
  const after=await f.store.marketingOverview(f.admin,range);assert.equal(after.integration.configured,true);assert.equal(after.integration.accountId,metaEnv.MARKETING_META_AD_ACCOUNT_ID);assert.equal(after.integration.status,'awaiting_sync');assert.equal(after.integration.lastSyncedAt,null);assert.equal(after.snapshot,null);assert.equal(after.simulation,null);
  await assert.rejects(f.store.marketingReport(range),{status:409});await assert.rejects(f.store.simulateMarketing(f.admin,f.task('simulate',{range,business:'rotated'}),range),{status:409});assert.equal(f.calls.length,1);
  assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingSnapshot"')).rows[0].n,1);assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "MarketingSimulation"')).rows[0].n,1);
});

test('a rejected audit insert rolls back draft and request atomically instead of exposing a completed unaudited operation',async t=>{
  const f=await setup(t),request=f.task('draft',{input:f.draft});
  await f.db.exec(`CREATE FUNCTION qa_reject_marketing_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated QA audit failure'; END $$;
    CREATE TRIGGER qa_reject_marketing_audit BEFORE INSERT ON "MarketingAudit" FOR EACH ROW EXECUTE FUNCTION qa_reject_marketing_audit();`);
  await assert.rejects(f.store.saveMarketingDraft(f.admin,request,f.draft,null,null));
  for(const table of ['MarketingDraft','MarketingRequest','MarketingAudit'])assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "${table}"`)).rows[0].n,0);
});
