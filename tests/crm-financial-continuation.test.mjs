import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {createJiti} from 'jiti';
import {fixture,scope as crmScope,adapter as crmDbAdapter} from './crm-test-helpers.mjs';
import {fakeMetaEnv} from './financial-consent-fixture.mjs';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createFinancialContinuationGuard,validateFinancialContinuationLink,FINANCIAL_CONTINUATION_DISPLAY}=await jiti.import('../lib/crm-financial-continuation.ts');
const {createFinancialContinuationPost,FINANCIAL_CONTINUATION_ENDPOINT}=await jiti.import('../lib/crm-financial-continuation-http.ts');
const {createFinancialConsentGate}=await jiti.import('../lib/crm-financial-consent.ts');
const {createFinancialSender,APPROVED_FINANCIAL_POLICY,APPROVED_FINANCIAL_ACT_DIGEST}=await jiti.import('../lib/crm-financial-entrypoints.ts');
const {createDurableFinancialOutbox}=await jiti.import('../lib/crm-financial-outbox.ts');
const {createFinancialContinuationDigestResolver,redactFinancialCaptureText}=await jiti.import('../lib/crm-financial-link-redaction.ts');
const {createFinancialIngestHook}=await jiti.import('../lib/crm-financial-webhook.ts');
const {createMetaAttentionAdapter}=await jiti.import('../lib/crm-meta.ts');
const {signMfinDelivery}=await jiti.import('../lib/crm-financial-envelope.ts');
const {pilotQuotaRemaining}=await jiti.import('../lib/crm-pilot-inbound.ts');
const ref=kind=>'MFIN-'+(kind?kind+'-':'')+randomBytes(16).toString('hex');
const origin='https://finser-fixture.invalid';
const makeLink=()=>origin+'/precalificacion/movil-ai/continuar#'+randomBytes(32).toString('base64url');

test('continuation uses its own exact path, canonical fragment and redaction; initial path is distinct',()=>{
  const link=makeLink(),token=link.split('#')[1];
  assert.equal(validateFinancialContinuationLink(origin,link),true);
  for(const invalid of [origin+'/precalificacion/movil-ai#'+token,origin+'/precalificacion/movil-ai/continuar?x=1#'+token,
    'https://other.invalid/precalificacion/movil-ai/continuar#'+token,link+'=',link+'x',origin+'/precalificacion/movil-ai/continuar#'+token.slice(0,-1)+'B',
    'https://user@finser-fixture.invalid/precalificacion/movil-ai/continuar#'+token])assert.equal(validateFinancialContinuationLink(origin,invalid),false);
  assert.equal(redactFinancialCaptureText('Hola '+link),'Hola [Enlace de continuación protegido]');
});

test('signed institutional continuation binds native grant, draft/holder/assessment proof, one shared outbox attempt and provider receipt without prior capture',async t=>{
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
  const guard={caseRef:ref(''),conversationId:initial.id,recipient:first.from,scope:crmScope,
    authorizedBy:'lab-actor',caseVersion:1,sourceVersion:initial.version,commercialConsentGranted:true,reviewAuthorized:true,canReply:true,authorizedUntil:expiry,windowExpiresAt:expiry};
  const gate=createFinancialConsentGate({enabled:true,referenceKey:'a'.repeat(64),caseRef:guard.caseRef,conversationId:guard.conversationId,
    policyText:APPROVED_FINANCIAL_POLICY,approvedPolicyDigest:APPROVED_FINANCIAL_ACT_DIGEST,metaEnv:env,now:clock});
  const referenceKey='b'.repeat(64),digest=createFinancialContinuationDigestResolver(origin,referenceKey);
  let permit=null,postingAllowed=true,gateAllowed=true,interactive,posts=0,activeLink;
  const resolve=async(tx,binding,phase)=>{
    const [c]=await tx.$queryRawUnsafe(`SELECT c.version,m.id AS "inboundId" FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id
      AND m.direction='inbound' WHERE c.id=$1::uuid ORDER BY m."readSequence" DESC LIMIT 1`,binding.conversationId);
    if(!c||c.version!==binding.sourceVersion||binding.caseRef!==guard.caseRef)return null;
    if(binding.kind==='financial-continuation-link')return {inboundId:c.inboundId,continuationPermit:phase==='posting'&&!postingAllowed?
      {...permit,draftRef:ref('B')}:permit};
    return {inboundId:c.inboundId};
  };
  const outbox=createDurableFinancialOutbox(db,resolve,f.now),sender=createFinancialSender(outbox,{
    async sendFinancialConsent(input,preflight){await preflight();posts++;interactive=input.interactive;return {providerMessageId:'wamid.LAB_CONTINUATION_CONSENT',recipient:input.recipient};},
    async sendText(input,preflight){
      await preflight();posts++;
      if(activeLink&&input.text.endsWith(activeLink)){
        const echo={id:'wamid.LAB_CONTINUATION_LINK',to:first.from,phone:first.phone,name:null,timestamp:f.now().toISOString(),type:'text',text:input.text,replyToId:input.replyToId};
        await f.store.ingest({scope:crmScope,messages:[],statuses:[],echoes:[echo],ignored:0},undefined,undefined,digest);
        return {providerMessageId:echo.id,recipient:input.recipient};
      }
      return {providerMessageId:'wamid.LAB_CONTINUATION_RETURN',recipient:input.recipient};
    }
  },clock);
  const native=await sender.sendConsent(db,gate,guard);assert.equal(posts,1);
  f.advance(1000);
  const raw=Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:crmScope.wabaId,changes:[{field:'messages',value:{
    messaging_product:'whatsapp',metadata:{phone_number_id:crmScope.phoneNumberId},messages:[{from:first.from,id:'wamid.LAB_CONTINUATION_YES',
      timestamp:String(Math.floor(clock()/1000)),type:'interactive',interactive:{type:'button_reply',button_reply:interactive.action.buttons[0].reply},
      context:{id:'wamid.LAB_CONTINUATION_CONSENT'},recipient_type:'individual'}]}}]}]}));
  const signature='sha256='+createHmac('sha256',env.CRM_WHATSAPP_APP_SECRET).update(raw).digest('hex');
  const events=createMetaAttentionAdapter({env,now:clock}).parseWebhook(raw,signature);
  await f.store.ingest(events,createFinancialIngestHook(raw,signature,async(_tx,c)=>({gate,guard:{...guard,sourceVersion:c.version}}),clock));
  const grant=await gate.readDecision(db);assert.equal(grant.decision,'granted');
  function freshPermit(source='institutional-existing'){
    return {operation:'financial-continuation-link',continuationRef:ref('N'),draftRef:ref('B'),actDigest:grant.actDigest,authorizationDigest:grant.authorizationDigest,
      source,draftBindingDigest:'1'.repeat(64),holderBindingDigest:'2'.repeat(64),assessmentBindingDigest:'3'.repeat(64)};
  }
  function continuation(){
    const message={caseRef:guard.caseRef,consentRef:native.consentRef,continuationRef:permit.continuationRef,draftRef:permit.draftRef,link:makeLink(),expiresAt:expiry};
    const cgate=createFinancialContinuationGuard({enabled:true,origin,referenceKey,caseRef:guard.caseRef,consentRef:native.consentRef,...permit,
      authorize:async()=>gateAllowed?permit:null,now:clock});
    return {message,cgate};
  }
  const afterClick=await current();
  permit=freshPermit('capture-flow');
  const missing=continuation();
  assert.equal(await missing.cgate.reserveAndPass(db,missing.message,async()=>assert.fail('capture path needs previous capture')),null);
  permit=freshPermit();const candidate=continuation();gateAllowed=false;
  assert.equal(await candidate.cgate.reserveAndPass(db,candidate.message,async()=>assert.fail('missing institutional proof')),null);
  gateAllowed=true;activeLink=candidate.message.link;
  const key={id:'lab-continuation',secret:randomBytes(32)};
  const runtime={approvedActDigest:APPROVED_FINANCIAL_ACT_DIGEST,webhookAuthority:async()=>null,resolveLinkKey:()=>null,receiveLink:async()=>null,
    resolveContinuationKey:id=>id===key.id?key:null,receiveContinuation:incoming=>sender.sendContinuation(db,candidate.cgate,{...guard,sourceVersion:afterClick.version},origin,referenceKey,incoming)};
  const post=createFinancialContinuationPost(()=>runtime,f.now);
  const request=(message=candidate.message,endpoint=FINANCIAL_CONTINUATION_ENDPOINT)=>{
    const signed=signMfinDelivery(endpoint,key,message,f.now());
    return new Request('https://conectamos-fixture.invalid'+FINANCIAL_CONTINUATION_ENDPOINT.path,{method:'POST',headers:signed.headers,body:signed.body});
  };
  assert.equal((await createFinancialContinuationPost(()=>null)(request())).status,503);
  assert.equal((await post(request({...candidate.message,formRef:ref('F')}))).status,401);
  assert.equal((await post(request(candidate.message,{channel:'finser-link-to-conectamos',path:FINANCIAL_CONTINUATION_ENDPOINT.path}))).status,401);
  f.advance(1000);
  const response=await post(request());assert.equal(response.status,200);
  const receipt=await response.json();assert.deepEqual(Object.keys(receipt).sort(),['deliveryRef','deliveryStatus']);assert.equal(receipt.deliveryStatus,'accepted');assert.equal(posts,2);
  assert.notEqual((await post(request())).status,200);assert.equal(posts,2);
  const [stored]=(await f.db.query('SELECT * FROM "CrmFinancialConsentContinuationDelivery"')).rows;
  assert.equal(stored.continuationRef,permit.continuationRef);assert.equal(stored.draftRef,permit.draftRef);assert.equal(stored.source,'institutional-existing');
  assert.equal(stored.deliveryRef,receipt.deliveryRef);
  assert.equal((await f.db.query('SELECT count(*)::integer AS n FROM "CrmFinancialConsentLinkDelivery"')).rows[0].n,0);
  const [row]=(await f.db.query(`SELECT r.text,r.status,b."continuationRef",b.kind FROM "CrmReply" r JOIN "CrmFinancialConsentTransport" b ON b."replyId"=r.id WHERE b.kind='financial-continuation-link'`)).rows;
  assert.equal(row.text,FINANCIAL_CONTINUATION_DISPLAY);assert.equal(row.status,'accepted');assert.equal(row.continuationRef,permit.continuationRef);
  const messages=(await f.db.query('SELECT text,wamid FROM "CrmMessage"')).rows;
  assert.equal(messages.filter(m=>m.wamid==='wamid.LAB_CONTINUATION_LINK').length,1);
  assert.equal(JSON.stringify([messages,row,stored]).includes(activeLink.split('#')[1]),false);
  assert.equal(await pilotQuotaRemaining(db,initial.id,f.now(),null,false),8);
  const body='Ya revisamos las condiciones de tu solicitud. ¿Te gustaría continuar?';
  const returned={caseRef:guard.caseRef,scopeRef:ref('V'),consentRef:native.consentRef,resultRef:ref('R'),resumeRef:ref('U'),authorityRef:ref('A'),
    authorityVersion:1,actVersion:1,actorRef:ref('O'),actDigest:grant.actDigest,authorizationDigest:grant.authorizationDigest,body,
    bodyDigest:createHash('sha256').update(body).digest('hex'),expiresAt:expiry};
  await assert.rejects(sender.sendReturn({...guard,sourceVersion:afterClick.version},returned));assert.equal(posts,2);
  f.advance(1000);await f.ingest([f.inbound(first.from,{text:'Ya completé el formulario LAB.'})]);
  const returnSource=await current(),returnReceipt=await sender.sendReturn({...guard,sourceVersion:returnSource.version},returned);
  assert.equal(returnReceipt.status,'accepted');assert.equal(posts,3);assert.equal(await pilotQuotaRemaining(db,initial.id,f.now(),null,false),7);
  // Trusted authority returning another draft at final posting blocks and consumes no provider POST.
  f.advance(1000);await f.ingest([f.inbound(first.from,{text:'Consulta adicional LAB'})]);
  const next=await current();permit=freshPermit();const revoked=continuation();postingAllowed=false;
  await assert.rejects(sender.sendContinuation(db,revoked.cgate,{...guard,sourceVersion:next.version},origin,referenceKey,revoked.message));
  assert.equal(posts,3);
  const [failed]=(await f.db.query(`SELECT r.status FROM "CrmReply" r JOIN "CrmFinancialConsentTransport" b ON b."replyId"=r.id WHERE b."continuationRef"=$1`,[permit.continuationRef])).rows;
  assert.equal(failed.status,'failed');
  assert.equal(await sender.sendContinuation(db,revoked.cgate,{...guard,sourceVersion:next.version},origin,referenceKey,revoked.message),null);
  assert.equal(posts,3);
});
