import {createHash,createHmac,pbkdf2Sync,randomBytes,X509Certificate} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {Client} from 'pg'
const env=process.env
const group='crm_whatsapp_flow_fixture_runtime',login='crm_whatsapp_flow_fixture_login'
const schemaOnly=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_SCHEMA_ONLY_APPROVED==='true'
const database=schemaOnly?env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_NAME:'movil_flow_fixture'
const owner=schemaOnly?env.CRM_WHATSAPP_FLOW_FIXTURE_SCHEMA_OWNER_ROLE:'crm_whatsapp_flow_fixture_owner'
const off=['CRM_WHATSAPP_FLOW_FIXTURE_ENABLED','CRM_WHATSAPP_FLOW_FIXTURE_APPROVED','CRM_WHATSAPP_FLOW_FIXTURE_AUTO_PROTECTED_LINK_APPROVED',
  'CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_ENABLED','CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_APPROVED',
  'CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ENABLED','CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_APPROVED',
  'CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_ENABLED','CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_APPROVED',
  'CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_ENABLED','CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_APPROVED','CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_EXCLUSIVE_APPROVED']
const hash=raw=>createHash('sha256').update(raw).digest('hex')
function fail(code){throw Error(code)}
function requireInstallScope(){
 const commit=env.CRM_WHATSAPP_FLOW_FIXTURE_SCHEMA_INSTALL_COMMIT
 if(env.CRM_WHATSAPP_FLOW_FIXTURE_SCHEMA_INSTALL_ENABLED!=='true'||!(/^[a-f0-9]{40}$/.test(commit??''))||
   commit!==env.RAILWAY_GIT_COMMIT_SHA||off.some(name=>env[name]!=='false')||
   env.RAILWAY_PROJECT_ID!==env.CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_RAILWAY_PROJECT_ID||
   env.RAILWAY_ENVIRONMENT_ID!==env.CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_RAILWAY_ENVIRONMENT_ID||
   env.RAILWAY_SERVICE_ID!==env.CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_RAILWAY_SERVICE_ID||
   !env.RAILWAY_PROJECT_ID||!env.RAILWAY_ENVIRONMENT_ID||!env.RAILWAY_SERVICE_ID||
   !/^LAB-WF-[A-F0-9]{12}$/.test(env.CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF??''))
   fail('FIXTURE_INSTALL_SCOPE_BLOCKED')
}
function parseConnection(raw,expectedRole){
 if(!raw||(!schemaOnly&&(raw===env.DATABASE_URL||raw===env.DATABASE_PRIVATE_URL))||(expectedRole===login&&(raw===env.DATABASE_URL||raw===env.DATABASE_PRIVATE_URL)))fail('FIXTURE_INSTALL_DB_SCOPE_BLOCKED')
 const url=new URL(raw)
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!==env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_HOST||
   !url.hostname.endsWith('.railway.internal')||!database||url.pathname!=='/'+database||decodeURIComponent(url.username)!==expectedRole||
   !url.password||!url.port||url.search||url.hash)fail('FIXTURE_INSTALL_DB_SCOPE_BLOCKED')
 // The fixture host is required to be distinct from the ordinary CRM PostgreSQL host.
 for(const dsn of [env.DATABASE_URL,env.DATABASE_PRIVATE_URL]){
   if(!schemaOnly&&dsn&&new URL(dsn).hostname===url.hostname)fail('FIXTURE_INSTALL_DB_SCOPE_BLOCKED')
 }
 const pem=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_CA_PEM,pin=env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_CA_SHA256
 if(!pem||!pin||!(/^[a-f0-9]{64}$/.test(pin)))fail('FIXTURE_INSTALL_CA_BLOCKED')
 const root=new X509Certificate(pem)
 if(!root.ca||!root.checkIssued(root)||!root.verify(root.publicKey)||Date.parse(root.validFrom)>Date.now()||
   Date.parse(root.validTo)<=Date.now()||root.fingerprint256.replace(/:/g,'').toLowerCase()!==pin)fail('FIXTURE_INSTALL_CA_BLOCKED')
 return {host:url.hostname,port:Number(url.port),database,user:expectedRole,
   password:decodeURIComponent(url.password),ssl:{ca:root.toString(),rejectUnauthorized:true,servername:url.hostname},connectionTimeoutMillis:5000}
}
function scram(password){
 if(typeof password!=='string'||password.length<24)fail('FIXTURE_INSTALL_PASSWORD_BLOCKED')
 const salt=randomBytes(16),rounds=16384
 const salted=pbkdf2Sync(password,salt,rounds,32,'sha256')
 const key=createHmac('sha256',salted).update('Client Key').digest()
 const stored=createHash('sha256').update(key).digest('base64')
 const server=createHmac('sha256',salted).update('Server Key').digest('base64')
 return 'SCRAM-SHA-256$'+rounds+':'+salt.toString('base64')+'$'+stored+':'+server
}
async function verifyLogin(client,expectedRole){
 const {rows}=await client.query("SELECT current_database() db,session_user AS login,current_user AS role,(SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS encrypted")
 if(rows.length!==1||rows[0].db!==database||rows[0].login!==expectedRole||rows[0].role!==expectedRole||rows[0].encrypted!==true)
   fail('FIXTURE_INSTALL_TLS_ROLE_BLOCKED')
}
async function run(){
 requireInstallScope()
 if(!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(database??'')||!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(owner??'')||owner===login||owner===group)fail('FIXTURE_INSTALL_DB_SCOPE_BLOCKED')
 const schema=await readFile(new URL('./flow-fixture-schema.sql',import.meta.url),'utf8')
 const grants=await readFile(new URL('./flow-fixture-role.candidate.sql',import.meta.url),'utf8')
 const manifest=hash(Buffer.from(hash(schema)+'\n'+hash(grants)))
 if(manifest!==env.CRM_WHATSAPP_FLOW_FIXTURE_SCHEMA_MANIFEST_SHA256)fail('FIXTURE_INSTALL_MANIFEST_BLOCKED')
 const ownerConfig=parseConnection(env.CRM_WHATSAPP_FLOW_FIXTURE_SCHEMA_OWNER_DATABASE_URL,owner)
 const loginConfig=parseConnection(env.CRM_WHATSAPP_FLOW_FIXTURE_DATABASE_URL,login)
 if(ownerConfig.host!==loginConfig.host||ownerConfig.port!==loginConfig.port||ownerConfig.password===loginConfig.password)
   fail('FIXTURE_INSTALL_DB_SCOPE_BLOCKED')
 const admin=new Client(ownerConfig)
 let committed=false
 try{
   await admin.connect();await verifyLogin(admin,owner)
   await admin.query('BEGIN')
   const verify=await admin.query("SELECT (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())=$1 AS owner, to_regnamespace('movil_flow_fixture') IS NULL AS schema_empty, NOT EXISTS(SELECT FROM pg_roles WHERE rolname=ANY($2::text[])) AS roles_empty, (SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname=current_user) AS can_create_roles",[owner,[group,login]])
   const pre=verify.rows[0]
   if(!pre?.owner||!pre.schema_empty||!pre.roles_empty||!pre.can_create_roles)fail('FIXTURE_INSTALL_PREFLIGHT_BLOCKED')
   await admin.query(schema.replace(/^\uFEFF/,''))
   await admin.query(grants.replace(/^\uFEFF/,'').replaceAll(":'fixture_case_ref'","'"+env.CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF+"'"))
   const verifier=scram(loginConfig.password)
   // The statement contains a SCRAM verifier, never the plain LOGIN secret.
   await admin.query("CREATE ROLE "+login+" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+verifier+"'")
   await admin.query("GRANT "+group+" TO "+login+" WITH INHERIT FALSE, SET TRUE")
   // Bare schema USAGE does not grant table or sequence access. Block CREATE,
   // data privileges and executable SECURITY DEFINER routines in existing app schemas.
   // Do not revoke rights on existing production objects.
   const rights=await admin.query(`WITH principals AS (SELECT unnest($1::text[]) AS role), app AS
     (SELECT oid,nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('information_schema','movil_flow_fixture'))
     SELECT EXISTS(SELECT 1 FROM principals p CROSS JOIN app WHERE
       has_schema_privilege(p.role,app.oid,'CREATE')) AS schema_grant,
     EXISTS(SELECT 1 FROM principals p CROSS JOIN app JOIN pg_class c ON c.relnamespace=app.oid
       WHERE c.relkind IN ('r','p','v','m','f') AND
        (has_table_privilege(p.role,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
         has_any_column_privilege(p.role,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS relation_grant,
     EXISTS(SELECT 1 FROM principals p CROSS JOIN app JOIN pg_class c ON c.relnamespace=app.oid
       WHERE c.relkind='S' AND has_sequence_privilege(p.role,c.oid,'USAGE,SELECT,UPDATE')) AS sequence_grant,
     EXISTS(SELECT 1 FROM principals p CROSS JOIN app JOIN pg_proc f ON f.pronamespace=app.oid
       WHERE f.prosecdef AND has_function_privilege(p.role,f.oid,'EXECUTE')) AS routine_grant`,[[group,login]])
   const access=rights.rows[0]
   if(schemaOnly&&(!access||access.schema_grant||access.relation_grant||access.sequence_grant||access.routine_grant))
     fail('FIXTURE_INSTALL_NONFIXTURE_ACCESS_BLOCKED')
   const post=await admin.query("SELECT count(*)::int AS count,(SELECT relrowsecurity AND relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='movil_flow_fixture' AND c.relname='attempt') AS rls, (SELECT count(*)::int FROM movil_flow_fixture.encryption_registration) AS registration_count, (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='movil_flow_fixture' AND c.relname='encryption_registration') AS registration_rls FROM movil_flow_fixture.attempt")
   if(post.rows[0]?.count!==0||post.rows[0].rls!==true||post.rows[0].registration_count!==0||post.rows[0].registration_rls!==true)fail('FIXTURE_INSTALL_POSTFLIGHT_BLOCKED')
   await admin.query('COMMIT');committed=true
 }catch(e){
   if(!committed)await admin.query('ROLLBACK').catch(()=>undefined)
   throw Error(committed?'FIXTURE_INSTALL_COMMITTED_REVIEW_REQUIRED':e?.message==='FIXTURE_INSTALL_NONFIXTURE_ACCESS_BLOCKED'?'FIXTURE_INSTALL_NONFIXTURE_ACCESS_BLOCKED':'FIXTURE_INSTALL_ROLLED_BACK_OR_NOT_STARTED')
 }finally{await admin.end().catch(()=>undefined)}
 const runtime=new Client(loginConfig)
 try{
   await runtime.connect();await verifyLogin(runtime,login)
   await runtime.query('SET ROLE '+group)
   const proof=await runtime.query("SELECT current_user=$1 AS role,row_security_active('movil_flow_fixture.attempt'::regclass) AS rls,has_table_privilege('movil_flow_fixture.attempt','SELECT') AS can_select,has_table_privilege('movil_flow_fixture.attempt','DELETE') AS can_delete,has_table_privilege('movil_flow_fixture.attempt','TRUNCATE') AS can_truncate,row_security_active('movil_flow_fixture.encryption_registration'::regclass) AS registration_rls, has_table_privilege('movil_flow_fixture.encryption_registration','DELETE,TRUNCATE') AS registration_unsafe, has_table_privilege('movil_flow_fixture.encryption_registration','SELECT') AS registration_read",[group])
   if(!proof.rows[0]?.role||!proof.rows[0].rls||!proof.rows[0].can_select||proof.rows[0].can_delete||proof.rows[0].can_truncate||proof.rows[0].registration_rls!==true||proof.rows[0].registration_unsafe||proof.rows[0].registration_read!==true)
     fail('FIXTURE_INSTALL_RUNTIME_BLOCKED')
   console.log(JSON.stringify({fixtureSchemaInstalled:true,dedicatedRuntimeVerified:true,tlsVerified:true,rlsVerified:true,recordsBeforeActivation:0,manifest,gatesOff:true}))
 }catch{fail('FIXTURE_INSTALL_COMMITTED_REVIEW_REQUIRED')}
 finally{await runtime.end().catch(()=>undefined)}
}
if(env.CRM_WHATSAPP_FLOW_FIXTURE_SCHEMA_INSTALL_ENABLED==='true')run().catch(error=>{
 console.error(JSON.stringify({fixtureSchemaInstalled:false,code:typeof error?.message==='string'&&/^FIXTURE_INSTALL_[A-Z_]+$/.test(error.message)?error.message:'FIXTURE_INSTALL_BLOCKED'}))
 process.exitCode=1
})
else console.log(JSON.stringify({fixtureInstallSkipped:true}))
