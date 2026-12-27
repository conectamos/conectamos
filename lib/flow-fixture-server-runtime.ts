import 'server-only'
import {Pool} from 'pg'
import {X509Certificate,createHash} from 'node:crypto'
import {checkServerIdentity} from 'node:tls'
import {createMetaAttentionAdapter} from './crm-meta'
import {createConectamosFlowFixtureInstallation} from './flow-fixture-installation'
import {createSignedFixtureSourceReader} from './flow-fixture-source'
import {readFixtureConfiguration,readFixtureSourceConfiguration,readFixtureAuthorityLedger,parseAuthenticatedCompletions,type NativeCompletionCustody,type FixtureConfiguration,type FlowRecord} from './flow-fixture'
import {readCurrentFixtureFacts} from './flow-fixture-source-facts'
import type {FlowFixtureDb} from './flow-fixture-pg'
import {createPgFlowFixtureStore} from './flow-fixture-pg'
import {createEncryptionRegistrationService,registrationScope} from './flow-fixture-encryption-registration'
import {createPgFixtureEncryptionRegistrationStore} from './flow-fixture-encryption-registration-pg'

let fixtureDatabase:FlowFixtureDb|null=null
let fixtureDatabasePin:string|null=null
const custody=new Map<string,NativeCompletionCustody>()
export function verifiedNativeCustody(config:FixtureConfiguration,ledger:FlowRecord|null,now=Date.now()){
 const native=custody.get(config.caseRef)
 if(!native||!ledger||ledger.status!=='received'||native.occurredAt!==ledger.completionAt||native.eventDigest!==ledger.eventDigest||
    native.completionSourceDigest!==ledger.completionSourceDigest||native.tokenDigest!==ledger.tokenDigest||native.outboundDigest!==ledger.outboundDigest||
    now-Date.parse(native.occurredAt)>=20*60_000||Date.parse(native.occurredAt)>now){custody.delete(config.caseRef);return null}
 return native
}
const isolatedHosts=['127.0.0.1','localhost','[::1]']
function isolatedFixtureDb(env:NodeJS.ProcessEnv){
  const raw=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_URL
  if(!raw)throw new Error('FLOW_FIXTURE_ISOLATED_DB_REQUIRED')
  const url=new URL(raw)
  const local=isolatedHosts.includes(url.hostname)
  const schemaOnly=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_SCHEMA_ONLY_APPROVED==='true'
  const database=schemaOnly?env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_NAME:'movil_flow_fixture'
  if(!database||!(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(database))||(schemaOnly&&local))throw new Error('FLOW_FIXTURE_ISOLATED_DB_REQUIRED')
  const approvedPrivateHost=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_HOST
  if(!['postgres:','postgresql:'].includes(url.protocol)||
    (local?env.CRM_WHATSAPP_FLOW_FIXTURE_LOCAL_DB_APPROVED!=='true':!approvedPrivateHost||url.hostname!==approvedPrivateHost||!url.hostname.endsWith('.railway.internal'))||
    url.pathname!=='/'+database||decodeURIComponent(url.username)!=='crm_whatsapp_flow_fixture_login'||
    !url.password||!url.port||url.search||url.hash||raw===env.DATABASE_URL)
    throw new Error('FLOW_FIXTURE_ISOLATED_DB_REQUIRED')
  let ssl:false|{ca:string;rejectUnauthorized:true;servername:string;checkServerIdentity:typeof checkServerIdentity}=false
  if(!local){
    const pem=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_CA_PEM,pin=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_CA_SHA256
    if(!pem||!pin||!(/^[a-f0-9]{64}$/.test(pin)))throw new Error('FLOW_FIXTURE_DB_CA_REQUIRED')
    const root=new X509Certificate(pem)
    if(!root.ca||!root.checkIssued(root)||!root.verify(root.publicKey)||Date.parse(root.validFrom)>Date.now()||Date.parse(root.validTo)<=Date.now()||
      root.fingerprint256.replace(/:/g,'').toLowerCase()!==pin)throw new Error('FLOW_FIXTURE_DB_CA_REQUIRED')
    ssl={ca:root.toString(),rejectUnauthorized:true,servername:url.hostname,checkServerIdentity}
  }
  const pool=new Pool({host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port),database,
    user:'crm_whatsapp_flow_fixture_login',password:decodeURIComponent(url.password),max:2,connectionTimeoutMillis:1_000,ssl})
  return {async query(sql:string,values:unknown[]){
    const client=await pool.connect()
    try{
      await client.query('RESET ROLE')
      const auth=await client.query("SELECT current_database() AS db,session_user AS login,current_user AS role,(SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS encrypted")
      const a=auth.rows[0]
      if(!a||a.db!==database||a.login!=='crm_whatsapp_flow_fixture_login'||a.role!==a.login||(!local&&a.encrypted!==true))
        throw new Error('FLOW_FIXTURE_DB_SCOPE_INVALID')
      await client.query('SET ROLE crm_whatsapp_flow_fixture_runtime')
      const check=await client.query("SELECT current_database() AS db,session_user AS login,current_user AS role,row_security_active('movil_flow_fixture.attempt'::regclass) AS rls")
      const r=check.rows[0]
      if(!r||r.db!==database||r.login!=='crm_whatsapp_flow_fixture_login'||r.role!=='crm_whatsapp_flow_fixture_runtime'||r.rls!==true)
        throw new Error('FLOW_FIXTURE_DB_SCOPE_INVALID')
      if(schemaOnly){
        const rights=await client.query(`WITH principals AS (SELECT current_user::text AS role UNION SELECT session_user::text),
          app AS (SELECT oid FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('information_schema','movil_flow_fixture'))
          SELECT EXISTS(SELECT 1 FROM principals p CROSS JOIN app WHERE has_schema_privilege(p.role,app.oid,'CREATE')) AS schema_grant,
          EXISTS(SELECT 1 FROM principals p CROSS JOIN app JOIN pg_class c ON c.relnamespace=app.oid
            WHERE c.relkind IN ('r','p','v','m','f') AND
            (has_table_privilege(p.role,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
             has_any_column_privilege(p.role,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS relation_grant,
          EXISTS(SELECT 1 FROM principals p CROSS JOIN app JOIN pg_class c ON c.relnamespace=app.oid
            WHERE c.relkind='S' AND has_sequence_privilege(p.role,c.oid,'USAGE,SELECT,UPDATE')) AS sequence_grant,
          EXISTS(SELECT 1 FROM principals p CROSS JOIN app JOIN pg_proc f ON f.pronamespace=app.oid
            WHERE f.prosecdef AND has_function_privilege(p.role,f.oid,'EXECUTE')) AS routine_grant`)
        const access=rights.rows[0]
        if(!access||access.schema_grant||access.relation_grant||access.sequence_grant||access.routine_grant)
          throw new Error('FLOW_FIXTURE_DB_SCOPE_INVALID')
      }
      const result=await client.query(sql,values)
      return {rows:result.rows,rowCount:result.rowCount}
    }finally{try{await client.query('RESET ROLE');client.release()}catch{client.release(true)}}
  }}
}
function fixtureDbForScope(env:NodeJS.ProcessEnv,caseRef:string){
 const pin=createHash('sha256').update(JSON.stringify([env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_URL,caseRef,env.CRM_WHATSAPP_FLOW_FIXTURE_REQUEST_REF,env.CRM_WHATSAPP_FLOW_FIXTURE_RECIPIENT_REF])).digest('hex')
 if(!fixtureDatabase){fixtureDatabase=isolatedFixtureDb(env);fixtureDatabasePin=pin}
 else if(fixtureDatabasePin!==pin)throw new Error('FLOW_FIXTURE_DB_SCOPE_INVALID')
 return fixtureDatabase
}
export function configuredFixtureSourceLedger(env=process.env){
 const config=readFixtureSourceConfiguration(env)
 if(!config)return null
 const db=fixtureDbForScope(env,config.caseRef),store=createPgFlowFixtureStore(db)
 // Expose only the single scoped authority ledger read; no provider/sender construction.
 return {authorityLedger:()=>readFixtureAuthorityLedger(config,store)}
}
export function configuredFixtureEncryptionRegistration(env=process.env){
 const scope=registrationScope(env)
 const db=fixtureDbForScope(env,scope.caseRef),adapter=createMetaAttentionAdapter({env})
 return createEncryptionRegistrationService({env,store:createPgFixtureEncryptionRegistrationStore(db),read:adapter.readFixtureEncryptionStatus,register:adapter.registerFixtureEncryptionPublicKey})
}
/** Runtime remains unavailable until all explicit fixture-only values exist.
 *  No import-time DB access, no ordinary CRM credentials, no production DB path.
 */
export function configuredFlowFixtureRuntime(env=process.env,sourceProof?:unknown,phase?:'initial'|'protected-link'){
  const config=readFixtureConfiguration(env)
  if(!config)return null
  const issuerId=env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_ISSUER_ID
  const publicKeyDer=env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_PUBLIC_KEY
  if(!issuerId||!publicKeyDer)throw new Error('FLOW_FIXTURE_SOURCE_AUTHORITY_REQUIRED')
  const db=fixtureDbForScope(env,config.caseRef)
  const signedSource=createSignedFixtureSourceReader({config,issuerId,publicKeyDer,clock:Date.now,readProof:async()=>sourceProof})
  const verifiedSource=async()=>{
    const window=await signedSource()
    const {facts}=await readCurrentFixtureFacts(config,env)
    // Fresh, read-only authoritative CRM scope/marker/hold checks occur each time,
    // including the existing before-send guard immediately before the Meta POST.
    if(phase==='initial'){
      if(window.latestInboundId!==facts.initialWamid||window.latestInboundAt!==facts.initialAt)throw new Error('FLOW_FIXTURE_SOURCE_UNVERIFIED')
    }else if(phase==='protected-link'){
      const row=await createPgFlowFixtureStore(db).current(config.caseRef),native=verifiedNativeCustody(config,row)
      if(!native||window.latestInboundId!==native.wamid||window.latestInboundAt!==native.occurredAt)throw new Error('FLOW_FIXTURE_SOURCE_UNVERIFIED')
    }else throw new Error('FLOW_FIXTURE_SOURCE_UNVERIFIED')
    return window
  }
  const meta=createMetaAttentionAdapter({env})
  return createConectamosFlowFixtureInstallation({env,db,readVerifiedTestSource:verifiedSource,
    sender:{send:meta.sendFixtureFlow,sendLink:meta.sendFixtureProtectedLink}})
}

/** Called only after the ordinary parser authenticated the same raw webhook.
 *  Unrelated batches never construct the fixture runtime or touch its DB.
 */
export async function ingestConfiguredFlowFixture(raw:Uint8Array,signature:string|null,env=process.env){
  if(env.CRM_WHATSAPP_FLOW_FIXTURE_ENABLED!=='true'||env.CRM_WHATSAPP_FLOW_FIXTURE_APPROVED!=='true')return
  // A rough structural filter first so an incomplete fixture config cannot affect ordinary traffic.
  const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)) as {entry?:{id?:string;changes?:{field?:string;value?:{metadata?:{phone_number_id?:string};messages?:{from?:string;type?:string;interactive?:{type?:string}}[]}}[]}[]}
  const hasNative=Array.isArray(body?.entry)&&body.entry.some(entry=>entry?.id===env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID&&
    Array.isArray(entry.changes)&&entry.changes.some(change=>change?.field==='messages'&&
      change.value?.metadata?.phone_number_id===env.CRM_WHATSAPP_PHONE_NUMBER_ID&&Array.isArray(change.value?.messages)&&
      change.value.messages.some(m=>m?.from===env.CRM_WHATSAPP_FLOW_FIXTURE_TEST_RECIPIENT&&m.type==='interactive'&&m.interactive?.type==='nfm_reply')))
  if(!hasNative)return
  const config=readFixtureConfiguration(env)
  if(!config||parseAuthenticatedCompletions(raw,signature,config,Date.now()).length===0)return
  const fixture=configuredFlowFixtureRuntime(env)
  if(!fixture)return
  const result=await fixture.ingest(raw,signature)
  if(result.registered>0||result.duplicate>0){
    // The independent local authority pulls this fixture-only signed source receipt.
    // Keep no raw payload, phone, token or ordinary message. No automatic dispatch:
    // it requires a distinct signed control request carrying the fresh source proof.
    const ledger=await fixture.authorityLedger()
    parseAuthenticatedCompletions(raw,signature,config,Date.now(),native=>{
      if(ledger&&ledger.status==='received'&&native.eventDigest===ledger.eventDigest&&native.completionSourceDigest===ledger.completionSourceDigest&&
        native.occurredAt===ledger.completionAt&&native.tokenDigest===ledger.tokenDigest&&native.outboundDigest===ledger.outboundDigest&&
        Date.now()-Date.parse(native.occurredAt)<20*60_000){
        if(custody.get(config.caseRef)?.eventDigest===native.eventDigest)return
        custody.set(config.caseRef,native)
        const expiry=Date.parse(native.occurredAt)+20*60_000
        setTimeout(()=>{if(custody.get(config.caseRef)?.eventDigest===native.eventDigest)custody.delete(config.caseRef)},Math.max(1,expiry-Date.now())).unref()
      }
    })
  }
}
