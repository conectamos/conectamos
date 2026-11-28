import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderWorkspace, renderSalesRole, stages, actors, ROOT } from "./helpers/crm-ui-harness.mjs";
import { teamPanelProbe, workspaceAvailabilityProbe } from "./helpers/crm-composer-harness.mjs";

test("asesor sólo recibe navegación CRM en el perfil VENDEDOR",()=>{
  assert.match(renderSalesRole("VENDEDOR"),/href="\/dashboard\/crm"/);
  assert.doesNotMatch(renderSalesRole("APOYO_OPERATIVO"),/href="\/dashboard\/crm"/);
});
test("asesor muestra bandeja personal, disponibilidad y ficha sin reasignación",()=>{
  const html=renderWorkspace("advisor-chat");
  assert.match(html,/Mi bandeja/);assert.match(html,/No disponible/);assert.match(html,/aria-label="Mensajes"/);
  assert.doesNotMatch(html,/Asesor asignado/);assert.doesNotMatch(html,/href="\/dashboard\/atencion"/);
  for(const label of Object.values(stages))assert.ok(html.includes(label));
  assert.match(html,/Notas internas/);assert.match(html,/Tareas de seguimiento/);assert.match(html,/Entregado/);
});
test("administración ve bandejas de asesores, reasignación y resultados reales de fixtures",()=>{
  const chat=renderWorkspace("admin-chat"),team=renderWorkspace("admin-team");
  assert.match(chat,/Asesor asignado/);assert.match(chat,/Bandeja de asesor/);assert.match(chat,/Atendidas/);
  for(const label of ["Atendidos","Ventas","Conversión","Respuesta","Ver bandeja","Retirar","Agregar asesor","Respuestas rápidas"])assert.ok(team.includes(label));
});
test("auditor accede a bandejas, asignación y candidatos para gestionar equipo, con respuestas rápidas reservadas a administración",()=>{
  const chat=renderWorkspace("auditor-chat"),team=renderWorkspace("auditor-team");
  assert.match(chat,/>Auditor<\/span>/);assert.match(chat,/Asesor asignado/);assert.match(chat,/Bandeja de asesor/);
  assert.match(chat,/<option value="unassigned">Sin asignar<\/option>/);
  assert.match(team,/Ver bandeja/);assert.match(team,/Atendidos/);
  assert.doesNotMatch(team,/>Deshabilitar<\/button>/);assert.doesNotMatch(team,/>Habilitar<\/button>/);
  assert.match(team,/>Retirar<\/button>/);assert.match(team,/Agregar asesor al CRM/);
  assert.match(team,/<option value="4">Asesora por incorporar · prueba<\/option>/);
  assert.doesNotMatch(team,/Crear respuesta|Guardar respuesta|Archivar<\/button>/);
});

test("gestores ven asignación manual y métricas sin controles ni textos de reparto automático",()=>{
  for(const role of ["admin","auditor"]){
    const html=renderWorkspace(`${role}-team`);
    assert.match(html,/Los chats nuevos quedan pendientes hasta que administración o auditoría los asigne/);
    assert.match(html,/Atendidos · 30 días/);assert.match(html,/Conversión · 30 días/);
    assert.match(html,/clientes únicos con respuesta confirmada/);
    assert.match(html,/Asignados muestra la cartera actual/);
    assert.doesNotMatch(html,/Peso de reparto|Round Robin|reparto considera|parte entera|pasar el turno|peso es/);
    assert.doesNotMatch(html,/Conversión = clientes actualmente/);
  }
});
test("el equipo muestra sólo integrantes y agrega únicamente un candidato real seleccionado",async()=>{
  const p=teamPanelProbe();
  assert.match(p.html(),/<th scope="row">Asesora del equipo · prueba/);
  assert.doesNotMatch(p.html(),/<th scope="row">Asesor externo al equipo/);
  assert.match(p.html(),/Desconectado/);assert.match(p.html(),/No disponible/);
  await p.submitAdd();assert.deepEqual(p.actions,[]);
  await p.chooseCandidate();await p.submitAdd();
  assert.deepEqual(p.actions,[{profileId:4,enabled:true}]);
  assert.equal(p.nodes(node=>node.type==="select")[0].props.value,"");
});
test("retirar exige confirmación concreta y conserva explicación de pendientes e historial",async()=>{
  const p=teamPanelProbe();
  await p.click("Retirar");
  assert.deepEqual(p.actions,[]);
  assert.match(p.html(),/<dialog[^>]*aria-labelledby="crm-remove-advisor-title"[^>]*aria-describedby="crm-remove-advisor-effect"/);
  assert.match(p.html(),/4 clientes asignados actualmente/);
  assert.match(p.html(),/conversaciones abiertas quedarán pendientes/);
  assert.match(p.html(),/conversaciones cerradas conservarán su responsable y el historial/);
  await p.click("Cancelar");assert.deepEqual(p.actions,[]);assert.doesNotMatch(p.html(),/<dialog/);
  await p.click("Retirar");await p.click("Confirmar retiro");
  assert.deepEqual(p.actions,[{profileId:2,enabled:false}]);assert.doesNotMatch(p.html(),/<dialog/);
});
test("un retiro rechazado conserva el modal y el integrante para poder corregir o cancelar",async()=>{
  const p=teamPanelProbe({result:false});
  await p.click("Retirar");await p.click("Confirmar retiro");
  assert.deepEqual(p.actions,[{profileId:2,enabled:false}]);assert.match(p.html(),/<dialog/);
  assert.match(p.html(),/<th scope="row">Asesora del equipo · prueba/);
});
test("sin capacidad para gestionar equipo sólo se consultan las bandejas, sin incorporación ni retiro",async()=>{
  const p=teamPanelProbe({canManage:false});
  assert.doesNotMatch(p.html(),/Agregar asesor|>Retirar<|Seleccionar asesor/);
  await p.click("Ver bandeja");assert.deepEqual(p.actions,[{inbox:2}]);
});
test("la capacidad de auditor permite agregar candidato y retirar integrante con confirmación",async()=>{
  const p=teamPanelProbe({canManage:actors.auditor.canManageAdvisors});
  await p.chooseCandidate();await p.submitAdd();
  assert.deepEqual(p.actions,[{profileId:4,enabled:true}]);
  await p.click("Retirar");assert.equal(p.actions.length,1);
  await p.click("Confirmar retiro");
  assert.deepEqual(p.actions,[{profileId:4,enabled:true},{profileId:2,enabled:false}]);
});
test("la ayuda distingue presencia dentro del CRM, incorporación y disponibilidad sin bloquear la asignación manual",()=>{
  const html=renderWorkspace("auditor-team");
  assert.match(html,/Conectado indica actividad reciente dentro del CRM con una sesión vigente/);
  assert.match(html,/el asesor debe abrir su CRM y activar Disponible/);
  assert.match(html,/Agregarlo al equipo no inicia su sesión/);
  assert.match(html,/Puedes asignarle chats manualmente aunque esté desconectado o no disponible/);
});
test("sin candidatos elegibles el selector y el alta quedan deshabilitados",()=>{
  const p=teamPanelProbe({candidateCount:0});
  assert.match(p.html(),/No hay otros perfiles de asesor elegibles/);
  assert.equal(p.nodes(node=>node.type==="select")[0].props.disabled,true);
});
test("asignación manual ofrece integrantes activos aunque estén desconectados y no ofrece candidatos sin incorporar",()=>{
  const html=renderWorkspace("admin-offline-chat");
  assert.match(html,/<option value="2" selected="">Asesor · prueba aislada · desconectado<\/option>/);
  assert.doesNotMatch(html,/<option value="4"/);
});
test("asesor retirado conserva lectura del historial cerrado con autor real y sin controles de escritura activos",()=>{
  const html=renderWorkspace("advisor-retired");
  assert.match(html,/Tu perfil no forma parte del equipo del CRM/);
  assert.match(html,/Cerrada/);assert.match(html,/Enviado por<\/span><strong>Asesor · prueba aislada/);
  assert.match(html,/<textarea[^>]*id="crm-reply"[^>]*disabled=""/);
  assert.match(html,/<button[^>]*disabled=""[^>]*>Guardar nota<\/button>/);
});
test("administración conserva el responsable histórico retirado como referencia sin ofrecerlo para nuevas asignaciones",()=>{
  const html=renderWorkspace("admin-retired-chat");
  assert.match(html,/<option value="2" disabled="" selected="">Asesor · prueba aislada · fuera del equipo activo<\/option>/);
});
test("un retiro concurrente informado por presencia conserva el historial y desactiva disponibilidad",async()=>{
  const p=workspaceAvailabilityProbe();await p.markAvailable();
  assert.equal(p.states.get(2),"11111111-1111-4111-8111-111111111111");
  assert.equal(p.states.get(1).conversation.status,"closed");assert.equal(p.states.get(17),false);
  assert.match(p.html(),/Puedes consultar tu historial cerrado/);
});
test("otros errores de permiso de presencia mantienen la revocación global de datos",async()=>{
  const p=workspaceAvailabilityProbe("FORBIDDEN");await p.markAvailable();
  assert.equal(p.states.get(2),null);assert.equal(p.states.get(1),null);assert.equal(p.states.get(0),null);
});
test("cada mensaje saliente conserva el autor registrado, incluso documentos y tras reasignación",()=>{
  const html=renderWorkspace("advisor-authors");
  assert.equal((html.match(/class="crm_messageAuthor"/g)||[]).length,3);
  assert.match(html,/Enviado por<\/span><strong>Asesor anterior · prueba<\/strong>/);
  assert.match(html,/Enviado por<\/span><strong>Asesora de documentos · prueba<\/strong>/);
  assert.match(html,/Enviado por<\/span><strong>Asesor · prueba aislada<\/strong>/);
});
test("no inventa la identidad del remitente cuando el mensaje histórico no tiene autor",()=>{
  const html=renderWorkspace("advisor-author-missing");
  assert.match(html,/Enviado por<\/span><strong>Autor no disponible<\/strong>/);
  assert.doesNotMatch(html,/Enviado por<\/span><strong>Asesor · prueba aislada<\/strong>/);
});
test("ventana vencida bloquea texto libre pero permite abrir plantilla aprobada",()=>{
  const html=renderWorkspace("advisor-expired");
  assert.match(html,/La ventana de respuesta terminó/);
  assert.match(html,/<textarea[^>]*id="crm-reply"[^>]*disabled=""/);
  assert.match(html,/<button[^>]*>.*?Plantilla aprobada<\/button>/);
  assert.doesNotMatch(html,/<button[^>]*disabled=""[^>]*>[^<]*Plantilla aprobada/);
});
test("un intento incierto bloquea el borrador y ofrece consulta sin inventar envío",()=>{
  const html=renderWorkspace("advisor-uncertain");
  assert.match(html,/Consultar envío/);assert.match(html,/Envío pendiente de confirmación/);
  assert.match(html,/<textarea[^>]*id="crm-reply"[^>]*disabled=""/);
  assert.doesNotMatch(html,/Reintentar mismo envío/);
});
test("bandeja vacía tiene estado claro y no inventa conversaciones",()=>{
  const html=renderWorkspace("advisor-empty");
  assert.match(html,/Bandeja sin conversaciones/);assert.doesNotMatch(html,/Contacto de prueba aislada/);
});
test("mensajes se agrupan por día de Colombia al cruzar medianoche UTC",()=>{
  const html=renderWorkspace("advisor-bogota");
  assert.equal((html.match(/class="crm_day"/g)||[]).length,1);
});
test("realtime revoca datos y layout ofrece navegación móvil y foco visible",()=>{
  const source=readFileSync(join(ROOT,"app/dashboard/crm/workspace.tsx"),"utf8");
  const css=readFileSync(join(ROOT,"app/dashboard/crm/crm.module.css"),"utf8");
  assert.match(source,/addEventListener\("unauthorized"/);assert.match(source,/selectedRef\.current === id/);
  assert.match(css,/@media\(max-width:650px\)/);assert.match(css,/\.hasSelection \.inbox \{ display:none/);
  assert.match(css,/:focus-visible/);assert.match(css,/prefers-reduced-motion/);
});
