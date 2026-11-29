import assert from "node:assert/strict";
import test from "node:test";
import { actors, boardFixture, renderWorkspace, stages } from "./helpers/crm-ui-harness.mjs";
import { boardDataTransfer, boardDragEvent, boardDragMime, boardProbe } from "./helpers/crm-composer-harness.mjs";

const cardId="11111111-1111-4111-8111-111111111111";
const patches=probe=>probe.calls.filter(call=>call.method==="PATCH");
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

test("tablero presenta las siete etapas, totales de API y paginación sin confundir tarjetas visibles con clientes",()=>{
  const html=renderWorkspace("advisor-board");
  for(const label of Object.values(stages))assert.ok(html.includes(label));
  assert.match(html,/45 clientes en el tablero/);assert.match(html,/1 \/ 3 · 45 clientes/);
  assert.match(html,/Las conversaciones que tienes asignadas/);assert.match(html,/Mover a etapa/);
  assert.match(html,/<button[^>]*aria-label="Bandeja"/);assert.match(html,/<button[^>]*aria-label="Tablero"/);
});
test("managers consultan alcance global; retirado sólo ve clasificación de consulta",()=>{
  assert.match(renderWorkspace("auditor-board"),/Todas las conversaciones de tu cobertura/);
  const html=renderWorkspace("advisor-retired-board");
  assert.match(html,/Historial de consulta/);assert.match(html,/<select aria-label="Mover a etapa[^>]*disabled=""/);
});
test("cada columna consulta su página real y el refresco conserva la página elegida",async()=>{
  const p=boardProbe();await p.pageNext();
  assert.equal(p.calls[0].method,"GET");assert.match(p.calls[0].url,/stage=nuevo_cliente&page=2/);
  assert.match(p.html(),/2 \/ 3 · 45 clientes/);
  await p.click("Actualizar tablero");
  assert.ok(p.calls.filter(call=>call.url.includes("stage=nuevo_cliente&page=2")).length>=2);
  assert.match(p.html(),/2 \/ 3 · 45 clientes/);
});
test("mover conserva UUID y versión de la tarjeta, persiste por PATCH y muestra la respuesta consultada",async()=>{
  let moved=false;
  const p=boardProbe({respond:request=>{if(request.method==="PATCH"){moved=true;return {ok:true};}return boardFixture(actors.advisor,{stage:moved?"en_atencion":"nuevo_cliente",version:moved?5:4});}});
  await p.move("en_atencion");
  const update=p.calls.find(call=>call.method==="PATCH"),body=JSON.parse(update.body);
  assert.equal(body.action,"stage");assert.equal(body.stage,"en_atencion");assert.equal(body.version,4);
  assert.match(body.requestId,/^[a-f\d-]{36}$/);assert.deepEqual(Object.keys(body).sort(),["action","requestId","stage","version"]);
  assert.match(p.html(),/Etapa guardada: En atención/);assert.ok(p.actions.some(item=>item.changed));
});
test("un conflicto de versión actualiza el tablero y pide revisar antes de volver a mover",async()=>{
  const p=boardProbe({respond:request=>request.method==="PATCH"?Response.json({error:"La conversación cambió"},{status:409}):boardFixture(actors.advisor,{version:5})});
  await p.move("en_atencion");assert.match(p.html(),/Revisa la etapa actual/);
  assert.doesNotMatch(p.html(),/Etapa guardada/);
});
test("reintentar un cambio sin ACK conserva la misma versión y requestId, sin anunciar un éxito ficticio",async()=>{
  let attempts=0;
  const p=boardProbe({respond:request=>{if(request.method==="PATCH"){if(++attempts===1)throw new Error("Respuesta perdida");return {ok:true};}return boardFixture(actors.advisor,{stage:"en_atencion",version:5});}});
  await p.move("en_atencion");assert.doesNotMatch(p.html(),/Etapa guardada/);
  await p.move("en_atencion");
  const requests=p.calls.filter(item=>item.method==="PATCH");assert.equal(requests[0].body,requests[1].body);
  assert.match(p.html(),/Etapa guardada/);
});
test("una respuesta antigua no reemplaza el refresco más reciente aunque el transporte ignore la cancelación",async()=>{
  let firstResolve,secondResolve,calls=0;
  const p=boardProbe({respond:()=>new Promise(resolve=>{if(++calls===1)firstResolve=resolve;else secondResolve=resolve;})});
  const refresh=p.nodes(node=>typeof node.props?.onClick==="function"&&Array.isArray(node.props.children)&&node.props.children.includes("Actualizar tablero"))[0].props.onClick;
  refresh();await p.flush();refresh();await p.flush();
  secondResolve(boardFixture(actors.advisor,{name:"Dato más reciente"}));await p.flush();
  firstResolve(boardFixture(actors.advisor,{name:"Dato antiguo"}));await p.flush();
  assert.match(p.html(),/Dato más reciente/);assert.doesNotMatch(p.html(),/Dato antiguo/);
});
test("un permiso revocado limpia las tarjetas del tablero",async()=>{
  const p=boardProbe({respond:()=>Response.json({error:"Sin acceso"},{status:403})});
  await p.click("Actualizar tablero");assert.equal(p.states.get(0),null);assert.equal(p.actions[0].denied,403);
  assert.doesNotMatch(p.html(),/Contacto de tablero/);
});
test("abrir una tarjeta dirige al chat y el aviso de éxito del canal está oculto, manteniendo configuración pendiente",async()=>{
  const p=boardProbe(),button=p.nodes(node=>node.props?.["aria-label"]==="Abrir conversación de Contacto de tablero · prueba")[0];
  button.props.onClick();assert.ok(p.actions[0].open);
  assert.doesNotMatch(renderWorkspace("advisor-chat"),/Canal configurado en el escenario de prueba aislado/);
  assert.match(renderWorkspace("advisor-pending"),/Conexión de WhatsApp pendiente/);
});
test("abrir una tarjeta cerrada comunica su estado real para dirigir al apartado Cerrados",()=>{
  const board=boardFixture(actors.advisor);board.columns[0].conversations[0].status="closed";
  const p=boardProbe({board}),button=p.nodes(node=>node.props?.["aria-label"]==="Abrir conversación de Contacto de tablero · prueba")[0];
  button.props.onClick();assert.deepEqual(p.actions,[{open:cardId,status:"closed"}]);
});

test("arrastrar una tarjeta propia guarda sólo etapa y versión; los conteos esperan ACK y la consulta real",async()=>{
  const ack=deferred(),refresh=deferred();
  const p=boardProbe({respond:request=>request.method==="PATCH"?ack.promise:refresh.promise});
  const drag=p.startDrag();
  assert.equal(drag.handle.props.draggable,true);assert.equal(drag.event.defaultPrevented,false);
  assert.deepEqual(drag.transfer.types,[boardDragMime]);
  assert.match(drag.transfer.getData(boardDragMime),/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i);
  assert.doesNotMatch(drag.transfer.getData(boardDragMime),/Contacto|573000000000|version|stage/);
  const over=await p.dragOver("en_atencion",drag.transfer);
  assert.equal(over.defaultPrevented,true);assert.equal(drag.transfer.dropEffect,"move");
  await p.drop("en_atencion",drag.transfer);
  const update=patches(p)[0],body=JSON.parse(update.body);
  assert.equal(update.url,`/api/crm/${cardId}`);assert.equal(update.credentials,"same-origin");
  assert.equal(update.headers["Content-Type"],"application/json");
  assert.deepEqual(Object.keys(body).sort(),["action","requestId","stage","version"]);
  assert.equal(body.action,"stage");assert.equal(body.stage,"en_atencion");assert.equal(body.version,4);
  assert.match(body.requestId,/^[a-f\d-]{36}$/i);
  assert.equal(p.states.get(0).totals.nuevo_cliente,45);assert.equal(p.states.get(0).totals.en_atencion,0);
  assert.doesNotMatch(p.html(),/Etapa guardada/);assert.equal(p.actions.filter(action=>action.changed).length,0);
  ack.resolve({ok:true});await p.flush();
  assert.equal(p.calls.filter(call=>call.method==="GET").length,1);
  assert.equal(p.states.get(0).totals.nuevo_cliente,45);assert.equal(p.states.get(0).totals.en_atencion,0);
  refresh.resolve(boardFixture(actors.advisor,{stage:"en_atencion",version:5}));await p.flush();
  assert.equal(p.states.get(0).totals.nuevo_cliente,0);assert.equal(p.states.get(0).totals.en_atencion,45);
  assert.match(p.html(),/Etapa guardada: En atención/);assert.equal(p.actions.filter(action=>action.changed).length,1);
});

test("soltar en la misma etapa, cancelar o arrastrar datos externos no envía cambios",async()=>{
  const same=boardProbe(),sameDrag=same.startDrag();
  await same.dragOver("nuevo_cliente",sameDrag.transfer);await same.drop("nuevo_cliente",sameDrag.transfer);
  assert.equal(patches(same).length,0);
  const cancelled=boardProbe(),cancelledDrag=cancelled.startDrag();
  const open=cancelled.nodes(node=>node.props?.["aria-label"]==="Abrir conversación de Contacto de tablero · prueba")[0];
  open.props.onClick();assert.equal(cancelled.actions.filter(action=>action.open).length,0);
  await cancelled.endDrag();await cancelled.drop("en_atencion",cancelledDrag.transfer);
  open.props.onClick();assert.equal(cancelled.actions.filter(action=>action.open).length,0);
  assert.equal(patches(cancelled).length,0);
  for(const initial of [{"text/plain":cardId},{[boardDragMime]:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},{[boardDragMime]:JSON.stringify({id:cardId,version:4,stage:"nuevo_cliente"})}]){
    const external=boardProbe(),transfer=boardDataTransfer(initial);
    const event=await external.dragOver("en_atencion",transfer);
    assert.equal(event.defaultPrevented,false);await external.drop("en_atencion",transfer);
    assert.equal(patches(external).length,0);
  }
});

test("una suelta no reutiliza el gesto consumido y dos eventos simultáneos sólo generan un PATCH",async()=>{
  const ack=deferred();
  const p=boardProbe({respond:request=>request.method==="PATCH"?ack.promise:boardFixture(actors.advisor,{stage:"en_atencion",version:5})});
  const drag=p.startDrag(),drop=p.dropTarget("en_atencion").props.onDrop;
  drop(boardDragEvent(drag.transfer));drop(boardDragEvent(drag.transfer));await p.flush();
  assert.equal(patches(p).length,1);
  const handle=p.dragHandle();assert.ok(!handle||!handle.props.draggable||handle.props.disabled);
  ack.resolve({ok:true});await p.flush();
  await p.drop("en_estudio_credito",drag.transfer);assert.equal(patches(p).length,1);
});

test("consulta, acceso deshabilitado, carga, paginación o guardado impiden iniciar un arrastre",async()=>{
  const cases=[{canMove:false},{enabled:false},{seeds:{4:true}},{seeds:{8:"nuevo_cliente"}},{seeds:{7:cardId}}];
  for(const options of cases){
    const p=boardProbe(options),handle=p.dragHandle();
    assert.ok(!handle||!handle.props.draggable||handle.props.disabled,JSON.stringify(options));
    if(handle){const transfer=boardDataTransfer(),event=boardDragEvent(transfer);handle.props.onDragStart?.(event);p.tree();await p.drop("en_atencion",transfer);}
    assert.equal(patches(p).length,0,JSON.stringify(options));
  }
});

test("un refresco o cambio de versión invalida la tarjeta capturada antes del arrastre",async()=>{
  const p=boardProbe({respond:()=>boardFixture(actors.advisor,{version:5})}),drag=p.startDrag();
  await p.click("Actualizar tablero");await p.drop("en_atencion",drag.transfer);
  assert.equal(patches(p).length,0);
  const changed=boardProbe(),changedDrag=changed.startDrag();
  changed.states.set(0,boardFixture(actors.advisor,{version:5}));changed.tree();
  await changed.drop("en_atencion",changedDrag.transfer);assert.equal(patches(changed).length,0);
});

test("cambiar filtros, alcance o membresía invalida el gesto antes de la consulta diferida",async()=>{
  for(const [label,value] of [["Buscar cliente","Otra persona"],["Estado de atención","closed"]]){
    const p=boardProbe(),drag=p.startDrag();await p.changeFilter(label,value);await p.drop("en_atencion",drag.transfer);
    assert.equal(patches(p).length,0,label);
  }
  const manager=boardProbe({actor:actors.admin}),managerDrag=manager.startDrag();
  await manager.changeFilter("Asesor asignado","4");await manager.drop("en_atencion",managerDrag.transfer);
  assert.equal(patches(manager).length,0);
  for(const props of [{canMove:false},{enabled:false},{actorKey:actors.admin.key},{refreshToken:1}]){
    const p=boardProbe(),drag=p.startDrag(),oldDrop=p.dropTarget("en_atencion").props.onDrop;
    p.updateProps(props);oldDrop(boardDragEvent(drag.transfer));await p.flush();
    assert.equal(patches(p).length,0,JSON.stringify(props));
  }
  const restored=boardProbe(),old=restored.startDrag();
  restored.updateProps({canMove:false});restored.updateProps({canMove:true});
  await restored.drop("en_atencion",old.transfer);assert.equal(patches(restored).length,0);
});

test("cambiar de página mientras se arrastra descarta el gesto aunque la nueva página siga cargando",async()=>{
  const response=deferred(),p=boardProbe({respond:()=>response.promise}),drag=p.startDrag();
  await p.pageNext();await p.drop("en_atencion",drag.transfer);
  assert.equal(patches(p).length,0);
  const result=boardFixture(actors.advisor,{page:2});result.columns=result.columns.filter(column=>column.stage==="nuevo_cliente");
  response.resolve(result);await p.flush();await p.drop("en_atencion",drag.transfer);
  assert.equal(patches(p).length,0);
});

test("un conflicto al soltar refresca la versión y exige un gesto nuevo con otro intento",async()=>{
  let attempts=0;
  const p=boardProbe({respond:request=>request.method==="PATCH"?(++attempts===1?Response.json({error:"Versión en conflicto"},{status:409}):{ok:true}):boardFixture(actors.advisor,{version:attempts===1?5:6,stage:attempts===1?"nuevo_cliente":"en_atencion"})});
  const first=p.startDrag();await p.drop("en_atencion",first.transfer);
  assert.match(p.html(),/Revisa la etapa actual/);assert.doesNotMatch(p.html(),/Etapa guardada/);
  await p.drop("en_atencion",first.transfer);assert.equal(patches(p).length,1);
  const second=p.startDrag();await p.drop("en_atencion",second.transfer);
  const [before,after]=patches(p).map(call=>JSON.parse(call.body));
  assert.equal(before.version,4);assert.equal(after.version,5);assert.notEqual(before.requestId,after.requestId);
  assert.match(p.html(),/Etapa guardada: En atención/);
});

test("tras perder el ACK un segundo arrastre conserva requestId y versión del mismo cambio",async()=>{
  let attempts=0;
  const p=boardProbe({respond:request=>{if(request.method==="PATCH"){if(++attempts===1)throw new Error("ACK perdido");return {ok:true};}return boardFixture(actors.advisor,{stage:"en_atencion",version:5});}});
  const first=p.startDrag();await p.drop("en_atencion",first.transfer);
  assert.match(p.html(),/ACK perdido/);assert.doesNotMatch(p.html(),/Etapa guardada/);
  const second=p.startDrag();assert.notEqual(first.transfer.getData(boardDragMime),second.transfer.getData(boardDragMime));
  await p.drop("en_atencion",second.transfer);
  assert.equal(patches(p).length,2);assert.equal(patches(p)[0].body,patches(p)[1].body);
  assert.match(p.html(),/Etapa guardada: En atención/);
});

test("un 200 sin ACK JSON válido conserva el intento y no presenta ni cuenta un guardado",async()=>{
  for(const invalid of [()=>Response.json(null),()=>Response.json({}),()=>new Response("no es JSON",{status:200})]){
    let attempts=0;
    const p=boardProbe({respond:request=>request.method==="PATCH"?(++attempts===1?invalid():{ok:true}):boardFixture(actors.advisor,{stage:"en_atencion",version:5})});
    const first=p.startDrag();await p.drop("en_atencion",first.transfer);
    assert.doesNotMatch(p.html(),/Etapa guardada/);assert.equal(p.states.get(0).totals.nuevo_cliente,45);
    assert.equal(p.calls.filter(call=>call.method==="GET").length,0);assert.equal(p.actions.filter(action=>action.changed).length,0);
    const retry=p.startDrag();await p.drop("en_atencion",retry.transfer);
    assert.equal(patches(p).length,2);assert.equal(patches(p)[0].body,patches(p)[1].body);
    assert.match(p.html(),/Etapa guardada: En atención/);
  }
});
