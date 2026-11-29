import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {PGlite} from '@electric-sql/pglite';
import {fixture,admin,auditor,createCrmStore,scope} from './crm-test-helpers.mjs';

// Run the installed production decoder against real PostgreSQL result OIDs.
// The Pool's I/O is relayed into the isolated engine: no socket, credentials,
// external database or provider request is used by these regressions.
async function prismaQuery(database,sql,args=[],seen=[]){
  const pool=new pg.Pool();let driver;
  pool.query=async query=>{
    const result=await database.query(query.text,query.values,{rowMode:'array'});
    seen.push(result.fields.map(field=>field.dataTypeID));
    return {...result,rowCount:result.affectedRows??result.rows.length};
  };
  try{
    driver=await new PrismaPg(pool).connect();
    return await driver.queryRaw({sql,args,argTypes:args.map(()=>({scalarType:'string',arity:'scalar',dbType:'TEXT'}))});
  }finally{await driver?.dispose();await pool.end();}
}

function decoderDatabase(database,{legacy=false,seen=[],queries=[]}={}){
  const wrap=target=>({$queryRawUnsafe:async(sql,...args)=>{
    if(/^SELECT\s+pg_notify\(/i.test(sql.trim())){
      const actual=legacy?sql.replace(/::text\s+AS\s+notified\s*$/i,''):sql;
      queries.push(actual);
      const result=await prismaQuery(target,actual,args,seen);
      return result.rows.map(row=>Object.fromEntries(result.columnNames.map((name,index)=>[name,row[index]])));
    }
    return (await target.query(sql,args)).rows;
  }});
  return {...wrap(database),$transaction:fn=>database.transaction(tx=>fn(wrap(tx)))};
}

const unsupportedVoid=error=>error?.cause?.kind==='UnsupportedNativeDataType'&&error.cause.type==='void';

test('the production Prisma decoder rejects pg_notify void and accepts the same notification cast to text',async t=>{
  const database=new PGlite();t.after(()=>database.close());
  const seen=[],notifications=[];await database.listen('crm_raw_notification_test',payload=>notifications.push(payload));
  await assert.rejects(prismaQuery(database,"SELECT pg_notify('crm_raw_notification_test','legacy')",[],seen),unsupportedVoid);
  assert.deepEqual(seen[0],[2278]);
  const result=await prismaQuery(database,"SELECT pg_notify('crm_raw_notification_test','supported')::text AS notified",[],seen);
  assert.deepEqual(seen[1],[25]);assert.deepEqual(result.columnNames,['notified']);assert.deepEqual(result.rows,[['']]);
  assert.ok(notifications.includes('supported'));
});

test('an unsupported notification rolls the personal read marker back; the patched store commits, emits and remains idempotent',async t=>{
  const f=await fixture(t);await f.ingest([f.inbound()]);
  const conversation=(await f.list()).conversations[0],before=await f.store.detail(admin,conversation.id);
  const timeline=(await f.db.query('SELECT version,"lastContactAt","waitingSince","updatedAt" FROM "CrmConversation" WHERE id=$1',[conversation.id])).rows[0];
  const notifications=[];await f.db.listen('conectamos_crm_changes',payload=>notifications.push(JSON.parse(payload)));
  const legacySeen=[],legacyQueries=[],legacy=createCrmStore(decoderDatabase(f.db,{legacy:true,seen:legacySeen,queries:legacyQueries}),{now:f.now,scope});
  await assert.rejects(legacy.markRead(admin,conversation.id,before.readThrough),unsupportedVoid);
  assert.equal(legacyQueries.length,1);assert.deepEqual(legacySeen,[[2278]]);
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM "CrmReadState"')).rows[0].n,0);
  assert.equal((await f.store.detail(admin,conversation.id)).conversation.unreadCount,1);assert.deepEqual(notifications,[]);

  const seen=[],queries=[],store=createCrmStore(decoderDatabase(f.db,{seen,queries}),{now:f.now,scope});
  assert.deepEqual(await store.markRead(admin,conversation.id,before.readThrough),{ok:true,unreadCount:0});
  assert.deepEqual(seen,[[25]]);assert.equal(queries.length,1);
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM "CrmReadState" WHERE "actorKey"=$1 AND "conversationId"=$2',[admin.key,conversation.id])).rows[0].n,1);
  assert.deepEqual(notifications,[{conversationId:conversation.id,previousProfileId:null,currentProfileId:null}]);
  assert.equal((await store.detail(admin,conversation.id)).conversation.unreadCount,0);
  assert.equal((await store.detail(auditor,conversation.id)).conversation.unreadCount,1);
  assert.deepEqual(await store.markRead(admin,conversation.id,before.readThrough),{ok:true,unreadCount:0});
  assert.equal(queries.length,1);assert.equal(notifications.length,1);
  assert.deepEqual((await f.db.query('SELECT version,"lastContactAt","waitingSince","updatedAt" FROM "CrmConversation" WHERE id=$1',[conversation.id])).rows[0],timeline);
});
