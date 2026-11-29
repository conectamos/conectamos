import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,admin,advisor,other,auditor,directAuditor} from './crm-test-helpers.mjs';

const sale='venta_realizada';
async function setup(t,definitions){
  const f=await fixture(t);
  for(const actor of [advisor,other])await f.store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});
  const messages=definitions.map((row,index)=>f.inbound(`5734800${String(index).padStart(5,'0')}`,{name:row.name||`Cliente sintético ${index}`}));
  await f.ingest(messages);
  const rows=[];
  // Explicit historical SQL fixtures exercise filtering, never automatic assignment.
  for(const [index,definition] of definitions.entries()){
    const owner=Object.hasOwn(definition,'owner')?definition.owner:advisor,status=definition.status||(owner?'open':'pending');
    const [row]=(await f.db.query(`UPDATE "CrmConversation" SET "assigneeProfileId"=$2,"assigneeName"=$3,"sedeId"=$4,status=$5,stage=$6,tags=$7::text[],"closedAt"=$8::timestamptz WHERE "contactId"=$1 RETURNING id,"contactId",stage,status`,
      [messages[index].from,owner?.profileId??null,owner?.name??null,owner?1:null,status,definition.stage||sale,definition.tags||[],status==='closed'?f.now():null])).rows;
    rows.push(row);
  }
  return {...f,rows};
}
const expectOther=(inbox,section,total)=>assert.deepEqual(inbox.otherSection,{section,total});

test('stage cross-section totals count all scoped matches before 40-row pagination and remain symmetric for managers and advisors',async t=>{
  const f=await setup(t,[
    ...Array.from({length:43},()=>({name:'Activa QA'})),...Array.from({length:47},()=>({name:'Cerrada QA',status:'closed'})),
    ...Array.from({length:4},()=>({name:'Activa QA',owner:other})),...Array.from({length:5},()=>({name:'Cerrada QA',owner:other,status:'closed'})),
    ...Array.from({length:3},()=>({stage:'en_atencion'})),
  ]);
  for(const [actor,active,closed] of [[advisor,43,47],[admin,47,52],[auditor,47,52],[directAuditor,47,52]]){
    const legacy=await f.list(actor);
    for(const [section,total,opposite] of [['active',active,closed],['closed',closed,active]]){
      const ids=[];
      for(const page of [1,2,3]){
        const inbox=await f.list(actor,{stage:sale,section,page});assert.equal(inbox.total,total);expectOther(inbox,section==='active'?'closed':'active',opposite);
        assert.equal(inbox.conversations.length,page===1?40:page===2?total-40:0);assert.deepEqual(inbox.metrics,legacy.metrics);
        assert.ok(inbox.conversations.every(row=>row.stage===sale&&(section==='closed'?row.status==='closed':row.status!=='closed')));
        if(!actor.central)assert.ok(inbox.conversations.every(row=>row.assigneeProfileId===advisor.profileId));
        ids.push(...inbox.conversations.map(row=>row.id));
      }
      assert.equal(ids.length,total);assert.equal(new Set(ids).size,total);
    }
    const emptyActive=await f.list(actor,{stage:sale,section:'active',search:'Cerrada QA'});assert.equal(emptyActive.total,0);expectOther(emptyActive,'closed',closed);assert.deepEqual(emptyActive.conversations,[]);
    const emptyClosed=await f.list(actor,{stage:sale,section:'closed',search:'Activa QA',page:8});assert.equal(emptyClosed.total,0);expectOther(emptyClosed,'active',active);
  }
});

test('cross-section availability is explicit zero and absent for legacy requests missing stage or section, with no board semantic change',async t=>{
  const f=await setup(t,[{},{status:'closed'}]);
  for(const filters of [{},{stage:sale},{section:'active'},{section:'closed'}])assert.equal((await f.list(admin,filters)).otherSection,null);
  const empty=await f.list(admin,{stage:'credito_aprobado',section:'active'});assert.equal(empty.total,0);expectOther(empty,'closed',0);
  const board=await f.store.board(admin,{search:'',filter:'all',page:1,stage:sale,section:'closed'});
  assert.equal(board.totalAll,2);assert.equal(board.columns[0].total,2);assert.deepEqual(new Set(board.columns[0].conversations.map(row=>row.status)),new Set(['open','closed']));
});

test('opposite counts preserve actor-specific unread, literal search, exact legacy tags and selected advisor intersections',async t=>{
  const name='Oferta 100%_exacta',tag=' Histórica ',f=await setup(t,[
    {name,tags:[tag]},{name,tags:[tag],status:'closed'},{name:'Oferta 100XXexacta',tags:[tag],status:'closed'},
    {name,tags:[tag],status:'closed',owner:other},{name,tags:[tag],status:'closed',stage:'venta_no_concretada'},
    {name,tags:['Otra'],status:'closed'},{name,tags:[tag]},{name,tags:[tag],owner:null},
  ]);
  const read=async(actor,index)=>{const detail=await f.store.detail(actor,f.rows[index].id);await f.store.markRead(actor,f.rows[index].id,detail.readThrough);};
  await read(admin,0);await read(admin,1);await read(advisor,0);
  const filters={stage:sale,section:'active',filter:'unread',search:'%',tag,assigneeProfileId:advisor.profileId};
  const manager=await f.list(admin,filters);assert.equal(manager.total,1);assert.equal(manager.conversations[0].id,f.rows[6].id);expectOther(manager,'closed',0);
  const mine=await f.list(advisor,filters);assert.equal(mine.total,1);expectOther(mine,'closed',1);
  const reversed=await f.list(advisor,{...filters,section:'closed',search:'_',page:2});assert.equal(reversed.total,1);assert.deepEqual(reversed.conversations,[]);expectOther(reversed,'active',1);
  const allOwners=await f.list(admin,{...filters,assigneeProfileId:undefined});assert.equal(allOwners.total,2);expectOther(allOwners,'closed',1);
  const unassigned=await f.list(auditor,{...filters,assigneeProfileId:undefined,filter:'unassigned'});assert.equal(unassigned.total,1);expectOther(unassigned,'closed',0);
  await assert.rejects(f.list(advisor,{...filters,assigneeProfileId:other.profileId}),{status:403});
  assert.equal((await f.list(admin,{...filters,tag:tag.trim()})).total,0);expectOther(await f.list(admin,{...filters,tag:tag.trim()}),'closed',0);
});

test('status filters are retained when examining the opposite section rather than silently widened or inverted',async t=>{
  const f=await setup(t,[{},{status:'closed'},{status:'closed',stage:'en_atencion'},{owner:null}]);
  const filters={stage:sale,section:'active',filter:'closed'};
  const closedOnly=await f.list(admin,filters);assert.equal(closedOnly.total,0);expectOther(closedOnly,'closed',1);
  const openOnly=await f.list(admin,{...filters,section:'closed',filter:'open'});assert.equal(openOnly.total,0);expectOther(openOnly,'active',1);
  const pending=await f.list(admin,{...filters,section:'closed',filter:'pending'});assert.equal(pending.total,0);expectOther(pending,'active',1);
  const attended=await f.list(admin,{...filters,filter:'attended'});assert.equal(attended.total,0);expectOther(attended,'closed',0);
});

test('retired advisors only learn about their retained closed history; reopening, deletion and revoked sessions cannot leak opposite chats',async t=>{
  const f=await setup(t,[{},{status:'closed'},{status:'closed'},{status:'closed',owner:other}]);
  await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:false});
  const active=await f.list(advisor,{stage:sale,section:'active'});assert.equal(active.total,0);expectOther(active,'closed',2);
  const closed=await f.list(advisor,{stage:sale,section:'closed'});assert.equal(closed.total,2);expectOther(closed,'active',0);
  assert.equal((await f.store.detail(advisor,f.rows[1].id)).permissions.manage,false);
  f.advance(1000);await f.ingest([f.inbound(f.rows[1].contactId,{text:'Nuevo contacto sintético'} )]);
  expectOther(await f.list(advisor,{stage:sale,section:'active'}),'closed',1);
  const detail=await f.store.detail(auditor,f.rows[2].id);
  await f.store.deleteConversation(auditor,f.rows[2].id,{version:detail.conversation.version,requestId:randomUUID(),confirmation:'ELIMINAR'});
  expectOther(await f.list(advisor,{stage:sale,section:'active'}),'closed',0);
  const all=await f.list(admin,{stage:sale,section:'active'});assert.equal(all.total,2);expectOther(all,'closed',1);
  await assert.rejects(f.list({...advisor,central:true,role:'admin'},{stage:sale,section:'active'}),{status:403});
  await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replaced-session' WHERE id=$1`,[advisor.profileId]);
  await assert.rejects(f.list(advisor,{stage:sale,section:'active'}),{status:401});
});
