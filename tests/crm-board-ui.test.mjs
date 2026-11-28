import assert from "node:assert/strict";
import test from "node:test";
import { actors, boardFixture, renderWorkspace, stages } from "./helpers/crm-ui-harness.mjs";
import { boardProbe } from "./helpers/crm-composer-harness.mjs";

test("tablero presenta las siete etapas, totales de API y paginación sin confundir tarjetas visibles con clientes",()=>{
  const html=renderWorkspace("advisor-board");
  for(const label of Object.values(stages))assert.ok(html.includes(label));
  assert.match(html,/45 clientes en el tablero/);assert.match(html,/1 \/ 3 · 45 clientes/);
  assert.match(html,/Las conversaciones que tienes asignadas/);assert.match(html,/Mover a etapa/);
  assert.match(html,/>Bandeja<\/button>/);assert.match(html,/>Tablero<\/button>/);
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
