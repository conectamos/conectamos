import test from 'node:test';
import assert from 'node:assert/strict';
import {hookProbe,photoCaptureProbe,workspaceSectionProbe,groupsProbe,groupFixture} from './helpers/crm-ui-harness.mjs';

const id='11111111-1111-4111-8111-111111111111',captureId='22222222-2222-4222-8222-222222222222';
const first='33333333-3333-4333-8333-333333333333',second='44444444-4444-4444-8444-444444444444';
const photo=()=>new File([Uint8Array.from([255,216,255,217])],'foto-capturada.jpg',{type:'image/jpeg'});
const metadata=(value,createdAt)=>({id:value,mimeType:'image/jpeg',createdAt,size:photo().size});
const link={captureId,qrImage:'data:image/png;base64,cXItZml4dHVyZQ==',uploadUntil:new Date(Date.now()+600000).toISOString()};

function desktop({kind='conversation',targetId=id,sessions=new Map(),onUse,respond}={}){
  const calls=[],used=[],timers=new Set(),executed=new Map(),cleanups=new Map();let closes=0,focused=0;
  const props={kind,targetId,sessions,disabled:false,onUse(file){used.push(file);return onUse?.(file)||null;}};
  const document={visibilityState:'visible',addEventListener(){},removeEventListener(){},getElementById(){return {focus(){}};}};
  const p=hookProbe('app/dashboard/crm/photo-capture.tsx',props,{}, {document,requestAnimationFrame(callback){callback();return 1;},
    setInterval(callback){timers.add(callback);return callback;},clearInterval(callback){timers.delete(callback);},
    fetch:async(url,init={})=>{const request={url,...init,method:init.method||'GET'};calls.push(request);const result=await respond(request);return result instanceof Response?result:Response.json(result);},
  });
  p.tree();p.refs[0].current={open:false,showModal(){this.open=true;},close(){this.open=false;closes++;p.nodes(node=>node.type==='dialog')[0].props.onClose?.();}};p.refs[1].current={focus(){},form:{querySelector(){return {focus(){focused++;}};}}};
  async function settle(){for(let n=0;n<5;n++){p.tree();for(const [index,effect] of p.effects.entries()){const previous=executed.get(index);if(previous&&previous.length===effect.deps?.length&&previous.every((value,i)=>Object.is(value,effect.deps[i])))continue;cleanups.get(index)?.();executed.set(index,effect.deps);cleanups.set(index,effect.callback());}await new Promise(resolve=>setTimeout(resolve,3));await p.flush();}}
  return {...p,calls,used,sessions,get closes(){return closes;},get focused(){return focused;},async open(){await p.click('Fotos por QR');await settle();},async poll(){for(const timer of [...timers])timer();await settle();},async settle(){await settle();},dispose(){for(const cleanup of cleanups.values())cleanup?.();timers.clear();}};
}

test('mobile gallery selection automatically reaches the active desktop QR draft, without upload/Attach/WhatsApp send actions',async t=>{
  let uploaded=null;const before=metadata('55555555-5555-4555-8555-555555555555','2026-11-28T10:00:00Z');
  const p=desktop({respond:async request=>{
    if(request.method==='POST')return link;
    if(request.url.includes('/attachments/'))return new Response(uploaded,{headers:{'Content-Type':'image/jpeg'}});
    const query=new URL(request.url,'https://qa.invalid').searchParams;
    if(query.has('captureId')){assert.equal(query.get('captureId'),captureId);assert.equal(query.get('kind'),'conversation');assert.equal(query.get('targetId'),id);return {photos:uploaded?[metadata(first,'2026-11-28T11:00:00Z')]:[]};}
    return {photos:[before]};
  }});t.after(()=>p.dispose());
  await p.open();assert.equal(p.used.length,0);
  const mobile=photoCaptureProbe({respond:request=>{uploaded=request.body.get('file');return {ok:true,count:1};}});await mobile.init();await mobile.choose(photo(),1);
  assert.equal(mobile.calls.length,1);assert.equal(mobile.nodes(node=>node.type==='form').length,0);
  await p.poll();assert.equal(p.used.length,1);assert.deepEqual(await p.used[0].arrayBuffer(),await uploaded.arrayBuffer());assert.equal(p.used[0].type,'image/jpeg');assert.equal(p.closes,1);assert.equal(p.focused,1);
  assert.equal(p.calls.filter(call=>call.url.includes('/attachments/')).length,1);assert.ok(p.calls.every(call=>call.url.startsWith('/api/crm/photo-capture')));
  await p.poll();assert.equal(p.used.length,1);
});

test('desktop attaches the oldest unhandled photo in the current QR, waits while disabled and never repeats a handled photo after polling',async t=>{
  const photos=[metadata(second,'2026-11-28T12:00:02Z'),metadata(first,'2026-11-28T12:00:01Z')];
  const p=desktop({kind:'group',targetId:groupFixture.group.id,onUse:()=>{p.updateProps({disabled:true});},respond:request=>request.method==='POST'?link:request.url.includes('/attachments/')?new Response(photo(),{headers:{'Content-Type':'image/jpeg'}}):{photos:new URL(request.url,'https://qa.invalid').searchParams.get('captureId')===captureId?photos:[]}});t.after(()=>p.dispose());
  await p.open();assert.equal(p.used.length,1);assert.ok(p.calls.find(call=>call.url.endsWith(`/attachments/${first}`)));
  p.updateProps({disabled:true});await p.poll();assert.equal(p.used.length,1);
  p.updateProps({disabled:false});await p.settle();await p.poll();
  assert.equal(p.used.length,2);assert.ok(p.calls.find(call=>call.url.endsWith(`/attachments/${second}`)));
  await p.poll();assert.equal(p.used.length,2);
});

test('regenerating the QR cannot attach a late response from the previous capture session',async t=>{
  const nextCapture='66666666-6666-4666-8666-666666666666';let oldAck,newAck,created=0;
  const oldPoll=new Promise(resolve=>{oldAck=resolve;}),newPoll=new Promise(resolve=>{newAck=resolve;});
  const p=desktop({respond:request=>{
    if(request.method==='POST')return {...link,captureId:++created===1?captureId:nextCapture};
    if(request.url.includes('/attachments/'))return new Response(photo(),{headers:{'Content-Type':'image/jpeg'}});
    return new URL(request.url,'https://qa.invalid').searchParams.get('captureId')===captureId?oldPoll:newPoll;
  }});t.after(()=>{oldAck({photos:[]});newAck({photos:[]});p.dispose();});
  await p.open();assert.ok(p.calls.some(call=>call.url.includes(`captureId=${captureId}`)));
  await p.click('Generar otro QR');assert.equal(created,2);
  oldAck({photos:[metadata(first,'2026-11-28T12:00:00Z')]});await p.flush();await p.settle();
  assert.ok(p.calls.some(call=>call.url.includes(`captureId=${nextCapture}`)));assert.equal(p.used.length,0);assert.equal(p.calls.filter(call=>call.url.includes('/attachments/')).length,0);
  newAck({photos:[]});await p.settle();assert.equal(p.used.length,0);
});

const message={id:first,direction:'outbound',author:'Asesor autenticado',text:'Foto preparada',sentAt:'2026-11-28T17:00:00Z',deliveryStatus:'accepted'};
function keyboard(p,patch={}){
  const textarea=p.nodes(node=>node.type==='textarea'&&['crm-reply','crm-group-message'].includes(node.props.id))[0];assert.ok(textarea,'Expected the message textarea');
  const form=p.nodes(node=>node.type==='form'&&node.props.children)[0];assert.ok(form);
  const event={key:'Enter',shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,repeat:false,nativeEvent:{isComposing:false},defaultPrevented:false,currentTarget:{form:{requestSubmit(){form.props.onSubmit({preventDefault(){}});}},disabled:textarea.props.disabled},preventDefault(){this.defaultPrevented=true;},...patch};
  textarea.props.onKeyDown?.(event);return event;
}
const focusEnvironment={document:{visibilityState:'visible',getElementById(){return {focus(){}};}},requestAnimationFrame(callback){callback();return 1;}};
const postCalls=p=>p.calls.filter(call=>call.method==='POST');
function qr(p,kind){const component=p.nodes(node=>node.props?.kind===kind&&typeof node.props?.onUse==='function')[0];assert.ok(component);return component;}
async function assertEnterGuards(p){
  for(const patch of [{shiftKey:true},{ctrlKey:true},{altKey:true},{metaKey:true},{nativeEvent:{isComposing:true}},{keyCode:229},{key:'a'}]){const event=keyboard(p,patch);await p.flush();assert.equal(event.defaultPrevented,false);assert.equal(postCalls(p).length,0);}
  keyboard(p,{repeat:true});await p.flush();assert.equal(postCalls(p).length,0);
}

test('individual QR photo is only prepared automatically; Enter sends the existing multipart once while modifiers and IME keep typing safe',async()=>{
  const p=workspaceSectionProbe({environment:focusEnvironment,respond:(request,base)=>request.method==='POST'?{message,uncertain:false}:base});
  p.nodes(node=>node.type==='textarea'&&node.props.id==='crm-reply')[0].props.onChange({target:{value:'Descripción individual'}});await p.flush();p.tree();
  assert.equal(keyboard(p).defaultPrevented,false);assert.equal(postCalls(p).length,0);
  assert.equal(qr(p,'conversation').props.onUse(photo()),null);await p.flush();p.tree();assert.equal(postCalls(p).length,0);
  await assertEnterGuards(p);
  const event=keyboard(p);assert.equal(event.defaultPrevented,true);keyboard(p);await p.flush();assert.equal(postCalls(p).length,1);
  const sent=postCalls(p)[0];assert.equal(sent.url,`/api/crm/${id}/messages`);assert.ok(sent.body instanceof FormData);assert.equal(sent.body.get('text'),'Descripción individual');assert.equal(sent.body.get('file').type,'image/jpeg');assert.equal(sent.body.get('version'),'4');assert.match(sent.body.get('requestId'),/^[a-f\d-]{36}$/i);
  const manual=workspaceSectionProbe({environment:focusEnvironment});manual.nodes(node=>node.type==='input'&&node.props.type==='file')[0].props.onChange({target:{files:[photo()],value:'chosen'}});await manual.flush();assert.equal(keyboard(manual).defaultPrevented,false);assert.equal(postCalls(manual).length,0);
});

test('group QR photo preserves the caption and Enter sends canonical multipart once, while plain Enter in a normal draft stays a newline',async()=>{
  const p=groupsProbe({environment:focusEnvironment,respond:(request,base)=>request.method==='POST'?{message,canResume:false,canCancel:false}:base});
  await p.input('Descripción de la foto');assert.equal(keyboard(p).defaultPrevented,false);assert.equal(postCalls(p).length,0);
  assert.equal(qr(p,'group').props.onUse(photo()),null);await p.flush();p.tree();assert.equal(postCalls(p).length,0);await assertEnterGuards(p);
  assert.equal(keyboard(p).defaultPrevented,true);keyboard(p);await p.flush();assert.equal(postCalls(p).length,1);
  const sent=postCalls(p)[0];assert.equal(sent.url,'/api/crm/groups');assert.deepEqual([...sent.body.keys()].sort(),['file','groupId','requestId','text']);assert.equal(sent.body.get('groupId'),groupFixture.group.id);assert.equal(sent.body.get('text'),'Descripción de la foto');assert.equal(sent.body.get('file').type,'image/jpeg');
  const manual=groupsProbe({environment:focusEnvironment});await manual.attach(photo());assert.equal(keyboard(manual).defaultPrevented,false);assert.equal(postCalls(manual).length,0);
});
