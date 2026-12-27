import assert from 'node:assert/strict';
import {createHash,createHmac,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {createJiti} from 'jiti';

const root=fileURLToPath(new URL('../',import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {HOLDER_DATA_LINK_ENDPOINT,HOLDER_DATA_LINK_RECEIPT_ENDPOINT,createFinancialHolderDataLinkPost,
  holderDataLinkRequestDigest,holderDataLinkAuthoritySigningBytes,parseFinancialHolderDataLink,
  verifyHolderDataLinkAuthority,validateHolderDataLinkUrl}=await jiti.import('../lib/crm-financial-holder-data-link-http.ts');
const {signMfinDelivery,verifyMfinDelivery}=await jiti.import('../lib/crm-financial-envelope.ts');

const now=new Date('2026-12-26T13:00:00.000Z');
const date=offset=>new Date(now.getTime()+offset).toISOString();
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const key=purpose=>({id:'holder-fixture-'+purpose,secret:randomBytes(32)});
const requestKey=key('request'),receiptKey=key('receipt');
const authorityConfig={keyId:'holder-fixture-authority',publicKey,ownerApprovalDigest:'a'.repeat(64)};
const opaque=kind=>'MFIN-'+(kind?kind+'-':'')+randomBytes(16).toString('hex');
const link='https://finserpay.com/precalificacion/movil-ai/datos#'+randomBytes(32).toString('base64url');
const receiptRef=opaque('E');

const archiveFor=(caseRef,eventRef)=>'MFIN-E-'+createHash('sha256').update(JSON.stringify(['finser-consent-archive-v1',caseRef,eventRef]),'utf8').digest('hex').slice(0,32);
const unsigned=()=>{
  const caseRef=opaque(''),consentEventRef=opaque('E');
  return {version:1,requestRef:opaque('E'),caseRef,scopeRef:opaque('V'),actorRef:opaque('O'),
    consentRef:opaque('C'),consentEventRef,authorizationDigest:'b'.repeat(64),archiveRef:archiveFor(caseRef,consentEventRef),
    archiveSubmissionDigest:'c'.repeat(64),sourceVersion:8,conversationId:randomUUID(),recipientDigest:'d'.repeat(64),
    inviteReceiptRef:opaque('E'),link,expiresAt:date(15*60_000)};
};
function signed(body=unsigned(),claimOverrides={},signingKey=privateKey){
  const claim={version:1,purpose:'holder-data-link-record-only',requestDigest:holderDataLinkRequestDigest(body),inboundId:randomUUID(),
    issuedAt:date(-500),expiresAt:date(60_000),sessionRemaining:19,slotRemaining:3,ownerApprovalDigest:authorityConfig.ownerApprovalDigest,...claimOverrides};
  return {...body,authority:{keyId:authorityConfig.keyId,payload:claim,
    signature:sign(null,holderDataLinkAuthoritySigningBytes(claim),signingKey).toString('base64url')}};
}
const transport=(value,key=requestKey,at=now,endpoint=HOLDER_DATA_LINK_ENDPOINT)=>signMfinDelivery(endpoint,key,value,at);
const http=(delivery,url='https://conectamos.app'+HOLDER_DATA_LINK_ENDPOINT.path)=>new Request(url,{method:'POST',headers:delivery.headers,body:delivery.body});
const service=receive=>({resolveRequestKey:id=>id===requestKey.id?requestKey:null,signReceiptKey:()=>receiptKey,
  authority:authorityConfig,receiveHolderDataLink:receive});
const verifiedReceipt=async response=>{
  const bytes=new Uint8Array(await response.arrayBuffer());
  return verifyMfinDelivery(HOLDER_DATA_LINK_RECEIPT_ENDPOINT,{method:'POST',path:HOLDER_DATA_LINK_RECEIPT_ENDPOINT.path,headers:response.headers,body:bytes},
    (_,id)=>id===receiptKey.id?receiptKey:null,value=>value,now)?.payload;
};

test('disabled dedicated route returns before body or any provider work',async()=>{
  const closed=createFinancialHolderDataLinkPost(()=>null,()=>now);
  const response=await closed({get url(){assert.fail('disabled route read URL');},get body(){assert.fail('disabled route read body');}});
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:'HOLDER_DATA_LINK_DISABLED'});
});

test('exact HMAC and independent Ed25519 authorization yield only the signed opaque receipt',async()=>{
  const body=signed(); let calls=0;
  const post=createFinancialHolderDataLinkPost(()=>service(async proof=>{
    calls++;
    assert.deepEqual(proof.body,body);
    assert.equal(proof.requestDigest,holderDataLinkRequestDigest(body));
    assert.equal(proof.authority.inboundId,body.authority.payload.inboundId);
    return {receiptRef,status:'delivered',occurredAt:date(-100),unexpectedPrivateLink:link};
  }),()=>now);
  const response=await post(http(transport(body)));
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  assert.deepEqual(await verifiedReceipt(response),{version:1,requestRef:body.requestRef,caseRef:body.caseRef,scopeRef:body.scopeRef,
    inviteReceiptRef:body.inviteReceiptRef,receiptRef,requestDigest:holderDataLinkRequestDigest(body),status:'delivered',occurredAt:date(-100)});
  assert.equal(calls,1);
});

test('strict URL and canonical request grammar reject lookalike domains, queries, tokens and extra fields',()=>{
  assert.equal(validateHolderDataLinkUrl(link),true);
  for(const bad of [
    link.replace('finserpay.com','finserpay.com.example.invalid'),link.replace('https:','http:'),
    link.replace('/datos#','/datos?x=1#'),link.replace('/datos#','/continuar#'),
    link.replace('finserpay.com','finserpay.com:443'),link+'=',link+'?unsafe',link+' ',
    'https://finserpay.com/precalificacion/movil-ai/datos#'+'A'.repeat(43),
    'https://finserpay.com/precalificacion/movil-ai/datos#'+'B'.repeat(43),
  ])assert.equal(validateHolderDataLinkUrl(bad),false);
  const body=signed();
  assert.deepEqual(parseFinancialHolderDataLink(body),body);
  for(const bad of [{...body,privateId:'fixture'}, {...body,archiveRecordDigest:body.archiveSubmissionDigest,archiveSubmissionDigest:undefined},
    {...body,sourceVersion:0},{...body,requestRef:opaque('R')},{...body,inviteReceiptRef:opaque('R')},{...body,archiveRef:opaque('E')},
    {...body,authority:{...body.authority,payload:{...body.authority.payload,other:'fixture'}}}])assert.equal(parseFinancialHolderDataLink(bad),null);
});

test('canonical request and authority commits match external JSON sorted-key implementation',()=>{
  const body=unsigned(),sorted=value=>{
    if(Array.isArray(value))return '['+value.map(sorted).join(',')+']';
    if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+sorted(value[k])).join(',')+'}';
    return JSON.stringify(value);
  };
  assert.equal(holderDataLinkRequestDigest(body),createHash('sha256').update(sorted(body),'utf8').digest('hex'));
  const request=signed(body);
  assert.equal(holderDataLinkAuthoritySigningBytes(request.authority.payload).toString('utf8'),
    'conectamos-holder-data-link-authority-v1\n'+sorted(request.authority.payload));
  assert.equal(verifyHolderDataLinkAuthority(request,authorityConfig,now)?.requestDigest,holderDataLinkRequestDigest(body));
});

test('transport tamper, wrong channel/path, duplicate-key JSON, malformed or expired envelope cannot reach authority service',async()=>{
  let calls=0;
  const post=createFinancialHolderDataLinkPost(()=>service(async()=>{calls++;return {receiptRef,status:'accepted'}}),()=>now);
  const body=signed(),valid=transport(body);
  const tampered={headers:valid.headers,body:Buffer.from(JSON.stringify({...body,sourceVersion:body.sourceVersion+1}))};
  const stale=transport(body,requestKey,new Date(now.getTime()-300_001));
  const duplicateBody=Buffer.from(JSON.stringify(body).replace('{"version":1,','{"version":1,"version":1,'));
  const duplicateHeaders=new Headers(valid.headers),sentAt=duplicateHeaders.get('x-mfin-timestamp'),nonce=duplicateHeaders.get('x-mfin-nonce');
  const macContext=['mfin-delivery-v1','POST',HOLDER_DATA_LINK_ENDPOINT.path,HOLDER_DATA_LINK_ENDPOINT.channel,requestKey.id,sentAt,nonce,
    createHash('sha256').update(duplicateBody).digest('hex')].join('\n');
  duplicateHeaders.set('x-mfin-signature',createHmac('sha256',requestKey.secret).update(macContext).digest('hex'));
  const attempts=[http(tampered),http(stale),http({headers:duplicateHeaders,body:duplicateBody}),
    http(transport(body,requestKey,now,HOLDER_DATA_LINK_RECEIPT_ENDPOINT)),
    http(valid,'https://conectamos.app/api/mfin/financial-return'),http(valid,'https://conectamos.app'+HOLDER_DATA_LINK_ENDPOINT.path+'?unsafe=1'),
    http(transport(body,key('wrong')))];
  for(const request of attempts){const response=await post(request);assert.equal(response.status,401);}
  assert.equal(calls,0);
});

test('authority mismatch, wrong signer, expiry/age, empty budget, and exact approval digest fail before dispatch',async()=>{
  const body=unsigned(),valid=signed(body),other=generateKeyPairSync('ed25519').privateKey;
  let calls=0;
  const post=createFinancialHolderDataLinkPost(()=>service(async()=>{calls++;return {receiptRef,status:'accepted'}}),()=>now);
  const changed={...valid,inviteReceiptRef:opaque('E')};
  const variants=[changed,signed(body,{},other),signed(body,{ownerApprovalDigest:'e'.repeat(64)}),
    signed(body,{issuedAt:date(-300_001)}),signed(body,{issuedAt:date(1_000)}),
    signed(body,{issuedAt:date(-60_000),expiresAt:date(-1)}),
    signed(body,{issuedAt:date(0),expiresAt:date(120_001)}),signed(body,{slotRemaining:0}),signed(body,{slotRemaining:51}),signed(body,{sessionRemaining:51}),
    signed({...body,expiresAt:date(20*60_000+1)}),signed({...body,requestRef:opaque('R')}),signed({...body,archiveRef:opaque('E')}),
    signed({...body,expiresAt:date(-1)},{issuedAt:date(-60_000),expiresAt:date(-1)})];
  for(const value of variants){
    const response=await post(http(transport(value)));
    assert.ok([401,409].includes(response.status));
    assert.equal((await response.text()).includes(link),false);
  }
  assert.equal(calls,0);
  const maxValid=signed({...body,expiresAt:date(20*60_000)},{issuedAt:date(0),expiresAt:date(120_000),sessionRemaining:50,slotRemaining:50});
  assert.ok(verifyHolderDataLinkAuthority(maxValid,authorityConfig,now));
});

test('missing or reused receipt key never calls service and uncertain outcome stays non-200 without private content',async()=>{
  const body=signed(),valid=()=>http(transport(body));let calls=0;
  for(const outbound of [null,{id:receiptKey.id,secret:requestKey.secret},{id:requestKey.id,secret:receiptKey.secret}]){
    const post=createFinancialHolderDataLinkPost(()=>({...service(async()=>{calls++;return {receiptRef,status:'accepted'}}),signReceiptKey:()=>outbound}),()=>now);
    assert.equal((await post(valid())).status,503);
  }
  assert.equal(calls,0);
  const blocked=createFinancialHolderDataLinkPost(()=>service(async()=>null),()=>now);
  assert.equal((await blocked(valid())).status,409);
  const uncertain=createFinancialHolderDataLinkPost(()=>service(async()=>{throw Error(link)}),()=>now);
  const response=await uncertain(valid());
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:'HOLDER_DATA_LINK_UNAVAILABLE'});
});
