import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import {createJiti} from 'jiti';
import {fixture,scope,adapter as sqlAdapter} from './crm-test-helpers.mjs';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {handleMateoAuto}=await jiti.import('../lib/mateo-auto-http.ts');
const {MATEO_AUTO_PATH,MATEO_AUTO_MARKER,MATEO_AUTO_DRAFT,MATEO_AUTO_DRAFT_DIGEST,MATEO_AUTO_ACTOR,MATEO_AUTO_NAME,mateoAutoRecipientDigest}=await jiti.import('../lib/mateo-auto-contract.ts');
const {handleMateoTest}=await jiti.import('../lib/mateo-test-receiver.ts');
const token='a'.repeat(64),key='b'.repeat(64);

async function lab(t,{fallback=false}={}){
  const f=await fixture(t);f.advance(Date.now()-f.now().getTime());await f.refreshSessions();
  for(let i=1;i<=5;i++)await f.ingest([f.inbound('1202555010'+i)]);
  const excluded=(await f.db.query('SELECT id FROM "CrmConversation" ORDER BY id')).rows.map(r=>r.id);
  let previous=null;
  if(fallback){
    const oldAt=new Date(Date.now()-3600000).toISOString(),outAt=new Date(Date.now()-3540000).toISOString();
    const old=f.inbound('12025550199',{text:'PRUEBA MATEO V3',timestamp:oldAt});await f.ingest([old]);
    const [prior]=(await f.db.query('UPDATE "CrmMessage" SET "createdAt"=$1::timestamptz WHERE wamid=$2 RETURNING id,"conversationId",scope',[oldAt,old.id])).rows;
    const oldMessageId=randomUUID(),oldReplyId=randomUUID(),oldWamid='wamid.LAB_MATEO_PRIOR',author='Asesor de pruebas',text=author+':\n'+MATEO_AUTO_DRAFT;
    await f.db.query(`INSERT INTO "CrmMessage"(id,"conversationId",scope,wamid,direction,text,author,"authorProfileId","sentAt","createdAt","deliveryStatus","replyToWamid")
      VALUES($1,$2,$3,$4,'outbound',$5,$6,10,$7,$7,'delivered',$8)`,[oldMessageId,prior.conversationId,prior.scope,oldWamid,text,author,outAt,old.id]);
    await f.db.query(`INSERT INTO "CrmReply"(id,"conversationId","requestId","actorKey","userId","profileId","authorName",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,"replyToWamid",status,"messageId",wamid,"sendStartedAt","acceptedAt",attempts,"createdAt","updatedAt")
      VALUES($1,$2,$3,'profile:10',2,10,$4,$5,1,$6,$7,$8,$9,$10,'delivered',$11,$12,$13,$13,1,$13,$13)`,
      [oldReplyId,prior.conversationId,randomUUID(),author,'a'.repeat(64),scope.phoneNumberId,scope.wabaId,old.from,text,old.id,oldMessageId,oldWamid,outAt]);
    previous={id:prior.id,wamid:old.id,oldMessageId,oldReplyId,oldAt,outAt};
  }
  const marker=f.inbound('12025550199',{text:MATEO_AUTO_MARKER});await f.ingest([marker]);
  const [target]=(await f.db.query('SELECT id,version,"contactId" FROM "CrmConversation" WHERE "contactId"=$1',[marker.from])).rows;
  const env={MOVIL_MATEO_AUTO_ENABLED:'true',MOVIL_MATEO_AUTO_PAUSED:'false',MOVIL_MATEO_AUTO_CONSENT_GRANTED:'true',
    MOVIL_MATEO_AUTO_TOKEN:token,MOVIL_MATEO_AUTO_REFERENCE_KEY:key,MOVIL_MATEO_AUTO_CONVERSATION_ID:target.id,
    MOVIL_MATEO_AUTO_RECIPIENT_SHA256:mateoAutoRecipientDigest(target.contactId,key),MOVIL_MATEO_AUTO_CONSENT_EVIDENCE_REF:'MATEO-AUTO-CONSENT-'+randomBytes(16).toString('hex'),
    MOVIL_MATEO_AUTO_START_AT:new Date(Date.now()-60000).toISOString(),MOVIL_MATEO_AUTO_EXPIRES_AT:new Date(Date.now()+3600000).toISOString(),
    MOVIL_MATEO_AUTO_CONSENT_EXPIRES_AT:new Date(Date.now()+3600000).toISOString(),MOVIL_PILOT_CONVERSATIONS:excluded.join(','),
    MOVIL_PILOT_SERVICE_TOKEN:'c'.repeat(64),MOVIL_MATEO_TEST_TOKEN:'d'.repeat(64),MOVIL_MATEO_TEST_REFERENCE_KEY:'e'.repeat(64)};
  if(previous){delete env.MOVIL_MATEO_AUTO_RECIPIENT_SHA256;env.MOVIL_MATEO_AUTO_PREVIOUS_INBOUND_ID=previous.id;env.MOVIL_MATEO_AUTO_RECIPIENT_SUFFIX='0199';}
  const now=()=>new Date(Date.now()+1000);
  let providerCalls=0,posts=0,behavior='accepted';
  const provider={status:()=>({canSend:true,cutoverConfirmed:true}),async sendText(input,before){
    providerCalls++;assert.equal(input.recipient,target.contactId);assert.equal(input.replyToId,marker.id);assert.equal(input.text,MATEO_AUTO_DRAFT);
    if(behavior==='paused')env.MOVIL_MATEO_AUTO_PAUSED='true';
    await before();posts++;
    if(behavior==='uncertain')throw Error('LAB uncertain');
    if(behavior==='accepted'){
      const echo={id:'wamid.LAB_MATEO_AUTO_SENT',to:target.contactId,phone:marker.phone,name:null,timestamp:now().toISOString(),type:'text',text:MATEO_AUTO_DRAFT,replyToId:marker.id};
      await f.store.ingest({scope,messages:[],statuses:[],echoes:[echo],ignored:0});
    }
    return {recipient:target.contactId,providerMessageId:'wamid.LAB_MATEO_AUTO_SENT'};
  }};
  const deps={db:sqlAdapter(f.db),env,scope,provider,now};
  const request=(method='GET',body,secret=token,url='https://conectamos.app'+MATEO_AUTO_PATH)=>new Request(url,{method,headers:{authorization:'Bearer '+secret,
    ...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const get=async()=> (await handleMateoAuto(request(),deps)).json();
  const payload=event=>({eventId:event.eventId,conversationRef:event.conversationRef,inboundMessageId:event.inboundMessageId,sourceVersion:event.sourceVersion,
    requestRef:event.requestRef,draft:MATEO_AUTO_DRAFT,draftDigest:event.draftDigest});
  return {f,env,marker,target,excluded,previous,provider,deps,request,get,payload,counts:()=>({providerCalls,posts}),behavior:value=>{behavior=value;}};
}

test('dedicated Mateo scope, exact marker and durable single reply with signed provider status reconciliation',async t=>{
  const l=await lab(t);
  assert.equal((await handleMateoAuto(l.request('GET',undefined,'f'.repeat(64)),l.deps)).status,401);
  assert.equal((await handleMateoAuto(l.request('GET',undefined,token,'https://other.invalid'+MATEO_AUTO_PATH),l.deps)).status,403);
  const first=await l.get(),event=first.event;assert.ok(event);assert.equal(first.receipt,null);assert.equal(event.text,MATEO_AUTO_MARKER);
  assert.equal(event.purpose,'campaign-financing-auto-test');assert.equal(event.draftDigest,MATEO_AUTO_DRAFT_DIGEST);
  assert.match(event.requestRef,/^MATEO-AUTO-R-[a-f0-9]{32}$/);assert.equal(JSON.stringify(first).includes(l.target.contactId),false);
  const body=l.payload(event);
  assert.equal((await handleMateoAuto(l.request('POST',{...body,draft:'Otro mensaje'}),l.deps)).status,400);
  assert.equal((await handleMateoAuto(l.request('POST',{...body,sourceVersion:body.sourceVersion+1}),l.deps)).status,409);
  assert.deepEqual(l.counts(),{providerCalls:0,posts:0});
  const results=await Promise.all([handleMateoAuto(l.request('POST',body),l.deps),handleMateoAuto(l.request('POST',body),l.deps)]);
  assert.ok(results.every(response=>response.status===200));
  const received=await Promise.all(results.map(response=>response.json()));
  assert.ok(received.some(x=>x.receipt.status==='accepted'));
  assert.deepEqual(l.counts(),{providerCalls:1,posts:1});
  const after=await l.get();assert.equal(after.event,null);assert.equal(after.receipt.status,'accepted');assert.equal(after.receipt.deliveryStatus,'accepted');
  assert.equal(JSON.stringify(after).includes('wamid'),false);assert.equal(JSON.stringify(after).includes(l.target.contactId),false);
  const [stored]=(await l.f.db.query('SELECT * FROM "CrmReply"')).rows;
  assert.equal(stored.actorKey,MATEO_AUTO_ACTOR);
  assert.equal(stored.authorName,MATEO_AUTO_NAME);assert.equal(stored.userId,0);assert.equal(stored.profileId,null);assert.equal(stored.text,MATEO_AUTO_DRAFT);
  assert.equal(stored.replyToWamid,l.marker.id);assert.equal(stored.attempts,1);
  assert.equal((await l.f.db.query('SELECT count(*)::integer n FROM "CrmMessage" WHERE wamid=$1',['wamid.LAB_MATEO_AUTO_SENT'])).rows[0].n,1);
  const repeat=await (await handleMateoAuto(l.request('POST',body),l.deps)).json();assert.deepEqual(repeat.receipt,after.receipt);
  assert.deepEqual(l.counts(),{providerCalls:1,posts:1});
  await l.f.store.ingest({scope,messages:[],statuses:[{id:'wamid.LAB_MATEO_AUTO_SENT',recipient:l.target.contactId,status:'delivered',timestamp:new Date(Date.now()+1000).toISOString(),errorCodes:[]}],ignored:0});
  const delivered=await l.get();assert.equal(delivered.receipt.deliveryStatus,'delivered');assert.equal(delivered.receipt.messageRef,after.receipt.messageRef);
  assert.equal(delivered.receipt.sentAt,after.receipt.sentAt);
  l.env.MOVIL_MATEO_AUTO_PAUSED='true';assert.equal((await l.get()).receipt.deliveryStatus,'delivered');
});

test('unique marker, five exclusions, recipient binding, latest incoming and legacy GET isolation',async t=>{
  const l=await lab(t);
  assert.ok((await l.get()).event);
  l.env.MOVIL_MATEO_AUTO_RECIPIENT_SHA256='1'.repeat(64);assert.equal((await l.get()).event,null);
  l.env.MOVIL_MATEO_AUTO_RECIPIENT_SHA256=mateoAutoRecipientDigest(l.target.contactId,key);
  // An excluded pilot slot with a matching phone is forbidden even though conversation IDs differ.
  await l.f.db.query('UPDATE "CrmConversation" SET phone=$1 WHERE id=$2::uuid',['+'+l.target.contactId,l.excluded[0]]);
  assert.equal((await l.get()).event,null);
  await l.f.db.query('UPDATE "CrmConversation" SET phone=NULL WHERE id=$1::uuid',[l.excluded[0]]);
  assert.ok((await l.get()).event);
  await l.f.ingest([l.f.inbound(l.target.contactId,{text:MATEO_AUTO_MARKER})]);assert.equal((await l.get()).event,null);
  assert.deepEqual(l.counts(),{providerCalls:0,posts:0});
  const legacy=await handleMateoTest(new Request('https://conectamos.app/api/movil-ai-mateo-test',{headers:{authorization:'Bearer '+token}}),
    {db:sqlAdapter(l.f.db),env:l.env,scope});
  assert.equal(legacy.status,401);
});

test('fallback binds exact prior human-supervised delivered V3 reply and current recipient; mismatches block',async t=>{
  const l=await lab(t,{fallback:true}),p=l.previous;
  let first=await l.get();assert.ok(first.event);assert.equal(first.receipt,null);
  assert.equal(JSON.stringify(first).includes(l.target.contactId),false);
  l.env.MOVIL_MATEO_AUTO_RECIPIENT_SUFFIX='1111';assert.equal((await l.get()).event,null);
  l.env.MOVIL_MATEO_AUTO_RECIPIENT_SUFFIX='0199';
  l.env.MOVIL_MATEO_AUTO_PREVIOUS_INBOUND_ID=randomUUID();assert.equal((await l.get()).event,null);
  l.env.MOVIL_MATEO_AUTO_PREVIOUS_INBOUND_ID=p.id;
  l.env.MOVIL_MATEO_AUTO_RECIPIENT_SHA256=mateoAutoRecipientDigest(l.target.contactId,key);
  assert.equal((await handleMateoAuto(l.request(),l.deps)).status,503);delete l.env.MOVIL_MATEO_AUTO_RECIPIENT_SHA256;
  await l.f.db.query('UPDATE "CrmMessage" SET "deliveryStatus"=\'sent\' WHERE id=$1',[p.oldMessageId]);
  assert.equal((await l.get()).event,null);
  await l.f.db.query('UPDATE "CrmMessage" SET "deliveryStatus"=\'delivered\' WHERE id=$1',[p.oldMessageId]);
  await l.f.db.query('UPDATE "CrmReply" SET status=\'sent\' WHERE id=$1',[p.oldReplyId]);assert.equal((await l.get()).event,null);
  await l.f.db.query('UPDATE "CrmReply" SET status=\'delivered\',"contactId"=$2 WHERE id=$1',[p.oldReplyId,'12025550198']);
  assert.equal((await l.get()).event,null);
  await l.f.db.query('UPDATE "CrmReply" SET "contactId"=$2 WHERE id=$1',[p.oldReplyId,l.target.contactId]);
  await l.f.db.query('UPDATE "CrmReply" SET "actorKey"=$2 WHERE id=$1',[p.oldReplyId,MATEO_AUTO_ACTOR]);assert.equal((await l.get()).event,null);
  await l.f.db.query('UPDATE "CrmReply" SET "actorKey"=\'profile:10\' WHERE id=$1',[p.oldReplyId]);
  await l.f.db.query('UPDATE "CrmConversation" SET phone=$1 WHERE id=$2',['+'+l.target.contactId,l.excluded[0]]);
  assert.equal((await l.get()).event,null);
  await l.f.db.query('UPDATE "CrmConversation" SET phone=NULL WHERE id=$1',[l.excluded[0]]);
  const duplicate=randomUUID();await l.f.db.query(`INSERT INTO "CrmMessage"(id,"conversationId",scope,wamid,direction,text,"sentAt","createdAt","deliveryStatus","replyToWamid","readSequence")
    SELECT $1,"conversationId",scope,'wamid.LAB_DUPLICATE','outbound',text,"sentAt","createdAt",'delivered',"replyToWamid",9000 FROM "CrmMessage" WHERE id=$2`,[duplicate,p.oldMessageId]);
  assert.equal((await l.get()).event,null);await l.f.db.query('DELETE FROM "CrmMessage" WHERE id=$1',[duplicate]);
  assert.deepEqual(l.counts(),{providerCalls:0,posts:0});
  first=await l.get();assert.ok(first.event);
  const accepted=await (await handleMateoAuto(l.request('POST',l.payload(first.event)),l.deps)).json();assert.equal(accepted.receipt.status,'accepted');
  assert.equal((await l.get()).receipt.status,'accepted');
  await l.f.db.query('UPDATE "CrmReply" SET "contactId"=$2 WHERE id=$1',[p.oldReplyId,'12025550198']);
  assert.equal((await l.get()).receipt,null);
  assert.deepEqual(l.counts(),{providerCalls:1,posts:1});
});

for(const behavior of ['paused','uncertain'])test('one durable Mateo attempt, no retry: '+behavior,async t=>{
  const l=await lab(t),body=l.payload((await l.get()).event);l.behavior(behavior);
  const result=await (await handleMateoAuto(l.request('POST',body),l.deps)).json();
  assert.equal(result.receipt.status,behavior==='paused'?'failed':'uncertain');
  assert.deepEqual(l.counts(),{providerCalls:1,posts:behavior==='paused'?0:1});
  assert.equal((await l.f.db.query('SELECT count(*)::integer n FROM "CrmReply"')).rows[0].n,1);
  const second=await (await handleMateoAuto(l.request('POST',body),l.deps)).json();
  assert.deepEqual(second.receipt,result.receipt);
  assert.deepEqual(l.counts(),{providerCalls:1,posts:behavior==='paused'?0:1});
});
