import assert from 'node:assert/strict';
import test from 'node:test';
import {hookProbe,workspaceSectionProbe,renderWorkspace} from './helpers/crm-ui-harness.mjs';

const id='11111111-1111-4111-8111-111111111111',other='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const jpeg=()=>new Blob([Uint8Array.from([255,216,255,224,0,16,74,70,73,70,0,1,255,217])],{type:'image/jpeg'});
const deferred=()=>{let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};};

function camera({permission,play,blob,delayedBlob=false,onUse=()=>null,disabled=false,secure=true}={}){
  const calls=[],used=[],created=[],revoked=[],focus=[],canvases=[],tracks=[];let closed=0,draws=0;
  const stream=()=>{const list=[{stopped:0,stop(){this.stopped++;}},{stopped:0,stop(){this.stopped++;}}];tracks.push(...list);return {getTracks:()=>list};};
  const video={srcObject:null,readyState:4,videoWidth:3840,videoHeight:2160,async play(){if(play)return play();},pause(){}};
  const canvasCallbacks=[];
  const p=hookProbe('app/dashboard/crm/desktop-camera.tsx',{conversationId:id,disabled,onUse:file=>{used.push(file);return onUse(file);}},{},{window:{isSecureContext:secure},navigator:{mediaDevices:{getUserMedia:constraints=>{calls.push(structuredClone(constraints));return permission?permission():Promise.resolve(stream());}}},URL:{createObjectURL:file=>{created.push(file);return `blob:desktop-camera-${created.length}`;},revokeObjectURL:url=>revoked.push(url)},document:{createElement:name=>{assert.equal(name,'canvas');const element={width:0,height:0,getContext:type=>{assert.equal(type,'2d');return {drawImage:(input,x,y,width,height)=>{assert.equal(input,video);assert.equal(x,0);assert.equal(y,0);assert.ok(width<=1920&&height<=1920);draws++;}};},toBlob(callback,type,quality){assert.equal(type,'image/jpeg');assert.equal(quality,0.88);if(delayedBlob)canvasCallbacks.push(callback);else callback(blob===undefined?jpeg():blob);}};canvases.push(element);return element;}},fetch:()=>{throw Error('Camera capture must not access HTTP');}});
  const dialog={open:false,showModal(){this.open=true;},close(){if(!this.open)return;this.open=false;closed++;p.nodes(node=>node.type==='dialog')[0]?.props.onClose?.();}};
  const trigger={focus:()=>focus.push('trigger'),form:{querySelector:()=>({focus:()=>focus.push('textarea')})}};
  function bind(){p.tree();p.nodes(node=>node.type==='dialog')[0].props.ref.current=dialog;p.nodes(node=>node.type==='video')[0].props.ref.current=video;p.nodes(node=>node.type==='button'&&node.props.ref)[0].props.ref.current=trigger;}
  const executed=new Map(),cleanups=new Map();
  async function settle(){for(let turn=0;turn<5;turn++){bind();for(const [index,effect] of p.effects.entries()){const previous=executed.get(index);if(previous&&previous.length===effect.deps.length&&previous.every((value,i)=>Object.is(value,effect.deps[i])))continue;cleanups.get(index)?.();executed.set(index,effect.deps);cleanups.set(index,effect.callback());}await new Promise(resolve=>setTimeout(resolve,2));await p.flush();}bind();}
  bind();
  return {...p,calls,used,created,revoked,focus,dialog,video,tracks,canvases,stream,get closed(){return closed;},get draws(){return draws;},async init(){await settle();},async open(){await p.click('Cámara del computador');await settle();},async capture(){await p.click('Tomar foto');await settle();},async close(){p.nodes(node=>node.props?.['aria-label']==='Cerrar cámara')[0].props.onClick();await settle();},async use(){await p.click('Usar foto');await settle();},async settle(){await settle();},finishBlob(value=jpeg()){canvasCallbacks.shift()?.(value);},dispose(){for(const cleanup of cleanups.values())cleanup?.();cleanups.clear();}};
}

test('desktop camera requests video only after explicit activation, blocks duplicate starts, captures bounded JPEG and attaches only after confirmation',async()=>{
  const wait=deferred(),p=camera({permission:()=>wait.promise});try{await p.init();assert.equal(p.calls.length,0);const start=p.nodes(node=>node.type==='button'&&node.props.ref)[0].props.onClick;start();start();await p.settle();assert.equal(p.calls.length,1);assert.deepEqual(p.calls[0],{video:true,audio:false});wait.resolve(p.stream());await p.settle();assert.equal(p.video.srcObject!==null,true);await p.capture();assert.equal(p.draws,1);assert.ok(p.tracks.every(track=>track.stopped>=1));assert.equal(p.video.srcObject,null);assert.equal(p.used.length,0);assert.equal(p.created.length,1);assert.equal(p.created[0].type,'image/jpeg');assert.ok(p.created[0].name.endsWith('.jpg'));assert.equal(p.canvases[0].width,0);assert.equal(p.canvases[0].height,0);await p.use();assert.equal(p.used.length,1);assert.deepEqual(new Uint8Array(await p.used[0].arrayBuffer()),new Uint8Array(await jpeg().arrayBuffer()));assert.equal(p.dialog.open,false);assert.equal(p.focus.at(-1),'textarea');assert.deepEqual(p.revoked,['blob:desktop-camera-1']);}finally{wait.resolve(p.stream());p.dispose();}
});

test('denied permission and insecure origins expose a recoverable error and never attach or request audio',async()=>{
  const p=camera({permission:()=>Promise.reject(new DOMException('Denied','NotAllowedError'))});try{await p.init();assert.equal(p.calls.length,0);await p.open();assert.equal(p.calls.length,1);assert.match(p.html(),/Permite el acceso a la cámara/);assert.equal(p.used.length,0);assert.equal(p.video.srcObject,null);await p.close();assert.equal(p.dialog.open,false);}finally{p.dispose();}
  const insecure=camera({secure:false});try{await insecure.open();assert.equal(insecure.calls.length,0);assert.match(insecure.html(),/HTTPS o localhost/);}finally{insecure.dispose();}
});

test('closing, disabling, changing conversation and unmounting release every active track without an attachment',async()=>{
  for(const action of ['close','disabled','switch','unmount']){
    const p=camera();try{await p.init();await p.open();assert.ok(p.video.srcObject);if(action==='close')await p.close();else if(action==='disabled'){p.updateProps({disabled:true});await p.settle();}else if(action==='switch'){p.updateProps({conversationId:other});await p.settle();}else p.dispose();assert.ok(p.tracks.every(track=>track.stopped>=1),action);assert.equal(p.video.srcObject,null);assert.equal(p.used.length,0);assert.equal(p.dialog.open,false);}finally{p.dispose();}
  }
});

test('late permission, playback and canvas callbacks cannot revive a closed, disabled, switched or unmounted camera',async()=>{
  for(const action of ['close','disabled','switch','unmount']){
    const wait=deferred(),p=camera({permission:()=>wait.promise});try{await p.init();await p.open();if(action==='close')await p.close();else if(action==='disabled'){p.updateProps({disabled:true});await p.settle();}else if(action==='switch'){p.updateProps({conversationId:other});await p.settle();}else p.dispose();const late=p.stream();wait.resolve(late);await p.settle();assert.ok(late.getTracks().every(track=>track.stopped>=1),action);assert.equal(p.video.srcObject,null);assert.equal(p.used.length,0);assert.equal(p.created.length,0);}finally{wait.resolve(p.stream());p.dispose();}
  }
  const play=deferred(),playing=camera({play:()=>play.promise});try{await playing.init();await playing.open();await playing.close();play.resolve();await playing.settle();assert.equal(playing.video.srcObject,null);assert.equal(playing.used.length,0);}finally{play.resolve();playing.dispose();}
  const capturing=camera({delayedBlob:true});try{await capturing.init();await capturing.open();await capturing.capture();assert.ok(capturing.tracks.every(track=>track.stopped>=1));await capturing.close();capturing.finishBlob();await capturing.settle();assert.equal(capturing.created.length,0);assert.equal(capturing.used.length,0);assert.equal(capturing.dialog.open,false);}finally{capturing.finishBlob();capturing.dispose();}
});

test('retaking revokes the old preview, failed attachment preserves review, and empty/oversized canvas outputs are not attached',async()=>{
  const p=camera({onUse:()=> 'El borrador cambió'});try{await p.init();await p.open();await p.capture();await p.use();assert.equal(p.dialog.open,true);assert.match(p.html(),/El borrador cambió/);assert.equal(p.created.length,1);await p.click('Volver a tomar');await p.settle();assert.deepEqual(p.revoked,['blob:desktop-camera-1']);assert.equal(p.calls.length,2);await p.close();assert.ok(p.tracks.every(track=>track.stopped>=1));}finally{p.dispose();}
  for(const blob of [null,new Blob([],{type:'image/jpeg'}),new Blob([new Uint8Array(5*1024*1024+1)],{type:'image/jpeg'})]){const invalid=camera({blob});try{await invalid.init();await invalid.open();await invalid.capture();assert.equal(invalid.created.length,0);assert.equal(invalid.used.length,0);assert.match(invalid.html(),/role="alert"/);assert.ok(invalid.tracks.every(track=>track.stopped>=1));}finally{invalid.dispose();}}
});

const photoFile=()=>new File([jpeg()],'foto-computador.jpg',{type:'image/jpeg'});
const desktop=p=>p.nodes(node=>node.props?.conversationId===id&&typeof node.props?.onUse==='function')[0];
const posts=p=>p.calls.filter(call=>call.method==='POST');
function enter(p){const field=p.nodes(node=>node.type==='textarea'&&node.props.id==='crm-reply')[0],form=p.nodes(node=>node.type==='form')[0],event={key:'Enter',shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,repeat:false,nativeEvent:{isComposing:false},defaultPrevented:false,currentTarget:{disabled:field.props.disabled,form:{requestSubmit:()=>form.props.onSubmit({preventDefault(){}})}},preventDefault(){this.defaultPrevented=true;}};field.props.onKeyDown?.(event);return event;}

test('confirmed camera JPEG merges into the current draft preserving text/quote and uses the existing explicit photo Enter send',async()=>{
  const p=workspaceSectionProbe({seeds:{21:Date.parse('2026-11-28T17:00:00Z')},respond:(request,base)=>request.method==='POST'?{message:{id:other,direction:'outbound',author:'Asesor',text:'Foto',sentAt:'2026-11-28T17:00:00Z',deliveryStatus:'accepted'},uncertain:false}:base});
  try{p.nodes(node=>node.type==='textarea'&&node.props.id==='crm-reply')[0].props.onChange({target:{value:'Texto y foto'}});p.nodes(node=>node.props?.['aria-label']==='Responder a este mensaje')[0].props.onClick();await p.flush();p.tree();const quote=p.states.get(16)[id].quote,file=photoFile();assert.equal(desktop(p).props.onUse(file),null);await p.flush();p.tree();assert.equal(posts(p).length,0);assert.equal(p.states.get(16)[id].text,'Texto y foto');assert.equal(p.states.get(16)[id].quote,quote);assert.equal(p.states.get(16)[id].file,file);assert.equal(p.states.get(16)[id].photoFromQr,true);assert.equal(desktop(p).props.disabled,true);assert.equal(enter(p).defaultPrevented,true);enter(p);await p.flush();assert.equal(posts(p).length,1);assert.equal(posts(p)[0].body.get('text'),'Texto y foto');assert.equal(posts(p)[0].body.get('file').type,'image/jpeg');assert.equal(posts(p)[0].body.get('replyToMessageId'),quote.id);}finally{p.dispose();}
});

test('camera cannot replace an existing or locked attachment, write to a switched chat or activate without send permission',async()=>{
  const p=workspaceSectionProbe({seeds:{21:Date.parse('2026-11-28T17:00:00Z')}});try{const prior=new File(['fixture'],'documento.pdf',{type:'application/pdf'});p.nodes(node=>node.type==='input'&&node.props.type==='file')[0].props.onChange({target:{files:[prior],value:'picked'}});await p.flush();p.tree();const before=p.states.get(16)[id];assert.equal(desktop(p).props.disabled,true);assert.match(desktop(p).props.onUse(photoFile()),/archivo actual/);assert.equal(p.states.get(16)[id],before);p.states.set(16,{[id]:{...before,locked:true,requestId:other,version:4}});p.tree();assert.match(desktop(p).props.onUse(photoFile()),/no está disponible/);assert.equal(p.states.get(16)[id].file,prior);assert.equal(posts(p).length,0);const stale=desktop(p).props.onUse;await p.click('Tablero');assert.match(stale(photoFile()),/Vuelve a abrir/);assert.equal(p.states.get(16)[id].file,prior);}finally{p.dispose();}
  const expired=workspaceSectionProbe({seeds:{21:Date.parse('2026-11-28T17:00:00Z')}});try{const detail=expired.states.get(1);expired.states.set(1,{...detail,permissions:{...detail.permissions,canSend:false},messaging:{...detail.messaging,canReply:false}});expired.tree();assert.equal(desktop(expired).props.disabled,true);assert.match(desktop(expired).props.onUse(photoFile()),/no está disponible/);assert.equal(posts(expired).length,0);}finally{expired.dispose();}
  assert.match(renderWorkspace('advisor-chat'),/Cámara del computador/);
});
