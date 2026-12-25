import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { adapter, fixture, root, scope } from "./crm-test-helpers.mjs";

const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const auth=await jiti.import("../lib/crm-pilot-auth.ts");
const {readPilotSlots,pilotQuotaAvailable,pilotCustomerDailyLimit}=await jiti.import("../lib/crm-pilot-inbound.ts");
const {createCrmStore}=await jiti.import("../lib/crm-storage.ts");
const token="b".repeat(64);
const request=(secret=token)=>new Request("https://conectamos.app/api/movil-ai-pilot",{headers:{authorization:`Bearer ${secret}`}});

function envFor(ids,now=new Date()) { return {MOVIL_PILOT_ENABLED:"true",MOVIL_PILOT_SERVICE_TOKEN:token,MOVIL_PILOT_CONVERSATIONS:ids.join(","),
  MOVIL_PILOT_START_AT:new Date(now.getTime()-60_000).toISOString(),CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,
  CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,CRM_WHATSAPP_DISPLAY_PHONE:"+573000000099"}; }
function setEnv(t,env) { const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  t.after(()=>{for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;});
  Object.assign(process.env,env); }

const extensionFor=id=>createHash("sha256").update("2026-12-25:"+id.toLowerCase()).digest("hex");

test("daily exception matches one canonical conversation only on December 25 in Bogotá",t=>{
  const id=randomUUID(),start=new Date("2026-12-25T05:00:00.000Z"),end=new Date("2026-12-26T05:00:00.000Z");
  setEnv(t,{MOVIL_PILOT_DAY_EXTENSION_SHA256:""});
  delete process.env.MOVIL_PILOT_DAY_EXTENSION_SHA256;
  assert.equal(pilotCustomerDailyLimit(id,start),10);
  for(const invalid of ["",id,extensionFor(id).slice(0,63),"x".repeat(64),extensionFor(randomUUID())]){
    process.env.MOVIL_PILOT_DAY_EXTENSION_SHA256=invalid;
    assert.equal(pilotCustomerDailyLimit(id,start),10);
  }
  process.env.MOVIL_PILOT_DAY_EXTENSION_SHA256=extensionFor(id);
  assert.equal(pilotCustomerDailyLimit(id,new Date(+start-1)),10);
  assert.equal(pilotCustomerDailyLimit(id,start),18);
  assert.equal(pilotCustomerDailyLimit(id.toUpperCase(),new Date(+end-1)),18);
  assert.equal(pilotCustomerDailyLimit(randomUUID(),start),10);
  assert.equal(pilotCustomerDailyLimit(id,end),10);
});

test("daily quota keeps the 10/18 and global 50 boundaries, locks and excludes just the current reply",async t=>{
  const selected=randomUUID(),other=randomUUID(),now=new Date("2026-12-26T01:00:00.000Z");
  setEnv(t,{MOVIL_PILOT_DAY_EXTENSION_SHA256:extensionFor(selected)});
  const sql=new PGlite();
  t.after(()=>sql.close());
  await sql.exec(`CREATE TABLE "CrmReply"(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"actorKey" text,
    "conversationId" uuid,"createdAt" timestamptz,"sendStartedAt" timestamptz)`);
  const add=async(id,count,actor=auth.PILOT_ACTOR_KEY,created=now,sent=null)=>
    (await sql.query(`INSERT INTO "CrmReply" ("actorKey","conversationId","createdAt","sendStartedAt")
      SELECT $1,$2,$3,$4 FROM generate_series(1,$5::integer) RETURNING id`,[actor,id,created,sent,count])).rows[0].id;
  const queries=[],db={$queryRawUnsafe:async(query,...args)=>{
    queries.push(query);
    return (await sql.query(query,args)).rows;
  }};
  const yesterday=new Date("2026-12-25T04:59:59.999Z");
  await add(other,9);
  await add(other,1,"human");
  await add(other,1,auth.PILOT_ACTOR_KEY,yesterday);
  assert.equal(await pilotQuotaAvailable(db,other,now),true);
  const tenth=await add(other,1,auth.PILOT_ACTOR_KEY,yesterday,now);
  assert.equal(await pilotQuotaAvailable(db,other,now),false);
  await add(selected,10);
  assert.equal(await pilotQuotaAvailable(db,selected,now),true);
  await add(selected,7);
  assert.equal(await pilotQuotaAvailable(db,selected,now),true);
  const last=await add(selected,1);
  assert.equal(await pilotQuotaAvailable(db,selected,now),false);
  assert.equal(await pilotQuotaAvailable(db,selected,now,tenth),false);
  queries.length=0;
  assert.equal(await pilotQuotaAvailable(db,selected,now,last,true),true);
  assert.match(queries[0],/pg_advisory_xact_lock/);
  assert.match(queries[1],/FROM "CrmReply"/);
  const third=randomUUID();
  await add(third,1);
  await add(randomUUID(),10);
  await add(randomUUID(),10);
  assert.equal(await pilotQuotaAvailable(db,third,now),true);
  await add(third,1);
  assert.equal(await pilotQuotaAvailable(db,third,now),false);
});

test("slot projection reports the extended balance even without an eligible inbound and keeps held text private",async t=>{
  const ids=Array.from({length:5},()=>randomUUID()),now=new Date("2026-12-25T19:00:00.000Z");
  setEnv(t,{...envFor(ids,now),MOVIL_PILOT_DAY_EXTENSION_SHA256:extensionFor(ids[0]),MOVIL_PILOT_PAUSED_CONVERSATIONS:""});
  const config=auth.readPilotConfig(now);
  const messageId=randomUUID();
  let customer=10,total=25,inbound=false,hold=false;
  const db={$queryRawUnsafe:async(query,id)=>{
    if(query.includes('FROM "CrmConversation"'))return [{id,version:2,status:"open",lastInboundAt:now,hold,
      inboundId:inbound?messageId:null,inboundAt:inbound?now:null,inboundWamid:inbound?"wamid.fixture":null,
      inboundText:"Consulta ficticia",outboundId:null,outboundAt:null}];
    assert.match(query,/FROM "CrmReply"/);
    return [{total,customer}];
  }};
  const read=async()=>(await readPilotSlots(config,now,db)).find(slot=>slot.conversationId===ids[0]);
  const empty=await read();
  assert.equal(empty.canReply,false);
  assert.equal(empty.dailyLimit,18);
  assert.equal(empty.dailyRemaining,8);
  assert.equal(empty.text,"");
  inbound=true;
  const slots=await readPilotSlots(config,now,db);
  assert.deepEqual(slots.filter(slot=>slot.canReply).map(slot=>slot.conversationId),[ids[0]]);
  assert.ok(slots.filter(slot=>slot.conversationId!==ids[0]).every(slot=>!("dailyLimit" in slot)&&!("dailyRemaining" in slot)));
  hold=true;
  const held=await read();
  assert.equal(held.canReply,false);
  assert.equal(held.text,"");
  assert.equal(held.dailyRemaining,8);
  hold=false;
  customer=18;
  const exhausted=await read();
  assert.equal(exhausted.dailyRemaining,0);
  assert.equal(exhausted.canReply,false);
  assert.equal(exhausted.text,"");
  customer=10;
  total=49;
  assert.equal((await read()).dailyRemaining,1);
  total=50;
  assert.equal((await read()).dailyRemaining,0);
  assert.equal((await read()).canReply,false);
  total=9;
  assert.equal((await read()).canReply,false);
});

test("pilot authentication fails closed and strict configuration/intent only permits selected UUIDs",()=>{
  const ids=Array.from({length:5},()=>randomUUID()),now=new Date(),env=envFor(ids,now);
  const config=auth.authorizePilot(request(),now,env);
  assert.deepEqual(config.ids,ids);
  assert.throws(()=>auth.authorizePilot(request("c".repeat(64)),now,env),{code:"PILOT_UNAUTHENTICATED"});
  assert.throws(()=>auth.authorizePilot(new Request("http://conectamos.app/api/movil-ai-pilot",{headers:{authorization:`Bearer ${token}`}}),now,env),{code:"PILOT_ORIGIN"});
  assert.throws(()=>auth.authorizePilot(request(),now,{...env,MOVIL_PILOT_ENABLED:"false"}),{code:"PILOT_DISABLED"});
  assert.throws(()=>auth.authorizePilot(request(),new Date(now.getTime()+8*86400000),env),{code:"PILOT_DISABLED"});
  assert.throws(()=>auth.authorizePilot(request(),now,{...env,MOVIL_PILOT_CONVERSATIONS:[...ids.slice(0,4),ids[0]].join(",")}),{code:"PILOT_DISABLED"});
  const intent={conversationId:ids[0],inboundMessageId:randomUUID(),version:1,requestId:randomUUID(),text:"Con gusto te oriento."};
  assert.deepEqual(auth.pilotIntent(intent,config),intent);
  assert.throws(()=>auth.pilotIntent({...intent,conversationId:randomUUID()},config),{code:"PILOT_SCOPE"});
  assert.throws(()=>auth.pilotIntent({...intent,extra:true},config));
  assert.throws(()=>auth.pilotIntent({...intent,text:"Envía tu contraseña."},config),{code:"PILOT_SENSITIVE_CONTENT"});
  assert.throws(()=>auth.pilotIntent(intent,{...config,paused:[ids[0]]}),{code:"PILOT_SCOPE"});
  assert.equal(auth.pilotHoldText("No autorizo más mensajes"),true);
  assert.equal(auth.pilotHoldText("¿Me cuentas sobre el equipo?"),false);
});

test("technical pilot scopes projection and durable responses; rechecks newer inbound, opt-out and quota",async t=>{
  const f=await fixture(t);f.advance(Date.now()-f.now().getTime());await f.refreshSessions();
  for(let i=1;i<=6;i++)await f.ingest([f.inbound(`57300000000${i}`)]);
  const all=(await f.list()).conversations.sort((a,b)=>a.contactId.localeCompare(b.contactId));
  assert.equal(all.length,6);
  const ids=all.slice(0,5).map(c=>c.id);setEnv(t,envFor(ids,f.now()));
  const db=adapter(f.db),pilot=createCrmStore(db,{now:f.now,scope,pilotOnly:true});
  const config=auth.readPilotConfig(f.now());
  const slots=await readPilotSlots(config,f.now(),db);
  assert.equal(slots.length,5);assert.equal(slots.every(s=>s.canReply&&s.messageId&&!Object.hasOwn(s,"phone")&&!Object.hasOwn(s,"name")),true);
  assert.ok(!slots.some(s=>s.conversationId===all[5].id));
  const pick=id=>slots.find(s=>s.conversationId===id);
  const intentOf=s=>auth.pilotIntent({conversationId:s.conversationId,inboundMessageId:s.messageId,version:s.version,requestId:randomUUID(),text:"Con gusto te oriento."},config);
  const queue=async intent=>{const actor=auth.createPilotActor(config,intent),input={requestId:intent.requestId,version:intent.version,text:intent.text,replyToMessageId:intent.inboundMessageId};
    return {actor,input,row:await pilot.queueReply(actor,intent.conversationId,input)};};
  const first=intentOf(pick(ids[0])),{actor,input,row}=await queue(first);
  assert.equal(row.actorKey,auth.PILOT_ACTOR_KEY);assert.equal(row.userId,0);assert.equal(row.profileId,null);
  assert.ok(row.text.startsWith(`${auth.PILOT_ACTOR_NAME}:\n`));
  await assert.rejects(f.store.queueReply(actor,first.conversationId,input));
  await assert.rejects(pilot.mutate(actor,first.conversationId,{action:"status",status:"closed",version:first.version,requestId:randomUUID()}),{code:"PILOT_SCOPE"});
  const claim=await pilot.claimReply(actor,first.conversationId,first.requestId);assert.equal(claim.claimed,true);
  await pilot.beforeSend(actor,row.id,claim.reply.leaseToken);
  const accepted=await pilot.acceptReply(row.id,claim.reply.leaseToken,"wamid.pilot_fixture_accepted");assert.equal(accepted.status,"accepted");
  assert.equal((await pilot.queueReply(actor,first.conversationId,input)).id,row.id);
  await assert.rejects(queue({...first,requestId:randomUUID()}));
  const after=(await readPilotSlots(config,f.now(),db)).find(s=>s.conversationId===ids[0]);
  assert.equal(after.canReply,false);assert.equal(after.text,"");assert.equal(after.lastOutboundRequestId,first.requestId);
  assert.equal(after.deliveryStatus,"accepted");

  const second=intentOf(pick(ids[1])),pending=await queue(second),lease=await pilot.claimReply(pending.actor,second.conversationId,second.requestId);
  f.advance(1000);await f.ingest([f.inbound(all[1].contactId,{text:"Otra consulta"})]);
  await assert.rejects(pilot.beforeSend(pending.actor,pending.row.id,lease.reply.leaseToken),error=>["VERSION_CONFLICT","PILOT_STALE_OR_BLOCKED"].includes(error.code));

  f.advance(1000);await f.ingest([f.inbound(all[2].contactId,{text:"No me escriban más."})]);
  f.advance(1000);await f.ingest([f.inbound(all[2].contactId,{text:"Gracias"})]);
  const blocked=(await readPilotSlots(config,f.now(),db)).find(s=>s.conversationId===ids[2]);
  assert.equal(blocked.canReply,false);assert.equal(blocked.text,"");
  assert.equal(await pilotQuotaAvailable(db,ids[0],f.now()),true);
  const audit=(await f.db.query(`SELECT "actorKey",action FROM "CrmAudit" WHERE "actorKey"=$1`,[auth.PILOT_ACTOR_KEY])).rows;
  assert.ok(audit.some(record=>record.action==="REPLY_ACCEPTED"));
});
