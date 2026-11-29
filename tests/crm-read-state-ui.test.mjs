import assert from 'node:assert/strict';
import test from 'node:test';
import {hookProbe,actors} from './helpers/crm-ui-harness.mjs';

const id='11111111-1111-4111-8111-111111111111',otherId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const boundary='44444444-4444-4444-8444-444444444444',newBoundary='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):typeof node==='string'||typeof node==='number'?String(node):'';
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

function setup({role='advisor',opened=true,filter='all',page=1,respond=()=>undefined}={}){
  const actor=actors[role],calls=[],listeners=new Map(),intervals=new Map(),cleanups=[];
  let visible=true,online=true,laidOut=true,timer=0;
  const makeDetail=(conversationId,name,unreadCount)=>({conversation:{id:conversationId,contactId:conversationId,phone:null,name,customName:null,status:'open',stage:'nuevo_cliente',channel:'whatsapp',assigneeProfileId:2,assigneeName:'Asesor de prueba',sedeId:1,version:4,tags:[],createdAt:'2026-11-28T16:00:00Z',updatedAt:'2026-11-28T17:00:00Z',lastInboundAt:'2026-11-28T17:00:00Z',lastContactAt:'2026-11-28T17:00:00Z',waitingSince:'2026-11-28T17:00:00Z',preview:'Mensaje sintético',unreadCount},messages:[{id:boundary,direction:'inbound',text:'Mensaje sintético',author:null,sentAt:'2026-11-28T17:00:00Z',deliveryStatus:'sent',deliveryError:null,canReplyTo:true}],readThrough:boundary,notes:[],tasks:[],permissions:{manage:true,assign:actor.central,canSend:false,canDelete:actor.central},messaging:{canReply:false,windowExpiresAt:null,reason:'Envío no usado en estas pruebas'},historyTruncated:false,notesTruncated:false,tasksTruncated:false});
  const server=new Map([[id,makeDetail(id,'Primer cliente sintético',1)],[otherId,makeDetail(otherId,'Segundo cliente sintético',0)]]);
  const inbox=(query=new URLSearchParams())=>{let conversations=[...server.values()].map(row=>({...row.conversation}));if(query.get('filter')==='unread')conversations=conversations.filter(row=>row.unreadCount>0);const currentPage=Number(query.get('page')||page),total=conversations.length;return {schemaReady:true,actor,conversations:conversations.slice((currentPage-1)*40,currentPage*40),total,page:currentPage,pageSize:40,metrics:{pending:0,open:2,closed:0,mine:2,unassigned:0,unanswered:2,unread:[...server.values()].filter(row=>row.conversation.unreadCount>0).length,attended:0,sales:0,conversion:0},team:[{profileId:actor.profileId,enabled:true,active:true}],advisorCandidates:[],tagOptions:[],tagOptionsError:null,quickReplies:[],integration:{configured:false,canSend:false,canTemplates:false,canAudio:false,message:'Prueba aislada'}};};
  const add=(name,callback)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(callback);};
  const remove=(name,callback)=>listeners.get(name)?.delete(callback);
  const p=hookProbe('app/dashboard/crm/workspace.tsx',{actor},{0:inbox(new URLSearchParams({filter,page:String(page)})),1:opened?structuredClone(server.get(id)):null,2:id,4:filter,7:page,10:false,11:!opened},{document:{get visibilityState(){return visible?'visible':'hidden';},addEventListener:add,removeEventListener:remove},window:{addEventListener:add,removeEventListener:remove},navigator:{get onLine(){return online;}},setInterval:(callback,ms)=>{const key=++timer;intervals.set(key,{callback,ms});return key;},clearInterval:key=>intervals.delete(key),sessionStorage:{getItem:()=>null},fetch:async(url,init={})=>{
    const request={url,...init,method:init.method||'GET'};calls.push(request);const parsed=new URL(url,'https://crm.test');
    const isRead=parsed.pathname.endsWith('/read'),requestedId=parsed.pathname.split('/')[3],marker=isRead?JSON.parse(request.body).readThrough:null;
    const base=isRead?{ok:true,unreadCount:0}:parsed.pathname==='/api/crm'?inbox(parsed.searchParams):structuredClone(server.get(requestedId));
    const result=Promise.resolve().then(()=>respond(request,structuredClone(base)));
    let abort;
    const value=await (isRead?Promise.race([result,new Promise((_,reject)=>{abort=()=>reject(new DOMException('Aborted','AbortError'));request.signal.addEventListener('abort',abort,{once:true});})]):result).finally(()=>{if(abort)request.signal.removeEventListener('abort',abort);});
    const body=value===undefined?base:value;
    if(isRead&&body?.ok===true&&Number.isSafeInteger(body.unreadCount)&&body.unreadCount>=0&&server.get(requestedId)?.readThrough===marker)server.get(requestedId).conversation.unreadCount=body.unreadCount;
    return body instanceof Response?body:Response.json(body);
  }},[{current:id}]);
  const render=()=>{p.tree();const log=p.nodes(node=>node.props?.role==='log')[0];if(log)log.props.ref.current={scrollHeight:1000,scrollTo(){},getClientRects:()=>laidOut?[{}]:[]};};
  const run=async(index,delay=5)=>{render();const cleanup=p.effects[index].callback();if(cleanup)cleanups.push(cleanup);await new Promise(resolve=>setTimeout(resolve,delay));await p.flush();render();};
  render();cleanups.push(p.effects[0].callback());
  return {...p,calls,server,id,otherId,render,runRead:()=>run(4),runDetail:()=>run(2),runList:()=>run(1,265),
    startRetry(){render();cleanups.push(p.effects[8].callback());},async retry(){[...intervals.values()].find(row=>row.ms===5000)?.callback();await p.flush();render();},
    async event(name){for(const callback of listeners.get(name)||[])callback();await p.flush();render();},
    visibility(value){visible=value;},online(value){online=value;},layout(value){laidOut=value;},
    select(conversationId){const name=server.get(conversationId).conversation.name;const button=p.nodes(node=>node.type==='button'&&typeof node.props?.['aria-pressed']==='boolean'&&text(node.props.children).includes(name))[0];assert.ok(button);button.props.onClick();render();},
    posts:()=>calls.filter(call=>call.method==='POST'&&call.url.endsWith('/read')),
    dispose(){for(const cleanup of cleanups.reverse())cleanup?.();},
  };
}

test('successful chat opening confirms read for every CRM role and immediately updates personal badges and counters',async()=>{
  for(const role of ['advisor','admin','auditor']){
    const p=setup({role,opened:false});try{
      assert.equal(p.posts().length,0);await p.runDetail();assert.equal(p.posts().length,0);await p.runRead();
      assert.equal(p.posts().length,1);assert.deepEqual(JSON.parse(p.posts()[0].body),{readThrough:boundary});
      assert.equal(p.states.get(1).conversation.unreadCount,0);assert.equal(p.states.get(0).conversations.find(row=>row.id===id).unreadCount,0);assert.equal(p.states.get(0).metrics.unread,0);
      assert.ok(p.states.get(1).conversation.waitingSince);p.startRetry();await p.retry();assert.equal(p.posts().length,1);
    }finally{p.dispose();}
  }
});

test('malformed success, network failure and hidden/unlaid-out chats never claim read and can recover without reopening',async()=>{
  for(const invalid of [null,{unreadCount:0},{ok:true,unreadCount:-1},{ok:true,unreadCount:0.5},new Error('Network fixture')]){
    let first=true;const p=setup({respond:request=>{if(request.method!=='POST')return;if(first){first=false;if(invalid instanceof Error)throw invalid;return invalid;}}});
    try{await p.runRead();assert.equal(p.states.get(1).conversation.unreadCount,1);assert.equal(p.states.get(0).metrics.unread,1);p.startRetry();await p.retry();assert.equal(p.posts().length,2);assert.equal(p.states.get(1).conversation.unreadCount,0);}finally{p.dispose();}
  }
  const p=setup();try{p.startRetry();p.visibility(false);await p.runRead();await p.retry();assert.equal(p.posts().length,0);p.visibility(true);p.layout(false);await p.event('focus');assert.equal(p.posts().length,0);p.layout(true);p.online(false);await p.event('resize');assert.equal(p.posts().length,0);p.online(true);await p.event('online');assert.equal(p.posts().length,1);}finally{p.dispose();}
});

test('a list GET started before read acknowledgement cannot restore the old unread count even when its transport ignores abort',async()=>{
  const stale=deferred();let first=true,captured;
  const p=setup({respond:(request,base)=>{if(request.url.startsWith('/api/crm?')&&first){first=false;captured=base;return stale.promise;}}});
  try{await p.runList();await p.runRead();assert.equal(p.states.get(0).metrics.unread,0);stale.resolve(captured);await p.flush();assert.equal(p.states.get(0).metrics.unread,0);assert.equal(p.states.get(0).conversations[0].unreadCount,0);assert.equal(p.calls.find(call=>call.url.startsWith('/api/crm?')).signal.aborted,true);assert.equal(p.states.get(10),false);}finally{stale.resolve(captured);p.dispose();}
});

test('a stale detail GET is superseded after ACK zero, and an older ACK cannot overwrite a newer inbound/read result',async()=>{
  const stale=deferred();let first=true,captured;
  const p=setup({respond:(request,base)=>{if(request.method==='GET'&&request.url===`/api/crm/${id}`&&first){first=false;captured=base;return stale.promise;}}});
  try{await p.runDetail();await p.runRead();stale.resolve(captured);await p.flush();assert.equal(p.states.get(1).conversation.unreadCount,0);assert.equal(p.states.get(11),false);assert.equal(p.calls.find(call=>call.url===`/api/crm/${id}`).signal.aborted,true);}finally{stale.resolve(captured);p.dispose();}
  const old=deferred(),latest=deferred();const q=setup({respond:request=>request.method==='POST'?(JSON.parse(request.body).readThrough===boundary?old.promise:latest.promise):undefined});
  try{await q.runRead();const fresh=q.server.get(id);fresh.readThrough=newBoundary;fresh.conversation.version++;fresh.conversation.unreadCount=2;fresh.messages.push({...fresh.messages[0],id:newBoundary,text:'Entrante nuevo sintético'});await q.runDetail();await q.runRead();assert.equal(q.posts().length,2);latest.resolve({ok:true,unreadCount:0});await q.flush();old.resolve({ok:true,unreadCount:1});await q.flush();assert.equal(q.states.get(1).readThrough,newBoundary);assert.equal(q.states.get(1).conversation.unreadCount,0);assert.equal(q.states.get(0).metrics.unread,0);q.startRetry();await q.retry();assert.equal(q.posts().length,2);}finally{old.resolve({ok:true,unreadCount:0});latest.resolve({ok:true,unreadCount:0});q.dispose();}
});

test('rapid selection, failed opening, current-role revocation and unmount never mark a chat that was not opened or restore private data',async()=>{
  const delayed=deferred();let first=true,captured;
  const p=setup({opened:false,respond:(request,base)=>{if(request.url===`/api/crm/${id}`&&first){first=false;captured=base;return delayed.promise;}}});
  try{await p.runDetail();p.select(otherId);await p.runDetail();delayed.resolve(captured);await p.flush();await p.runRead();assert.equal(p.states.get(1).conversation.id,otherId);assert.equal(p.posts().length,0);}finally{delayed.resolve(captured);p.dispose();}
  const failed=setup({opened:false,respond:request=>request.url===`/api/crm/${id}`?Response.json({error:'Fallo sintético'},{status:500}):undefined});try{await failed.runDetail();await failed.runRead();assert.equal(failed.states.get(1),null);assert.equal(failed.posts().length,0);}finally{failed.dispose();}
  const revoked=setup({respond:request=>request.method==='POST'?Response.json({error:'Permiso revocado'},{status:403}):undefined});try{await revoked.runRead();assert.equal(revoked.states.get(0),null);assert.equal(revoked.states.get(1),null);revoked.startRetry();await revoked.retry();assert.equal(revoked.posts().length,1);}finally{revoked.dispose();}
  const pending=deferred(),gone=setup({respond:request=>request.method==='POST'?pending.promise:undefined});await gone.runRead();gone.dispose();pending.resolve({ok:true,unreadCount:0});await gone.flush();assert.equal(gone.states.get(1).conversation.unreadCount,1);
});

test('read ACK removes only the confirmed chat from No leídos, preserves the open chat and clamps an emptied last page',async()=>{
  const p=setup({filter:'unread'});try{await p.runRead();assert.equal(p.states.get(0).total,0);assert.equal(p.states.get(0).conversations.length,0);assert.equal(p.states.get(2),id);assert.equal(p.states.get(1).conversation.id,id);assert.equal(p.states.get(1).conversation.unreadCount,0);}finally{p.dispose();}
  const q=setup({filter:'unread',page:2,respond:(request,base)=>request.url.startsWith('/api/crm?')?{...base,total:40,conversations:[]}:undefined});try{await q.runRead();assert.equal(q.states.get(7),1);assert.equal(q.states.get(10),false);}finally{q.dispose();}
});

test('incoming messages shown while following the chat are marked through their new boundary; scrolling history defers marking',async()=>{
  const p=setup();try{await p.runRead();const fresh=p.server.get(id);fresh.readThrough=newBoundary;fresh.conversation.version++;fresh.conversation.unreadCount=1;fresh.messages.push({...fresh.messages[0],id:newBoundary,text:'Nuevo entrante sintético'});await p.runDetail();const log=p.nodes(node=>node.props?.role==='log')[0];log.props.onScroll({currentTarget:{scrollHeight:1000,scrollTop:0,clientHeight:100}});p.startRetry();await p.runRead();await p.retry();assert.equal(p.posts().length,1);log.props.onScroll({currentTarget:{scrollHeight:1000,scrollTop:900,clientHeight:100}});await p.flush();assert.equal(p.posts().length,2);assert.deepEqual(JSON.parse(p.posts()[1].body),{readThrough:newBoundary});assert.equal(p.states.get(1).conversation.unreadCount,0);}finally{p.dispose();}
});

test('an ACK from the previous query cannot strand a newer nonquiet list load or clear another selected chat on late permission failure',async()=>{
  const ack=deferred(),oldList=deferred();let first=true,captured;
  const p=setup({respond:(request,base)=>{if(request.method==='POST')return ack.promise;if(request.url.startsWith('/api/crm?')&&first){first=false;captured=base;return oldList.promise;}}});
  try{await p.runRead();p.states.set(3,'consulta nueva');p.render();await p.runList();assert.equal(p.states.get(10),true);ack.resolve({ok:true,unreadCount:0});await p.flush();assert.equal(p.states.get(10),false);assert.equal(p.states.get(3),'consulta nueva');assert.equal(p.states.get(0).metrics.unread,0);oldList.resolve(captured);await p.flush();assert.equal(p.states.get(10),false);assert.equal(p.states.get(0).metrics.unread,0);}finally{ack.resolve({ok:true,unreadCount:0});oldList.resolve(captured);p.dispose();}
  const oldRead=deferred(),q=setup({respond:request=>request.method==='POST'?oldRead.promise:undefined});
  try{await q.runRead();q.select(otherId);await q.runDetail();oldRead.resolve(Response.json({error:'Asignación anterior revocada'},{status:404}));await q.flush();assert.equal(q.states.get(1).conversation.id,otherId);assert.notEqual(q.states.get(0),null);}finally{oldRead.resolve({ok:true,unreadCount:0});q.dispose();}
});

test('the on-demand customer overlay defers read until the exposed history is visible again',async()=>{
  const p=setup();try{p.states.set(9,true);p.startRetry();await p.runRead();await p.retry();assert.equal(p.posts().length,0);p.states.set(9,false);await p.runRead();assert.equal(p.posts().length,1);assert.equal(p.states.get(1).conversation.unreadCount,0);}finally{p.dispose();}
});
