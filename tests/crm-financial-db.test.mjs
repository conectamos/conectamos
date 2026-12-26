import assert from 'node:assert/strict';
import {X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import pg from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {createJiti} from 'jiti';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createFinancialDatabaseConnection,financialDatabaseRoleIdentity,financialDatabaseStartupOptions}=await jiti.import('../lib/crm-financial-db.ts');
const accounts=[
  {kind:'runtime',login:'crm_financial_runtime_login',group:'crm_financial_runtime',urlKey:'CRM_FINANCIAL_DATABASE_URL',roleKey:'CRM_FINANCIAL_DATABASE_ROLE'},
  {kind:'webhook',login:'crm_financial_webhook_login',group:'crm_financial_webhook',urlKey:'CRM_FINANCIAL_WEBHOOK_DATABASE_URL',roleKey:'CRM_FINANCIAL_WEBHOOK_ROLE'},
  {kind:'authority',login:'crm_financial_authority_writer_login',group:'crm_financial_authority_writer',urlKey:'CRM_FINANCIAL_AUTHORITY_DATABASE_URL',roleKey:'CRM_FINANCIAL_AUTHORITY_ROLE'},
];

test('fixed Node PostgreSQL startup options select only each dedicated login group',()=>{
  for(const {kind,login,group} of accounts){
    assert.deepEqual(financialDatabaseRoleIdentity(kind),{sessionUser:login,currentUser:group});
    const options=financialDatabaseStartupOptions(kind);
    assert.equal(options,`-c role=${group}`);
    const client=new pg.Client({connectionString:`postgres://${login}:synthetic-only@127.0.0.1:1/fixture`,options});
    assert.equal(client.getStartupConf().user,login);assert.equal(client.getStartupConf().options,options);
  }
});

test('production connection keeps the pinned public CA, fixed role and rejects DSN options overrides',async t=>{
  let pem;
  try{pem=await readFile(new URL('../../conectamos-postgres-official-ca.pem',import.meta.url),'utf8');}
  catch(error){if(error.code==='ENOENT')return t.skip('Independent public CONECTAMOS CA fixture is absent.');throw error;}
  const cert=new X509Certificate(pem),now=new Date((Date.parse(cert.validFrom)+Date.parse(cert.validTo))/2);
  for(const {kind,login,group,urlKey,roleKey} of accounts){
    const synthetic=`postgres://${login}:synthetic-only@postgres.railway.internal:5432/fixture`;
    const env={[urlKey]:synthetic+'?sslmode=require',[roleKey]:login,CRM_FINANCIAL_PG_CA_PEM:pem};
    const config=createFinancialDatabaseConnection(env,kind,now);
    assert.ok(config);assert.equal(config.options,`-c role=${group}`);assert.equal(config.ssl.rejectUnauthorized,true);
    assert.equal(config.ssl.servername,'postgres.railway.internal');assert.equal(new X509Certificate(config.ssl.ca).fingerprint256,cert.fingerprint256);
    assert.equal(new URL(config.connectionString).search,'');
    assert.equal(createFinancialDatabaseConnection({...env,[urlKey]:synthetic+'?options=-c%20role%3Dpostgres'},kind,now),null);
    assert.equal(createFinancialDatabaseConnection({...env,[urlKey]:synthetic+'?sslmode=disable'},kind,now),null);
    assert.equal(createFinancialDatabaseConnection({...env,[roleKey]:group},kind,now),null);
    assert.equal(createFinancialDatabaseConnection({...env,[urlKey]:synthetic.replace(login,'other_login')},kind,now),null);
  }
});

test('optional disposable PostgreSQL 18: pg and PrismaPg activate the fixed groups on startup',async t=>{
  const port=Number(process.env.MFIN_ROLE_STARTUP_DISPOSABLE_PORT);
  if(!Number.isInteger(port)||port<49152||port>65535)return t.skip('No explicit disposable loopback fixture.');
  const {PrismaClient}=await jiti.import('../app/generated/prisma/client.ts');
  const identitySql=`SELECT session_user::text AS "sessionRole",current_user::text AS "currentRole",current_database()::text AS "database",
    (SELECT marker FROM public.mfin_role_fixture_marker) AS marker,
    pg_has_role(session_user,current_user,'MEMBER') AS member,pg_has_role(session_user,current_user,'USAGE') AS inherited,
    has_table_privilege(current_user,'public.mfin_role_fixture_registry','INSERT') AS registry_insert,
    has_table_privilege(current_user,'public.mfin_role_fixture_crm','SELECT,INSERT,UPDATE,DELETE') AS crm_access`;
  for(const {kind,login,group} of accounts){
    const connectionString=`postgres://${login}:mfin-disposable-role-password@127.0.0.1:${port}/mfin_role_fixture`;
    const config={connectionString,options:financialDatabaseStartupOptions(kind),connectionTimeoutMillis:3000};
    const expected={sessionRole:login,currentRole:group,database:'mfin_role_fixture',marker:'disposable-startup-fixture',member:true,inherited:false,registry_insert:kind==='authority',crm_access:false};
    const client=new pg.Client(config);try{await client.connect();assert.deepEqual((await client.query(identitySql)).rows,[expected]);
      await assert.rejects(client.query('SELECT marker FROM public.mfin_role_fixture_crm'),error=>error.code==='42501');
    }finally{await client.end();}
    const prisma=new PrismaClient({adapter:new PrismaPg(config)});
    try{assert.deepEqual(await prisma.$queryRawUnsafe(identitySql),[expected]);}finally{await prisma.$disconnect();}
  }
});
