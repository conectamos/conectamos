import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderWorkspace, renderSalesRole, stages, ROOT } from "./helpers/crm-ui-harness.mjs";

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
  for(const label of ["Atendidos","Ventas","Conversión","Respuesta","Ver bandeja","Deshabilitar","Respuestas rápidas"])assert.ok(team.includes(label));
});
test("auditor accede a todas las bandejas y asignación sin controles exclusivos de administración",()=>{
  const chat=renderWorkspace("auditor-chat"),team=renderWorkspace("auditor-team");
  assert.match(chat,/>Auditor<\/span>/);assert.match(chat,/Asesor asignado/);assert.match(chat,/Bandeja de asesor/);
  assert.match(chat,/<option value="unassigned">Sin asignar<\/option>/);
  assert.match(team,/Ver bandeja/);assert.match(team,/Atendidos/);
  assert.doesNotMatch(team,/>Deshabilitar<\/button>/);assert.doesNotMatch(team,/>Habilitar<\/button>/);
  assert.doesNotMatch(team,/Crear respuesta|Guardar respuesta|Archivar<\/button>/);
});

test("gestores consultan el peso real del reparto y distinguen la cohorte de 30 días de la cartera actual",()=>{
  for(const role of ["admin","auditor"]){
    const html=renderWorkspace(`${role}-team`);
    assert.match(html,/<th>Peso de reparto<\/th>/);assert.match(html,/<td>2 \/ 5<\/td>/);
    assert.match(html,/Atendidos · 30 días/);assert.match(html,/Conversión · 30 días/);
    assert.match(html,/clientes únicos con una respuesta confirmada del asesor/);
    assert.match(html,/Sin muestra suficiente, el peso es 1/);
    assert.match(html,/Asignados muestra los clientes actualmente asignados/);
    assert.doesNotMatch(html,/Conversión = clientes actualmente/);
  }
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
