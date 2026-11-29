import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {fixture,scope,admin,advisor,other,auditor,directAuditor,core} from './crm-test-helpers.mjs';

const titles={nuevo_cliente:'Nuevo cliente',en_atencion:'En atención',en_estudio_credito:'En estudio de crédito',credito_aprobado:'Crédito aprobado',venta_realizada:'Venta realizada',seguimiento_pendiente:'Seguimiento pendiente',venta_no_concretada:'Venta no concretada'};
const stages=Object.keys(titles),filters=(values={})=>({search:'',filter:'all',page:1,...values});
const totals=(values={})=>Object.fromEntries(stages.map(stage=>[stage,values[stage]||0]));
const cards=board=>board.columns.flatMap(column=>column.conversations);
async function seed(f,definitions){
  const messages=definitions.map((row,i)=>f.inbound(row.phone||`5734700${String(i).padStart(5,'0')}`,{name:row.name||`Cliente ${i}`}));
  await f.store.ingest({scope,messages,statuses:[],ignored:0});
  const conversations=[];
  for(const [index,row] of definitions.entries()){
    const c=(await f.db.query(`SELECT id FROM "CrmConversation" WHERE "contactId"=$1`,[messages[index].from])).rows[0];
    if(row.owner)await f.act(admin,c.id,'assign',{profileId:row.owner.profileId});
    if(row.stage&&row.stage!=='nuevo_cliente')await f.act(admin,c.id,'stage',{stage:row.stage});
    // Existing historical labels are fixtures for filtering, not new financial tags.
    if(row.tags)await f.db.query(`UPDATE "CrmConversation" SET tags=$2::text[] WHERE id=$1`,[c.id,row.tags]);
    if(row.status==='closed')await f.act(admin,c.id,'status',{status:'closed'});
    conversations.push((await f.store.detail(admin,c.id)).conversation);
  }
  return conversations;
}
async function members(f){await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:true});await f.store.setAdvisor(admin,{profileId:other.profileId,enabled:true});}
function consistent(board,expected){
  assert.deepEqual(board.totals,totals(expected));assert.equal(board.totalAll,Object.values(board.totals).reduce((a,b)=>a+b,0));
  for(const column of board.columns){assert.equal(column.total,board.totals[column.stage]);assert.equal(column.title,titles[column.stage]);assert.ok(column.conversations.every(row=>row.stage===column.stage));}
}

test('board exposes all seven stages including empty columns and paginates each column beyond the inbox limit',async t=>{
  const f=await fixture(t),definitions=[...Array.from({length:45},()=>({})),{stage:'en_atencion'},{stage:'en_atencion'},{stage:'en_estudio_credito'}];
  const created=await seed(f,definitions);await f.db.query(`UPDATE "CrmConversation" SET "lastContactAt"=NULL WHERE id=$1`,[created[0].id]);
  const first=await f.store.board(admin,filters());assert.equal(first.schemaReady,true);assert.deepEqual(first.columns.map(row=>row.stage),stages);
  assert.equal(first.pageSize,20);consistent(first,{nuevo_cliente:45,en_atencion:2,en_estudio_credito:1});
  const initial=first.columns.find(row=>row.stage==='nuevo_cliente');assert.equal(initial.conversations.length,20);assert.equal(initial.page,1);assert.equal(initial.pageSize,20);
  const pages=[initial];for(const page of [2,3,4]){
    const board=await f.store.board(admin,filters({stage:'nuevo_cliente',page}));assert.equal(board.columns.length,1);consistent(board,first.totals);pages.push(board.columns[0]);
  }
  assert.deepEqual(pages.map(page=>page.conversations.length),[20,20,5,0]);
  const ordered=pages.flatMap(page=>page.conversations.map(row=>row.id)),expected=(await f.db.query(`SELECT id FROM "CrmConversation" WHERE stage='nuevo_cliente' ORDER BY "lastContactAt" DESC NULLS LAST,id`)).rows.map(row=>row.id);
  assert.equal(new Set(ordered).size,45);assert.deepEqual(ordered,expected);assert.equal(ordered.at(-1),created[0].id);
  const empty=await f.store.board(admin,filters({stage:'venta_realizada',page:1}));assert.equal(empty.columns[0].conversations.length,0);assert.equal(empty.totalAll,48);
  await assert.rejects(f.store.board(admin,filters({page:2})),{status:400});
  const encoded=JSON.stringify(first);for(const privateField of ['sessionKey','leaseToken','phoneNumberId','wabaId','attachmentBytes'])assert.equal(encoded.includes(privateField),false);
});

test('column cards and counts share the same actor scope, including manager filters and forbidden foreign advisor filters',async t=>{
  const f=await fixture(t);await members(f);
  const created=await seed(f,[{owner:advisor},{owner:advisor,stage:'en_atencion'},{owner:advisor,stage:'venta_realizada'},{owner:other,stage:'en_atencion'},{owner:other,stage:'en_estudio_credito'},{stage:'seguimiento_pendiente'},{stage:'seguimiento_pendiente'}]);
  const mine=await f.store.board(advisor,filters());consistent(mine,{nuevo_cliente:1,en_atencion:1,venta_realizada:1});assert.equal(mine.totalAll,3);
  assert.deepEqual(cards(mine).map(row=>row.id).sort(),created.slice(0,3).map(row=>row.id).sort());
  const theirs=await f.store.board(other,filters());consistent(theirs,{en_atencion:1,en_estudio_credito:1});
  for(const actor of [admin,auditor,directAuditor]){
    const all=await f.store.board(actor,filters());consistent(all,{nuevo_cliente:1,en_atencion:2,venta_realizada:1,en_estudio_credito:1,seguimiento_pendiente:2});
    const selected=await f.store.board(actor,filters({assigneeProfileId:advisor.profileId,stage:'en_atencion'}));consistent(selected,mine.totals);assert.equal(selected.columns.length,1);assert.equal(selected.columns[0].conversations[0].id,created[1].id);
  }
  await assert.rejects(f.store.board(advisor,filters({assigneeProfileId:other.profileId})),{status:403});
  const absent=await f.store.board(advisor,filters({stage:'credito_aprobado'}));assert.equal(absent.columns[0].total,0);assert.equal(absent.totalAll,3);
});

test('search, literal wildcard characters, tags and conversation status filter totals without mixing commercial stages',async t=>{
  const f=await fixture(t);await members(f);
  const created=await seed(f,[{owner:advisor,name:'Cliente 100% real',tags:['VIP']},{owner:advisor,name:'Otro caso',stage:'venta_realizada',status:'closed',tags:['VIP']},{name:'Sin responsable',stage:'credito_aprobado'},{owner:other,name:'Contiene_guion',stage:'en_atencion'}]);
  consistent(await f.store.board(admin,filters({search:'%'})),{nuevo_cliente:1});
  consistent(await f.store.board(admin,filters({search:'_'})),{en_atencion:1});
  consistent(await f.store.board(admin,filters({search:'real',tag:'VIP'})),{nuevo_cliente:1});
  consistent(await f.store.board(admin,filters({tag:'VIP'})),{nuevo_cliente:1,venta_realizada:1});
  consistent(await f.store.board(admin,filters({filter:'closed'})),{venta_realizada:1});
  consistent(await f.store.board(admin,filters({filter:'open'})),{nuevo_cliente:1,en_atencion:1});
  consistent(await f.store.board(admin,filters({filter:'unassigned'})),{credito_aprobado:1});
  consistent(await f.store.board(advisor,filters({filter:'mine'})),{nuevo_cliente:1,venta_realizada:1});
  consistent(await f.store.board(admin,filters({filter:'unanswered'})),{nuevo_cliente:1,en_atencion:1,venta_realizada:1,credito_aprobado:1});
  const row=created[0],reply=await f.store.queueReply(advisor,row.id,{requestId:randomUUID(),version:row.version,text:'Atención real'}),claim=await f.store.claimReply(advisor,row.id,reply.requestId);
  await f.store.beforeSend(advisor,reply.id,claim.reply.leaseToken);await f.store.acceptReply(reply.id,claim.reply.leaseToken,'wamid.board_attended');
  consistent(await f.store.board(admin,filters({filter:'attended'})),{nuevo_cliente:1});
  assert.throws(()=>core.parseCrmFilters(new URLSearchParams('archived=true')));
});

test('stage movement uses optimistic versions and request idempotency, preserves ownership/status and never creates an assignment',async t=>{
  const f=await fixture(t);await members(f);const [row,pending]=await seed(f,[{owner:advisor},{}]);
  const card=cards(await f.store.board(advisor,filters())).find(c=>c.id===row.id),request={action:'stage',stage:'en_atencion',version:card.version,requestId:randomUUID()};
  await f.store.mutate(advisor,row.id,request);await f.store.mutate(advisor,row.id,request);
  const changed=(await f.store.detail(advisor,row.id)).conversation;assert.equal(changed.version,card.version+1);assert.equal(changed.status,'open');assert.equal(changed.assigneeProfileId,advisor.profileId);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmAudit" WHERE "conversationId"=$1 AND action='CONVERSATION_STAGE'`,[row.id])).rows[0].n,1);
  const outcomes=await Promise.allSettled(['en_estudio_credito','seguimiento_pendiente'].map(stage=>f.store.mutate(advisor,row.id,{action:'stage',stage,version:changed.version,requestId:randomUUID()})));
  assert.equal(outcomes.filter(item=>item.status==='fulfilled').length,1);assert.equal(outcomes.filter(item=>item.status==='rejected'&&item.reason.status===409).length,1);
  await f.act(auditor,row.id,'assign',{profileId:other.profileId});
  await assert.rejects(f.store.mutate(advisor,row.id,{action:'stage',stage:'venta_realizada',version:changed.version,requestId:randomUUID()}),{status:404});
  await assert.rejects(f.store.mutate(auditor,row.id,{action:'stage',stage:'venta_realizada',version:card.version,requestId:randomUUID()}),{status:409});
  await f.act(auditor,pending.id,'stage',{stage:'credito_aprobado'});
  const untouched=(await f.store.detail(admin,pending.id)).conversation;assert.equal(untouched.status,'pending');assert.equal(untouched.assigneeProfileId,null);
  consistent(await f.store.board(admin,filters()),{[(await f.store.detail(other,row.id)).conversation.stage]:1,credito_aprobado:1});
});

test('retired advisors can read only their closed historical board cards and cannot move them',async t=>{
  const f=await fixture(t);await members(f);const [open,closed]=await seed(f,[{owner:advisor,stage:'en_atencion'},{owner:advisor,stage:'venta_realizada',status:'closed'}]);
  await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:false});
  const history=await f.store.board(advisor,filters());consistent(history,{venta_realizada:1});assert.equal(cards(history)[0].id,closed.id);
  await assert.rejects(f.store.mutate(advisor,closed.id,{action:'stage',stage:'seguimiento_pendiente',version:cards(history)[0].version,requestId:randomUUID()}),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  assert.equal((await f.store.detail(admin,open.id)).conversation.assigneeProfileId,null);
  f.advance(1000);await f.store.ingest({scope,messages:[f.inbound(closed.contactId)],statuses:[],ignored:0});
  consistent(await f.store.board(advisor,filters()),{});const manager=await f.store.board(auditor,filters());assert.equal(manager.totalAll,2);
  assert.ok(cards(manager).every(row=>row.assigneeProfileId===null&&row.status==='pending'));
});

test('board revalidates database role, profile session and sede membership instead of stale actor flags',async t=>{
  const f=await fixture(t);await members(f);await seed(f,[{owner:advisor},{owner:other}]);
  await assert.rejects(f.store.board({...advisor,central:true,role:'admin'},filters()),{status:403});
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replaced-session' WHERE id=$1`,[advisor.profileId]);
  await assert.rejects(f.store.board(advisor,filters()),{status:401});
  await f.db.query(`DELETE FROM "PerfilVendedorSede" WHERE "perfilVendedorId"=$1`,[other.profileId]);
  await assert.rejects(f.store.board(other,filters()),{status:403});
  assert.equal((await f.store.board(admin,filters())).totalAll,2);
});
