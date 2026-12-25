import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { adapter, fixture, root, scope } from "./crm-test-helpers.mjs";

const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const auth=await jiti.import("../lib/crm-pilot-auth.ts");
const {readPilotSlots,pilotQuotaAvailable}=await jiti.import("../lib/crm-pilot-inbound.ts");
const {createCrmStore}=await jiti.import("../lib/crm-storage.ts");
const token="b".repeat(64);
const request=(secret=token)=>new Request("https://conectamos.app/api/movil-ai-pilot",{headers:{authorization:`Bearer ${secret}`}});

function envFor(ids,now=new Date()) { return {MOVIL_PILOT_ENABLED:"true",MOVIL_PILOT_SERVICE_TOKEN:token,MOVIL_PILOT_CONVERSATIONS:ids.join(","),
  MOVIL_PILOT_START_AT:new Date(now.getTime()-60_000).toISOString(),CRM_WHATSAPP_PHONE_NUMBER_ID:scope.phoneNumberId,
  CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:scope.wabaId,CRM_WHATSAPP_DISPLAY_PHONE:"+573000000099"}; }
function setEnv(t,env) { const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  t.after(()=>{for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;});
  Object.assign(process.env,env); }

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
