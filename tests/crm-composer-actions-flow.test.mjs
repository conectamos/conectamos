import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {workspaceSectionProbe,actors,hookProbe} from './helpers/crm-ui-harness.mjs';

const id='11111111-1111-4111-8111-111111111111';
const accepted={message:{id:'99999999-9999-4999-8999-999999999999',direction:'outbound',author:'Asesor de prueba',text:'Confirmado',sentAt:'2026-11-29T17:00:00Z',deliveryStatus:'accepted'},uncertain:false};
const replies=p=>p.calls.filter(call=>call.method==='POST'&&call.url===`/api/crm/${id}/messages`);
const textarea=p=>p.nodes(node=>node.type==='textarea'&&node.props.id==='crm-reply')[0];
const fileInput=p=>p.nodes(node=>node.type==='input'&&node.props.type==='file')[0];
const tool=p=>p.nodes(node=>typeof node.props?.onAudio==='function'&&typeof node.props?.onEmoji==='function')[0];
const menu=p=>p.nodes(node=>typeof node.props?.attachments==='function'&&typeof node.props?.onEmoji==='function')[0];
const template=p=>p.nodes(node=>node.props?.actorKey&&typeof node.props?.sent==='function'&&typeof node.props?.busyChanged==='function')[0];
async function input(p,text){textarea(p).props.onChange({target:{value:text}});await p.flush();p.tree();}
async function attach(p,file){const element=fileInput(p);assert.ok(element&&!element.props.disabled);element.props.onChange({target:{files:[file],value:'selected'}});await p.flush();p.tree();}
async function submit(p){p.nodes(node=>node.type==='form'&&typeof node.props.onSubmit==='function')[0].props.onSubmit({preventDefault(){}});await p.flush();p.tree();}
const setup=()=>workspaceSectionProbe({respond:(request,base)=>request.method==='POST'?accepted:base});

test('individual attachment keeps the actual file/caption and sends canonical multipart once; invalid files stay rejected',async()=>{
  const p=setup(),bytes=Uint8Array.from([255,216,255,17,18,19,255,217]),file=new File([bytes],'foto-real-del-fixture.jpg',{type:'image/jpeg'});
  try{await input(p,'Descripción conservada');await attach(p,file);assert.equal(replies(p).length,0);assert.equal(p.states.get(16)[id].file,file);assert.match(p.html(),/foto-real-del-fixture.jpg/);await submit(p);assert.equal(replies(p).length,1);const body=replies(p)[0].body;assert.ok(body instanceof FormData);assert.equal(body.get('text'),'Descripción conservada');assert.equal(body.get('version'),'4');assert.match(body.get('requestId'),/^[a-f\d-]{36}$/i);assert.deepEqual(new Uint8Array(await body.get('file').arrayBuffer()),bytes);assert.equal(body.get('file').name,file.name);assert.equal(body.get('file').type,'image/jpeg');}finally{p.dispose();}
  const bad=setup();try{await attach(bad,new File(['fixture'],'archivo.exe',{type:'application/x-msdownload'}));assert.equal(bad.states.get(16)[id].file,null);assert.match(bad.html(),/Usa una imagen/);assert.equal(replies(bad).length,0);}finally{bad.dispose();}
});

test('an invalid photo response explains the problem and lets the advisor replace the file', async () => {
  const result = 'El contenido del archivo no corresponde al formato declarado.';
  const p = workspaceSectionProbe({ respond(request, base) {
    if (request.method === 'DELETE') return { cancelled: true };
    if (request.url.includes('/messages?requestId=')) return { message: null, canCancel: true };
    if (request.method !== 'POST') return base;
    return request.body.get('file').name === 'incorrecta.jpg'
      ? Response.json({ error: result, code: 'INVALID_MEDIA_CONTENT' }, { status: 415 })
      : accepted;
  } });
  try {
    await input(p, 'Conservar esta descripción');
    await attach(p, new File(['no es JPEG'], 'incorrecta.jpg', { type: 'image/jpeg' }));
    await submit(p);
    assert.ok(p.html().includes(result));
    assert.equal(textarea(p).props.disabled, false);
    assert.equal(replies(p).length, 1);
    const bytes = Uint8Array.from([255, 216, 255, 17, 18, 19, 255, 217]);
    await attach(p, new File([bytes], 'corregida.jpg', { type: 'image/jpeg' }));
    await submit(p);
    assert.equal(replies(p).length, 2);
    assert.equal(replies(p)[1].body.get('text'), 'Conservar esta descripción');
    assert.equal(replies(p)[1].body.get('file').name, 'corregida.jpg');
  } finally { p.dispose(); }
});

test('prepared audio preserves the typed text for a separate message and emoji/quick-reply callbacks retain authenticated advisor substitution',async()=>{
  const p=setup();try{
    await input(p,'Mensaje para después');menu(p).props.onEmoji('📱');await p.flush();p.tree();assert.equal(textarea(p).props.value,'Mensaje para después📱');assert.equal(tool(p).props.emojiAvailable,false);
    const data=p.states.get(0);data.actor={...data.actor,name:'Asesor $& de prueba'};data.quickReplies=[{id:'quick-fixture',title:'Bienvenida',text:'Hola, soy {nombre_asesor}'}];p.tree();
    const select=p.nodes(node=>node.type==='select'&&node.props.value===''&&node.props.children?.some?.(child=>child?.props?.children==='Respuestas rápidas'))[0];assert.ok(select&&!select.props.disabled);select.props.onChange({target:{value:'quick-fixture'}});await p.flush();p.tree();assert.equal(textarea(p).props.value,'Mensaje para después📱\nHola, soy Asesor $& de prueba');
    const audio=new File(['recording-unit-fixture'],'grabacion.ogg',{type:'audio/ogg'});tool(p).props.onAudio(audio);await p.flush();p.tree();assert.equal(tool(p).props.audioDisabled,true);assert.match(p.html(),/grabacion.ogg/);await submit(p);
    assert.equal(replies(p).length,1);assert.equal(replies(p)[0].body.get('text'),'');assert.equal(replies(p)[0].body.get('file').type,'audio/ogg');assert.equal(textarea(p).props.value,'Mensaje para después📱\nHola, soy Asesor $& de prueba');assert.equal(p.states.get(16)[id].file,null);
  }finally{p.dispose();}
});

test('expired free-text window disables upload and quick reply but preserves the approved-template path; lock disables all new actions',()=>{
  const p=setup();try{
    const detail=p.states.get(1);p.states.set(1,{...detail,permissions:{...detail.permissions,canSend:false},messaging:{...detail.messaging,canReply:false,reason:'Ventana vencida'}});p.tree();
    assert.equal(textarea(p).props.disabled,true);assert.equal(fileInput(p).props.disabled,true);assert.equal(tool(p).props.disabled,true);assert.equal(template(p).props.disabled,false);assert.equal(menu(p).props.disabled,false);assert.equal(menu(p).props.emojiDisabled,true);
    const quick=p.nodes(node=>node.type==='select'&&node.props.value===''&&node.props.children?.some?.(child=>child?.props?.children==='Respuestas rápidas'))[0];assert.ok(quick.props.disabled);
    p.states.set(16,{[id]:{text:'Borrador privado',locked:true,requestId:'88888888-8888-4888-8888-888888888888',version:4,canResume:false,canCancel:false}});p.tree();assert.equal(template(p).props.disabled,true);assert.equal(tool(p).props.disabled,true);assert.equal(fileInput(p).props.disabled,true);assert.equal(menu(p).props.disabled,true);assert.match(p.html(),/Consultar envío/);
  }finally{p.dispose();}
});

test('emoji palette is a deliberate local edit and cannot open while the composer is disabled',async()=>{
  const edited=[],p=hookProbe('app/dashboard/crm/composer-tools.tsx',{conversationId:id,disabled:false,audioAvailable:false,audioDisabled:false,inline:true,onAudio(){},onEmoji:emoji=>edited.push(emoji)});
  p.nodes(node=>node.props?.['aria-label']==='Elegir emoji')[0].props.onClick();await p.flush();p.tree();const chosen=p.nodes(node=>node.props?.['aria-label']==='Teléfono')[0];assert.ok(chosen);chosen.props.onClick();await p.flush();assert.deepEqual(edited,['📱']);assert.equal(p.nodes(node=>node.props?.['aria-label']==='Emojis disponibles').length,1);
  p.updateProps({disabled:true});assert.equal(p.nodes(node=>node.props?.['aria-label']==='Elegir emoji')[0].props.disabled,true);assert.equal(p.nodes(node=>node.props?.['aria-label']==='Emojis disponibles').length,0);assert.deepEqual(edited,['📱']);
  assert.equal(actors.advisor.central,false);
});

test('inline microphone records, stops for preview and normalizes audio before attachment without sending a WhatsApp message',async()=>{
  const media=[],requests=[],attached=[],revoked=[];let stopped=0,started=0;
  const stream={getTracks:()=>[{stop(){stopped++;}}]};
  class Recorder {
    static isTypeSupported(type){return type==='audio/ogg;codecs=opus';}
    constructor(input,options){assert.equal(input,stream);this.mimeType=options.mimeType;this.state='inactive';media.push(this);}
    start(interval){assert.equal(interval,1000);this.state='recording';started++;}
    stop(){this.state='inactive';this.ondataavailable({data:new Blob(['OggS-audio-fixture'],{type:'audio/ogg'})});this.onstop();}
  }
  const p=hookProbe('app/dashboard/crm/composer-tools.tsx',{conversationId:id,disabled:false,audioAvailable:true,audioDisabled:false,inline:true,emojiAvailable:false,onAudio:file=>attached.push(file),onEmoji(){}},{},{MediaRecorder:Recorder,navigator:{mediaDevices:{async getUserMedia(constraints){assert.equal(constraints.video,false);assert.equal(constraints.audio.channelCount,1);return stream;}}},URL:{createObjectURL:()=> 'blob:audio-test',revokeObjectURL:url=>revoked.push(url)},setInterval:()=>1,clearInterval(){},fetch:async(url,init)=>{requests.push({url,...init});return new Response(new Blob(['OggS-normalized-fixture'],{type:'audio/ogg'}));}});
  await p.click('Grabar audio');assert.equal(started,1);assert.equal(media[0].state,'recording');assert.match(p.html(),/Grabando/);assert.equal(requests.length,0);
  await p.click('Detener y escuchar');assert.ok(stopped>=1);assert.match(p.html(),/Vista previa de tu grabación/);assert.equal(attached.length,0);assert.equal(requests.length,0);
  await p.click('Usar audio');assert.equal(requests.length,1);assert.equal(requests[0].url,`/api/crm/${id}/audio`);assert.equal(requests[0].method,'POST');assert.deepEqual([...requests[0].body.keys()],['file']);assert.equal(requests[0].body.get('file').type,'audio/ogg');assert.equal(attached.length,1);assert.equal(attached[0].type,'audio/ogg');assert.ok(attached[0].name.endsWith('.ogg'));assert.deepEqual(revoked,['blob:audio-test']);assert.doesNotMatch(p.html(),/Vista previa de tu grabación/);
});

function actionsProbe(){
  const listeners=new Map(),focus=[],emojis=[];let dialog=false;
  class Target{constructor(inside=false,inDialog=false){this.inside=inside;this.inDialog=inDialog;}closest(){return this.inDialog?{}:null;}}
  class Input extends Target{type='file';}
  class Select extends Target{}
  const props={disabled:false,emojiDisabled:false,attachments:reveal=>createElement('div',null,createElement('input',{type:'file','data-fixture':'file'}),createElement('button',{type:'button',onClick:reveal},'Recuperar QR')),replies:createElement('button',{type:'button'},'Plantilla aprobada'),onEmoji:emoji=>emojis.push(emoji)};
  const p=hookProbe('app/dashboard/crm/composer-actions.tsx',props,{}, {Node:Target,HTMLInputElement:Input,HTMLSelectElement:Select,document:{addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:name=>listeners.delete(name)},window:{innerWidth:360,innerHeight:800,addEventListener(){},removeEventListener(){},visualViewport:{addEventListener(){},removeEventListener(){}}}});
  const details={open:false,querySelector:()=>dialog?{}:null,contains:target=>target.inside};
  const trigger={getBoundingClientRect:()=>({left:100,top:500}),focus:()=>focus.push('trigger'),closest:()=>({querySelector:()=>({focus:()=>focus.push('textarea')})})};
  p.tree().props.ref.current=details;p.nodes(node=>node.type==='summary')[0].props.ref.current=trigger;
  const executed=new Map(),cleanups=new Map();
  function effects(){p.tree();for(const [index,effect] of p.effects.entries()){const previous=executed.get(index);if(previous&&previous.length===effect.deps.length&&previous.every((value,i)=>Object.is(value,effect.deps[i])))continue;cleanups.get(index)?.();executed.set(index,effect.deps);cleanups.set(index,effect.callback());}}
  effects();
  return {...p,details,focus,emojis,Input,Select,dialog(value){dialog=value;},async open(){const event={defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};p.nodes(node=>node.type==='summary')[0].props.onClick(event);if(!event.defaultPrevented)details.open=!details.open;p.tree().props.onToggle();await p.flush();return event;},async recoverQR(){await p.click('Recuperar QR');effects();await new Promise(resolve=>setTimeout(resolve,5));await p.flush();},async outside(){listeners.get('pointerdown')({target:new Target()});await p.flush();},async escape(){const event={key:'Escape',defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){}};p.tree().props.onKeyDown(event);await p.flush();return event;},dispose(){for(const cleanup of cleanups.values())cleanup?.();}};
}

test('native action menu retains mounted file/template slots and supports outside/Escape, emoji focus and QR recovery',async()=>{
  const p=actionsProbe();try{assert.equal(p.nodes(node=>node.type==='input'&&node.props.type==='file').length,1);assert.match(p.html(),/Plantilla aprobada/);assert.equal(p.nodes(node=>node.type==='form').length,0);await p.open();assert.equal(p.details.open,true);const panel=p.nodes(node=>node.props?.className==='composer_actions_panel')[0];assert.ok(panel.props.style.left>=12);await p.outside();assert.equal(p.details.open,false);await p.open();const escape=await p.escape();assert.equal(escape.defaultPrevented,true);assert.equal(p.details.open,false);assert.equal(p.focus.at(-1),'trigger');await p.recoverQR();assert.equal(p.details.open,true);p.nodes(node=>node.props?.['aria-label']==='Teléfono')[0].props.onClick();await p.flush();assert.deepEqual(p.emojis,['📱']);assert.equal(p.details.open,false);assert.equal(p.focus.at(-1),'textarea');}finally{p.dispose();}
});

test('action menu does not close or steal focus from an open QR/template dialog and disabled controls never submit',async()=>{
  const p=actionsProbe();try{await p.open();p.dialog(true);await p.outside();assert.equal(p.details.open,true);assert.equal((await p.escape()).defaultPrevented,false);assert.equal(p.details.open,true);const panel=p.nodes(node=>typeof node.props?.onChange==='function')[0];panel.props.onChange({target:new p.Input(true,true)});assert.equal(p.details.open,true);assert.deepEqual(p.focus,[]);p.dialog(false);panel.props.onChange({target:new p.Select(true,false)});assert.equal(p.details.open,false);assert.equal(p.focus.at(-1),'textarea');p.updateProps({disabled:true});const attempt=await p.open();assert.equal(attempt.defaultPrevented,true);assert.equal(p.details.open,false);assert.equal(p.nodes(node=>node.props?.['aria-label']==='Teléfono')[0].props.disabled,true);}finally{p.dispose();}
});
