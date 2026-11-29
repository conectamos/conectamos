import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createJiti} from 'jiti';
import {fixture,root,scope,admin,advisor,other,auditor,directAuditor,templates,adapter,createCrmStore} from './crm-test-helpers.mjs';
import {verifyCrmSchema} from '../scripts/verify-crm-schema.mjs';
import {modules} from './invoice-payments-test-helpers.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createCrmMessaging}=await jiti.import('../lib/crm-messaging.ts');
const personal={phone:'573470000001',name:'Cliente eliminable QA',text:'Consulta privada borrable QA',note:'Nota privada borrable QA',task:'Tarea privada borrable QA',file:'documento-privado-QA.pdf',alias:'CO.DELETE1234567890'};
const pdf=Buffer.from('%PDF-1.7\nContenido privado borrable QA\n%%EOF\n');
const children=['CrmMessage','CrmReply','CrmNote','CrmTask','CrmResponseSample','CrmContactAlias'];
const deletion=(c,overrides={})=>({version:c.version,requestId:randomUUID(),confirmation:'ELIMINAR',...overrides});
const filters={search:'',filter:'all',page:1};
const fingerprint=wamid=>createHash('sha256').update(`${scope.wabaId}:${scope.phoneNumberId}`).update('\0').update(wamid).digest('hex');
async function childState(f,id){const state={};for(const table of children)state[table]=(await f.db.query(`SELECT * FROM "${table}" WHERE "conversationId"=$1 ORDER BY ${table==='CrmContactAlias'?'"contactId"':'id'}`,[id])).rows;return state;}
async function enqueue(f,c,input={}){return f.store.queueReply(advisor,c.id,{version:(await f.store.detail(advisor,c.id)).conversation.version,requestId:randomUUID(),text:'Respuesta privada borrable QA',...input});}
async function accept(f,row){const claim=await f.store.claimReply(advisor,row.conversationId,row.requestId);await f.store.beforeSend(advisor,row.id,claim.reply.leaseToken);await f.store.acceptReply(row.id,claim.reply.leaseToken,`wamid.delete_${row.id}`);return row;}
async function setup(t,{rich=false}={}){
  const f=await fixture(t);await f.connect(advisor);
  const incoming=f.inbound(personal.phone,{name:personal.name,text:personal.text,userId:personal.alias});await f.ingest([incoming]);
  const pending=(await f.list()).conversations[0];await f.act(admin,pending.id,'assign',{profileId:advisor.profileId});
  let c=(await f.store.detail(advisor,pending.id)).conversation,document=null,template=null,echo=null;
  if(rich){
    await f.act(advisor,c.id,'note',{text:personal.note});await f.act(advisor,c.id,'task',{text:personal.task,dueAt:'2026-11-29T15:00:00Z'});
    // Historical free-form labels remain erasable after catalog-backed tagging.
    await f.db.query(`UPDATE "CrmConversation" SET tags=$2::text[] WHERE id=$1`,[c.id,['Etiqueta privada QA']]);await f.act(advisor,c.id,'stage',{stage:'en_estudio_credito'});
    document=await accept(f,await enqueue(f,c,{text:'Descripción privada borrable QA',attachment:{kind:'document',mimeType:'application/pdf',fileName:personal.file,bytes:pdf,size:pdf.length,sha256:createHash('sha256').update(pdf).digest('hex')}}));
    const definition=templates.readMetaManualTemplate({id:'77000000000001',name:'seguimiento_privado_qa',status:'APPROVED',category:'UTILITY',language:'es',components:[{type:'BODY',text:'Hola {{1}}\nAsesor: {{2}}'}]});
    const snapshot={definition,parameters:{'body:1':personal.name,'body:2':advisor.name}};
    template=await accept(f,await enqueue(f,c,{text:templates.compileMetaTemplate(snapshot).text,template:snapshot}));
    echo={...f.inbound(personal.phone,{text:'Mensaje móvil privado borrable QA',userId:personal.alias}),id:'wamid.delete_echo_qa',to:personal.phone,name:null};
    await f.ingest([],{echoes:[echo]});c=(await f.store.detail(advisor,c.id)).conversation;
  }
  return {f,c,incoming,document,template,echo};
}
async function integrity(f){return {
  verified:await verifyCrmSchema(f.db),
  constraints:(await f.db.query(`SELECT c.conname,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname LIKE 'Crm%' ORDER BY c.conname`)).rows,
  triggers:(await f.db.query(`SELECT t.tgname,t.tgenabled,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relname LIKE 'Crm%' AND NOT t.tgisinternal ORDER BY t.tgname`)).rows,
};}

test('permanent deletion removes all customer content and durable bytes while preserving immutable audit and schema protections',async t=>{
  const {f,c,document}=await setup(t,{rich:true});
  await f.ingest([f.inbound('573470000002',{name:'Cliente conservado QA'})]);
  const before=await childState(f,c.id),schema=await integrity(f),auditBefore=(await f.db.query(`SELECT * FROM "CrmAudit" WHERE "conversationId"=$1 ORDER BY id`,[c.id])).rows;
  for(const table of children)assert.ok(before[table].length>0,`${table} has real fixture data before deletion`);
  assert.ok(before.CrmReply.some(row=>row.template));assert.ok(before.CrmMessage.some(row=>row.attachmentBytes));
  const ids=before.CrmMessage.map(row=>row.wamid).filter(Boolean),input=deletion(c);
  assert.deepEqual(await f.store.deleteConversation(auditor,c.id,input),{ok:true,deleted:true});
  const after=await childState(f,c.id);for(const table of children)assert.deepEqual(after[table],[],`${table} is physically erased`);
  const tombstone=(await f.db.query(`SELECT * FROM "CrmConversation" WHERE id=$1`,[c.id])).rows[0];
  assert.ok(tombstone.deletedAt);assert.equal(tombstone.phone,null);assert.notEqual(tombstone.contactId,personal.phone);assert.notEqual(tombstone.name,personal.name);
  assert.equal(tombstone.assigneeProfileId,null);assert.equal(tombstone.assigneeName,null);assert.deepEqual(tombstone.tags,[]);
  const audits=(await f.db.query(`SELECT * FROM "CrmAudit" WHERE "conversationId"=$1 ORDER BY id`,[c.id])).rows;
  assert.deepEqual(audits.slice(0,auditBefore.length),auditBefore);assert.ok(audits.length>auditBefore.length);
  const suppressed=(await f.db.query(`SELECT * FROM "CrmDeletedEvent" ORDER BY fingerprint`)).rows;
  assert.deepEqual(suppressed.map(row=>row.fingerprint).sort(),ids.map(fingerprint).sort());
  const retained=JSON.stringify({tombstone,audits,suppressed});
  for(const secret of [...Object.values(personal),pdf.toString(),...ids,advisor.name])assert.equal(retained.includes(secret),false,`retained records exclude ${secret}`);
  assert.deepEqual(await integrity(f),schema);
  await assert.rejects(f.db.query(`DELETE FROM "CrmAudit" WHERE "conversationId"=$1`,[c.id]));
  await assert.rejects(f.db.query(`UPDATE "CrmAudit" SET action='modified' WHERE "conversationId"=$1`,[c.id]));
  for(const actor of [admin,auditor,directAuditor,advisor,other]){
    await assert.rejects(f.store.detail(actor,c.id),{status:404});await assert.rejects(f.store.media(actor,c.id,document.messageId),{status:404});
    const inbox=await f.list(actor);assert.ok(inbox.conversations.every(row=>row.id!==c.id));
    const board=await f.store.board(actor,filters);assert.ok(board.columns.flatMap(row=>row.conversations).every(row=>row.id!==c.id));
  }
  assert.equal((await f.list()).total,1);assert.equal((await f.store.board(admin,filters)).totalAll,1);
  let network=0;const service=createCrmMessaging(f.store,{async downloadMedia(){network++;throw new Error('No provider call expected');}},scope);
  await assert.rejects(service.media(admin,c.id,document.messageId),{status:404});assert.equal(network,0);
});

test('deleted webhook messages, echoes and callbacks cannot resurrect history; a new message starts an unassigned empty history',async t=>{
  const {f,c,incoming,echo,document}=await setup(t,{rich:true});
  const event={id:`wamid.delete_${document.id}`,requestId:document.id,recipient:personal.phone,timestamp:f.now().toISOString(),status:'read',errorCodes:[]};
  await f.store.deleteConversation(admin,c.id,deletion(c));
  for(let i=0;i<2;i++)await f.ingest([incoming],{echoes:[echo],statuses:[event]});
  assert.equal((await f.list()).total,0);assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmMessage"`)).rows[0].n,0);
  f.advance(1000);const fresh=f.inbound(personal.phone,{name:'Contacto nuevo QA',text:'Consulta nueva sin historial',userId:personal.alias});await f.ingest([fresh]);
  const next=(await f.list()).conversations[0];assert.notEqual(next.id,c.id);assert.equal(next.status,'pending');assert.equal(next.assigneeProfileId,null);
  const detail=await f.store.detail(admin,next.id);assert.equal(detail.messages.length,1);assert.equal(detail.messages[0].text,fresh.text);assert.deepEqual(detail.notes,[]);assert.deepEqual(detail.tasks,[]);
  await f.ingest([incoming],{echoes:[echo],statuses:[event]});assert.equal((await f.store.detail(admin,next.id)).messages.length,1);
  const hashes=(await f.db.query(`SELECT fingerprint FROM "CrmDeletedEvent"`)).rows.map(row=>row.fingerprint);
  assert.ok(hashes.includes(fingerprint(incoming.id)));assert.equal(hashes.includes(createHash('sha256').update(`foreign-scope\0${incoming.id}`).digest('hex')),false);
});

test('a cross-conversation quote cannot poison suppression hashes or block another customer\'s callbacks and echoes',async t=>{
  const {f,c}=await setup(t),contact='573470000009';
  await f.ingest([f.inbound(contact)]);const pending=(await f.list()).conversations.find(row=>row.contactId===contact);
  await f.act(admin,pending.id,'assign',{profileId:advisor.profileId});const second=(await f.store.detail(advisor,pending.id)).conversation;
  const sent=await accept(f,await enqueue(f,second,{text:'Respuesta conservada de otro cliente'}));
  const secondWamid=`wamid.delete_${sent.id}`,futureEchoId='wamid.unrelated_future_echo';
  await f.ingest([f.inbound(personal.phone,{replyToId:secondWamid}),f.inbound(personal.phone,{replyToId:futureEchoId})]);
  await f.store.deleteConversation(admin,c.id,deletion((await f.store.detail(admin,c.id)).conversation));
  const hashes=(await f.db.query(`SELECT fingerprint FROM "CrmDeletedEvent"`)).rows.map(row=>row.fingerprint);
  assert.equal(hashes.includes(fingerprint(secondWamid)),false);assert.equal(hashes.includes(fingerprint(futureEchoId)),false);
  await f.ingest([],{statuses:[{id:secondWamid,requestId:sent.id,recipient:contact,timestamp:f.now().toISOString(),status:'read',errorCodes:[]}]});
  assert.equal((await f.store.getReply(advisor,second.id,sent.requestId)).status,'read');
  const echo={...f.inbound(contact,{text:'Mensaje móvil conservado de otro cliente'}),id:futureEchoId,to:contact,name:null};
  await f.ingest([],{echoes:[echo]});
  assert.equal((await f.db.query(`SELECT "conversationId" FROM "CrmMessage" WHERE wamid=$1`,[futureEchoId])).rows[0].conversationId,second.id);
  assert.equal((await f.store.detail(advisor,second.id)).messages.length,3);
});

test('matching delete retries are idempotent, stale versions conflict, and a different request cannot address the tombstone',async t=>{
  const {f,c,incoming}=await setup(t),input=deletion(c);
  const results=await Promise.all([f.store.deleteConversation(admin,c.id,input),f.store.deleteConversation(admin,c.id,input),f.ingest([incoming])]);
  assert.deepEqual(results.slice(0,2),[{ok:true,deleted:true},{ok:true,deleted:true}]);assert.equal((await f.list()).total,0);
  await assert.rejects(f.store.deleteConversation(admin,c.id,{...input,version:input.version+1}),{status:409});
  await assert.rejects(f.store.deleteConversation(admin,c.id,deletion(c)),{status:404});
  const next=f.inbound('573470000003');await f.ingest([next]);const active=(await f.list()).conversations[0],stale=deletion(active);
  await f.ingest([f.inbound(next.from)]);await assert.rejects(f.store.deleteConversation(admin,active.id,stale),{status:409});
  assert.equal((await f.store.detail(admin,active.id)).messages.length,2);
  await f.store.deleteConversation(admin,active.id,{...stale,version:(await f.store.detail(admin,active.id)).conversation.version});
});

test('ordinary mutations, deletion and tombstone retries lock the conversation before their shared request namespace',async t=>{
  const {f,c}=await setup(t),base=adapter(f.db),trace=[];
  const traced={...base,$transaction:run=>base.$transaction(tx=>run({$queryRawUnsafe:async(sql,...values)=>{trace.push({sql,values});return tx.$queryRawUnsafe(sql,...values);}}))};
  const store=createCrmStore(traced,{now:f.now,scope});
  function assertLockOrder(requestId){
    const chat=trace.findIndex(entry=>/FROM\s+"CrmConversation"/.test(entry.sql)&&/FOR UPDATE/.test(entry.sql));
    const ledger=trace.findIndex(entry=>entry.values[0]===`crm:${admin.key}:${requestId}`);
    assert.ok(chat>=0,'the conversation or its tombstone is locked');
    assert.ok(ledger>chat,'the shared request lock follows the conversation lock to prevent a cross-operation deadlock');
  }
  const stage={action:'stage',stage:'en_atencion',version:c.version,requestId:randomUUID()};
  await store.mutate(admin,c.id,stage);assertLockOrder(stage.requestId);
  const current=(await f.store.detail(admin,c.id)).conversation,input=deletion(current);trace.length=0;
  await store.deleteConversation(admin,c.id,input);assertLockOrder(input.requestId);trace.length=0;
  assert.deepEqual(await store.deleteConversation(admin,c.id,input),{ok:true,deleted:true});assertLockOrder(input.requestId);
});

test('database roles, not forged actor flags, restrict deletion to administrators and auditors',async t=>{
  const {f,c}=await setup(t);
  await assert.rejects(f.store.deleteConversation(advisor,c.id,deletion(c)),{status:403});
  await assert.rejects(f.store.deleteConversation({...advisor,central:true,role:'admin'},c.id,deletion(c)),{status:403});
  await assert.rejects(f.store.deleteConversation(admin,c.id,{...deletion(c),confirmation:'eliminar'}),{status:400});
  await assert.rejects(f.store.deleteConversation(admin,c.id,{...deletion(c),version:0}),{status:400});
  await assert.rejects(f.store.deleteConversation(admin,c.id,{...deletion(c),actorKey:admin.key}),{status:400});
  assert.ok((await f.store.detail(admin,c.id)).permissions.canDelete);assert.equal((await f.store.detail(advisor,c.id)).permissions.canDelete,false);
  await f.store.deleteConversation(directAuditor,c.id,deletion(c));assert.equal((await f.list()).total,0);
});

test('sending and uncertain attempts reject deletion without erasing data or poisoning the request ledger',async t=>{
  for(const status of ['sending','uncertain']){
    const {f,c}=await setup(t),reply=await enqueue(f,c),claim=await f.store.claimReply(advisor,c.id,reply.requestId);
    await f.store.beforeSend(advisor,reply.id,claim.reply.leaseToken);
    if(status==='uncertain')await f.store.failReply(reply.id,claim.reply.leaseToken,{code:'ACK_PENDING',uncertain:true});
    const input=deletion(c);await assert.rejects(f.store.deleteConversation(admin,c.id,input),{code:'DELETE_SEND_IN_PROGRESS'});
    assert.equal((await f.db.query(`SELECT status FROM "CrmReply" WHERE id=$1`,[reply.id])).rows[0].status,status);
    assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmDeletedEvent"`)).rows[0].n,0);assert.equal((await f.store.detail(admin,c.id)).messages.length,2);
    const callback={id:`wamid.resolve_${reply.id}`,requestId:reply.id,recipient:personal.phone,timestamp:f.now().toISOString(),status:'delivered',errorCodes:[]};
    await f.ingest([],{statuses:[callback]});await f.store.deleteConversation(admin,c.id,input);assert.equal((await f.list()).total,0);
  }
});

test('queued media and auxiliary leases are deleted atomically and every old preflight is revoked before any provider POST',async t=>{
  const {f,c}=await setup(t),bytes=Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00fixture');
  const row=await enqueue(f,c,{text:'',attachment:{kind:'audio',mimeType:'audio/mpeg',fileName:'privado.mp3',bytes,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}});
  const parent=await f.store.claimReply(advisor,c.id,row.requestId),signature=await f.store.claimReply(advisor,c.id,row.attachment.signatureRequestId);
  assert.equal(parent.claimed,true);assert.equal(signature.claimed,true);
  await f.store.deleteConversation(admin,c.id,deletion(c));
  await assert.rejects(f.store.beforeSend(advisor,row.id,parent.reply.leaseToken),{status:404});
  await assert.rejects(f.store.beforeSend(advisor,signature.reply.id,signature.reply.leaseToken),{status:404});
  await assert.rejects(f.store.setUploadedMedia(advisor,row.id,parent.reply.leaseToken,'88000000000001'),{status:404});
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmReply" WHERE "conversationId"=$1`,[c.id])).rows[0].n,0);
});

test('a failure during physical deletion rolls back content, suppression hashes, tombstone and request ledger together',async t=>{
  const {f,c}=await setup(t,{rich:true}),before=await childState(f,c.id),input=deletion(c);
  await f.db.exec(`CREATE FUNCTION reject_task_deletion_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled deletion rollback fixture'; END $$; CREATE TRIGGER reject_task_deletion_fixture BEFORE DELETE ON "CrmTask" FOR EACH ROW EXECUTE FUNCTION reject_task_deletion_fixture();`);
  const schema=await integrity(f);await assert.rejects(f.store.deleteConversation(admin,c.id,input));
  assert.deepEqual(await childState(f,c.id),before);assert.deepEqual(await integrity(f),schema);
  assert.equal((await f.db.query(`SELECT "deletedAt" FROM "CrmConversation" WHERE id=$1`,[c.id])).rows[0].deletedAt,null);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmDeletedEvent"`)).rows[0].n,0);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmRequest" WHERE "actorKey"=$1 AND "requestId"=$2`,[admin.key,input.requestId])).rows[0].n,0);
  await f.db.exec(`DROP TRIGGER reject_task_deletion_fixture ON "CrmTask"; DROP FUNCTION reject_task_deletion_fixture();`);
  await f.store.deleteConversation(admin,c.id,input);assert.equal((await f.list()).total,0);
});

const apiId='11111111-1111-4111-8111-111111111111',apiRequestId='22222222-2222-4222-8222-222222222222';
const apiAdmin={id:1,sedeId:1,nombre:'Administración QA',activo:true,rolNombre:'ADMIN',perfilTipo:'ADMINISTRADOR',perfilId:13,sessionKey:'private-delete-session'};
const apiAdvisor={...apiAdmin,id:2,perfilTipo:'VENDEDOR',perfilId:10},apiAuditor={...apiAdmin,id:3,rolNombre:'AUDITOR',perfilTipo:'AUDITOR',perfilId:14};
function api(session){const calls=[];const loader=modules({},{session,mocks:{'server-only':{},'@/lib/crm-storage':{crmStore:{async deleteConversation(actor,id,input){calls.push({actor,id,input});return {ok:true,deleted:true};}}}}});return {calls,route:loader.load('app/api/crm/[id]/route.ts')};}
function request(body,origin='https://conectamos.test'){return new Request(`https://conectamos.test/api/crm/${apiId}`,{method:'DELETE',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json'},body:JSON.stringify(body)});}
const apiBody={version:2,requestId:apiRequestId,confirmation:'ELIMINAR'},context={params:Promise.resolve({id:apiId})};

test('DELETE route rejects missing sessions, advisor impersonation and foreign origins before mutation',async()=>{
  for(const session of [null,apiAdvisor,{...apiAdvisor,rolNombre:'AUDITOR'}]){
    const f=api(session),response=await f.route.DELETE(request(apiBody),context);assert.equal(response.status,session?403:401);assert.equal(f.calls.length,0);
  }
  const f=api(apiAdmin);assert.equal((await f.route.DELETE(request(apiBody,'https://foreign.test'),context)).status,403);assert.equal(f.calls.length,0);
});

test('DELETE route requires strict explicit confirmation and returns a private minimal receipt for authorized managers',async()=>{
  for(const session of [apiAdmin,apiAuditor]){
    const f=api(session);
    for(const body of [{...apiBody,confirmation:''},{...apiBody,confirmation:'eliminar'},{...apiBody,version:0},{...apiBody,actorKey:'other'},{...apiBody,requestId:'invalid'}]){
      assert.equal((await f.route.DELETE(request(body),context)).status,400);assert.equal(f.calls.length,0);
    }
    const response=await f.route.DELETE(request(apiBody),context);assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,deleted:true});
    assert.match(response.headers.get('cache-control'),/private, no-store/);assert.equal(f.calls[0].actor.profileId,session.perfilId);assert.deepEqual(f.calls[0].input,apiBody);
  }
});
