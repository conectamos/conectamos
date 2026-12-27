import assert from 'node:assert/strict';
import {createHash,createHmac,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {createJiti} from 'jiti';
import {fixture,scope,adapter} from './crm-test-helpers.mjs';
import {fakeMetaEnv} from './financial-consent-fixture.mjs';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createFinancialNativeReuseRuntime,configuredFinancialNativeReuseRuntime}=await jiti.import('../lib/crm-financial-native-reuse-runtime.ts');
const {configuredFinancialRuntime}=await jiti.import('../lib/crm-financial-server-runtime.ts');
const {APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_ACT_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY}=await jiti.import('../lib/crm-financial-consent.ts');
const {financialAuthoritySigningBytes,financialRecipientDigest,financialServiceRoleAllowed}=await jiti.import('../lib/crm-financial-authority.ts');
const {createFinancialConsentIssuePost,createFinancialConsentPollPost,CONSENT_ISSUE_ENDPOINT,CONSENT_ISSUE_RECEIPT_ENDPOINT,CONSENT_POLL_ENDPOINT,CONSENT_POLL_RECEIPT_ENDPOINT,CONSENT_RECEIPT_ENDPOINT}=await jiti.import('../lib/crm-financial-consent-http.ts');
const {createFinancialLinkPost,FINANCIAL_LINK_ENDPOINT}=await jiti.import('../lib/crm-financial-link-http.ts');
const {createFinancialContinuationPost,FINANCIAL_CONTINUATION_ENDPOINT}=await jiti.import('../lib/crm-financial-continuation-http.ts');
const {createFinancialReturnPost,FINANCIAL_RETURN_ENDPOINT}=await jiti.import('../lib/crm-financial-return-http.ts');
const {signMfinDelivery,verifyMfinDelivery}=await jiti.import('../lib/crm-financial-envelope.ts');
const {createMetaAttentionAdapter}=await jiti.import('../lib/crm-meta.ts');
const {ingestNativeReuseBatch}=await jiti.import('../lib/crm-financial-webhook.ts');
const {readPilotConfig,createPilotActor,pilotIntent,PILOT_ACTOR_KEY}=await jiti.import('../lib/crm-pilot-auth.ts');
const {assertPilotMaySend,pilotQuotaRemaining}=await jiti.import('../lib/crm-pilot-inbound.ts');
const {createCrmStore}=await jiti.import('../lib/crm-storage.ts');
const legacyFlags=['CRM_FINANCIAL_CAPTURE_ENABLED','CRM_FINANCIAL_INSTALLATION_APPROVED','CRM_FINANCIAL_INSTITUTIONAL_APPROVED','CRM_FINANCIAL_PRIVACY_APPROVED','CRM_FINANCIAL_DISPATCH_APPROVED','CRM_FINANCIAL_SOURCE_PROOF_APPROVED','CRM_FINANCIAL_REUSE_ACT_ENABLED'];
const nativeFlags=['CRM_FINANCIAL_NATIVE_REUSE_ONLY_ENABLED','CRM_FINANCIAL_NATIVE_REUSE_ONLY_APPROVED'];
const channels=['movil-consent-to-conectamos','conectamos-consent-issued-to-movil','movil-consent-poll-to-conectamos','conectamos-consent-poll-to-movil','conectamos-consent-to-movil'];
const ref=kind=>'MFIN-'+(kind?kind+'-':'')+randomBytes(16).toString('hex');

async function lab(t,{pending=false}={}){
  const f=await fixture(t);f.advance(Date.now()-f.now().getTime());await f.refreshSessions();
  for(const file of ['apply-crm-financial-consent.sql','apply-crm-financial-consent-link.sql','apply-crm-financial-continuation.sql','apply-crm-financial-transport-binding.sql','apply-crm-financial-authority.sql','grant-crm-financial-roles.sql','apply-crm-financial-reuse-consent.sql'])
    await f.db.exec(await readFile(new URL('../scripts/'+file,import.meta.url),'utf8'));
  await f.connect();await f.db.exec(`UPDATE "CrmRoundRobin" SET mode='automatic' WHERE id=1`);
  const first=f.inbound('12025550191'),other=f.inbound('12025550192');await f.ingest([first,other,...[3,4,5].map(n=>f.inbound('1202555019'+n))]);
  let [current]=(await f.db.query(`SELECT c.id,c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id WHERE c."contactId"=$1`,[first.from])).rows;
  const priorSource=current;
  const [otherSource]=(await f.db.query(`SELECT c.id,c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id WHERE c."contactId"=$1`,[other.from])).rows;
  const ids=(await f.db.query('SELECT id FROM "CrmConversation"')).rows.map(row=>row.id),caseRef=ref(''),otherCaseRef=ref(''),scopeRef=ref('V'),authorityRef=ref('A'),actorRef=ref('O');
  const env={...fakeMetaEnv,CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,
    MOVIL_PILOT_ENABLED:'true',MOVIL_PILOT_SERVICE_TOKEN:'b'.repeat(64),MOVIL_PILOT_CONVERSATIONS:ids.join(','),MOVIL_PILOT_PAUSED_CONVERSATIONS:'',
    MOVIL_PILOT_START_AT:new Date(f.now().getTime()-60000).toISOString(),MOVIL_PILOT_DAY_EXTENSION_SHA256:'',
    ...Object.fromEntries(legacyFlags.map(name=>[name,'false'])),...Object.fromEntries(nativeFlags.map(name=>[name,'true'])),
    CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED:'true',CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF:caseRef,CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID:current.id};
  const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
  t.after(()=>{for(const [key,value] of Object.entries(before))if(value===undefined)delete process.env[key];else process.env[key]=value;});
  const config=readPilotConfig(f.now()),normal=createCrmStore(adapter(f.db),{now:f.now,scope,pilotOnly:true});
  f.advance(1000);
  const ordinaryIntent=pilotIntent({conversationId:current.id,inboundMessageId:current.inboundId,version:current.version,requestId:randomUUID(),text:'Con gusto te oriento.'},config);
  const actor=createPilotActor(config,ordinaryIntent),queued=await normal.queueReply(actor,current.id,{requestId:ordinaryIntent.requestId,version:ordinaryIntent.version,text:ordinaryIntent.text,replyToMessageId:ordinaryIntent.inboundMessageId});
  const claim=await normal.claimReply(actor,current.id,ordinaryIntent.requestId);await normal.beforeSend(actor,queued.id,claim.reply.leaseToken);
  await normal.acceptReply(queued.id,claim.reply.leaseToken,'wamid.LAB_SOFIA_PREVIOUS');f.advance(1000);
  await assert.rejects(assertPilotMaySend(adapter(f.db),config,ordinaryIntent,f.now()));
  const another={...ordinaryIntent,requestId:randomUUID()};
  await assert.rejects(normal.queueReply(createPilotActor(config,another),current.id,{requestId:another.requestId,version:another.version,text:another.text,replyToMessageId:another.inboundMessageId}));
  const [prior]=(await f.db.query(`SELECT r.id,r.status,r."actorKey",r.fingerprint FROM "CrmReply" r WHERE r.id=$1`,[queued.id])).rows;
  assert.equal(prior.status,'accepted');assert.equal(prior.actorKey,PILOT_ACTOR_KEY);assert.equal(prior.fingerprint.startsWith('financial:'),false);
  let acquisition=first;
  if(pending){
    await f.store.ingest({scope,messages:[],statuses:[{id:'wamid.LAB_SOFIA_PREVIOUS',recipient:first.from,status:'read',timestamp:f.now().toISOString(),errorCodes:[]}],ignored:0});
    const [readPrior]=(await f.db.query('SELECT status FROM "CrmReply" WHERE id=$1',[queued.id])).rows;assert.equal(readPrior.status,'read');
    f.advance(1000);acquisition=f.inbound(first.from,{text:'Autorizo la consulta'});await f.ingest([acquisition]);
    [current]=(await f.db.query(`SELECT c.id,c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id WHERE c."contactId"=$1 AND m.wamid=$2`,[first.from,acquisition.id])).rows;
    assert.equal(current.id,priorSource.id);assert.equal(current.version,priorSource.version+1);assert.notEqual(current.inboundId,priorSource.inboundId);
  }
  await f.db.exec(`CREATE ROLE lab_runtime LOGIN NOINHERIT; CREATE ROLE lab_webhook LOGIN NOINHERIT; CREATE ROLE lab_writer LOGIN NOINHERIT;
    GRANT crm_financial_runtime TO lab_runtime; GRANT crm_financial_webhook TO lab_webhook; GRANT crm_financial_authority_writer TO lab_writer;`);
  const groups={lab_runtime:'crm_financial_runtime',lab_webhook:'crm_financial_webhook',lab_writer:'crm_financial_authority_writer'};
  const role=async(login)=>{await f.db.exec('RESET ROLE; RESET SESSION AUTHORIZATION');if(login)await f.db.exec(`SET SESSION AUTHORIZATION ${login}; SET ROLE ${groups[login]}`);};
  await f.db.exec('SET SESSION AUTHORIZATION lab_runtime');assert.equal(await financialServiceRoleAllowed(adapter(f.db),'runtime','lab_runtime'),false);await role();
  const queries={lab_runtime:0,lab_webhook:0};
  const byRole=login=>({
    $queryRawUnsafe:async(sql,...values)=>{queries[login]++;await role(login);try{return (await f.db.query(sql,values)).rows;}finally{await role();}},
    $transaction:async(fn)=>{queries[login]++;await role(login);try{return await f.db.transaction(tx=>fn(adapter(tx)));}finally{await role();}},
  });
  const database=byRole('lab_runtime'),webhookDatabase=byRole('lab_webhook'),{publicKey,privateKey}=generateKeyPairSync('ed25519');
  const keys=Object.fromEntries(channels.map(channel=>[channel,{id:channel+'-lab',secret:randomBytes(32)}]));
  const recipientKey=randomBytes(32).toString('hex'),referenceKey=randomBytes(32).toString('hex'),expiry=new Date(f.now().getTime()+3600000).toISOString();
  const snapshot=(caseRef,source,contact)=>({caseRef,revision:1,conversationId:source.id,scopeRef,recipientDigest:financialRecipientDigest(Buffer.from(recipientKey,'hex'),source.id,scope.wabaId,scope.phoneNumberId,contact),
    actorRef,authorityRef,authorityVersion:1,actVersion:1,actDigest:APPROVED_FINANCIAL_REUSE_DIGEST,consentVersion:'reuse-finser-v1',referralDigest:'1'.repeat(64),sourceVersion:source.version,inboundId:source.inboundId,
    issuedAt:f.now().toISOString(),expiresAt:expiry,commercialConsentGranted:true,reviewAuthorized:true,holdActive:true,sessionRemaining:10,slotRemaining:10,operation:{kind:'consent'}});
  const insert=async value=>f.db.query(`INSERT INTO "CrmFinancialAuthorityRevision"("caseRef",revision,"conversationId","issuerKeyId",snapshot,signature) VALUES($1,$2,$3,'lab-issuer',$4,$5)`,
    [value.caseRef,value.revision,value.conversationId,JSON.stringify(value),sign(null,financialAuthoritySigningBytes(value),privateKey).toString('base64url')]);
  await role('lab_writer');await insert(snapshot(caseRef,current,first.from));await insert(snapshot(otherCaseRef,otherSource,other.from));await role();
  let posts=0,interactive;
  const provision={database,webhookDatabase,databaseRole:'lab_runtime',webhookRole:'lab_webhook',issuerKeyId:'lab-issuer',publicKey,referenceKey,recipientKey,keys,env,now:f.now,
    adapter:{async sendFinancialConsent(input,preflight){assert.equal(input.recipient,first.from);assert.equal(input.replyToId,acquisition.id);await preflight();posts++;interactive=input.interactive;return {recipient:input.recipient,providerMessageId:'wamid.LAB_NATIVE_REUSE'};}}};
  const runtime=createFinancialNativeReuseRuntime(provision);assert.ok(runtime);
  const issue={caseRef,scopeRef,authorityRef,authorityVersion:1,actVersion:1,actorRef,actDigest:APPROVED_FINANCIAL_REUSE_DIGEST,expiresAt:expiry};
  const signed=(endpoint,payload,key=keys[endpoint.channel])=>{const wire=signMfinDelivery(endpoint,key,payload,f.now());return new Request('https://conectamos-fixture.invalid'+endpoint.path,{method:'POST',headers:wire.headers,body:wire.body});};
  const read=async(endpoint,response)=>{assert.equal(response.status,200);return verifyMfinDelivery(endpoint,{method:'POST',path:endpoint.path,headers:response.headers,body:new Uint8Array(await response.arrayBuffer())},(channel,id)=>keys[channel].id===id?keys[channel]:null,x=>x,f.now()).payload;};
  const post=createFinancialConsentIssuePost(()=>runtime,f.now),poll=createFinancialConsentPollPost(()=>runtime,f.now);
  const wire=messages=>{const raw=Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:scope.wabaId,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:scope.phoneNumberId},messages}}]}]}));
    const signature='sha256='+createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(raw).digest('hex');return {raw,signature,events:createMetaAttentionAdapter({env,now:()=>f.now().getTime()}).parseWebhook(raw,signature)};};
  const base=(id,from)=>({id,from,timestamp:String(Math.floor(f.now().getTime()/1000)),recipient_type:'individual'});
  const text=(id,from,body)=>({...base(id,from),type:'text',text:{body}});
  const button=(id,from,choice,context='wamid.LAB_NATIVE_REUSE')=>({...base(id,from),type:'interactive',interactive:{type:'button_reply',button_reply:interactive.action.buttons[choice].reply},context:{id:context}});
  return {f,env,current,priorSource,priorReplyId:queued.id,first,acquisition,other,otherCaseRef,caseRef,scopeRef,expiry,provision,runtime,issue,signed,read,post,poll,queries,wire,text,button,role,counts:()=>({posts,interactive}),ordinaryIntent,config};
}

test('dedicated flags are exclusive; downstream routes return disabled with signed requests before any runtime is built',async()=>{
  assert.equal(configuredFinancialNativeReuseRuntime({}),null);
  const env={...Object.fromEntries(legacyFlags.map(name=>[name,'false'])),...Object.fromEntries(nativeFlags.map(name=>[name,'true']))};
  for(const flag of legacyFlags)assert.equal(configuredFinancialNativeReuseRuntime({...env,[flag]:'true'}),null);
  const now=new Date(),key={id:'lab-downstream',secret:randomBytes(32)},expiry=new Date(now.getTime()+60000).toISOString(),caseRef=ref(''),consentRef=ref('C');
  const payload={caseRef,consentRef,formRef:ref('F'),link:'https://finser-fixture.invalid/precalificacion/movil-ai#'+randomBytes(32).toString('base64url'),expiresAt:expiry};
  const continuation={caseRef,consentRef,continuationRef:ref('N'),draftRef:ref('B'),link:'https://finser-fixture.invalid/precalificacion/movil-ai/continuar#'+randomBytes(32).toString('base64url'),expiresAt:expiry};
  const body='Confirmación LAB',returnValue={caseRef,consentRef,scopeRef:ref('V'),resultRef:ref('R'),resumeRef:ref('U'),authorityRef:ref('A'),authorityVersion:1,actVersion:1,actorRef:ref('O'),actDigest:APPROVED_FINANCIAL_REUSE_DIGEST,authorizationDigest:'1'.repeat(64),body,bodyDigest:createHash('sha256').update(body).digest('hex'),expiresAt:expiry};
  for(const [factory,endpoint,value,error] of [[createFinancialLinkPost,FINANCIAL_LINK_ENDPOINT,payload,'FINANCIAL_CAPTURE_DISABLED'],[createFinancialContinuationPost,FINANCIAL_CONTINUATION_ENDPOINT,continuation,'FINANCIAL_CONTINUATION_DISABLED'],[createFinancialReturnPost,FINANCIAL_RETURN_ENDPOINT,returnValue,'FINANCIAL_RETURN_DISABLED']]){
    const wire=signMfinDelivery(endpoint,key,value,now),request=new Request('https://conectamos-fixture.invalid'+endpoint.path,{method:'POST',headers:wire.headers,body:wire.body});
    const res=await factory(()=>configuredFinancialRuntime(env),()=>now)(request);assert.equal(res.status,503);assert.deepEqual(await res.json(),{error});assert.equal(request.bodyUsed,false);
  }
});

for(const {granted,withdrawn,pending=false} of [{granted:true,withdrawn:false},{granted:true,withdrawn:true},{granted:false,withdrawn:true},{granted:true,withdrawn:false,pending:true}])test(`native-only exact C02 ${pending?'new pending after confirmed Sofía':'answered'}, ordered signed callbacks (${granted?'YES':'NO'}, hold=${withdrawn})`,async t=>{
  const l=await lab(t,{pending});
  for(const forbidden of ['receiveLink','resolveLinkKey','receiveContinuation','resolveContinuationKey','receiveReturn','resolveReturnKey','signReturnKey','ingestWebhook'])assert.equal(Object.hasOwn(l.runtime,forbidden),false);
  assert.equal(createFinancialNativeReuseRuntime({...l.provision,env:{...l.env,CRM_FINANCIAL_NATIVE_REUSE_ONLY_ENABLED:'false'}}),null);
  assert.equal(createFinancialServerRuntimeConflict(),null);
  function createFinancialServerRuntimeConflict(){return configuredFinancialRuntime({...l.env,...Object.fromEntries(legacyFlags.map(name=>[name,'true']))});}
  for(const flag of legacyFlags){assert.equal(createFinancialNativeReuseRuntime({...l.provision,env:{...l.env,[flag]:'true'}}),null);const missing={...l.env};delete missing[flag];assert.equal(createFinancialNativeReuseRuntime({...l.provision,env:missing}),null);}
  const before={...l.queries};
  const wrongRisk=await l.post(l.signed(CONSENT_ISSUE_ENDPOINT,{...l.issue,actDigest:APPROVED_FINANCIAL_ACT_DIGEST}));assert.equal(wrongRisk.status,503);assert.deepEqual(await wrongRisk.json(),{error:'FINANCIAL_RISK_DISABLED'});
  const wrongCase=await l.post(l.signed(CONSENT_ISSUE_ENDPOINT,{...l.issue,caseRef:l.otherCaseRef}));assert.equal(wrongCase.status,409);assert.deepEqual(l.queries,before);
  const wrongPoll=await l.poll(l.signed(CONSENT_POLL_ENDPOINT,{caseRef:l.otherCaseRef,scopeRef:l.scopeRef,consentRef:ref('C')}));assert.equal(wrongPoll.status,409);assert.deepEqual(l.queries,before);
  const issued=await l.read(CONSENT_ISSUE_RECEIPT_ENDPOINT,await l.post(l.signed(CONSENT_ISSUE_ENDPOINT,l.issue)));
  assert.equal(issued.status,'accepted');assert.equal(l.counts().posts,1);assert.equal(l.counts().interactive.body.text,APPROVED_FINANCIAL_REUSE_POLICY);
  if(pending){
    const [reserved]=(await l.f.db.query(`SELECT r."replyToWamid",r."conversationVersion",t."inboundId" FROM "CrmReply" r JOIN "CrmFinancialConsentTransport" t ON t."replyId"=r.id WHERE t.kind='financial-consent'`)).rows;
    assert.equal(reserved.replyToWamid,l.acquisition.id);assert.equal(reserved.conversationVersion,l.current.version);assert.equal(reserved.inboundId,l.current.inboundId);
    const [replyCount]=(await l.f.db.query(`SELECT count(*)::integer n FROM "CrmReply" WHERE "conversationId"=$1 AND "actorKey"=$2`,[l.current.id,PILOT_ACTOR_KEY])).rows;assert.equal(replyCount.n,2);
    assert.equal(await pilotQuotaRemaining(adapter(l.f.db),l.current.id,l.f.now(),null,false),8);
    await assert.rejects(assertPilotMaySend(adapter(l.f.db),l.config,{...l.ordinaryIntent,inboundMessageId:l.current.inboundId,version:l.current.version,requestId:randomUUID()},l.f.now()));
    const [decisions]=(await l.f.db.query(`SELECT count(*)::integer n FROM "CrmFinancialConsentDecision"`)).rows;assert.equal(decisions.n,0);
  }
  const echoRaw=Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:scope.wabaId,changes:[{field:'smb_message_echoes',value:{
    messaging_product:'whatsapp',metadata:{phone_number_id:scope.phoneNumberId},message_echoes:[{id:'wamid.LAB_PROTECTED_ECHO',from:l.env.CRM_WHATSAPP_DISPLAY_PHONE.slice(1),to:l.other.from,
      timestamp:String(Math.floor(l.f.now().getTime()/1000)),type:'text',text:{body:'Accede al formulario protegido de FINSER PAY para continuar:\nhttps://finser-fixture.invalid/precalificacion/movil-ai#'+randomBytes(32).toString('base64url')}}]}}]}]}));
  const echoSignature='sha256='+createHmac('sha256',l.env.CRM_WHATSAPP_APP_SECRET).update(echoRaw).digest('hex'),echoes=createMetaAttentionAdapter({env:l.env,now:()=>l.f.now().getTime()}).parseWebhook(echoRaw,echoSignature);
  assert.equal(echoes.echoes.length,1);const beforeEcho={...l.queries};
  await ingestNativeReuseBatch(echoes,echoRaw,echoSignature,l.runtime,batch=>l.f.store.ingest(batch));assert.deepEqual(l.queries,beforeEcho);assert.equal(l.counts().posts,1);
  assert.deepEqual(await l.read(CONSENT_ISSUE_RECEIPT_ENDPOINT,await l.post(l.signed(CONSENT_ISSUE_ENDPOINT,l.issue))),issued);assert.equal(l.counts().posts,1);
  const pollRequest={caseRef:l.caseRef,scopeRef:l.scopeRef,consentRef:issued.consentRef};assert.equal((await l.read(CONSENT_POLL_RECEIPT_ENDPOINT,await l.poll(l.signed(CONSENT_POLL_ENDPOINT,pollRequest)))).event,null);
  l.f.advance(1000);
  const choice=granted?0:1,previousText=l.text('wamid.LAB_ORDINARY_BEFORE',l.first.from,withdrawn?'STOP':'Gracias, sigo interesado'),wrongSender=l.button('wamid.LAB_OTHER',l.other.from,choice),wrongContext=l.button('wamid.LAB_WRONG_CONTEXT',l.first.from,choice,'wamid.LAB_NOT_PARENT'),typed={...l.text('wamid.LAB_TYPED',l.first.from,'SÍ AUTORIZO'),context:{id:'wamid.LAB_NATIVE_REUSE'}},clicked=l.button('wamid.LAB_CLICK',l.first.from,choice),after=l.text('wamid.LAB_ORDINARY_AFTER',l.other.from,'Consulta ordinaria');
  const event=l.wire([previousText,wrongSender,wrongContext,typed,clicked,after]);
  const beforeSpoof={...l.queries};await assert.rejects(l.runtime.selectWebhookMessages(event.events,event.raw,'sha256='+'0'.repeat(64)));assert.deepEqual(l.queries,beforeSpoof);
  const selected=await l.runtime.selectWebhookMessages(event.events,event.raw,event.signature);assert.deepEqual([...selected],['wamid.LAB_CLICK']);
  const order=[],native={...l.runtime,async ingestSelectedWebhook(...args){order.push('native:'+args[2]);return l.runtime.ingestSelectedWebhook(...args);}};
  const ordinary=async batch=>{order.push('ordinary:'+batch.messages.map(message=>message.id).join(','));return l.f.store.ingest(batch);};
  await ingestNativeReuseBatch(event.events,event.raw,event.signature,native,ordinary);
  assert.deepEqual(order,['ordinary:wamid.LAB_ORDINARY_BEFORE,wamid.LAB_OTHER,wamid.LAB_WRONG_CONTEXT,wamid.LAB_TYPED','native:wamid.LAB_CLICK','ordinary:wamid.LAB_ORDINARY_AFTER']);
  const decision=await l.read(CONSENT_POLL_RECEIPT_ENDPOINT,await l.poll(l.signed(CONSENT_POLL_ENDPOINT,pollRequest)));
  const shouldRecord=!granted||!withdrawn;
  if(shouldRecord){const nested=verifyMfinDelivery(CONSENT_RECEIPT_ENDPOINT,{method:'POST',path:CONSENT_RECEIPT_ENDPOINT.path,headers:new Headers(decision.event.headers),body:Buffer.from(decision.event.body)},(channel,id)=>l.provision.keys[channel].id===id?l.provision.keys[channel]:null,x=>x,l.f.now());
    assert.equal(nested.payload.decision,granted?'granted':'denied');assert.equal(nested.payload.consentVersion,'reuse-finser-v1');assert.equal(nested.payload.actDigest,APPROVED_FINANCIAL_REUSE_DIGEST);assert.equal(JSON.stringify(nested.payload).includes(l.first.from),false);
  }else assert.equal(decision.event,null);
  await ingestNativeReuseBatch(event.events,event.raw,event.signature,native,ordinary);
  const [total]=(await l.f.db.query(`SELECT count(*)::integer n FROM "CrmFinancialConsentDecision"`)).rows;assert.equal(total.n,shouldRecord?1:0);
  const [attempts]=(await l.f.db.query(`SELECT count(*)::integer n FROM "CrmReply" WHERE fingerprint LIKE 'financial:%'`)).rows;assert.equal(attempts.n,1);assert.equal(l.counts().posts,1);
  if(granted&&!withdrawn){l.f.advance(1000);await l.f.ingest([l.f.inbound(l.first.from,{text:'STOP'})]);assert.equal((await l.read(CONSENT_POLL_RECEIPT_ENDPOINT,await l.poll(l.signed(CONSENT_POLL_ENDPOINT,pollRequest)))).event,null);}
  const repeat=await l.post(l.signed(CONSENT_ISSUE_ENDPOINT,l.issue));assert.equal(repeat.status,409);assert.equal(l.counts().posts,1);
});

for(const reason of ['newer inbound','withdrawal','prior recipient changed','later outbound','other queued reply','ordinary reply after signing'])test(`pending C02 signed source remains blocked (${reason})`,async t=>{
  const l=await lab(t,{pending:true});
  if(reason==='prior recipient changed')await l.f.db.query('UPDATE "CrmReply" SET "contactId"=$2 WHERE id=$1',[l.priorReplyId,l.other.from]);
  else if(reason==='later outbound'){
    l.f.advance(1000);
    await l.f.db.query(`INSERT INTO "CrmMessage"("conversationId",scope,direction,text,"sentAt","deliveryStatus") VALUES($1,$2,'outbound','Otra salida LAB',$3,'accepted')`,[l.current.id,scope.wabaId+':'+scope.phoneNumberId,l.f.now().toISOString()]);
  }else if(reason==='other queued reply'||reason==='ordinary reply after signing'){
    l.f.advance(1000);
    const normal=createCrmStore(adapter(l.f.db),{now:l.f.now,scope,pilotOnly:true}),intent=pilotIntent({conversationId:l.current.id,inboundMessageId:l.current.inboundId,version:l.current.version,requestId:randomUUID(),text:'Consulta LAB pendiente.'},l.config);
    const actor=createPilotActor(l.config,intent),queued=await normal.queueReply(actor,intent.conversationId,{requestId:intent.requestId,version:intent.version,text:intent.text,replyToMessageId:intent.inboundMessageId});
    if(reason==='ordinary reply after signing'){
      const claim=await normal.claimReply(actor,intent.conversationId,intent.requestId);await normal.beforeSend(actor,queued.id,claim.reply.leaseToken);
      await normal.acceptReply(queued.id,claim.reply.leaseToken,'wamid.LAB_ORDINARY_AFTER_AUTHORITY');
    }
  }
  else{l.f.advance(1000);await l.f.ingest([l.f.inbound(l.first.from,{text:reason==='withdrawal'?'STOP':'Otra entrada LAB'})]);}
  const rejected=await l.post(l.signed(CONSENT_ISSUE_ENDPOINT,l.issue));assert.ok([409,503].includes(rejected.status));assert.equal(l.counts().posts,0);
  const [attempts]=(await l.f.db.query(`SELECT count(*)::integer n FROM "CrmReply" WHERE fingerprint LIKE 'financial:%'`)).rows;assert.equal(attempts.n,0);
  const [decisions]=(await l.f.db.query(`SELECT count(*)::integer n FROM "CrmFinancialConsentDecision"`)).rows;assert.equal(decisions.n,0);
});

const {createFinancialHolderDataLinkRuntime,configuredFinancialHolderDataLinkRuntime}=await jiti.import('../lib/crm-financial-holder-data-link-runtime.ts');
const {HOLDER_DATA_LINK_MARKER,HOLDER_DATA_LINK_DISPLAY,HOLDER_DATA_LINK_AUTHOR}=await jiti.import('../lib/crm-financial-holder-data-link-binding.ts');
const {HOLDER_DATA_LINK_ENDPOINT,HOLDER_DATA_LINK_RECEIPT_ENDPOINT,holderDataLinkRequestDigest,holderDataLinkAuthoritySigningBytes,createFinancialHolderDataLinkPost}=await jiti.import('../lib/crm-financial-holder-data-link-http.ts');

async function holderLab(t,{deny=false,typed=false,adapterBehavior='accepted'}={}){
  const l=await lab(t,{pending:true});
  const addEnv=(name,value)=>{const prior=process.env[name],priorInjected=l.env[name];process.env[name]=value;l.env[name]=value;t.after(()=>{
    if(prior===undefined)delete process.env[name];else process.env[name]=prior;
    if(priorInjected===undefined)delete l.env[name];else l.env[name]=priorInjected;
  });};
  const issued=await l.read(CONSENT_ISSUE_RECEIPT_ENDPOINT,await l.post(l.signed(CONSENT_ISSUE_ENDPOINT,l.issue)));
  l.f.advance(2000);
  const click=typed?{...l.text('wamid.LAB_HOLDER_CLICK',l.first.from,'SÍ AUTORIZO'),context:{id:'wamid.LAB_NATIVE_REUSE'}}:l.button('wamid.LAB_HOLDER_CLICK',l.first.from,deny?1:0);
  const event=l.wire([click,l.text('wamid.LAB_HOLDER_ORDINARY',l.other.from,'Otra entrada ordinaria')]);
  await ingestNativeReuseBatch(event.events,event.raw,event.signature,l.runtime,batch=>l.f.store.ingest(batch));
  const [source]=(await l.f.db.query(`SELECT c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id
    WHERE c.id=$1 AND m.wamid=$2`,[l.current.id,'wamid.LAB_HOLDER_CLICK'])).rows;
  const [decision]=(await l.f.db.query('SELECT * FROM "CrmFinancialConsentDecision"')).rows;
  l.f.advance(1000);
  if(adapterBehavior==='early')l.f.advance((500-l.f.now().getTime()%1000+1000)%1000);
  addEnv('CRM_FINANCIAL_HOLDER_DATA_LINK_ENABLED','true');addEnv('CRM_FINANCIAL_HOLDER_DATA_LINK_APPROVED','true');addEnv('CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED','true');
  const pair=generateKeyPairSync('ed25519'),authority={keyId:'lab-holder-issuer',publicKey:pair.publicKey,ownerApprovalDigest:randomBytes(32).toString('hex')};
  const requestKey={id:'lab-holder-request',secret:randomBytes(32)},receiptKey={id:'lab-holder-receipt',secret:randomBytes(32)};
  const link='https://finserpay.com/precalificacion/movil-ai/datos#'+randomBytes(32).toString('base64url');
  const consentEventRef=decision?.eventRef??ref('E'),archiveFor=(caseRef,eventRef)=>'MFIN-E-'+createHash('sha256').update(JSON.stringify(['finser-consent-archive-v1',caseRef,eventRef]),'utf8').digest('hex').slice(0,32);
  const payload={version:1,requestRef:ref('E'),caseRef:l.caseRef,scopeRef:l.scopeRef,actorRef:l.issue.actorRef,consentRef:issued.consentRef,
    consentEventRef,authorizationDigest:decision?.authorizationDigest??randomBytes(32).toString('hex'),archiveRef:archiveFor(l.caseRef,consentEventRef),
    archiveSubmissionDigest:randomBytes(32).toString('hex'),sourceVersion:source.version,conversationId:l.current.id,
    recipientDigest:financialRecipientDigest(Buffer.from(l.provision.recipientKey,'hex'),l.current.id,scope.wabaId,scope.phoneNumberId,l.first.from),
    inviteReceiptRef:ref('E'),link,expiresAt:new Date(l.f.now().getTime()+15*60_000).toISOString()};
  const signedBody=(fields=payload)=>{const claim={version:1,purpose:'holder-data-link-record-only',requestDigest:holderDataLinkRequestDigest(fields),
    inboundId:source.inboundId,issuedAt:l.f.now().toISOString(),expiresAt:new Date(l.f.now().getTime()+120000).toISOString(),
    sessionRemaining:18,slotRemaining:8,ownerApprovalDigest:authority.ownerApprovalDigest};
    return {...fields,authority:{keyId:authority.keyId,payload:claim,signature:sign(null,holderDataLinkAuthoritySigningBytes(claim),pair.privateKey).toString('base64url')}};};
  const body=signedBody();
  let sends=0,attempt;
  const provision={database:l.provision.database,databaseRole:l.provision.databaseRole,nativeIssuerKeyId:l.provision.issuerKeyId,nativeIssuerPublicKey:l.provision.publicKey,
    nativeReferenceKey:l.provision.referenceKey,recipientKey:l.provision.recipientKey,referenceKey:randomBytes(32).toString('hex'),requestKey,receiptKey,authority,now:l.f.now,env:l.env,
    adapter:{async sendText(input,preflight){assert.equal(input.recipient,l.first.from);assert.equal(input.replyToId,'wamid.LAB_HOLDER_CLICK');
      assert.equal(input.text,HOLDER_DATA_LINK_MARKER+'\n'+link);attempt=input.attemptId;
      if(adapterBehavior==='stale'){l.f.advance(1000);await l.f.ingest([l.f.inbound(l.first.from,{text:'STOP'})]);}
      await preflight();sends++;
      await l.f.store.ingest({scope,messages:[],statuses:[],echoes:[{id:'wamid.LAB_HOLDER_POST',from:'12025550100',to:l.first.from,phone:null,name:null,
        timestamp:l.f.now().toISOString(),type:'text',text:input.text,replyToId:input.replyToId}],ignored:0});
      if(adapterBehavior==='early')await l.f.store.ingest({scope,messages:[],statuses:[{id:'wamid.LAB_HOLDER_POST',recipient:l.first.from,status:'delivered',
        timestamp:new Date(Math.floor(l.f.now().getTime()/1000)*1000).toISOString(),requestId:input.attemptId,errorCodes:[]}],ignored:0});
      if(adapterBehavior==='uncertain')throw Error('LAB ambiguous provider acknowledgement');
      return {recipient:input.recipient,providerMessageId:'wamid.LAB_HOLDER_POST'};}}};
  const runtime=createFinancialHolderDataLinkRuntime(provision);
  assert.ok(runtime);const post=createFinancialHolderDataLinkPost(()=>runtime,l.f.now);
  const makeRequest=(value=body)=>{const wire=signMfinDelivery(HOLDER_DATA_LINK_ENDPOINT,requestKey,value,l.f.now());
    return new Request('https://conectamos.invalid'+HOLDER_DATA_LINK_ENDPOINT.path,{method:'POST',headers:wire.headers,body:wire.body});};
  const readReceipt=async response=>{assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
    return verifyMfinDelivery(HOLDER_DATA_LINK_RECEIPT_ENDPOINT,{method:'POST',path:HOLDER_DATA_LINK_RECEIPT_ENDPOINT.path,headers:response.headers,
      body:Buffer.from(await response.arrayBuffer())},(_channel,id)=>id===receiptKey.id?receiptKey:null,x=>x,l.f.now()).payload;};
  return {...l,source,decision,issued,body,link,payload,signedBody,archiveFor,native:l.runtime,runtime,provision,post,makeRequest,readReceipt,attempt:()=>attempt,sends:()=>sends};
}

test('holder-data record-only C02 uses one existing quota slot, signed exact source, dedup, protected echo and ordinary status',async t=>{
  const l=await holderLab(t);assert.equal(configuredFinancialHolderDataLinkRuntime({}),null);
  assert.equal(createFinancialHolderDataLinkRuntime({...l.provision,env:{...l.env,CRM_FINANCIAL_HOLDER_DATA_LINK_APPROVED:'false'}}),null);
  for(const flag of legacyFlags)assert.equal(createFinancialHolderDataLinkRuntime({...l.provision,env:{...l.env,[flag]:'true'}}),null);
  assert.equal((await l.post(l.makeRequest(l.signedBody({...l.payload,caseRef:l.otherCaseRef,archiveRef:l.archiveFor(l.otherCaseRef,l.payload.consentEventRef)})))).status,409);assert.equal(l.sends(),0);
  assert.equal((await l.post(l.makeRequest(l.signedBody({...l.payload,authorizationDigest:'f'.repeat(64)})))).status,409);assert.equal(l.sends(),0);
  assert.equal(await l.native.issueConsent(l.issue),null);assert.equal(l.counts().posts,1);
  const nativePost=await l.provision.database.$transaction(async tx=>{const [r]=await tx.$queryRawUnsafe(`SELECT count(*)::integer n FROM "CrmReply" WHERE fingerprint LIKE 'financial:%'`);return r.n;});
  assert.equal(nativePost,1);
  const receipt=await l.readReceipt(await l.post(l.makeRequest()));assert.equal(receipt.status,'accepted');
  assert.equal(receipt.inviteReceiptRef,l.payload.inviteReceiptRef);assert.equal(receipt.requestDigest,holderDataLinkRequestDigest(l.payload));assert.equal(l.sends(),1);
  const [row]=(await l.f.db.query('SELECT * FROM "CrmReply" WHERE id=$1',[l.attempt()])).rows;
  assert.equal(row.actorKey,PILOT_ACTOR_KEY);assert.equal(row.authorName,HOLDER_DATA_LINK_AUTHOR);assert.equal(row.text,HOLDER_DATA_LINK_DISPLAY);
  assert.equal(row.attempts,1);assert.equal(row.status,'accepted');assert.equal(row.replyToWamid,'wamid.LAB_HOLDER_CLICK');
  assert.equal(await pilotQuotaRemaining(adapter(l.f.db),l.current.id,l.f.now(),null,false),7);
  assert.deepEqual(await l.readReceipt(await l.post(l.makeRequest())),receipt);assert.equal(l.sends(),1);
  assert.equal((await l.post(l.makeRequest(l.signedBody({...l.payload,requestRef:ref('E')})))).status,409);assert.equal(l.sends(),1);
  const internalActor=createPilotActor(readPilotConfig(l.f.now()),{conversationId:l.current.id,inboundMessageId:l.source.inboundId,
    requestId:row.requestId,version:l.source.version,text:HOLDER_DATA_LINK_DISPLAY});
  await assert.rejects(createCrmStore(adapter(l.f.db),{now:l.f.now,scope,pilotOnly:true}).claimReply(internalActor,l.current.id,row.requestId));
  l.f.advance(1000);await l.f.store.ingest({scope,messages:[],statuses:[{id:'wamid.LAB_HOLDER_POST',recipient:l.first.from,status:'delivered',timestamp:l.f.now().toISOString(),errorCodes:[]}],ignored:0});
  assert.equal((await l.readReceipt(await l.post(l.makeRequest()))).status,'delivered');assert.equal(l.sends(),1);
  const all=(await l.f.db.query('SELECT text FROM "CrmMessage" UNION ALL SELECT text FROM "CrmReply"')).rows;
  assert.ok(all.every(x=>!x.text.includes(l.link)&&!x.text.includes(l.link.split('#')[1])));
  l.f.advance(1000);await l.f.ingest([l.f.inbound(l.other.from,{text:'Reenvío '+l.link})]);
  const [forwarded]=(await l.f.db.query(`SELECT text FROM "CrmMessage" WHERE text LIKE 'Reenvío %'`)).rows;
  assert.equal(forwarded.text,'Reenvío [Enlace protegido de datos]');
});

for(const [label,options] of [['denied',{deny:true}],['typed text only',{typed:true}],['stale after reserve',{adapterBehavior:'stale'}],['uncertain provider',{adapterBehavior:'uncertain'}]])test('holder-data fails closed and never retries: '+label,async t=>{
  const l=await holderLab(t,options);const response=await l.post(l.makeRequest());
  assert.ok([409,503].includes(response.status),String(response.status));
  const sends=options.adapterBehavior==='uncertain'?1:0;assert.equal(l.sends(),sends);
  const second=await l.post(l.makeRequest());assert.ok([409,503].includes(second.status));assert.equal(l.sends(),sends);
  const rows=(await l.f.db.query(`SELECT status,text FROM "CrmReply" WHERE fingerprint LIKE 'financial:holder-data-link:%'`)).rows;
  if(options.adapterBehavior==='uncertain')assert.deepEqual(rows,[{status:'uncertain',text:HOLDER_DATA_LINK_DISPLAY}]);
  else if(options.adapterBehavior==='stale')assert.deepEqual(rows,[{status:'failed',text:HOLDER_DATA_LINK_DISPLAY}]);
  else assert.deepEqual(rows,[]);
});

test('holder-data cannot follow an ordinary answer to the same click',async t=>{
  const l=await holderLab(t);
  l.f.advance(1000);
  const normal=createCrmStore(adapter(l.f.db),{now:l.f.now,scope,pilotOnly:true}),config=readPilotConfig(l.f.now());
  const intent=pilotIntent({conversationId:l.current.id,inboundMessageId:l.source.inboundId,version:l.source.version,requestId:randomUUID(),
    text:'Orientación comercial LAB.'},config),actor=createPilotActor(config,intent);
  const queued=await normal.queueReply(actor,l.current.id,{requestId:intent.requestId,version:intent.version,text:intent.text,replyToMessageId:intent.inboundMessageId});
  const claimed=await normal.claimReply(actor,l.current.id,intent.requestId);
  await normal.beforeSend(actor,queued.id,claimed.reply.leaseToken);await normal.acceptReply(queued.id,claimed.reply.leaseToken,'wamid.LAB_ANSWER_AFTER_CLICK');
  const blocked=await l.post(l.makeRequest());
  assert.ok([409,503].includes(blocked.status));assert.equal(l.sends(),0);
});

test('holder-data receipt retains durable acceptance time when a delivery callback arrives before provider ACK',async t=>{
  const l=await holderLab(t,{adapterBehavior:'early'});
  const receipt=await l.readReceipt(await l.post(l.makeRequest()));
  const [row]=(await l.f.db.query('SELECT "acceptedAt","deliveryAt",status FROM "CrmReply" WHERE id=$1',[l.attempt()])).rows;
  assert.equal(receipt.status,'delivered');assert.equal(row.status,'delivered');assert.equal(l.sends(),1);
  assert.ok(new Date(row.deliveryAt)<new Date(l.body.authority.payload.issuedAt));
  assert.equal(receipt.occurredAt,new Date(row.acceptedAt).toISOString());
  assert.ok(Date.parse(receipt.occurredAt)>=Date.parse(l.body.authority.payload.issuedAt));
  assert.ok(Date.parse(receipt.occurredAt)<=Date.parse(l.body.expiresAt));
  assert.deepEqual(await l.readReceipt(await l.post(l.makeRequest())),receipt);
  assert.equal(l.sends(),1);
});

test('holder-data failed attempts count against the same daily cap and storage redaction works while disabled',async t=>{
  const l=await holderLab(t);
  const before=new Date(l.f.now().getTime()-1000*120).toISOString();
  for(let n=0;n<8;n++){
    const msg=randomUUID();
    await l.f.db.query(`INSERT INTO "CrmMessage"(id,"conversationId",scope,direction,text,"sentAt","deliveryStatus") VALUES($1,$2,$3,'outbound','LAB failed',$4,'failed')`,
      [msg,l.current.id,scope.wabaId+':'+scope.phoneNumberId,before]);
    await l.f.db.query(`INSERT INTO "CrmReply"("conversationId","requestId","actorKey","userId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,status,"messageId","createdAt","updatedAt")
      VALUES($1,$2,$3,0,'LAB','fixture',$4,$5,$6,$7,'LAB failed','failed',$8,$9,$9)`,
      [l.current.id,randomUUID(),PILOT_ACTOR_KEY,l.source.version,scope.phoneNumberId,scope.wabaId,l.first.from,msg,before]);
  }
  assert.equal(await pilotQuotaRemaining(adapter(l.f.db),l.current.id,l.f.now(),null,false),0);
  const blocked=await l.post(l.makeRequest());assert.ok([409,503].includes(blocked.status));assert.equal(l.sends(),0);
  process.env.CRM_FINANCIAL_HOLDER_DATA_LINK_ENABLED='false';
  await l.f.store.ingest({scope,messages:[],statuses:[],echoes:[{id:'wamid.LAB_HOLDER_DISABLED_ECHO',from:'12025550100',to:l.other.from,
    phone:null,name:null,timestamp:l.f.now().toISOString(),type:'text',text:'Copia '+l.link}],ignored:0});
  const [echo]=(await l.f.db.query('SELECT count(*)::integer n FROM "CrmMessage" WHERE wamid=$1',['wamid.LAB_HOLDER_DISABLED_ECHO'])).rows;
  assert.equal(echo.n,0);
  await l.f.ingest([l.f.inbound(l.other.from,{type:'document',text:undefined,media:{id:'12345678',mimeType:'application/pdf',fileName:l.link,caption:'Reenvío '+l.link}})]);
  const raw=JSON.stringify((await l.f.db.query('SELECT text,attachment FROM "CrmMessage"')).rows);
  assert.equal(raw.includes(l.link.split('#')[1]),false);
});
