import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {createJiti} from 'jiti';
import {createFinancialConsentDb,createFinancialConsentFixture,fakeMetaEnv,financialConsentLinkModule} from './financial-consent-fixture.mjs';
import {fixture,scope as crmScope,adapter as crmDbAdapter} from './crm-test-helpers.mjs';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createFinancialIngestHook}=await jiti.import('../lib/crm-financial-webhook.ts');
const {createFinancialSender,APPROVED_FINANCIAL_ACT_DIGEST,APPROVED_FINANCIAL_POLICY,configuredFinancialRuntime}=await jiti.import('../lib/crm-financial-entrypoints.ts');
const {createFinancialLinkPost,FINANCIAL_LINK_ENDPOINT}=await jiti.import('../lib/crm-financial-link-http.ts');
const {createMetaAttentionAdapter}=await jiti.import('../lib/crm-meta.ts');
const {financialConsentPolicyDigest,createFinancialConsentGate}=await jiti.import('../lib/crm-financial-consent.ts');
const {signMfinDelivery,verifyMfinDelivery}=await jiti.import('../lib/crm-financial-envelope.ts');
const {createDurableFinancialOutbox}=await jiti.import('../lib/crm-financial-outbox.ts');
const {createFinancialLinkDigestResolver}=await jiti.import('../lib/crm-financial-link-redaction.ts');
const {createFinancialReturnPost,FINANCIAL_RETURN_ENDPOINT,FINANCIAL_RETURN_RECEIPT_ENDPOINT}=await jiti.import('../lib/crm-financial-return-http.ts');
const {createCrmStore}=await jiti.import('../lib/crm-storage.ts');
const {createPilotActor,readPilotConfig}=await jiti.import('../lib/crm-pilot-auth.ts');
const {pilotQuotaRemaining}=await jiti.import('../lib/crm-pilot-inbound.ts');
const NOW=Date.parse('2026-12-26T01:00:00.500Z');
const sha=value=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');

test('approved policy pin and composition default off',t=>{
  assert.equal(financialConsentPolicyDigest(APPROVED_FINANCIAL_POLICY),APPROVED_FINANCIAL_ACT_DIGEST);
  assert.equal(configuredFinancialRuntime(),null);
  const original=process.env.CRM_FINANCIAL_CAPTURE_ENABLED;
  t.after(()=>{if(original===undefined)delete process.env.CRM_FINANCIAL_CAPTURE_ENABLED;else process.env.CRM_FINANCIAL_CAPTURE_ENABLED=original;});
  process.env.CRM_FINANCIAL_CAPTURE_ENABLED="true";
  assert.equal(configuredFinancialRuntime(),null);
});

test('financial ingest callback writes only for latest authenticated stored button, same locked identity and live authority',async t=>{
  const database=await createFinancialConsentDb();t.after(()=>database.db.close());
  await database.db.exec(`ALTER TABLE public."CrmConversation" ADD COLUMN version integer,ADD COLUMN "contactId" text,
    ADD COLUMN "lastInboundAt" timestamptz,ADD COLUMN "deletedAt" timestamptz,ADD COLUMN status text,ADD COLUMN "wabaId" text,
    ADD COLUMN "phoneNumberId" text,ADD COLUMN scope text;
    CREATE TABLE public."CrmMessage"(id uuid PRIMARY KEY,"conversationId" uuid,wamid text,scope text,direction text,text text,
      "replyToWamid" text,attachment jsonb,"readSequence" bigint GENERATED ALWAYS AS IDENTITY);
    CREATE TABLE public."CrmContactAlias"("conversationId" uuid,scope text,"contactId" text);`);
  const f=await createFinancialConsentFixture(database);
  const challenge=await f.prepare(),wamid='wamid.LAB_FINANCIAL_ORIGINAL';
  const [raw,signature]=f.webhook(challenge,wamid,'yes');
  const {messages:[message],scope}=createMetaAttentionAdapter({env:fakeMetaEnv,now:()=>NOW}).parseWebhook(raw,signature);
  const scopeKey=scope.wabaId+':'+scope.phoneNumberId,storedId=randomUUID();
  await database.db.query(`UPDATE public."CrmConversation" SET version=$1,"contactId"=$2,"lastInboundAt"=$3::timestamptz,
    status='open',"wabaId"=$4,"phoneNumberId"=$5,scope=$6 WHERE id=$7::uuid`,
    [f.guard.sourceVersion+1,f.guard.recipient,message.timestamp,scope.wabaId,scope.phoneNumberId,scopeKey,f.guard.conversationId]);
  await database.db.query('INSERT INTO public."CrmContactAlias" VALUES($1::uuid,$2,$3)',[f.guard.conversationId,scopeKey,f.guard.recipient]);
  await database.db.query(`INSERT INTO public."CrmMessage"(id,"conversationId",wamid,scope,direction,text,"replyToWamid")
    VALUES($1::uuid,$2::uuid,$3,$4,'inbound',$5,$6)`,[storedId,f.guard.conversationId,message.id,scopeKey,message.text,message.replyToId]);
  let allowed=false,calls=0;
  const hook=createFinancialIngestHook(raw,signature,async(_tx,inbound)=>{
    calls++;assert.equal(inbound.messageId,storedId);return allowed?{gate:f.gate,guard:{...f.guard,sourceVersion:inbound.version}}:null;
  },()=>NOW);
  await hook(database.sql,f.guard.conversationId,storedId,message,scope);
  assert.equal(await f.gate.readDecision(database.sql),null);
  allowed=true;
  await hook(database.sql,f.guard.conversationId,storedId,message,scope);
  assert.equal(await f.gate.readDecision(database.sql),null,'click before verified dispatch is not a grant');
  await f.bind(challenge,wamid);
  await hook(database.sql,f.guard.conversationId,storedId,{...message,from:'12025550101'},scope);
  assert.equal(await f.gate.readDecision(database.sql),null);
  const before=calls;
  await hook(database.sql,f.guard.conversationId,randomUUID(),message,scope);
  assert.equal(calls,before);
  await database.db.transaction(async tx=>{
    await hook({$queryRawUnsafe:async(q,...p)=>(await tx.query(q,p)).rows},f.guard.conversationId,storedId,message,scope);
  });
  const receipt=await f.gate.readDecision(database.sql);assert.equal(receipt.decision,'granted');
  await hook(database.sql,f.guard.conversationId,storedId,message,scope);assert.deepEqual(await f.gate.readDecision(database.sql),receipt);
});

test('real CRM ingest transaction rolls back with its decision and reconciles a signed duplicate once',async t=>{
  const f=await fixture(t),db=crmDbAdapter(f.db);
  await f.db.exec(await readFile(new URL('../scripts/apply-crm-financial-consent.sql',import.meta.url),'utf8'));
  const first=f.inbound();await f.ingest([first]);
  const [conversation]=(await f.db.query('SELECT id,version FROM public."CrmConversation"')).rows;
  const env={...fakeMetaEnv,CRM_WHATSAPP_PHONE_NUMBER_ID:crmScope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:crmScope.wabaId};
  const clock=()=>f.now().getTime(),expiry=new Date(clock()+3600000).toISOString();
  const guard={caseRef:'MFIN-'+randomBytes(16).toString('hex'),conversationId:conversation.id,recipient:first.from,scope:crmScope,
    authorizedBy:'lab-actor',caseVersion:1,sourceVersion:conversation.version,commercialConsentGranted:true,reviewAuthorized:true,canReply:true,authorizedUntil:expiry,windowExpiresAt:expiry};
  const text='LAB: Decisión ilustrativa de prueba de integración.';
  const gate=createFinancialConsentGate({enabled:true,referenceKey:'c'.repeat(64),caseRef:guard.caseRef,conversationId:guard.conversationId,policyText:text,
    approvedPolicyDigest:financialConsentPolicyDigest(text),metaEnv:env,now:clock});
  const challenge=await gate.prepare(db,guard),originalWamid='wamid.LAB_INTEGRATION_NATIVE';
  await gate.bindDispatch(db,guard,{consentRef:challenge.consentRef,payloadDigest:challenge.payloadDigest,originalWamid,recipient:guard.recipient,acceptedAt:f.now().toISOString()});
  f.advance(1000);
  const event={object:'whatsapp_business_account',entry:[{id:crmScope.wabaId,changes:[{field:'messages',value:{
    messaging_product:'whatsapp',metadata:{phone_number_id:crmScope.phoneNumberId},
    messages:[{from:first.from,id:'wamid.LAB_INTEGRATION_CLICK',timestamp:String(Math.floor(clock()/1000)),type:'interactive',
      interactive:{type:'button_reply',button_reply:challenge.interactive.action.buttons[0].reply},context:{id:originalWamid},recipient_type:'individual'}]}}]}]};
  const raw=Buffer.from(JSON.stringify(event)),signature='sha256='+createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(raw).digest('hex');
  const events=createMetaAttentionAdapter({env,now:clock}).parseWebhook(raw,signature);
  const failed=createFinancialIngestHook(raw,signature,async()=>{throw Error('lab rollback');},clock);
  await assert.rejects(f.store.ingest(events,failed),/lab rollback/);
  assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM public."CrmMessage"')).rows[0].n,1);
  const hook=createFinancialIngestHook(raw,signature,async(_tx,current)=>({gate,guard:{...guard,sourceVersion:current.version}}),clock);
  await f.store.ingest(events);
  assert.equal(await gate.readDecision(db),null);
  await f.store.ingest(events,hook);
  const receipt=await gate.readDecision(db);assert.equal(receipt.decision,'granted');
  assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM public."CrmMessage"')).rows[0].n,2);
  await f.store.ingest(events,hook);assert.deepEqual(await gate.readDecision(db),receipt);
});

test('dedicated sender transports only frozen native challenge after durable outbox binding and final guard',async t=>{
  const database=await createFinancialConsentDb();t.after(()=>database.db.close());
  const f=await createFinancialConsentFixture(database);
  let posting=0,accepted=0,binding;
  const outbox={
    async reserveAndClaim(value){binding=value;return {binding:value,attempt:{recipient:value.recipient,attemptId:randomUUID(),
      cutoverConfirmed:true,lastInboundAt:'2026-12-26T00:58:00.000Z'}};},
    async verifyAndMarkPosting(reservation,expected){assert.deepEqual(reservation.binding,expected);assert.equal(expected.kind,'financial-consent');posting++;},
    async accept(_reservation,receipt){assert.equal(receipt.providerMessageId,'wamid.LAB_NATIVE_ACCEPTED');accepted++;},
    async fail(){assert.fail('no failure expected');},
  };
  const transport={
    async sendFinancialConsent(input,preflight){assert.equal(sha(input.interactive),binding.payloadDigest);
      assert.deepEqual(input.interactive.action.buttons.map(b=>b.reply.title),['SÍ AUTORIZO','NO AUTORIZO']);
      await preflight();return {providerMessageId:'wamid.LAB_NATIVE_ACCEPTED',recipient:input.recipient};},
    async sendText(){assert.fail('unexpected text transport');},
  };
  const sender=createFinancialSender(outbox,transport,()=>NOW);
  const result=await sender.sendConsent(database.sql,f.gate,f.guard);assert.equal(result.status,'accepted');
  assert.equal(posting,1);assert.equal(accepted,1);
  const another=await createFinancialConsentFixture(database);
  const blocked=createFinancialSender({...outbox,reserveAndClaim:async()=>null},transport,()=>NOW);
  await assert.rejects(blocked.sendConsent(database.sql,another.gate,another.guard));
  assert.equal(posting,1);
});

test('durable reservation creates and binds normal pilot reply atomically; checks exact digest, lease, authority and version',async t=>{
  const f=await fixture(t),db=crmDbAdapter(f.db);f.advance(Date.now()-f.now().getTime());await f.refreshSessions();
  for(const file of ['apply-crm-financial-consent.sql','apply-crm-financial-consent-link.sql','apply-crm-financial-continuation.sql','apply-crm-financial-transport-binding.sql'])
    await f.db.exec(await readFile(new URL('../scripts/'+file,import.meta.url),'utf8'));
  const inbound=f.inbound();await f.ingest([inbound]);
  const [current]=(await f.db.query('SELECT c.id,c.version,m.id AS "messageId" FROM public."CrmConversation" c JOIN public."CrmMessage" m ON m."conversationId"=c.id')).rows;
  const env={...fakeMetaEnv,CRM_WHATSAPP_PHONE_NUMBER_ID:crmScope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:crmScope.wabaId,
    MOVIL_PILOT_ENABLED:'true',MOVIL_PILOT_CONVERSATIONS:[current.id,...Array.from({length:4},()=>randomUUID())].join(','),
    MOVIL_PILOT_PAUSED_CONVERSATIONS:'',MOVIL_PILOT_START_AT:new Date(f.now().getTime()-60000).toISOString(),MOVIL_PILOT_DAY_EXTENSION_SHA256:''};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
  t.after(()=>{for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  const expiry=new Date(f.now().getTime()+3600000).toISOString();
  const guard={caseRef:'MFIN-'+randomBytes(16).toString('hex'),conversationId:current.id,recipient:inbound.from,scope:crmScope,
    authorizedBy:'lab-actor',caseVersion:1,sourceVersion:current.version,commercialConsentGranted:true,reviewAuthorized:true,canReply:true,authorizedUntil:expiry,windowExpiresAt:expiry};
  const policy='LAB: Acto ilustrativo.';
  const gate=createFinancialConsentGate({enabled:true,referenceKey:'d'.repeat(64),caseRef:guard.caseRef,conversationId:guard.conversationId,
    policyText:policy,approvedPolicyDigest:financialConsentPolicyDigest(policy),metaEnv:env,now:()=>f.now().getTime()});
  const challenge=await gate.prepare(db,guard);
  const binding={kind:'financial-consent',caseRef:guard.caseRef,consentRef:challenge.consentRef,conversationId:current.id,
    sourceVersion:current.version,recipient:inbound.from,payloadDigest:challenge.payloadDigest,displayText:policy};
  let enabled=true;
  const authority=async()=>enabled?{inboundId:current.messageId}:null;
  const outbox=createDurableFinancialOutbox(db,authority,f.now);
  await assert.rejects(outbox.reserveAndClaim({...binding,payloadDigest:'e'.repeat(64)}),/sin vinculación/);
  const count=async table=>(await f.db.query(`SELECT count(*)::integer AS n FROM "${table}"`)).rows[0].n;
  assert.equal(await count('CrmReply'),0);
  const results=await Promise.all([outbox.reserveAndClaim(binding),outbox.reserveAndClaim(binding)]);
  const [reservation]=results.filter(Boolean);assert.equal(results.filter(Boolean).length,1);
  assert.equal(await count('CrmReply'),1);assert.equal(await count('CrmFinancialConsentTransport'),1);
  const [row]=(await f.db.query('SELECT id,"requestId",text,"actorKey","leaseToken" FROM "CrmReply"')).rows;
  assert.equal(row.text,policy);assert.equal(row.id,reservation.attempt.attemptId);assert.equal(row.leaseToken,reservation.leaseToken);
  const config=readPilotConfig(f.now()),intent={conversationId:current.id,inboundMessageId:current.messageId,version:current.version,requestId:row.requestId,text:policy};
  const actor=createPilotActor(config,intent),store=createCrmStore(db,{pilotOnly:true,scope:crmScope,now:f.now});
  await assert.rejects(store.claimReply(actor,current.id,row.requestId),/carril financiero/);
  await assert.rejects(store.beforeSend(actor,row.id,row.leaseToken),/carril financiero/);
  await assert.rejects(outbox.verifyAndMarkPosting(reservation,{...binding,payloadDigest:'e'.repeat(64)}),/sin vinculación/);
  enabled=false;await assert.rejects(outbox.verifyAndMarkPosting(reservation,binding),/sin vinculación/);enabled=true;
  f.advance(1000);await f.ingest([f.inbound(inbound.from,{text:'Entrada nueva LAB'})]);
  await assert.rejects(outbox.verifyAndMarkPosting(reservation,binding),/sin vinculación/);
  await outbox.fail(reservation,false);
  assert.equal((await f.db.query('SELECT status FROM "CrmReply"')).rows[0].status,'failed');
  await f.db.query(`WITH messages AS (
    INSERT INTO "CrmMessage"("conversationId",scope,direction,text,"sentAt","deliveryStatus")
    SELECT c.id,c.scope,'outbound','LAB histórico',$2::timestamptz,'failed' FROM "CrmConversation" c,generate_series(1,7)
    WHERE c.id=$1::uuid RETURNING id,"conversationId")
    INSERT INTO "CrmReply"("conversationId","requestId","actorKey","userId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,"messageId","createdAt",status)
    SELECT c.id,gen_random_uuid(),'service:movil-ai-pilot',0,'LAB','historical',c.version,c."phoneNumberId",c."wabaId",c."contactId",'LAB histórico',m.id,$2::timestamptz,'failed'
    FROM messages m JOIN "CrmConversation" c ON c.id=m."conversationId"`,[current.id,f.now()]);
  assert.equal(await pilotQuotaRemaining(db,current.id,f.now(),null,false),2);
  let prepared=false;
  const notStarted=createFinancialSender(outbox,{},()=>f.now().getTime());
  await assert.rejects(notStarted.sendConsent(db,{prepare(){prepared=true;}},{...guard,sourceVersion:current.version+1}));
  assert.equal(prepared,false,'fewer than three remaining attempts must stop before challenge creation');
});

test('dedicated route checks signed raw path/channel/time and exposes only an accepted receipt',async()=>{
  const key={id:'link-lab-1',secret:randomBytes(32)};
  const link='https://finser-fixture.invalid/precalificacion/movil-ai#'+randomBytes(32).toString('base64url');
  const message={caseRef:'MFIN-'+randomBytes(16).toString('hex'),consentRef:'MFIN-C-'+randomBytes(16).toString('hex'),
    formRef:'MFIN-F-'+randomBytes(16).toString('hex'),link,expiresAt:'2026-12-26T01:05:00.000Z'};
  const ref='MFIN-D-'+randomBytes(16).toString('hex');let handed=0;
  const service={approvedActDigest:APPROVED_FINANCIAL_ACT_DIGEST,webhookAuthority:async()=>null,
    resolveLinkKey:id=>id===key.id?key:null,receiveLink:async body=>{assert.deepEqual(body,message);handed++;return {deliveryStatus:'accepted',deliveryRef:ref,link};}};
  const post=createFinancialLinkPost(()=>service,()=>new Date(NOW));
  const signed=signMfinDelivery(FINANCIAL_LINK_ENDPOINT,key,message,new Date(NOW));
  function request(delivery=signed,path=FINANCIAL_LINK_ENDPOINT.path){return new Request('https://conectamos-fixture.invalid'+path,{method:'POST',headers:delivery.headers,body:delivery.body});}
  assert.equal((await createFinancialLinkPost(()=>null)(request())).status,503);
  assert.equal((await post(request(signed,'/api/mfin/other'))).status,401);
  const modified={...signed,body:Buffer.from(JSON.stringify({...message,link:link+'x'}))};
  assert.equal((await post(request(modified))).status,401);
  const old=signMfinDelivery(FINANCIAL_LINK_ENDPOINT,key,message,new Date(NOW-301000));
  assert.equal((await post(request(old))).status,401);
  const response=await post(request());assert.equal(response.status,200);assert.deepEqual(await response.json(),{deliveryRef:ref,deliveryStatus:'accepted'});
  assert.equal(handed,1);
});

test('signed FINSER link reaches the dedicated mock sending adapter once and projects only provider acceptance',async t=>{
  const database=await createFinancialConsentDb();t.after(()=>database.db.close());
  const f=await createFinancialConsentFixture(database),challenge=await f.prepare(),wamid='wamid.LAB_LINK_CONSENT';
  await f.bind(challenge,wamid);
  const [event]=f.gate.parseWebhook(...f.webhook(challenge,wamid,'yes')),receipt=await f.record(event);
  const origin='https://finser-fixture.invalid',referenceKey='b'.repeat(64),formRef='MFIN-F-'+randomBytes(16).toString('hex');
  const message={caseRef:receipt.caseRef,consentRef:receipt.consentRef,formRef,
    link:origin+'/precalificacion/movil-ai#'+randomBytes(32).toString('base64url'),expiresAt:'2026-12-26T01:05:00.000Z'};
  const guard=financialConsentLinkModule.createFinancialConsentLinkGuard({enabled:true,origin,referenceKey,caseRef:receipt.caseRef,
    consentRef:receipt.consentRef,formRef,actDigest:receipt.actDigest,authorizationDigest:receipt.authorizationDigest,authorize:async()=>true,now:()=>NOW});
  let binding,posts=0,accepted=0;
  const sender=createFinancialSender({
    async reserveAndClaim(value){binding=value;assert.equal(value.kind,'financial-capture-link');assert.equal(JSON.stringify(value).includes(message.link),false);
      return {binding:value,attempt:{recipient:value.recipient,attemptId:randomUUID(),cutoverConfirmed:true,lastInboundAt:new Date(NOW).toISOString()}};},
    async verifyAndMarkPosting(reservation,expected){assert.deepEqual(reservation.binding,expected);assert.equal(binding.payloadDigest,
      createHmac('sha256',Buffer.from(referenceKey,'hex')).update(JSON.stringify(['financial-capture-link-v1',message.link])).digest('hex'));},
    async accept(_reservation,result){assert.equal(result.providerMessageId,'wamid.LAB_LINK_SENT');accepted++;},
    async fail(){assert.fail('unexpected failure');},
  },{
    async sendText(input,preflight){assert.ok(input.text.endsWith('\n'+message.link));await preflight();posts++;
      return {providerMessageId:'wamid.LAB_LINK_SENT',recipient:input.recipient};},
    async sendFinancialConsent(){assert.fail('unexpected native payload');},
  },()=>NOW);
  const key={id:'lab-signed-link',secret:randomBytes(32)};
  const post=createFinancialLinkPost(()=>({approvedActDigest:APPROVED_FINANCIAL_ACT_DIGEST,webhookAuthority:async()=>null,
    resolveLinkKey:id=>id===key.id?key:null,receiveLink:incoming=>sender.sendLink(database.sql,guard,{...f.guard,sourceVersion:f.guard.sourceVersion+1},origin,referenceKey,incoming)}),()=>new Date(NOW));
  const signed=signMfinDelivery(FINANCIAL_LINK_ENDPOINT,key,message,new Date(NOW));
  const request=()=>new Request('https://conectamos-fixture.invalid'+FINANCIAL_LINK_ENDPOINT.path,{method:'POST',headers:signed.headers,body:signed.body});
  const response=await post(request());assert.equal(response.status,200);const body=await response.json();assert.equal(body.deliveryStatus,'accepted');
  assert.deepEqual(Object.keys(body).sort(),['deliveryRef','deliveryStatus']);
  assert.equal((await post(request())).status,409);assert.equal(posts,1);assert.equal(accepted,1);
});

test('durable native, capture and signed financial return consume common CrmReply quota; early echo does not leak or duplicate token',async t=>{
  const f=await fixture(t),db=crmDbAdapter(f.db);f.advance(Date.now()-f.now().getTime());await f.refreshSessions();
  for(const file of ['apply-crm-financial-consent.sql','apply-crm-financial-consent-link.sql','apply-crm-financial-continuation.sql','apply-crm-financial-transport-binding.sql'])
    await f.db.exec(await readFile(new URL('../scripts/'+file,import.meta.url),'utf8'));
  const first=f.inbound();await f.ingest([first]);
  const current=async()=> (await f.db.query(`SELECT c.id,c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m
    ON m."conversationId"=c.id AND m.direction='inbound' ORDER BY m."readSequence" DESC LIMIT 1`)).rows[0];
  const initial=await current(),clock=()=>f.now().getTime(),expiry=new Date(clock()+3600000).toISOString();
  const env={...fakeMetaEnv,CRM_WHATSAPP_PHONE_NUMBER_ID:crmScope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:crmScope.wabaId,
    MOVIL_PILOT_ENABLED:'true',MOVIL_PILOT_CONVERSATIONS:[initial.id,...Array.from({length:4},()=>randomUUID())].join(','),
    MOVIL_PILOT_PAUSED_CONVERSATIONS:'',MOVIL_PILOT_START_AT:new Date(clock()-60000).toISOString(),MOVIL_PILOT_DAY_EXTENSION_SHA256:''};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
  t.after(()=>{for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  const guard={caseRef:'MFIN-'+randomBytes(16).toString('hex'),conversationId:initial.id,recipient:first.from,scope:crmScope,
    authorizedBy:'lab-actor',caseVersion:1,sourceVersion:initial.version,commercialConsentGranted:true,reviewAuthorized:true,canReply:true,authorizedUntil:expiry,windowExpiresAt:expiry};
  const gate=createFinancialConsentGate({enabled:true,referenceKey:'a'.repeat(64),caseRef:guard.caseRef,conversationId:guard.conversationId,
    policyText:APPROVED_FINANCIAL_POLICY,approvedPolicyDigest:APPROVED_FINANCIAL_ACT_DIGEST,metaEnv:env,now:clock});
  const origin='https://finser-fixture.invalid',referenceKey='b'.repeat(64),digest=createFinancialLinkDigestResolver(origin,referenceKey);
  const resolve=async(tx,binding)=>{
    const [c]=await tx.$queryRawUnsafe(`SELECT c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id
      AND m.direction='inbound' WHERE c.id=$1::uuid ORDER BY m."readSequence" DESC LIMIT 1`,binding.conversationId);
    return c&&c.version===binding.sourceVersion&&binding.caseRef===guard.caseRef?{inboundId:c.inboundId}:null;
  };
  let interactive,posts=0,link;
  const outbox=createDurableFinancialOutbox(db,resolve,f.now),sender=createFinancialSender(outbox,{
    async sendFinancialConsent(input,preflight){await preflight();posts++;interactive=input.interactive;return {providerMessageId:'wamid.LAB_DURABLE_CONSENT',recipient:input.recipient};},
    async sendText(input,preflight){
      await preflight();posts++;
      if(link&&input.text.endsWith(link)){
        const echo={id:'wamid.LAB_DURABLE_LINK',to:first.from,phone:first.phone,name:null,timestamp:f.now().toISOString(),type:'text',text:input.text,replyToId:input.replyToId};
        await f.store.ingest({scope:crmScope,messages:[],statuses:[],echoes:[echo],ignored:0},undefined,digest);
        return {providerMessageId:echo.id,recipient:input.recipient};
      }
      return {providerMessageId:'wamid.LAB_DURABLE_RETURN',recipient:input.recipient};
    },
  },clock);
  const native=await sender.sendConsent(db,gate,guard);
  assert.equal(native.status,'accepted');assert.equal(posts,1);
  f.advance(1000);
  const raw=Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:crmScope.wabaId,changes:[{field:'messages',value:{
    messaging_product:'whatsapp',metadata:{phone_number_id:crmScope.phoneNumberId},
    messages:[{from:first.from,id:'wamid.LAB_DURABLE_YES',timestamp:String(Math.floor(clock()/1000)),type:'interactive',
      interactive:{type:'button_reply',button_reply:interactive.action.buttons[0].reply},context:{id:'wamid.LAB_DURABLE_CONSENT'},recipient_type:'individual'}]}}]}]}));
  const signature='sha256='+createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(raw).digest('hex');
  const events=createMetaAttentionAdapter({env,now:clock}).parseWebhook(raw,signature);
  await f.store.ingest(events,createFinancialIngestHook(raw,signature,async(_tx,c)=>({gate,guard:{...guard,sourceVersion:c.version}}),clock));
  const authorization=await gate.readDecision(db);assert.equal(authorization.decision,'granted');
  const formRef='MFIN-F-'+randomBytes(16).toString('hex');link=origin+'/precalificacion/movil-ai#'+randomBytes(32).toString('base64url');
  const linkGate=financialConsentLinkModule.createFinancialConsentLinkGuard({enabled:true,origin,referenceKey,caseRef:guard.caseRef,consentRef:native.consentRef,formRef,
    actDigest:authorization.actDigest,authorizationDigest:authorization.authorizationDigest,authorize:async()=>true,now:clock});
  f.advance(1000);const afterClick=await current();
  const delivered=await sender.sendLink(db,linkGate,{...guard,sourceVersion:afterClick.version},origin,referenceKey,{caseRef:guard.caseRef,consentRef:native.consentRef,formRef,link,expiresAt:expiry});
  assert.equal(delivered.deliveryStatus,'accepted');assert.equal(posts,2);
  const stored=(await f.db.query('SELECT text,wamid FROM "CrmMessage"')).rows;
  assert.equal(stored.filter(m=>m.wamid==='wamid.LAB_DURABLE_LINK').length,1);assert.equal(JSON.stringify(stored).includes(link.split('#')[1]),false);
  const body='Ya revisamos las condiciones disponibles para tu perfil. ¿Te gustaría revisar otra forma de compra?';
  const makeRef=kind=>'MFIN-'+kind+'-'+randomBytes(16).toString('hex');
  const request={caseRef:guard.caseRef,scopeRef:makeRef('V'),consentRef:native.consentRef,resultRef:makeRef('R'),resumeRef:makeRef('U'),
    authorityRef:makeRef('A'),authorityVersion:1,actVersion:1,actorRef:makeRef('O'),actDigest:authorization.actDigest,authorizationDigest:authorization.authorizationDigest,
    body,bodyDigest:createHash('sha256').update(body).digest('hex'),expiresAt:expiry};
  await assert.rejects(sender.sendReturn({...guard,sourceVersion:afterClick.version},request));assert.equal(posts,2);
  f.advance(1000);await f.ingest([f.inbound(first.from,{text:'Quisiera continuar con la revisión.'})]);
  const latest=await current(),requestKey={id:'lab-return',secret:randomBytes(32)},responseKey={id:'lab-receipt',secret:randomBytes(32)};
  const runtime={approvedActDigest:APPROVED_FINANCIAL_ACT_DIGEST,webhookAuthority:async()=>null,resolveLinkKey:()=>null,receiveLink:async()=>null,
    resolveReturnKey:id=>id===requestKey.id?requestKey:null,signReturnKey:()=>responseKey,receiveReturn:incoming=>sender.sendReturn({...guard,sourceVersion:latest.version},incoming)};
  const post=createFinancialReturnPost(()=>runtime,f.now),signed=signMfinDelivery(FINANCIAL_RETURN_ENDPOINT,requestKey,request,f.now());
  const httpRequest=()=>new Request('https://conectamos-fixture.invalid'+FINANCIAL_RETURN_ENDPOINT.path,{method:'POST',headers:signed.headers,body:signed.body});
  const res=await post(httpRequest());assert.equal(res.status,200);
  const verified=verifyMfinDelivery(FINANCIAL_RETURN_RECEIPT_ENDPOINT,{method:'POST',path:FINANCIAL_RETURN_ENDPOINT.path,headers:res.headers,body:new Uint8Array(await res.arrayBuffer())},
    (_channel,kid)=>kid===responseKey.id?responseKey:null,value=>value,f.now());
  assert.equal(verified.payload.status,'accepted');assert.equal(verified.payload.resumeRef,request.resumeRef);
  assert.equal(JSON.stringify(verified.payload).includes('wamid'),false);assert.equal(posts,3);
  const replay=await post(httpRequest());assert.equal(replay.status,200);assert.equal(posts,3);
  const replayed=verifyMfinDelivery(FINANCIAL_RETURN_RECEIPT_ENDPOINT,{method:'POST',path:FINANCIAL_RETURN_ENDPOINT.path,headers:replay.headers,body:new Uint8Array(await replay.arrayBuffer())},
    (_channel,kid)=>kid===responseKey.id?responseKey:null,value=>value,f.now());
  assert.deepEqual(replayed.payload,verified.payload);
  const rows=(await f.db.query('SELECT r.status,r."actorKey",r.text,b.kind FROM "CrmReply" r JOIN "CrmFinancialConsentTransport" b ON b."replyId"=r.id ORDER BY r."createdAt"')).rows;
  assert.equal(rows.length,3);assert.ok(rows.every(row=>row.status==='accepted'&&row.actorKey==='service:movil-ai-pilot'));
  assert.equal(await pilotQuotaRemaining(db,initial.id,f.now(),null,false),7);
  assert.equal(JSON.stringify(rows).includes(link.split('#')[1]),false);
});
