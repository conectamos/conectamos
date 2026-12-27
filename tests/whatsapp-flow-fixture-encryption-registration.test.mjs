import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import ts from 'typescript'
const nativeRequire=createRequire(import.meta.url),cache=new Map()
function load(name){
 if(cache.has(name))return cache.get(name)
 const exports={};cache.set(name,exports)
 const code=ts.transpileModule(readFileSync(new URL(`../lib/${name}.ts`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('require','exports','console',code)(id=>id==='server-only'||id==='@/lib/auth'||id==='@/lib/access-control'?{}:id.startsWith('./')?load(id.slice(2)):nativeRequire(id),exports,{warn(){},error(){}})
 return exports
}
const {createMetaAttentionAdapter}=load('crm-meta')
const {createEncryptionRegistrationService}=load('flow-fixture-encryption-registration')
const {createPgFixtureEncryptionRegistrationStore}=load('flow-fixture-encryption-registration-pg')
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const publicKeyPem=publicKey.export({type:'spki',format:'pem'}).toString()
const spkiSha256=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')
const registrationApprovalDigest='a'.repeat(64)
const input={publicKeyPem,spkiSha256,registrationApprovalDigest}
const env={
 CRM_WHATSAPP_ACCESS_TOKEN:'isolated-provider-token',CRM_WHATSAPP_APP_SECRET:'isolated-signing-secret',CRM_WHATSAPP_VERIFY_TOKEN:'isolated-verify-token',
 CRM_WHATSAPP_PHONE_NUMBER_ID:'100000000001',CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:'200000000002',CRM_WHATSAPP_DISPLAY_PHONE:'+12025550100',CRM_WHATSAPP_GRAPH_API_VERSION:'v25.0',
 CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_ENABLED:'true',CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_APPROVED:'true',
 CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_ENABLED:'true',CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_APPROVED:'true',CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_EXCLUSIVE_APPROVED:'true',
 CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF:'LAB-WF-ABCDEF012345',CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_WABA_ID:'200000000002',
 CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_PHONE_NUMBER_ID:'100000000001',CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_PHONE_NUMBER_ID:'100000000001',
 CRM_WHATSAPP_FLOW_FIXTURE_FLOW_ID:'300000000003',CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_FLOW_ID:'300000000003',
 CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_SPKI_SHA256:spkiSha256,CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_APPROVAL_DIGEST:registrationApprovalDigest
}
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})
async function scenario({key=false,keyStatus='VALID',concurrent=false,uncertain=false,flowStatus='DRAFT',envOverride={},absentRows=[]}={}){
 const db=new PGlite(),cfg={...env,...envOverride}
 await db.exec(readFileSync(new URL('../scripts/whatsapp-flow-fixture/flow-fixture-schema.sql',import.meta.url),'utf8'))
 const store=createPgFixtureEncryptionRegistrationStore({query:async(sql,values)=>{const r=await db.query(sql,values);return {rows:r.rows,rowCount:r.rows.length||r.affectedRows||0}}})
 let reads=0,posts=0,flowReads=0
 const fetch=async(url,init)=>{
  url=new URL(url)
  assert.equal(url.origin,'https://graph.facebook.com')
  assert.equal(init.headers.Authorization,'Bearer '+cfg.CRM_WHATSAPP_ACCESS_TOKEN)
  assert.equal(init.redirect,'error')
  if(url.pathname.endsWith('/phone_numbers'))return json({data:[{id:cfg.CRM_WHATSAPP_PHONE_NUMBER_ID,display_phone_number:cfg.CRM_WHATSAPP_DISPLAY_PHONE}]})
  if(url.pathname.endsWith('/'+cfg.CRM_WHATSAPP_PHONE_NUMBER_ID))return json({id:cfg.CRM_WHATSAPP_PHONE_NUMBER_ID,display_phone_number:cfg.CRM_WHATSAPP_DISPLAY_PHONE})
  if(url.pathname.endsWith('/flows')){flowReads++;assert.equal(init.method,'GET');return json({data:[{id:cfg.CRM_WHATSAPP_FLOW_FIXTURE_FLOW_ID,status:flowStatus}]})}
  assert.equal(url.pathname.endsWith('/'+cfg.CRM_WHATSAPP_PHONE_NUMBER_ID+'/whatsapp_business_encryption'),true)
  if(init.method==='GET'){
   reads++
   if(concurrent&&reads>=2)key=true
   return json({data:key?[{business_public_key:publicKeyPem,business_public_key_signature_status:keyStatus}]:absentRows})
  }
  assert.equal(init.method,'POST');posts++
  assert.ok(init.body instanceof FormData)
  assert.deepEqual([...init.body.keys()],['business_public_key'])
  assert.equal(init.body.get('business_public_key'),publicKeyPem)
  assert.equal(init.body.get('business_public_key').includes('PRIVATE KEY'),false)
  if(uncertain)throw new Error('simulated lost acknowledgement')
  key=true;return json({success:true})
 }
 const adapter=createMetaAttentionAdapter({env:cfg,fetch,now:()=>Date.now()})
 const service=createEncryptionRegistrationService({env:cfg,store,read:adapter.readFixtureEncryptionStatus,register:adapter.registerFixtureEncryptionPublicKey})
 return {db,service,counts:()=>({reads,posts,flowReads})}
}
test('official exact draft membership, empty GET, multipart public-key POST once, verified fingerprint',async()=>{
 const s=await scenario()
 try{
  assert.deepEqual(await s.service.register(input),{status:'verified',keyPresent:true,signatureValid:true,spkiSha256})
  assert.equal(s.counts().posts,1)
  assert.equal(s.counts().reads,3)
  assert.equal(s.counts().flowReads,1)
  assert.equal((await s.db.query('SELECT state FROM movil_flow_fixture.encryption_registration')).rows[0].state,'verified')
  assert.equal((await s.service.register(input)).status,'existing-blocked')
  assert.equal(s.counts().posts,1)
 }finally{await s.db.close()}
})
test('existing key (valid or invalid) never overwritten; concurrent appearance blocks final POST',async()=>{
 for(const options of [{key:true},{key:true,keyStatus:'MISMATCH'},{concurrent:true}]){
  const s=await scenario(options)
  try{assert.ok(['existing-blocked','uncertain'].includes((await s.service.register(input)).status));assert.equal(s.counts().posts,0)}
  finally{await s.db.close()}
 }
})
test('uncertain POST ack consumes immutable durable registration guard across retries',async()=>{
 const s=await scenario({uncertain:true})
 try{
  assert.equal((await s.service.register(input)).status,'uncertain')
  assert.equal((await s.service.register(input)).status,'already-reserved')
  assert.equal(s.counts().posts,1)
  await assert.rejects(s.db.query("UPDATE movil_flow_fixture.encryption_registration SET state='reserved',finished_at=NULL"),/blocked/)
 }finally{await s.db.close()}
})
test('draft status, independent flags, fingerprint, and public-key-only validation fail closed',async()=>{
 const wrong=await scenario({flowStatus:'PUBLISHED'})
 try{assert.equal((await wrong.service.register(input)).status,'uncertain');assert.equal(wrong.counts().posts,0)}finally{await wrong.db.close()}
 const off=await scenario({envOverride:{CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_APPROVED:'false'}})
 try{await assert.rejects(off.service.register(input),/BLOCKED/);assert.equal(off.counts().posts,0)}finally{await off.db.close()}
 const invalid=await scenario()
 try{
  await assert.rejects(invalid.service.register({...input,spkiSha256:'b'.repeat(64)}),/BLOCKED/)
  await assert.rejects(invalid.service.register({...input,publicKeyPem:privateKey.export({type:'pkcs8',format:'pem'}).toString()}),/BLOCKED/)
  assert.equal(invalid.counts().posts,0)
 }finally{await invalid.db.close()}
})

test('Meta bounded blank MISMATCH permits one guarded registration, while a later existing MISMATCH key blocks',async()=>{
 const absentRows=[{business_public_key:' \r\n\t ',business_public_key_signature_status:'MISMATCH'}]
 const s=await scenario({absentRows})
 try{
  assert.deepEqual(await s.service.register(input),{status:'verified',keyPresent:true,signatureValid:true,spkiSha256})
  assert.equal(s.counts().posts,1)
  assert.equal((await s.service.register(input)).status,'existing-blocked')
  assert.equal(s.counts().posts,1)
 }finally{await s.db.close()}
 const competing=await scenario({absentRows,concurrent:true,keyStatus:'MISMATCH'})
 try{
  assert.equal((await competing.service.register(input)).status,'uncertain')
  assert.equal(competing.counts().posts,0)
  assert.equal((await competing.db.query('SELECT state FROM movil_flow_fixture.encryption_registration')).rows[0].state,'uncertain')
 }finally{await competing.db.close()}
 const ambiguous=await scenario({absentRows:[{business_public_key:' \rNULL\n ',business_public_key_signature_status:'MISMATCH'}]})
 try{
  await assert.rejects(ambiguous.service.register(input),/HELD/)
  assert.equal(ambiguous.counts().posts,0)
  assert.equal((await ambiguous.db.query('SELECT count(*)::int AS count FROM movil_flow_fixture.encryption_registration')).rows[0].count,0)
 }finally{await ambiguous.db.close()}
})
