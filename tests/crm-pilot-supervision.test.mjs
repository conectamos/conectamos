import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import test from 'node:test';
import {createJiti} from 'jiti';

const jiti=createJiti(import.meta.url);
const {createPilotSupervisionGet,PILOT_SUPERVISION_PATH}=await jiti.import('../lib/crm-pilot-supervision.ts');
const endpoint='https://conectamos.app'+PILOT_SUPERVISION_PATH;
const now=new Date('2026-12-31T05:45:00.000Z'),nonce='3'.repeat(64);
const env={MOVIL_CONECTAMOS_SUPERVISION_ENABLED:'true',MOVIL_CONECTAMOS_SUPERVISION_REQUEST_KEY_HEX:'a'.repeat(64),MOVIL_CONECTAMOS_SUPERVISION_RESPONSE_KEY_HEX:'b'.repeat(64),MOVIL_PILOT_SERVICE_TOKEN:'c'.repeat(64)};
const hmac=(key,input)=>createHmac('sha256',Buffer.from(key,'hex')).update(input).digest('hex');
function request({at=now.toISOString(),path=endpoint,method='GET',key=env.MOVIL_CONECTAMOS_SUPERVISION_REQUEST_KEY_HEX,requestNonce=nonce}={}){
  const signature=hmac(key,['movil.conectamos.supervision.request.v1',method,endpoint,at,requestNonce].join('\n'));
  return new Request(path,{method,headers:{'x-movil-supervision-time':at,'x-movil-supervision-nonce':requestNonce,'x-movil-supervision-signature':signature}});
}
const ids=Array.from({length:5},()=>randomUUID());
const config={ids,paused:[ids[4]],startsAt:'2026-12-29T00:00:00.000Z',expiresAt:'2027-01-05T00:00:00.000Z'};
const slot=(id,at,canReply)=>({conversationId:id,version:1,messageId:randomUUID(),at,text:'SYNTHETIC NEVER EXPOSE TEXT',canReply,windowExpiresAt:null,lastOutboundMessageId:null,lastOutboundAt:null});
const rows=[slot(ids[0],'2026-12-31T05:30:00.000Z',true),slot(ids[1],'2026-12-31T05:40:00.000Z',true),...ids.slice(2).map(id=>slot(id,null,false))];
function source(overrides={}){return {readConfig:()=>config,databaseReady:async()=>true,channelConfigured:()=>true,readSlots:async()=>rows,...overrides}}
async function signed(response){
  assert.equal(response.status,200);assert.match(response.headers.get('Cache-Control'),/no-store/);
  const body=await response.text();
  assert.equal(response.headers.get('X-Movil-Supervision-Response-Signature'),hmac(env.MOVIL_CONECTAMOS_SUPERVISION_RESPONSE_KEY_HEX,['movil.conectamos.supervision.response.v1',body].join('\n')));
  assert.doesNotMatch(body,/SYNTHETIC|conversationId|messageId|text|wamid/);
  assert.ok(ids.every(id=>!body.includes(id)));
  return JSON.parse(body);
}

test('dedicated HMAC rejects unauthorized, stale, wrong-origin and dispatch method requests before any source read',async()=>{
  let reads=0;const denied=()=>{reads++;throw Error('no source read expected')};
  const route=createPilotSupervisionGet(source({readConfig:denied,databaseReady:denied,readSlots:denied}),env,()=>now);
  for(const candidate of [new Request(endpoint),request({key:env.MOVIL_PILOT_SERVICE_TOKEN}),request({at:'2026-12-31T05:43:59.000Z'}),request({path:endpoint+'?x=1'}),request({path:'https://example.invalid'+PILOT_SUPERVISION_PATH}),request({path:endpoint.replace('https:','http:')}),request({method:'POST'}),request({requestNonce:'b'.repeat(65)})])assert.equal((await route(candidate)).status,401);
  assert.equal((await createPilotSupervisionGet(source({readConfig:denied}),{...env,MOVIL_CONECTAMOS_SUPERVISION_REQUEST_KEY_HEX:env.MOVIL_PILOT_SERVICE_TOKEN},()=>now)(request())).status,503);
  assert.equal((await createPilotSupervisionGet(source({readConfig:denied}),{...env,MOVIL_CONECTAMOS_SUPERVISION_ENABLED:'false'},()=>now)(request())).status,503);
  assert.equal(reads,0);
});

test('inactive authorization can report database reachability but never queries conversations',async()=>{
  let db=0,slots=0;
  const route=createPilotSupervisionGet(source({readConfig:()=>null,databaseReady:async()=>{db++;return true},readSlots:async()=>{slots++;throw Error('must not read')}}),env,()=>now);
  const value=await signed(await route(request()));
  assert.deepEqual(value,{version:1,requestNonce:nonce,observedAt:now.toISOString(),authorization:'inactive',databaseReady:true,channelConfigured:true,observedSlots:null,eligiblePending:null,oldestPendingAt:null,pausedSlots:null});
  assert.equal(db,1);assert.equal(slots,0);
});

test('active pilot exposes bounded aggregate counts from its permitted slots only',async()=>{
  const value=await signed(await createPilotSupervisionGet(source(),env,()=>now)(request()));
  assert.equal(value.authorization,'active');assert.equal(value.observedSlots,5);assert.equal(value.eligiblePending,2);assert.equal(value.oldestPendingAt,'2026-12-31T05:30:00.000Z');assert.equal(value.pausedSlots,1);
});

test('partial scope, database failure, and expiry during read never produce fabricated counts',async()=>{
  const partial=await signed(await createPilotSupervisionGet(source({readSlots:async()=>rows.slice(0,3)}),env,()=>now)(request()));
  assert.equal(partial.eligiblePending,null);
  const failure=await signed(await createPilotSupervisionGet(source({databaseReady:async()=>{throw Error('synthetic unavailable')}}),env,()=>now)(request()));
  assert.equal(failure.databaseReady,false);assert.equal(failure.eligiblePending,null);
  let configs=0;
  const expired=await signed(await createPilotSupervisionGet(source({readConfig:()=>++configs===1?config:null}),env,()=>now)(request()));
  assert.equal(expired.authorization,'inactive');assert.equal(expired.eligiblePending,null);
});
