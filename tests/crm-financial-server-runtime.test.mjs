import assert from 'node:assert/strict';
import {createHash,createHmac,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {createJiti} from 'jiti';
import {fixture,scope as crmScope,adapter as crmDbAdapter} from './crm-test-helpers.mjs';
import {fakeMetaEnv} from './financial-consent-fixture.mjs';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createFinancialServerRuntime,configuredFinancialRuntime}=await jiti.import('../lib/crm-financial-server-runtime.ts');
const {financialAuthoritySigningBytes,financialRecipientDigest,parseFinancialAuthority}=await jiti.import('../lib/crm-financial-authority.ts');
const {APPROVED_FINANCIAL_ACT_DIGEST,APPROVED_FINANCIAL_POLICY,APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY}=await jiti.import('../lib/crm-financial-entrypoints.ts');
const {approvedFinancialAct,financialConsentPolicyDigest}=await jiti.import('../lib/crm-financial-consent.ts');
const {financialWebhookBatch}=await jiti.import('../lib/crm-financial-webhook.ts');
const {createMetaAttentionAdapter}=await jiti.import('../lib/crm-meta.ts');
const {signMfinDelivery,verifyMfinDelivery}=await jiti.import('../lib/crm-financial-envelope.ts');
const {createFinancialConsentIssuePost,createFinancialConsentPollPost,CONSENT_ISSUE_ENDPOINT,CONSENT_ISSUE_RECEIPT_ENDPOINT,
  CONSENT_POLL_ENDPOINT,CONSENT_POLL_RECEIPT_ENDPOINT,CONSENT_RECEIPT_ENDPOINT}=await jiti.import('../lib/crm-financial-consent-http.ts');
const {createFinancialReturnPost,FINANCIAL_RETURN_ENDPOINT,FINANCIAL_RETURN_RECEIPT_ENDPOINT}=await jiti.import('../lib/crm-financial-return-http.ts');
const ref=kind=>'MFIN-'+(kind?kind+'-':'')+randomBytes(16).toString('hex');
const channels=["movil-consent-to-conectamos","conectamos-consent-issued-to-movil","movil-consent-poll-to-conectamos","conectamos-consent-poll-to-movil",
  "conectamos-consent-to-movil","finser-link-to-conectamos","finser-continuation-to-conectamos","movil-return-to-conectamos","conectamos-return-receipt-to-movil"];

test('production composition is closed without approved provision',()=>{
  assert.equal(configuredFinancialRuntime({CRM_FINANCIAL_CAPTURE_ENABLED:'true',CRM_FINANCIAL_INSTALLATION_APPROVED:'true'}),null);
  assert.equal(configuredFinancialRuntime({}),null);
});

for(const {reuse,granted} of [{reuse:false,granted:true},{reuse:true,granted:true},{reuse:true,granted:false}])test(`separate authority writer/dispatch/webhook roles, exact native issue and polling (${reuse?'reuse-finser-v1':'risk-finser-v1'}, ${granted?'yes':'no'})`,async t=>{
  const actDigest=reuse?APPROVED_FINANCIAL_REUSE_DIGEST:APPROVED_FINANCIAL_ACT_DIGEST;
  const approved=approvedFinancialAct(actDigest);assert.ok(approved);assert.equal(financialConsentPolicyDigest(approved.text,approved.version),actDigest);
  assert.equal(approved.text,reuse?APPROVED_FINANCIAL_REUSE_POLICY:APPROVED_FINANCIAL_POLICY);
  const f=await fixture(t),db=crmDbAdapter(f.db);f.advance(Date.now()-f.now().getTime());await f.refreshSessions();
  for(const file of ['apply-crm-financial-consent.sql','apply-crm-financial-consent-link.sql','apply-crm-financial-continuation.sql','apply-crm-financial-transport-binding.sql','apply-crm-financial-authority.sql','grant-crm-financial-roles.sql'])
    await f.db.exec(await readFile(new URL('../scripts/'+file,import.meta.url),'utf8'));
  const reuseSql=await readFile(new URL('../scripts/apply-crm-financial-reuse-consent.sql',import.meta.url),'utf8');
  if(reuse)await f.db.exec(reuseSql);
  await f.connect();await f.db.exec(`UPDATE "CrmRoundRobin" SET mode='automatic' WHERE id=1`);
  const first=f.inbound();await f.ingest([first]);
  const [current]=(await f.db.query('SELECT c.id,c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id')).rows;
  const latest=async()=> (await f.db.query(`SELECT c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id AND m.direction='inbound' WHERE c.id=$1 ORDER BY m."readSequence" DESC LIMIT 1`,[current.id])).rows[0];
  const clock=()=>f.now().getTime(),expiry=new Date(clock()+3600000).toISOString();
  const caseRef=ref('');
  const env={...fakeMetaEnv,CRM_WHATSAPP_PHONE_NUMBER_ID:crmScope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:crmScope.wabaId,
    MOVIL_PILOT_ENABLED:'true',MOVIL_PILOT_CONVERSATIONS:[current.id,...Array.from({length:4},()=>randomUUID())].join(','),
    MOVIL_PILOT_PAUSED_CONVERSATIONS:'',MOVIL_PILOT_START_AT:new Date(clock()-60000).toISOString(),MOVIL_PILOT_DAY_EXTENSION_SHA256:'',CRM_FINANCIAL_REUSE_ACT_ENABLED:String(reuse),
    CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF:caseRef,CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID:current.id};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
  t.after(()=>{for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  await f.db.exec(`CREATE ROLE lab_authority_writer NOLOGIN; CREATE ROLE lab_dispatch NOLOGIN; CREATE ROLE lab_webhook NOLOGIN;
    GRANT crm_financial_authority_writer TO lab_authority_writer; GRANT crm_financial_runtime TO lab_dispatch; GRANT crm_financial_webhook TO lab_webhook;
    REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public."CrmFinancialAuthorityRevision" FROM lab_dispatch,lab_webhook;`);
  // Exact candidate group grants; no ordinary directory privileges for webhook.
  const {publicKey,privateKey}=generateKeyPairSync('ed25519'),keys=Object.fromEntries(channels.map(channel=>[channel,{id:channel+'-lab',secret:randomBytes(32)}]));
  const recipientKey=randomBytes(32).toString('hex'),scopeRef=ref('V'),authorityRef=ref('A'),actorRef=ref('O');
  const snapshot={caseRef,revision:1,conversationId:current.id,scopeRef,recipientDigest:financialRecipientDigest(Buffer.from(recipientKey,'hex'),current.id,crmScope.wabaId,crmScope.phoneNumberId,first.from),
    actorRef,authorityRef,authorityVersion:1,actVersion:1,actDigest,...(reuse?{consentVersion:'reuse-finser-v1'}:{}),referralDigest:'1'.repeat(64),sourceVersion:current.version,inboundId:current.inboundId,
    issuedAt:f.now().toISOString(),expiresAt:expiry,commercialConsentGranted:true,reviewAuthorized:true,holdActive:true,sessionRemaining:10,slotRemaining:10,operation:{kind:'consent'}};
  const signer=value=>sign(null,financialAuthoritySigningBytes(value),privateKey).toString(value.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST?'base64url':'hex');
  const insert=async(value,signature=signer(value))=>f.db.query(`INSERT INTO "CrmFinancialAuthorityRevision"("caseRef",revision,"conversationId","issuerKeyId",snapshot,signature) VALUES($1,$2,$3::uuid,$4,$5::jsonb,$6)`,
    [value.caseRef,value.revision,value.conversationId,'lab-issuer',JSON.stringify(value),signature]);
  await f.db.exec('SET ROLE lab_authority_writer');
  await insert(snapshot);
  if(reuse){
    const {consentVersion:_,...legacySnapshot}=snapshot;
    assert.ok(parseFinancialAuthority(legacySnapshot));
    assert.equal(parseFinancialAuthority({...snapshot,consentVersion:'risk-finser-v1'}),null);
    await assert.rejects(insert({...snapshot,revision:2},sign(null,financialAuthoritySigningBytes({...snapshot,revision:2}),privateKey).toString('hex')));
    await assert.rejects(insert({...legacySnapshot,revision:2,actDigest:APPROVED_FINANCIAL_ACT_DIGEST}));
    const capture={...snapshot,revision:2,operation:{kind:'capture-link',consentRef:ref('C'),formRef:ref('F'),authorizationDigest:'4'.repeat(64)}};
    assert.equal(parseFinancialAuthority(capture),null);await assert.rejects(insert(capture));
  }
  await assert.rejects(f.db.query('UPDATE "CrmFinancialAuthorityRevision" SET signature=$1',[signer(snapshot)]));
  await f.db.exec('RESET ROLE');
  let posts=0,interactive;
  const provision={enabled:true,mode:'fixture',origin:'https://finser-fixture.invalid',database:db,webhookDatabase:db,databaseRole:'lab_dispatch',webhookRole:'lab_webhook',
    issuerKeyId:'lab-issuer',publicKey,referenceKey:randomBytes(32).toString('hex'),recipientKey,linkKey:randomBytes(32).toString('hex'),continuationKey:randomBytes(32).toString('hex'),
    keys,approvals:{institutional:true,privacy:true,dispatch:true,individualProof:!reuse},env,now:f.now,
    adapter:{async sendFinancialConsent(input,preflight){await preflight();posts++;interactive=input.interactive;return {providerMessageId:'wamid.LAB_RUNTIME_NATIVE',recipient:input.recipient};},
      async sendText(input,preflight){await preflight();posts++;return {providerMessageId:'wamid.LAB_RUNTIME_TEXT_'+posts,recipient:input.recipient};}}};
  assert.equal(createFinancialServerRuntime({...provision,recipientKey:provision.referenceKey}),null);
  let runtime=createFinancialServerRuntime(provision);assert.ok(runtime);
  const issue={caseRef,scopeRef,authorityRef,authorityVersion:1,actVersion:1,actorRef,actDigest,expiresAt:expiry};
  const post=createFinancialConsentIssuePost(()=>runtime,f.now),poll=createFinancialConsentPollPost(()=>runtime,f.now);
  const signedRequest=(endpoint,payload)=>{
    const signed=signMfinDelivery(endpoint,keys[endpoint.channel],payload,f.now());
    return new Request('https://conectamos-fixture.invalid'+endpoint.path,{method:'POST',headers:signed.headers,body:signed.body});
  };
  const readResponse=async(endpoint,response)=>{
    assert.equal(response.status,200);
    return verifyMfinDelivery(endpoint,{method:'POST',path:endpoint.path,headers:response.headers,body:new Uint8Array(await response.arrayBuffer())},
      (channel,id)=>keys[channel].id===id?keys[channel]:null,value=>value,f.now()).payload;
  };
  // Owner role is not a permissible runtime, even with valid signed grant.
  assert.equal(await runtime.issueConsent(issue),null);assert.equal(posts,0);
  await f.db.exec('SET ROLE lab_dispatch');
  await assert.rejects(insert({...snapshot,revision:2}));
  if(reuse){
    assert.equal(createFinancialServerRuntime({...provision,env:{...env,CRM_FINANCIAL_REUSE_ACT_ENABLED:'false'}}),null);
    assert.equal(createFinancialServerRuntime({...provision,env:{...env,CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF:''}}),null);
    const wrongCase=createFinancialServerRuntime({...provision,env:{...env,CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF:ref('')}});
    assert.equal(await wrongCase.issueConsent(issue),null);
    const wrongConversation=createFinancialServerRuntime({...provision,env:{...env,CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID:randomUUID()}});
    assert.equal(await wrongConversation.issueConsent(issue),null);
    const disabled=createFinancialServerRuntime({...provision,env:{...env,CRM_FINANCIAL_REUSE_ACT_ENABLED:'false'},approvals:{...provision.approvals,individualProof:true}});
    assert.equal(await disabled.issueConsent(issue),null);
    await f.db.exec('RESET ROLE');await f.db.exec('ALTER TABLE "CrmFinancialConsentLinkDelivery" DISABLE TRIGGER financial_reuse_link_guard');
    await f.db.exec('SET ROLE lab_dispatch');assert.equal(await runtime.issueConsent(issue),null);
    await f.db.exec('RESET ROLE');await f.db.exec('ALTER TABLE "CrmFinancialConsentLinkDelivery" ENABLE TRIGGER financial_reuse_link_guard');
    await f.db.exec('SET ROLE lab_dispatch');
  }else{
    const consentOnly=createFinancialServerRuntime({...provision,env:{...env,CRM_FINANCIAL_REUSE_ACT_ENABLED:'true'},approvals:{...provision.approvals,individualProof:false}});
    assert.equal(await consentOnly.issueConsent(issue),null);
  }
  const wrong=await post(signedRequest(CONSENT_ISSUE_ENDPOINT,{...issue,scopeRef:ref('V')}));assert.equal(wrong.status,409);
  assert.equal((await post(signedRequest(CONSENT_ISSUE_ENDPOINT,{...issue,actDigest:reuse?APPROVED_FINANCIAL_ACT_DIGEST:APPROVED_FINANCIAL_REUSE_DIGEST}))).status,409);
  const issued=await readResponse(CONSENT_ISSUE_RECEIPT_ENDPOINT,await post(signedRequest(CONSENT_ISSUE_ENDPOINT,issue)));
  assert.equal(issued.status,'accepted');assert.equal(posts,1);
  assert.equal(issued.actDigest,actDigest);assert.equal(interactive.body.text,approved.text);
  assert.deepEqual(interactive.action.buttons.map(x=>x.reply.title),['SÍ AUTORIZO','NO AUTORIZO']);
  if(!reuse){ // A live historic risk challenge stays readable after additive schema installation.
    await f.db.exec('RESET ROLE');await f.db.exec(reuseSql);await f.db.exec('SET ROLE lab_dispatch');
  }
  const repeated=await readResponse(CONSENT_ISSUE_RECEIPT_ENDPOINT,await post(signedRequest(CONSENT_ISSUE_ENDPOINT,issue)));
  assert.deepEqual(repeated,issued);assert.equal(posts,1);
  const pollRequest={caseRef,scopeRef,consentRef:issued.consentRef};
  const before=await readResponse(CONSENT_POLL_RECEIPT_ENDPOINT,await poll(signedRequest(CONSENT_POLL_ENDPOINT,pollRequest)));
  assert.equal(before.event,null);
  f.advance(1000);
  const regular=f.inbound('12025550197');
  const raw=Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:crmScope.wabaId,changes:[{field:'messages',value:{
    messaging_product:'whatsapp',metadata:{phone_number_id:crmScope.phoneNumberId},messages:[{from:first.from,id:'wamid.LAB_RUNTIME_YES',
      timestamp:String(Math.floor(clock()/1000)),type:'interactive',interactive:{type:'button_reply',button_reply:interactive.action.buttons[granted?0:1].reply},
      context:{id:'wamid.LAB_RUNTIME_NATIVE'},recipient_type:'individual'},{from:regular.from,id:regular.id,timestamp:String(Math.floor(clock()/1000)),type:'text',text:{body:'Consulta LAB ordinaria'},recipient_type:'individual'}]}}]}]}));
  const signature='sha256='+createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(raw).digest('hex');
  const events=createMetaAttentionAdapter({env,now:clock}).parseWebhook(raw,signature);
  assert.equal(financialWebhookBatch(events,raw),true);
  await f.db.exec('SET ROLE lab_webhook');
  await assert.rejects(f.db.query('SELECT "activeSessionKey" FROM "PerfilVendedor"'));
  await assert.rejects(f.db.query('UPDATE "Usuario" SET id=id'));
  if(reuse){
    const wrongScope=createFinancialServerRuntime({...provision,env:{...env,CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID:randomUUID()}});
    await wrongScope.ingestWebhook(raw,signature);
    assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "CrmFinancialConsentDecision"')).rows[0].n,0);
  }
  await runtime.ingestWebhook(raw,signature);
  const [assigned]=(await f.db.query(`SELECT "assigneeProfileId" FROM "CrmConversation" WHERE "contactId"=$1`,[regular.from])).rows;
  assert.equal(assigned.assigneeProfileId,10); // same signed batch keeps ordinary assignment through narrow definer
  await f.db.exec('SET ROLE lab_dispatch');
  const pulled=await readResponse(CONSENT_POLL_RECEIPT_ENDPOINT,await poll(signedRequest(CONSENT_POLL_ENDPOINT,pollRequest)));
  const nested=verifyMfinDelivery(CONSENT_RECEIPT_ENDPOINT,{method:'POST',path:CONSENT_RECEIPT_ENDPOINT.path,headers:new Headers(pulled.event.headers),body:Buffer.from(pulled.event.body)},
    (channel,id)=>keys[channel].id===id?keys[channel]:null,value=>value,f.now());
  assert.equal(nested.payload.decision,granted?'granted':'denied');assert.equal(nested.payload.consentRef,issued.consentRef);
  assert.equal(nested.payload.consentVersion,approved.version);assert.equal(nested.payload.actDigest,actDigest);assert.notEqual(nested.payload.authorizationDigest,actDigest);
  assert.equal(JSON.stringify(nested.payload).includes(first.from),false);
  const repeatedAfterClick=await readResponse(CONSENT_ISSUE_RECEIPT_ENDPOINT,await post(signedRequest(CONSENT_ISSUE_ENDPOINT,issue)));
  assert.deepEqual(repeatedAfterClick,issued);assert.equal(posts,1);
  const newSource=await latest(),permit={operation:'financial-continuation-link',continuationRef:ref('N'),draftRef:ref('B'),actDigest,
    authorizationDigest:nested.payload.authorizationDigest,source:'institutional-existing',draftBindingDigest:'2'.repeat(64),holderBindingDigest:'3'.repeat(64),assessmentBindingDigest:'4'.repeat(64)};
  const historicalRiskConsentDigest='6'.repeat(64),historicalProof=reuse?{historicalRiskConsentDigest}:{};
  await f.db.exec('SET ROLE lab_authority_writer');
  if(reuse){
    const captureFlow={...snapshot,...historicalProof,revision:2,operation:{kind:'continuation-link',consentRef:issued.consentRef,permit:{...permit,source:'capture-flow'}}};
    assert.equal(parseFinancialAuthority(captureFlow),null);await assert.rejects(insert(captureFlow));
    const noHistorical={...snapshot,revision:2,operation:{kind:'continuation-link',consentRef:issued.consentRef,permit}};
    assert.equal(parseFinancialAuthority(noHistorical),null);await assert.rejects(insert(noHistorical));
    const newOnly={...noHistorical,historicalRiskConsentDigest:nested.payload.authorizationDigest};
    assert.equal(parseFinancialAuthority(newOnly),null);await assert.rejects(insert(newOnly));
  }
  await insert({...snapshot,...historicalProof,revision:2,sourceVersion:newSource.version,inboundId:newSource.inboundId,issuedAt:f.now().toISOString(),operation:{kind:'continuation-link',consentRef:issued.consentRef,permit}});
  await f.db.exec('SET ROLE lab_dispatch');
  f.advance(1000);
  const continuation={caseRef,consentRef:issued.consentRef,continuationRef:permit.continuationRef,draftRef:permit.draftRef,
    link:'https://finser-fixture.invalid/precalificacion/movil-ai/continuar#'+randomBytes(32).toString('base64url'),expiresAt:expiry};
  if(reuse){
    assert.equal(await runtime.receiveContinuation(continuation),null);assert.equal(posts,1);
    assert.equal(await runtime.receiveLink({caseRef,consentRef:issued.consentRef,formRef:ref('F'),link:continuation.link,expiresAt:expiry}),null);
    await assert.rejects(f.db.query(`INSERT INTO "CrmFinancialConsentLinkDelivery"("caseRef","consentRef","formRef","deliveryRef","actDigest","authorizationDigest","linkDigest","reservedAt","expiresAt")
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[caseRef,issued.consentRef,ref('F'),ref('D'),actDigest,nested.payload.authorizationDigest,'5'.repeat(64),f.now(),expiry]));
    runtime=createFinancialServerRuntime({...provision,approvals:{...provision.approvals,individualProof:true}});assert.ok(runtime);
  }
  if(!granted){
    assert.equal(await runtime.receiveContinuation(continuation),null);assert.equal(posts,1);
    assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "CrmFinancialConsentContinuationDelivery"')).rows[0].n,0);
    await f.db.exec('RESET ROLE');return;
  }
  assert.equal(await runtime.receiveContinuation({...continuation,draftRef:ref('B')}),null);
  const linked=await runtime.receiveContinuation(continuation);assert.equal(linked.deliveryStatus,'accepted');assert.equal(posts,2);
  assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "CrmFinancialConsentLinkDelivery"')).rows[0].n,0);
  await f.db.exec('RESET ROLE');
  f.advance(1000);await f.ingest([f.inbound(first.from,{text:'Completé el formulario LAB.'})]);const afterLink=await latest();
  const body='Ya revisamos tus condiciones. ¿Quieres continuar con la solicitud?';
  const evidence={caseRef,scopeRef,consentRef:issued.consentRef,resultRef:ref('R'),resumeRef:ref('U'),authorityRef,authorityVersion:1,
    actVersion:1,actorRef,actDigest,authorizationDigest:nested.payload.authorizationDigest,
    bodyDigest:createHash('sha256').update(body).digest('hex'),expiresAt:expiry};
  await f.db.exec('SET ROLE lab_authority_writer');
  if(reuse)await assert.rejects(insert({...snapshot,historicalRiskConsentDigest:'7'.repeat(64),revision:3,sourceVersion:afterLink.version,inboundId:afterLink.inboundId,issuedAt:f.now().toISOString(),operation:{kind:'return',evidence}}));
  await insert({...snapshot,...historicalProof,revision:3,sourceVersion:afterLink.version,inboundId:afterLink.inboundId,issuedAt:f.now().toISOString(),operation:{kind:'return',evidence}});
  await f.db.exec('SET ROLE lab_dispatch');
  assert.equal(await runtime.receiveReturn({...evidence,body,scopeRef:ref('V')}),null);
  if(reuse){
    const consentOnly=createFinancialServerRuntime(provision);assert.equal(await consentOnly.receiveReturn({...evidence,body}),null);assert.equal(posts,2);
  }
  const returned=await readResponse(FINANCIAL_RETURN_RECEIPT_ENDPOINT,await createFinancialReturnPost(()=>runtime,f.now)(signedRequest(FINANCIAL_RETURN_ENDPOINT,{...evidence,body})));
  assert.equal(returned.status,'accepted');assert.equal(posts,3);
  await f.db.exec('SET ROLE lab_authority_writer');
  await insert({...snapshot,revision:4,issuedAt:f.now().toISOString(),operation:{kind:'revoked'}});
  await f.db.exec('SET ROLE lab_dispatch');
  assert.equal(await runtime.issueConsent(issue),null);
  const after=await readResponse(CONSENT_POLL_RECEIPT_ENDPOINT,await poll(signedRequest(CONSENT_POLL_ENDPOINT,pollRequest)));
  assert.equal(after.event,null);
  assert.equal(posts,3);
  await f.db.exec('RESET ROLE');
});
