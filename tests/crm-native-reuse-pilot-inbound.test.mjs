import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import path from 'node:path';
import {createJiti} from 'jiti';
import {adapter,fixture,root,scope} from './crm-test-helpers.mjs';
import {fakeMetaEnv} from './financial-consent-fixture.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createPilotActor,readPilotConfig,PILOT_ACTOR_KEY}=await jiti.import('../lib/crm-pilot-auth.ts');
const {assertPilotMaySend,assertNativeReuseMaySend,pilotQuotaRemaining}=await jiti.import('../lib/crm-pilot-inbound.ts');
const {createCrmStore}=await jiti.import('../lib/crm-storage.ts');
const {createFinancialConsentGate,APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY}=await jiti.import('../lib/crm-financial-consent.ts');
const {assertFinancialOutboxBinding,insertFinancialBinding}=await jiti.import('../lib/crm-financial-outbox-binding.ts');
const {financialAuthoritySigningBytes,financialRecipientDigest}=await jiti.import('../lib/crm-financial-authority.ts');
const ref=kind=>'MFIN-'+(kind?kind+'-':'')+randomBytes(16).toString('hex');

test('single reuse challenge may follow exact confirmed ordinary pilot reply, ordinary stale guard remains closed',async t=>{
  const f=await fixture(t);f.advance(Date.now()-f.now().getTime()-1000);await f.refreshSessions();
  const input=f.inbound();await f.ingest([input]);
  const [source]=(await f.db.query(`SELECT c.id,c.version,c.scope,c."contactId",m.id AS "inboundId",m.wamid FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id`)).rows;
  const caseRef=ref(''),env={...fakeMetaEnv,CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,
    MOVIL_PILOT_ENABLED:'true',MOVIL_PILOT_CONVERSATIONS:[randomUUID(),source.id,randomUUID(),randomUUID(),randomUUID()].join(','),MOVIL_PILOT_START_AT:new Date(f.now().getTime()-60_000).toISOString(),
    MOVIL_PILOT_PAUSED_CONVERSATIONS:'',MOVIL_PILOT_DAY_EXTENSION_SHA256:'',CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF:caseRef,CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID:source.id,
    CRM_FINANCIAL_NATIVE_REUSE_ONLY_ENABLED:'true',CRM_FINANCIAL_NATIVE_REUSE_ONLY_APPROVED:'true',CRM_FINANCIAL_CAPTURE_ENABLED:'false',CRM_FINANCIAL_INSTALLATION_APPROVED:'false',
    CRM_FINANCIAL_INSTITUTIONAL_APPROVED:'false',CRM_FINANCIAL_PRIVACY_APPROVED:'false',CRM_FINANCIAL_DISPATCH_APPROVED:'false',CRM_FINANCIAL_SOURCE_PROOF_APPROVED:'false',CRM_FINANCIAL_REUSE_ACT_ENABLED:'false'};
  const old=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
  t.after(()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;});
  for(const file of ['apply-crm-financial-consent.sql','apply-crm-financial-consent-link.sql','apply-crm-financial-continuation.sql','apply-crm-financial-transport-binding.sql','apply-crm-financial-authority.sql','grant-crm-financial-roles.sql','apply-crm-financial-reuse-consent.sql'])
    await f.db.exec(await readFile(new URL('../scripts/'+file,import.meta.url),'utf8'));
  const db=adapter(f.db),config=readPilotConfig(f.now()),pilot=createCrmStore(db,{now:f.now,scope,pilotOnly:true});
  const at=(offset=0)=>new Date(f.now().getTime()+offset).toISOString();
  const guard={caseRef,conversationId:source.id,recipient:source.contactId,scope,authorizedBy:ref('O'),caseVersion:1,sourceVersion:source.version,
    commercialConsentGranted:true,reviewAuthorized:true,canReply:true,authorizedUntil:at(1_800_000),windowExpiresAt:at(86_400_000)};
  const gate=createFinancialConsentGate({enabled:true,caseRef,conversationId:source.id,referenceKey:randomBytes(32).toString('hex'),policyText:APPROVED_FINANCIAL_REUSE_POLICY,
    approvedPolicyDigest:APPROVED_FINANCIAL_REUSE_DIGEST,consentVersion:'reuse-finser-v1',metaEnv:env,now:()=>f.now().getTime()});
  const challenge=await gate.prepare(db,guard),binding={kind:'financial-consent',caseRef,consentRef:challenge.consentRef,conversationId:source.id,sourceVersion:source.version,
    recipient:source.contactId,payloadDigest:challenge.payloadDigest,displayText:APPROVED_FINANCIAL_REUSE_POLICY};
  const intent={conversationId:source.id,inboundMessageId:source.inboundId,version:source.version,requestId:randomUUID(),text:binding.displayText};
  const ordinary={...intent,requestId:randomUUID(),text:'Listo, revisaremos las condiciones contigo.'};
  const assertNative=(b=binding,excludeMessage=null,excludeReply=null)=>db.$transaction(tx=>assertNativeReuseMaySend(tx,config,intent,b,f.now(),excludeMessage,excludeReply));
  await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'}); // no authority or prior ordinary reply
  const actor=createPilotActor(config,ordinary),queued=await pilot.queueReply(actor,ordinary.conversationId,{requestId:ordinary.requestId,version:ordinary.version,text:ordinary.text,replyToMessageId:ordinary.inboundMessageId});
  const claimed=await pilot.claimReply(actor,ordinary.conversationId,ordinary.requestId);assert.ok(claimed.claimed);
  await pilot.beforeSend(actor,queued.id,claimed.reply.leaseToken);
  await pilot.acceptReply(queued.id,claimed.reply.leaseToken,'wamid.synthetic_ordinary');
  const {privateKey}=generateKeyPairSync('ed25519'),snapshot={caseRef,conversationId:source.id,revision:1,sourceVersion:source.version,inboundId:source.inboundId,
    authorityVersion:guard.caseVersion,authorityRef:ref('A'),scopeRef:ref('V'),actorRef:guard.authorizedBy,actVersion:1,actDigest:APPROVED_FINANCIAL_REUSE_DIGEST,
    consentVersion:'reuse-finser-v1',operation:{kind:'consent'},issuedAt:at(),expiresAt:guard.authorizedUntil,referralDigest:'1'.repeat(64),
    recipientDigest:financialRecipientDigest(randomBytes(32),source.id,scope.wabaId,scope.phoneNumberId,source.contactId),commercialConsentGranted:true,reviewAuthorized:true,holdActive:true,sessionRemaining:10,slotRemaining:10};
  await f.db.query(`INSERT INTO "CrmFinancialAuthorityRevision" ("caseRef",revision,"conversationId","issuerKeyId",snapshot,signature) VALUES($1,1,$2,'lab-issuer',$3,$4)`,
    [caseRef,source.id,JSON.stringify(snapshot),sign(null,financialAuthoritySigningBytes(snapshot),privateKey).toString('base64url')]);
  await assert.rejects(db.$transaction(tx=>assertPilotMaySend(tx,config,ordinary,f.now())),{code:'PILOT_STALE_OR_BLOCKED'});
  await assertNative();
  assert.equal(await pilotQuotaRemaining(db,source.id,f.now(),null,false),9);
  process.env.CRM_FINANCIAL_CAPTURE_ENABLED='true';await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});process.env.CRM_FINANCIAL_CAPTURE_ENABLED='false';
  process.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF=ref('');await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});process.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF=caseRef;
  await assert.rejects(assertNative({...binding,payloadDigest:'0'.repeat(64)}),{code:'PILOT_STALE_OR_BLOCKED'});
  await assert.rejects(assertNative({...binding,recipient:'573000000999'}),{code:'PILOT_STALE_OR_BLOCKED'});
  const [prior]=(await f.db.query('SELECT fingerprint,"contactId","conversationVersion" FROM "CrmReply" WHERE id=$1',[queued.id])).rows;
  await f.db.query('UPDATE "CrmReply" SET fingerprint=$2 WHERE id=$1',[queued.id,'financial:'+'a'.repeat(64)]);await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});
  await f.db.query('UPDATE "CrmReply" SET fingerprint=$2,"contactId"=$3 WHERE id=$1',[queued.id,prior.fingerprint,'573000000999']);await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});
  await f.db.query('UPDATE "CrmReply" SET "contactId"=$2,"conversationVersion"=$3 WHERE id=$1',[queued.id,prior.contactId,prior.conversationVersion+1]);await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});
  await f.db.query('UPDATE "CrmReply" SET "conversationVersion"=$2 WHERE id=$1',[queued.id,prior.conversationVersion]);
  const invalidWamid='wamidXsynthetic';
  await f.db.query('UPDATE "CrmMessage" SET wamid=$2 WHERE id=$1',[source.inboundId,invalidWamid]);
  await f.db.query('UPDATE "CrmReply" SET "replyToWamid"=$2 WHERE id=$1',[queued.id,invalidWamid]);
  await f.db.query('UPDATE "CrmMessage" SET "replyToWamid"=$2 WHERE id=(SELECT "messageId" FROM "CrmReply" WHERE id=$1)',[queued.id,invalidWamid]);
  await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});
  await f.db.query('UPDATE "CrmMessage" SET wamid=$2 WHERE id=$1',[source.inboundId,source.wamid]);
  await f.db.query('UPDATE "CrmReply" SET "replyToWamid"=$2 WHERE id=$1',[queued.id,source.wamid]);
  await f.db.query('UPDATE "CrmMessage" SET "replyToWamid"=$2 WHERE id=(SELECT "messageId" FROM "CrmReply" WHERE id=$1)',[queued.id,source.wamid]);
  const later=(await f.db.query(`INSERT INTO "CrmMessage"("conversationId",scope,direction,text,"sentAt","deliveryStatus") VALUES($1,$2,'outbound','Otro mensaje',$3,'uncertain') RETURNING id`,[source.id,source.scope,at()])).rows[0];
  await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});await f.db.query('DELETE FROM "CrmMessage" WHERE id=$1',[later.id]);
  process.env.MOVIL_PILOT_PAUSED_CONVERSATIONS=source.id;await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});process.env.MOVIL_PILOT_PAUSED_CONVERSATIONS='';
  await assertNative();
  // A dedicated queued row is the only allowed exclusion at posting; the old ordinary reply is still metered.
  const messageId=randomUUID(),replyId=randomUUID(),lease=randomUUID();
  await f.db.query(`INSERT INTO "CrmMessage"(id,"conversationId",scope,direction,text,"sentAt","deliveryStatus","replyToWamid") VALUES($1,$2,$3,'outbound',$4,$5,'queued',$6)`,[messageId,source.id,source.scope,binding.displayText,at(),source.wamid]);
  await f.db.query(`INSERT INTO "CrmReply"(id,"conversationId","requestId","actorKey","userId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,
    "replyToWamid","messageId","createdAt","updatedAt","leaseToken","leaseUntil",attempts) VALUES($1,$2,$3,$4,0,'Sofía',$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14,$15,1)`,
    [replyId,source.id,randomUUID(),PILOT_ACTOR_KEY,'financial:'+'d'.repeat(64),source.version,scope.phoneNumberId,scope.wabaId,source.contactId,binding.displayText,source.wamid,messageId,at(),lease,at(60_000)]);
  await insertFinancialBinding(db,binding,replyId,source.inboundId,f.now());
  assert.equal(await pilotQuotaRemaining(db,source.id,f.now(),null,false),8);
  assert.equal(await pilotQuotaRemaining(db,source.id,f.now(),replyId,false),9);
  await assert.rejects(assertNative(),{code:'PILOT_STALE_OR_BLOCKED'});
  await assert.rejects(assertNative(binding,messageId,queued.id),{code:'PILOT_STALE_OR_BLOCKED'});
  await assertNative(binding,messageId,replyId);
  const authorize=async()=>({inboundId:source.inboundId});
  await assert.rejects(db.$transaction(tx=>assertFinancialOutboxBinding(tx,binding,replyId,lease,authorize,f.now(),false)),{code:'PILOT_STALE_OR_BLOCKED'});
  await db.$transaction(tx=>assertFinancialOutboxBinding(tx,binding,replyId,lease,authorize,f.now(),true));
  await assert.rejects(db.$transaction(tx=>assertFinancialOutboxBinding(tx,binding,replyId,lease,async()=>null,f.now(),true)));
  f.advance(1000);await f.ingest([f.inbound(input.from,{text:'No me interesa'})]);
  await assert.rejects(assertNative(binding,messageId,replyId),{code:'PILOT_STALE_OR_BLOCKED'});
});
