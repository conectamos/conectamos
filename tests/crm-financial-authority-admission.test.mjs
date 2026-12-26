import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import path from 'node:path';
import {createJiti} from 'jiti';
import {fixture,scope,adapter,root} from './crm-test-helpers.mjs';
import {fakeMetaEnv} from './financial-consent-fixture.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});

const {createFinancialAuthorityAdmissionService,createFinancialAuthorityAdmissionPost,configuredFinancialAuthorityAdmission,financialAuthorityAdmissionSigningBytes,FINANCIAL_AUTHORITY_ADMISSION_PATH}=await jiti.import('../lib/crm-financial-authority-admission.ts');
const {financialAuthoritySigningBytes,financialRecipientDigest}=await jiti.import('../lib/crm-financial-authority.ts');
const {APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_ACT_DIGEST}=await jiti.import('../lib/crm-financial-consent.ts');
const ref=kind=>'MFIN-'+(kind?kind+'-':'')+randomBytes(16).toString('hex');
const scripts=['apply-crm-financial-consent.sql','apply-crm-financial-consent-link.sql','apply-crm-financial-continuation.sql','apply-crm-financial-transport-binding.sql','apply-crm-financial-authority.sql','grant-crm-financial-roles.sql','apply-crm-financial-reuse-consent.sql','apply-crm-financial-authority-admission.sql'];

test('production authority admission is off without independent gate and exact private provision',()=>{
  assert.equal(configuredFinancialAuthorityAdmission({}),null);
  assert.equal(configuredFinancialAuthorityAdmission({CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED:'true'}),null);
});

test('acquisition-only route · issuer, scoped locked source, CAS, independent role, and durable exact replay',async t=>{
  const f=await fixture(t);f.advance(Date.now()-f.now().getTime()-3000);await f.refreshSessions();
  for(const script of scripts)await f.db.exec(await readFile(new URL('../scripts/'+script,import.meta.url),'utf8'));
  const incoming=f.inbound();await f.ingest([incoming]);
  const [current]=(await f.db.query(`SELECT c.id,c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id`)).rows;
  const caseRef=ref(''),issuerKeyId='issuer-fixture',recipientKey=randomBytes(32).toString('hex'),{publicKey,privateKey}=generateKeyPairSync('ed25519');
  const env={...fakeMetaEnv,CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,
    MOVIL_PILOT_ENABLED:'true',MOVIL_PILOT_CONVERSATIONS:[randomUUID(),current.id,...Array.from({length:3},randomUUID)].join(','),
    MOVIL_PILOT_START_AT:new Date(f.now().getTime()-60_000).toISOString(),MOVIL_PILOT_PAUSED_CONVERSATIONS:'',
    CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED:'true',CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF:caseRef,CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID:current.id,
    CRM_FINANCIAL_CAPTURE_ENABLED:'false',CRM_FINANCIAL_DISPATCH_APPROVED:'false',CRM_FINANCIAL_SOURCE_PROOF_APPROVED:'false'};
  await f.db.exec(`CREATE ROLE admission_writer_lab LOGIN NOINHERIT; GRANT crm_financial_authority_writer TO admission_writer_lab;
    CREATE ROLE admission_runtime_lab LOGIN NOINHERIT; GRANT crm_financial_runtime TO admission_runtime_lab;
    CREATE ROLE admission_webhook_lab LOGIN NOINHERIT; GRANT crm_financial_webhook TO admission_webhook_lab;
    CREATE ROLE admission_impostor_lab LOGIN NOINHERIT; GRANT crm_financial_authority_writer TO admission_impostor_lab;
    CREATE ROLE admission_no_group_lab LOGIN NOINHERIT;`);
  const enterWriter=()=>f.db.exec('SET SESSION AUTHORIZATION admission_writer_lab; SET ROLE crm_financial_authority_writer');
  const resetOwner=()=>f.db.exec('RESET ROLE; RESET SESSION AUTHORIZATION');
  const provision={enabled:true,database:adapter(f.db),databaseRole:'admission_writer_lab',issuerKeyId,publicKey,recipientKey,caseRef,conversationId:current.id,env,now:f.now};
  const at=(ms=0)=>new Date(f.now().getTime()+ms).toISOString();
  const requestBase=()=>({version:1,operation:'read-source',requestRef:ref('E'),caseRef,conversationId:current.id,issuedAt:at(),expiresAt:at(60_000)});
  const signRequest=(request,key=privateKey)=>({keyId:issuerKeyId,request,signature:sign(null,financialAuthorityAdmissionSigningBytes(request),key).toString('base64url')});
  const post=createFinancialAuthorityAdmissionPost(()=>createFinancialAuthorityAdmissionService(provision));
  const call=async(request,options={})=>{
    const response=await post(new Request('https://conectamos.app'+FINANCIAL_AUTHORITY_ADMISSION_PATH+(options.query??''),{
      method:'POST',headers:{'content-type':'application/json',...(options.headers??{})},body:JSON.stringify(options.envelope??signRequest(request))}));
    assert.match(response.headers.get('cache-control'),/no-store/);
    return {status:response.status,body:await response.json()};
  };
  assert.equal(createFinancialAuthorityAdmissionService({...provision,enabled:false}),null);
  const authFailure={status:404,body:{error:'AUTHORITY_ADMISSION_UNAVAILABLE'}};
  const blocked={status:409,body:{error:'AUTHORITY_ADMISSION_BLOCKED'}};
  // The correct group alone is insufficient if session authorization came from a different login.
  await f.db.exec('SET ROLE crm_financial_authority_writer');assert.deepEqual(await call(requestBase()),blocked);await resetOwner();
  await f.db.exec('SET SESSION AUTHORIZATION admission_impostor_lab; SET ROLE crm_financial_authority_writer');
  assert.deepEqual(await call(requestBase()),blocked);await resetOwner();
  // NOINHERIT prevents accidental registry access until the fixed group has been activated.
  await f.db.exec('SET SESSION AUTHORIZATION admission_writer_lab');
  assert.deepEqual(await call(requestBase()),authFailure);await assert.rejects(f.db.query('SELECT revision FROM "CrmFinancialAuthorityRevision"'));await resetOwner();
  await f.db.exec('SET SESSION AUTHORIZATION admission_no_group_lab');
  await assert.rejects(f.db.exec('SET ROLE crm_financial_authority_writer'));assert.deepEqual(await call(requestBase()),authFailure);await resetOwner();
  await f.db.exec('GRANT SELECT ON "CrmConversation" TO admission_writer_lab');await enterWriter();assert.deepEqual(await call(requestBase()),blocked);
  await resetOwner();await f.db.exec('REVOKE SELECT ON "CrmConversation" FROM admission_writer_lab');await enterWriter();
  assert.deepEqual((await f.db.query('SELECT session_user::text AS login,current_user::text AS role')).rows,[{login:'admission_writer_lab',role:'crm_financial_authority_writer'}]);
  assert.deepEqual(await call(requestBase(),{envelope:signRequest(requestBase(),generateKeyPairSync('ed25519').privateKey)}),authFailure);
  assert.deepEqual(await call({...requestBase(),conversationId:randomUUID()}),authFailure);
  assert.deepEqual(await call({...requestBase(),caseRef:ref('')}),authFailure);
  assert.deepEqual(await call({...requestBase(),issuedAt:at(-180_000),expiresAt:at(-60_000)}),authFailure);
  assert.deepEqual(await call(requestBase(),{headers:{cookie:'fixture=not-authority'}}),authFailure);
  assert.deepEqual(await call(requestBase(),{query:'?x=1'}),authFailure);
  await assert.rejects(f.db.query('SELECT "contactId" FROM "CrmConversation"'));
  await assert.rejects(f.db.query('SELECT text FROM "CrmMessage"'));
  await assert.rejects(f.db.query('UPDATE "CrmConversation" SET version=version+1'));
  env.MOVIL_PILOT_PAUSED_CONVERSATIONS=current.id;
  assert.deepEqual(await call(requestBase()),blocked);
  env.MOVIL_PILOT_PAUSED_CONVERSATIONS='';
  env.CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED='false';assert.deepEqual(await call(requestBase()),authFailure);env.CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED='true';
  const observed=await call(requestBase());assert.equal(observed.status,200);assert.equal(observed.body.status,'source');
  const source=observed.body.source;
  assert.deepEqual(Object.keys(source).sort(),['inboundId','observedAt','recipientDigest','sourceVersion','windowExpiresAt']);
  assert.equal(source.inboundId,current.inboundId);assert.equal(source.sourceVersion,current.version);
  assert.equal(source.recipientDigest,financialRecipientDigest(Buffer.from(recipientKey,'hex'),current.id,scope.wabaId,scope.phoneNumberId,incoming.from));
  assert.doesNotMatch(JSON.stringify(observed.body),new RegExp(incoming.from));assert.doesNotMatch(JSON.stringify(observed.body),/Consulta de prueba|wamid\./);
  const snapshotFor=observation=>({caseRef,revision:1,conversationId:current.id,scopeRef:ref('V'),recipientDigest:observation.recipientDigest,actorRef:ref('O'),authorityRef:ref('A'),
    authorityVersion:1,actVersion:1,actDigest:APPROVED_FINANCIAL_REUSE_DIGEST,consentVersion:'reuse-finser-v1',referralDigest:'a'.repeat(64),
    sourceVersion:observation.sourceVersion,inboundId:observation.inboundId,issuedAt:at(),expiresAt:at(600_000),commercialConsentGranted:true,reviewAuthorized:true,holdActive:true,
    sessionRemaining:20,slotRemaining:10,operation:{kind:'consent'}});
  const snapshotSignature=value=>sign(null,financialAuthoritySigningBytes(value),privateKey).toString('base64url');
  const registration=(observation,value=snapshotFor(observation))=>({...requestBase(),operation:'register',source:observation,snapshot:value,snapshotSignature:snapshotSignature(value)});
  const first=registration(source);
  const {snapshotSignature:_,...firstCore}=first;
  assert.deepEqual(await call({...firstCore,snapshotSignature:randomBytes(64).toString('base64url')}),authFailure);
  assert.deepEqual(await call(registration(source,{...first.snapshot,actDigest:APPROVED_FINANCIAL_ACT_DIGEST,consentVersion:'risk-finser-v1'})),authFailure);
  assert.deepEqual(await call(registration(source,{...first.snapshot,revision:2})),authFailure);
  assert.deepEqual(await call(registration(source,{...first.snapshot,historicalRiskConsentDigest:'3'.repeat(64)})),authFailure);
  assert.deepEqual(await call(registration(source,{...first.snapshot,slotRemaining:2})),authFailure);
  assert.deepEqual(await call(registration(source,{...first.snapshot,expiresAt:at(30_000)})),blocked);
  // An exact issuer signature cannot authorize a stale source or fictional observation.
  await resetOwner();await f.db.query('UPDATE "CrmConversation" SET version=version+1 WHERE id=$1',[current.id]);await enterWriter();
  assert.deepEqual(await call(first),blocked);
  const refreshed=(await call(requestBase())).body.source;
  assert.equal(refreshed.sourceVersion,source.sourceVersion+1);
  assert.deepEqual(await call(registration({...refreshed,observedAt:at(-180_000)})),blocked);
  const valid=registration(refreshed),exactEnvelope=signRequest(valid);
  assert.deepEqual(await call(valid,{envelope:exactEnvelope}),{status:200,body:{status:'registered'}});
  assert.deepEqual(await call(valid,{envelope:exactEnvelope}),{status:200,body:{status:'duplicate'}});
  const changed=registration(refreshed,{...valid.snapshot,referralDigest:'c'.repeat(64)});assert.deepEqual(await call(changed),blocked);
  assert.deepEqual((await f.db.query(`SELECT revision,"issuerKeyId",snapshot,signature FROM "CrmFinancialAuthorityRevision"`)).rows,[{
    revision:1,issuerKeyId,snapshot:valid.snapshot,signature:valid.snapshotSignature}]);
  await resetOwner();await f.db.exec('SET SESSION AUTHORIZATION admission_runtime_lab; SET ROLE crm_financial_runtime');
  assert.deepEqual(await call(requestBase()),blocked); // the dedicated function is inaccessible, no fallback to normal CRM role
  await resetOwner();
  const counts=(await f.db.query(`SELECT (SELECT count(*)::integer FROM "CrmFinancialAuthorityRevision") AS authorities,
    (SELECT count(*)::integer FROM "CrmFinancialConsentChallenge") AS challenges,(SELECT count(*)::integer FROM "CrmReply") AS replies`)).rows[0];
  assert.deepEqual(counts,{authorities:1,challenges:0,replies:0});
  const sourceFunction='public.crm_financial_authority_admission_source(uuid,text,text,timestamp with time zone)';
  const [acl]=(await f.db.query(`SELECT has_function_privilege('crm_financial_authority_writer',$1,'EXECUTE') AS writer,
    has_function_privilege('admission_writer_lab',$1,'EXECUTE') AS writer_login,
    has_function_privilege('admission_runtime_lab',$1,'EXECUTE') AS runtime,has_function_privilege('admission_webhook_lab',$1,'EXECUTE') AS webhook`,[sourceFunction])).rows;
  assert.deepEqual(acl,{writer:true,writer_login:false,runtime:false,webhook:false});
  // No admission if source is closed, deleted, or opted out, even with a fresh signature.
  await f.db.query('UPDATE "CrmConversation" SET status=\'closed\' WHERE id=$1',[current.id]);await enterWriter();assert.deepEqual(await call(requestBase()),blocked);
  await resetOwner();await f.db.query('UPDATE "CrmConversation" SET status=\'pending\',"deletedAt"=now() WHERE id=$1',[current.id]);await enterWriter();assert.deepEqual(await call(requestBase()),blocked);
  await resetOwner();await f.db.query('UPDATE "CrmConversation" SET "deletedAt"=NULL WHERE id=$1',[current.id]);
  const other=f.inbound('573000000099');await f.ingest([other]);
  const [ambiguous]=(await f.db.query('SELECT id FROM "CrmConversation" WHERE "contactId"=$1',[other.from])).rows;
  await f.db.query(`INSERT INTO "CrmContactAlias" (scope,"contactId","conversationId") VALUES($1,$2,$3) ON CONFLICT(scope,"contactId") DO UPDATE SET "conversationId"=EXCLUDED."conversationId"`,[`${scope.wabaId}:${scope.phoneNumberId}`,incoming.from,ambiguous.id]);
  await enterWriter();assert.deepEqual(await call(requestBase()),blocked);await resetOwner();
  await f.db.query('UPDATE "CrmContactAlias" SET "conversationId"=$1 WHERE scope=$2 AND "contactId"=$3',[current.id,`${scope.wabaId}:${scope.phoneNumberId}`,incoming.from]);
  await f.db.query('DELETE FROM "CrmContactAlias" WHERE scope=$1 AND "contactId"=$2',[`${scope.wabaId}:${scope.phoneNumberId}`,incoming.from]);
  await enterWriter();assert.deepEqual(await call(requestBase()),blocked);await resetOwner();
  await f.db.query('INSERT INTO "CrmContactAlias" (scope,"contactId","conversationId") VALUES($1,$2,$3)',[`${scope.wabaId}:${scope.phoneNumberId}`,incoming.from,current.id]);
  await f.db.query('UPDATE "CrmMessage" SET text=\'No me interesa\' WHERE id=$1',[current.inboundId]);await enterWriter();assert.deepEqual(await call(requestBase()),blocked);
  await resetOwner();
});
