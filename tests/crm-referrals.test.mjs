import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import {createHmac,randomUUID} from 'node:crypto';
import {createJiti} from 'jiti';
import {fixture,root,scope,admin,advisor,other} from './crm-test-helpers.mjs';
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createMetaAttentionAdapter}=await jiti.import('../lib/crm-meta.ts');
const migration=readFileSync(path.join(root,'scripts/apply-marketing-referrals.sql'),'utf8');
const env={CRM_WHATSAPP_APP_SECRET:'isolated-referral-signing-secret',CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,CRM_WHATSAPP_DISPLAY_PHONE:'+573990000001',CRM_WHATSAPP_GRAPH_API_VERSION:'v27.0'};
async function setup(t,installed=true){
  const f=await fixture(t);if(installed)await f.db.exec(migration);let sequence=0;
  const parser=createMetaAttentionAdapter({env,now:()=>f.now().getTime(),fetch:async()=>{throw Error('No network allowed in referral fixtures');}});
  const reference={source_type:'ad',source_id:'88000000000001',ctwa_clid:'isolated_Meta-click_123',headline:'iPhone a crédito · anuncio sintético',source_url:'https://example.invalid/ad',image_url:'https://example.invalid/private',body:'Contenido externo que no se almacena',document:{number:'private-fixture'}};
  const message=(overrides={})=>({id:`wamid.referral_${++sequence}`,from:'573810000001',timestamp:String(Math.floor(f.now().getTime()/1000)),type:'text',text:{body:'Consulta sintética'},referral:{...reference},...overrides});
  const body=(messages,channel=scope)=>Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:channel.wabaId,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:channel.phoneNumberId},contacts:[{wa_id:'573810000001',profile:{name:'Contacto sintético'}}],messages}}]}]}));
  const parse=(messages,channel=scope)=>{const raw=body(messages,channel);return parser.parseWebhook(raw,`sha256=${createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(raw).digest('hex')}`);};
  const ingest=messages=>f.store.ingest(parse(messages));
  const conversation=async()=>{const c=(await f.list()).conversations[0];return f.store.detail(admin,c.id);};
  return {...f,parser,reference,message,body,parse,ingest,conversation};
}

test('only signed ad evidence is normalized, bounded and isolated from other businesses, lines, groups and arbitrary document/URL fields',async t=>{
  const f=await setup(t),m=f.message(),events=f.parse([m]);
  assert.deepEqual(events.messages[0].referral,{sourceType:'ad',adId:f.reference.source_id,ctwaClid:f.reference.ctwa_clid,headline:f.reference.headline});
  assert.doesNotMatch(JSON.stringify(events.messages[0].referral),/source_url|image_url|document|private|Contenido externo/);
  const raw=f.body([m]);assert.throws(()=>f.parser.parseWebhook(raw,'sha256='+'0'.repeat(64)),{code:'INVALID_SIGNATURE'});
  for(const channel of [{...scope,wabaId:'33000000009999'},{...scope,phoneNumberId:'22000000009999'}])assert.equal(f.parse([m],channel).messages.length,0);
  assert.equal(f.parse([{...m,group_id:'isolated-group'}]).messages.length,0);
  await assert.rejects(f.store.ingest({...events,scope:{...scope,wabaId:'33000000009999'}}),{code:'SCOPE_MISMATCH'});
  for(const referral of [{...f.reference,source_type:'post'},{...f.reference,source_type:'AD'},{...f.reference,source_id:'1 OR 1=1'},{...f.reference,source_id:88000000000001},null])assert.equal(f.parse([f.message({referral})]).messages[0].referral,undefined);
  const bounded=f.parse([f.message({referral:{...f.reference,ctwa_clid:'a'.repeat(2049),headline:'h'.repeat(501)}})]).messages[0].referral;
  assert.deepEqual(bounded,{sourceType:'ad',adId:f.reference.source_id});
});

test('ad reference and message persist atomically with duplicate protection; first observed evidence survives later clicks and out-of-order provider timestamps',async t=>{
  const f=await setup(t),m=f.message();await f.db.exec(migration);
  await Promise.all([f.ingest([m]),f.ingest([m]),f.ingest([m])]);
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "MarketingCrmReferral"`)).rows[0].n,1);
  const first=await f.conversation();assert.deepEqual(first.adReferral,{adId:f.reference.source_id,headline:f.reference.headline});
  f.advance(1000);await f.ingest([f.message({timestamp:String(Math.floor(f.now().getTime()/1000)-60),referral:{source_type:'ad',source_id:'88000000000002',headline:'Otro anuncio sintético'}})]);
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "MarketingCrmReferral"`)).rows[0].n,2);
  assert.deepEqual((await f.conversation()).adReferral,first.adReferral);
  const dto=JSON.stringify(await f.conversation());assert.equal(dto.includes(f.reference.ctwa_clid),false);assert.equal(dto.includes('example.invalid'),false);
  const stored=(await f.db.query(`SELECT r.*,m.id,m.direction FROM "MarketingCrmReferral" r JOIN "CrmMessage" m ON m.id=r."messageId" ORDER BY m."readSequence"`)).rows;
  assert.equal(stored[0].ctwaClid,f.reference.ctwa_clid);assert.equal(stored[0].direction,'inbound');
});

test('absent optional schema and absent/malformed reference leave the original CRM usable without fabricated attribution',async t=>{
  const f=await setup(t,false);await f.ingest([f.message()]);assert.equal((await f.conversation()).adReferral,null);
  assert.equal((await f.conversation()).messages.length,1);await f.db.exec(migration);
  await f.ingest([f.message({referral:undefined}),f.message({referral:{source_type:'ad',source_id:'bad'}})]);
  assert.equal((await f.conversation()).messages.length,3);assert.equal((await f.conversation()).adReferral,null);
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "MarketingCrmReferral"`)).rows[0].n,0);
  await f.ingest([f.message({referral:{source_type:'ad',source_id:'88000000000003'}})]);
  assert.deepEqual((await f.conversation()).adReferral,{adId:'88000000000003',headline:null});
});

test('installed-schema write failure rolls back message/contact capture so a retry can recover both records',async t=>{
  const f=await setup(t),m=f.message();
  await f.db.exec(`CREATE FUNCTION reject_referral_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated fixture failure'; END $$;CREATE TRIGGER reject_referral_fixture BEFORE INSERT ON "MarketingCrmReferral" FOR EACH ROW EXECUTE FUNCTION reject_referral_fixture();`);
  await assert.rejects(f.ingest([m]),/isolated fixture failure/);
  for(const table of ['MarketingCrmReferral','CrmMessage','CrmConversation','CrmContactAlias'])assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "${table}"`)).rows[0].n,0);
  await f.db.exec(`DROP TRIGGER reject_referral_fixture ON "MarketingCrmReferral"`);await f.ingest([m]);assert.equal((await f.conversation()).messages.length,1);assert.equal((await f.conversation()).adReferral.adId,f.reference.source_id);
});

test('normal CRM ownership scopes the evidence, and deleting history physically cascades references without resurrecting them on webhook replay',async t=>{
  const f=await setup(t),m=f.message();await f.connect(advisor);await f.connect(other);await f.ingest([m]);
  const c=(await f.conversation()).conversation;await f.act(admin,c.id,'assign',{profileId:advisor.profileId});
  assert.equal((await f.store.detail(advisor,c.id)).adReferral.adId,f.reference.source_id);await assert.rejects(f.store.detail(other,c.id),{status:404});
  const current=await f.store.detail(admin,c.id);await f.store.deleteConversation(admin,c.id,{version:current.conversation.version,requestId:randomUUID(),confirmation:'ELIMINAR'});
  assert.equal((await f.db.query(`SELECT count(*)::integer n FROM "MarketingCrmReferral"`)).rows[0].n,0);
  await assert.rejects(f.store.detail(admin,c.id),{status:404});await f.ingest([m]);assert.equal((await f.list()).total,0);
  await f.ingest([f.message({referral:{source_type:'ad',source_id:'88000000000004'}})]);const fresh=await f.conversation();assert.notEqual(fresh.conversation.id,c.id);assert.equal(fresh.messages.length,1);assert.equal(fresh.adReferral.adId,'88000000000004');
});
