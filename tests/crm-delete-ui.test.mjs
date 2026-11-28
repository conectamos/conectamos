import assert from "node:assert/strict";
import test from "node:test";
import { deleteProbe, workspaceDeletionProbe } from "./helpers/crm-composer-harness.mjs";
import { renderWorkspace } from "./helpers/crm-ui-harness.mjs";

test("sólo administración y auditoría ven eliminar en un chat autorizado; asesor no recibe el control",()=>{
  assert.match(renderWorkspace("admin-chat"),/Eliminar definitivamente el historial de esta conversación/);
  assert.match(renderWorkspace("auditor-chat"),/Eliminar definitivamente el historial de esta conversación/);
  assert.doesNotMatch(renderWorkspace("advisor-chat"),/Eliminar definitivamente el historial de esta conversación/);
});
test("el diálogo exige ELIMINAR exacto y explica la irreversibilidad y el alcance CRM",async()=>{
  const p=deleteProbe();await p.click("Eliminar");
  assert.match(p.html(),/Esta acción es irreversible/);assert.match(p.html(),/copias existentes en WhatsApp/);
  assert.match(p.html(),/Contacto de prueba/);assert.match(p.html(),/573000000000/);
  await p.confirm("eliminar");
  assert.equal(p.nodes(node=>node.props?.children==="Eliminar definitivamente")[0].props.disabled,true);
  await p.confirm();await p.click("Eliminar definitivamente");
  const request=p.calls.find(item=>item.method==="DELETE"),body=JSON.parse(request.body);
  assert.equal(body.version,4);assert.equal(body.confirmation,"ELIMINAR");assert.match(body.requestId,/^[a-f\d-]{36}$/);
  assert.deepEqual(Object.keys(body).sort(),["confirmation","requestId","version"]);
  assert.equal(p.actions.filter(item=>item.deleted).length,1);
});
test("si se pierde el ACK no anuncia éxito: consulta y repite el mismo UUID aunque GET ya sea404",async()=>{
  let attempts=0;
  const p=deleteProbe({respond:request=>{if(request.method==="GET")return Response.json({error:"No encontrada"},{status:404});if(++attempts===1)throw new Error("ACK perdido");return {ok:true,deleted:true};}});
  await p.click("Eliminar");await p.confirm();await p.click("Eliminar definitivamente");
  assert.equal(p.actions.some(item=>item.deleted),false);assert.doesNotMatch(p.html(),/Reintentar misma eliminación/);
  await p.click("Comprobar estado");assert.equal(p.actions.some(item=>item.deleted),false);
  await p.click("Reintentar misma eliminación");
  const requests=p.calls.filter(item=>item.method==="DELETE");
  assert.equal(requests[0].body,requests[1].body);assert.equal(p.actions.filter(item=>item.deleted).length,1);
});
test("un envío iniciado bloquea la eliminación y obliga a comprobar sin mostrar un borrado inexistente",async()=>{
  const p=deleteProbe({respond:()=>Response.json({error:"Envío incierto",code:"DELETE_SEND_IN_PROGRESS"},{status:409})});
  await p.click("Eliminar");await p.confirm();await p.click("Eliminar definitivamente");
  assert.match(p.html(),/Espera su confirmación/);assert.match(p.html(),/Comprobar estado/);
  assert.equal(p.actions.some(item=>item.deleted),false);assert.doesNotMatch(p.html(),/Reintentar misma eliminación/);
});
test("tras un bloqueo conocido se consulta una versión nueva y se exige otra confirmación",async()=>{
  const p=deleteProbe({respond:request=>request.method==="DELETE"?Response.json({error:"Envío iniciado",code:"DELETE_SEND_IN_PROGRESS"},{status:409}):{conversation:{id:"11111111-1111-4111-8111-111111111111",version:5},permissions:{canDelete:true}}});
  await p.click("Eliminar");await p.confirm();await p.click("Eliminar definitivamente");await p.click("Comprobar estado");
  assert.equal(p.nodes(node=>node.props?.children==="Eliminar definitivamente")[0].props.disabled,true);
  assert.ok(p.actions.some(item=>item.checked));assert.equal(p.actions.some(item=>item.deleted),false);
  await p.click("Cancelar");assert.equal(p.calls.filter(item=>item.method==="DELETE").length,1);
});
test("un DELETE404 no se confunde con confirmación de este intento",async()=>{
  const p=deleteProbe({respond:()=>Response.json({error:"No encontrada"},{status:404})});
  await p.click("Eliminar");await p.confirm();await p.click("Eliminar definitivamente");
  assert.equal(p.actions.some(item=>item.deleted),false);assert.ok(p.actions.some(item=>item.denied===404));
});
test("recuperar un intento guardado no crea otro requestId ni permite otra eliminación sin consultar",async()=>{
  const p=deleteProbe({restored:true});await p.click("Eliminar");
  assert.match(p.html(),/intento de eliminación pendiente/);assert.equal(p.calls.length,0);
  await p.click("Comprobar estado");await p.click("Reintentar misma eliminación");
  assert.equal(JSON.parse(p.calls.find(item=>item.method==="DELETE").body).requestId,"88888888-8888-4888-8888-888888888888");
});
test("un ACK confirmado limpia selección, historial, borrador y visor y refresca la bandeja",async()=>{
  const p=workspaceDeletionProbe();await p.acknowledgeDelete();
  assert.equal(p.states.get(2),null);assert.equal(p.states.get(1),null);assert.deepEqual(p.states.get(16),{});assert.equal(p.states.get(20),null);
  assert.match(p.html(),/historial eliminados definitivamente del CRM/);assert.ok(p.calls.some(item=>item.url.startsWith("/api/crm?")));
});
