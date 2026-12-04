import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderWorkspace, renderSalesRole, stages, actors, ROOT, clientNameProbe, workspaceRenameProbe, financialTagsProbe, financialOptions, workspaceSectionProbe, groupsProbe, groupFixture, rankingProbe, recordingProbe, quickReplyVariableProbe } from "./helpers/crm-ui-harness.mjs";
import { teamPanelProbe, workspaceAvailabilityProbe } from "./helpers/crm-composer-harness.mjs";

test("vendedor y apoyo reciben Mensajes internos según el permiso de su perfil",()=>{
  assert.match(renderSalesRole("VENDEDOR"),/href="\/dashboard\/crm"/);
  assert.match(renderSalesRole("VENDEDOR"),/href="\/dashboard\/crm\/mensajes"/);
  assert.doesNotMatch(renderSalesRole("APOYO_OPERATIVO"),/href="\/dashboard\/crm"/);
  assert.match(renderSalesRole("APOYO_OPERATIVO"),/href="\/dashboard\/crm\/mensajes"/);
  assert.doesNotMatch(renderSalesRole("APOYO_OPERATIVO",{canAccessCrmInternal:false}),/href="\/dashboard\/crm\/mensajes"/);
});
test("asesor muestra bandeja personal, disponibilidad y ficha sin reasignación",()=>{
  const html=renderWorkspace("advisor-chat");
  assert.match(html,/Mi bandeja/);assert.match(html,/No disponible/);assert.match(html,/aria-label="Mensajes"/);
  assert.match(html,/href="\/dashboard\/crm\/mensajes"/);
  assert.doesNotMatch(html,/Asesor asignado/);assert.doesNotMatch(html,/href="\/dashboard\/atencion"/);
  for(const label of Object.values(stages))assert.ok(html.includes(label));
  assert.match(html,/Notas internas/);assert.match(html,/Tareas de seguimiento/);assert.match(html,/Entregado/);
});
test("administración ve bandejas de asesores, reasignación y resultados reales de fixtures",()=>{
  const chat=renderWorkspace("admin-chat"),team=renderWorkspace("admin-team");
  assert.match(chat,/Asesor asignado/);assert.match(chat,/Bandeja de asesor/);assert.match(chat,/Atendidas/);
  assert.match(chat,/href="\/dashboard\/crm\/mensajes"/);
  assert.doesNotMatch(renderWorkspace("admin-chat",{canAccessInternal:false}),/href="\/dashboard\/crm\/mensajes"/);
  for(const label of ["Atendidos","Ventas","Conversión","Respuesta","Ver bandeja","Retirar","Agregar asesor","Respuestas rápidas"])assert.ok(team.includes(label));
});
test("auditor accede a bandejas, asignación y candidatos para gestionar equipo, con respuestas rápidas reservadas a administración",()=>{
  const chat=renderWorkspace("auditor-chat"),team=renderWorkspace("auditor-team");
  assert.match(chat,/>Auditor<\/span>/);assert.match(chat,/Asesor asignado/);assert.match(chat,/Bandeja de asesor/);
  assert.match(chat,/href="\/dashboard\/crm\/mensajes"/);
  assert.match(chat,/<option value="unassigned">Sin asignar<\/option>/);
  assert.match(team,/Ver bandeja/);assert.match(team,/Atendidos/);
  assert.doesNotMatch(team,/>Deshabilitar<\/button>/);assert.doesNotMatch(team,/>Habilitar<\/button>/);
  assert.match(team,/>Retirar<\/button>/);assert.match(team,/Seleccionar asesor/);
  assert.match(team,/<option value="4">Asesora por incorporar · prueba<\/option>/);
  assert.doesNotMatch(team,/Crear respuesta|Guardar respuesta|Archivar<\/button>/);
});

test("gestores conservan las métricas de 30 días y las explicaciones de asignación manual",()=>{
  for(const role of ["admin","auditor"]){
    const html=renderWorkspace(`${role}-team`);
    assert.match(html,/Los chats nuevos quedan pendientes hasta que administración o auditoría los asigne/);
    assert.match(html,/Ranking de conversión · 30 días/);
    assert.match(html,/<th[^>]*>Atendidos<\/th>/);assert.match(html,/<th[^>]*>Conversión<\/th>/);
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
  assert.match(p.html(),/<dialog[\s\S]*role="alert">No fue posible retirar al asesor[\s\S]*<\/dialog>/);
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

test("la presentación compacta conserva filtros desplegables, ficha y navegación según el perfil",()=>{
  for(const role of ["advisor","admin","auditor"]){
    const html=renderWorkspace(`${role}-chat`);
    assert.match(html,/<nav aria-label="Navegación del CRM"/);
    assert.match(html,/<details class="crm_filterDisclosure"><summary>/);
    assert.match(html,/Estado de atención/);assert.match(html,/Etapa comercial/);
    assert.match(html,/aria-label="Ficha del cliente"/);assert.match(html,/Información y seguimiento/);
    assert.match(html,/aria-label="Volver a la bandeja"/);assert.match(html,/id="crm-reply"/);
    assert.doesNotMatch(html,/Pendientes de atención|Conversaciones abiertas|Historial de atención|CRM · CONECTAMOS/);
    if(role==="advisor")assert.doesNotMatch(html,/Bandeja de asesor/);
    else assert.match(html,/Bandeja de asesor/);
  }
});

test("editar y restaurar nombre respeta validación, cancelación, permisos y bloqueo durante guardado",async()=>{
  const p=clientNameProbe();
  assert.match(p.html(),/Editar nombre/);assert.doesNotMatch(p.html(),/Usar nombre de WhatsApp/);
  await p.click("Editar nombre");
  assert.match(p.html(),/<label for="crm-client-name">Nombre del cliente/);
  assert.match(p.html(),/<input[^>]*maxLength="160"[^>]*required=""/);
  assert.match(p.html(),/no cambia el perfil de WhatsApp ni el teléfono/);
  assert.match(p.html(),/value="Contacto de prueba aislada con nombre extenso"/);
  for(const value of ["   ","a".repeat(161)]){await p.edit(value);await p.submit();assert.deepEqual(p.actions,[]);assert.match(p.html(),/entre 1 y 160 caracteres/);}
  await p.edit("   Nombre elegido   ");await p.submit();
  assert.deepEqual(p.actions,[{action:"rename",name:"Nombre elegido"}]);assert.doesNotMatch(p.html(),/<form/);
  const reset=clientNameProbe({customName:"Nombre CRM"});
  await reset.click("Editar nombre");await reset.edit("Edición descartada");await reset.click("Cancelar");assert.deepEqual(reset.actions,[]);
  await reset.click("Usar nombre de WhatsApp");assert.deepEqual(reset.actions,[{action:"rename",name:null}]);
  assert.doesNotMatch(renderWorkspace("advisor-retired"),/Editar nombre|Usar nombre de WhatsApp/);
  const revoked=clientNameProbe();await revoked.click("Editar nombre");await revoked.edit("No autorizado");
  const revokedSubmit=revoked.nodes(node=>node.type==="form")[0].props.onSubmit;
  revoked.updateProps({canManage:false});revokedSubmit({preventDefault(){}});await revoked.flush();
  assert.deepEqual(revoked.actions,[]);assert.equal(revoked.html(),"");
  let resolve;const result=new Promise(done=>{resolve=done;});
  const pending=clientNameProbe({customName:"Nombre CRM",mutate:()=>result});
  await pending.click("Editar nombre");await pending.edit("Cambio pendiente");const submit=pending.nodes(node=>node.type==="form")[0].props.onSubmit;
  submit({preventDefault(){}});submit({preventDefault(){}});await pending.flush();
  assert.equal(pending.actions.length,1);assert.match(pending.html(),/Guardando…/);assert.equal(pending.nodes(node=>node.type==="input")[0].props.disabled,true);
  resolve(false);await pending.flush();assert.match(pending.html(),/value="Cambio pendiente"/);assert.match(pending.html(),/No se confirmó el nombre/);
});
test("renombrado confirmado respeta roles, conserva identidad y autores, y recarga bandeja y detalle tras ACK",async()=>{
  let resolve;const ack=new Promise(done=>{resolve=done;});
  const p=workspaceRenameProbe({respond:()=>ack});
  const initial=p.states.get(1).conversation,author=p.states.get(1).messages[1].author;
  const pending=p.mutate({action:"rename",name:"Cliente renombrado"});assert.equal(p.states.get(1).conversation.name,initial.name);
  p.setServerConversation({name:"Cliente renombrado",customName:"Cliente renombrado",version:5});resolve({ok:true});assert.equal(await pending,true);
  assert.equal(p.states.get(1).conversation.name,"Cliente renombrado");assert.equal(p.states.get(1).messages[1].author,author);
  assert.equal(p.states.get(1).conversation.phone,initial.phone);assert.equal(p.states.get(1).conversation.contactId,initial.contactId);
  assert.ok(p.calls.some(call=>call.method==="GET"&&call.url.startsWith("/api/crm?")));
  assert.ok(p.calls.some(call=>call.method==="GET"&&call.url===`/api/crm/${initial.id}`));
  const body=JSON.parse(p.calls.find(call=>call.method==="PATCH").body);
  assert.deepEqual(Object.keys(body).sort(),["action","name","requestId","version"]);assert.equal(body.version,4);
  for(const role of ["advisor","admin","auditor"]){const allowed=workspaceRenameProbe({role});assert.equal(await allowed.mutate({action:"rename",name:"Nombre permitido"}),true);assert.equal(allowed.calls.filter(call=>call.method==="PATCH").length,1);}
  const denied=workspaceRenameProbe({manage:false});assert.equal(await denied.mutate({action:"rename",name:"No autorizado"}),false);assert.deepEqual(denied.calls,[]);
});
test("renombrado sin ACK conserva UUID/version y un conflicto tardío no altera otro chat ni su borrador",async()=>{
  for(const invalid of [null,{}, {ok:false}, "malformed", "network"]){
    let count=0;const p=workspaceRenameProbe({respond:()=>{if(++count>1)return {ok:true};if(invalid==="network")throw new Error("Conexión perdida");return invalid==="malformed"?new Response("no-json",{status:200}):invalid;}});
    assert.equal(await p.mutate({action:"rename",name:"Nombre por confirmar"}),false);
    assert.notEqual(p.states.get(15),"Gestión guardada.");assert.match(p.states.get(14),invalid==="network"?/Conexión perdida/:/no confirmó el cambio/);
    p.setConversation({version:5});assert.equal(await p.mutate({action:"rename",name:"Nombre por confirmar"}),true);
    const bodies=p.calls.filter(call=>call.method==="PATCH").map(call=>JSON.parse(call.body));assert.deepEqual(bodies[0],bodies[1]);assert.equal(bodies[0].version,4);
  }
  let resolve;const response=new Promise(done=>{resolve=done;});const p=workspaceRenameProbe({respond:()=>response});
  const pending=p.mutate({action:"rename",name:"Cambio anterior"});p.openOther();
  resolve(Response.json({error:"La conversación cambió"},{status:409}));assert.equal(await pending,false);
  assert.equal(p.states.get(2),p.otherId);assert.equal(p.states.get(1).conversation.id,p.otherId);
  assert.equal(p.states.get(16)[p.otherId].text,"Borrador del otro cliente");assert.equal(p.states.get(14),"");
  assert.equal(p.calls.filter(call=>call.method==="GET").length,0);
});

test("etiquetas ofrece financieras del inbox, añade el nombre canónico completo y evita duplicados o valores ajenos",async()=>{
  const html=renderWorkspace("advisor-chat");
  assert.match(html,/<label for="crm-financial-tag">Financiera/);assert.ok(html.includes(financialOptions[0].name));assert.ok(html.includes(financialOptions[1].name));
  assert.doesNotMatch(html,/Nueva etiqueta/);
  const legacy="Etiqueta histórica · prueba",long=financialOptions[1],p=financialTagsProbe({options:[...financialOptions,{id:73,name:financialOptions[0].name}]});
  assert.equal(p.nodes(node=>node.type==="option"&&node.props.value===73).length,0);
  await p.choose(999);await p.submit();assert.deepEqual(p.actions,[]);
  await p.choose(long.id);await p.submit();assert.deepEqual(p.actions,[{action:"tags",tags:[legacy,long.name]}]);
  assert.ok(long.name.length>160);assert.equal(p.nodes(node=>node.type==="select")[0].props.value,"");
  assert.equal(p.nodes(node=>node.props?.["aria-label"]===`Quitar etiqueta ${long.name}`).length,0,"No optimistic tag before server data");
  const duplicate=financialTagsProbe({tags:[legacy,financialOptions[0].name]});
  assert.equal(duplicate.nodes(node=>node.type==="option"&&node.props.value===financialOptions[0].id)[0].props.disabled,true);
  await duplicate.choose(financialOptions[0].id);await duplicate.submit();assert.deepEqual(duplicate.actions,[]);
  await duplicate.remove(legacy);assert.deepEqual(duplicate.actions,[{action:"tags",tags:[financialOptions[0].name]}]);
});
test("catálogo vacío, fallido o cargando no inventa opciones y los permisos y límites se revalidan al guardar",async()=>{
  const empty=financialTagsProbe({options:[]});assert.match(empty.html(),/El catálogo no tiene financieras disponibles/);assert.equal(empty.nodes(node=>node.type==="select")[0].props.disabled,true);await empty.submit();assert.deepEqual(empty.actions,[]);
  const failed=financialTagsProbe({optionsError:"No se pudo cargar el catálogo de financieras."});assert.match(failed.html(),/role="alert"/);assert.doesNotMatch(failed.html(),/Financiera del catálogo · prueba/);await failed.submit();assert.deepEqual(failed.actions,[]);
  await failed.click("Reintentar catálogo");await failed.remove("Etiqueta histórica · prueba");assert.deepEqual(failed.actions,[{retry:true},{action:"tags",tags:[]}]);
  const loading=financialTagsProbe({loading:true});assert.match(loading.html(),/Cargando financieras/);assert.equal(loading.nodes(node=>node.type==="select")[0].props.disabled,true);await loading.submit();assert.deepEqual(loading.actions,[]);
  const readonly=financialTagsProbe({canManage:false});assert.doesNotMatch(readonly.html(),/<form/);assert.equal(readonly.nodes(node=>node.type==="button")[0].props.disabled,true);
  const full=financialTagsProbe({tags:Array.from({length:15},(_,i)=>`Etiqueta anterior ${i}`)});assert.match(full.html(),/hasta 15 etiquetas/);assert.equal(full.nodes(node=>node.type==="select")[0].props.disabled,true);
  for(const change of [{canManage:false},{busy:true},{options:[]},{loading:true},{optionsError:"Catálogo no disponible"}]){
    const p=financialTagsProbe();await p.choose(financialOptions[0].id);const submit=p.nodes(node=>node.type==="form")[0].props.onSubmit;p.updateProps(change);submit({preventDefault(){}});await p.flush();assert.deepEqual(p.actions,[]);
  }
});
test("etiquetas conserva selección mientras guarda o falla y confirma persistencia sólo tras ACK con UUID/version del intento",async()=>{
  let resolve;const response=new Promise(done=>{resolve=done;}),p=financialTagsProbe({mutate:()=>response});await p.choose(financialOptions[0].id);
  const submit=p.nodes(node=>node.type==="form")[0].props.onSubmit;submit({preventDefault(){}});submit({preventDefault(){}});await p.flush();assert.equal(p.actions.length,1);assert.equal(p.nodes(node=>node.type==="select")[0].props.disabled,true);
  resolve(false);await p.flush();assert.equal(p.nodes(node=>node.type==="select")[0].props.value,String(financialOptions[0].id));assert.match(p.html(),/No se confirmó el cambio de etiquetas/);
  let count=0;const patch={action:"tags",tags:["Etiqueta histórica · prueba",financialOptions[0].name]},workspace=workspaceRenameProbe({respond:()=>++count===1?null:{ok:true}});
  const initial=workspace.states.get(1).conversation.tags;assert.equal(await workspace.mutate(patch),false);assert.deepEqual(workspace.states.get(1).conversation.tags,initial);assert.notEqual(workspace.states.get(15),"Gestión guardada.");
  workspace.setServerConversation({tags:patch.tags,version:5});assert.equal(await workspace.mutate(patch),true);
  assert.deepEqual(workspace.states.get(1).conversation.tags,patch.tags);
  const bodies=workspace.calls.filter(call=>call.method==="PATCH").map(call=>JSON.parse(call.body));assert.deepEqual(bodies[0],bodies[1]);assert.equal(bodies[0].version,4);
  assert.ok(workspace.calls.some(call=>call.method==="GET"&&call.url.startsWith("/api/crm?")));assert.ok(workspace.calls.some(call=>call.method==="GET"&&call.url===`/api/crm/${workspace.states.get(1).conversation.id}`));
});

test("Cerrados consulta su sección y vuelve a cargar Bandeja desde Tablero o Equipo, sin mezclar filas ni perder metadata y borradores",async()=>{
  const p=workspaceSectionProbe({role:"admin",seeds:{3:"prueba",4:"open",5:"en_estudio_credito",6:"2",7:3}});
  try{
    assert.match(p.html(),/<button[^>]*aria-label="Cerrados"/);await p.runList();const team=p.states.get(0).team;
    await p.click("Cerrados");assert.equal(p.states.get(8),"closed");assert.equal(p.states.get(7),1);assert.equal(p.states.get(2),null);
    assert.deepEqual(p.states.get(0).conversations,[]);assert.equal(p.states.get(0).schemaReady,true);assert.equal(p.states.get(0).team,team);assert.match(p.html(),/Cargando conversaciones/);
    await p.runList();const query=new URL(p.calls.at(-1).url,"https://qa.invalid").searchParams;
    assert.equal(query.get("section"),"closed");assert.equal(query.get("page"),"1");assert.equal(query.get("search"),"prueba");assert.equal(query.get("stage"),"en_estudio_credito");assert.equal(query.get("assigneeProfileId"),"2");assert.equal(query.get("filter"),"all");
    await p.click("Tablero");await p.runList();await p.click("Bandeja");assert.equal(await p.runList(),true);assert.equal(p.states.get(0).conversations[0].status,"open");
    await p.click("Equipo");await p.runList();p.openTeamInbox(2);assert.equal(await p.runList(),true);assert.equal(p.states.get(8),"inbox");assert.equal(p.states.get(6),"2");assert.equal(new URL(p.calls.at(-1).url,"https://qa.invalid").searchParams.get("section"),"active");
    assert.equal(p.states.get(16)[p.otherId].text,"Borrador de otro cliente");
  }finally{p.dispose();}
});
test("cerrar o reabrir confirmado limpia la selección del apartado y una tarjeta cerrada abre Cerrados con el historial permitido",async()=>{
  for(const [view,next] of [["inbox","closed"],["closed","open"]]){
    let p;p=workspaceSectionProbe({view,respond:(request,base)=>{if(request.method==="PATCH")p.setStatus(JSON.parse(request.body).status);return base;}});
    try{assert.equal(await p.mutate({action:"status",status:next}),true);await p.flush();assert.equal(p.states.get(8),view);assert.equal(p.states.get(2),null);assert.equal(p.states.get(1),null);assert.equal(p.states.get(0).total,0);assert.equal(p.states.get(16)[p.otherId].text,"Borrador de otro cliente");}finally{p.dispose();}
  }
  const p=workspaceSectionProbe({view:"board",status:"closed",retired:true});
  try{p.openBoardCard("closed");assert.equal(p.states.get(8),"closed");await p.runList();await p.runDetail();assert.equal(p.states.get(1).conversation.status,"closed");assert.equal(p.states.get(1).permissions.manage,false);assert.equal(p.states.get(16)[p.otherId].text,"Borrador de otro cliente");}finally{p.dispose();}
});
test("lecturas tardías de lista o detalle no reintroducen un chat que cerró ni reemplazan otra sección",async()=>{
  let resolveList,firstList=true;const p=workspaceSectionProbe({respond:(request,base)=>{if(request.url.startsWith("/api/crm?")&&firstList){firstList=false;return new Promise(resolve=>{resolveList=()=>resolve(base);});}return base;}});
  try{
    await p.runList();p.setStatus("closed");await p.runDetail();await p.flush();assert.equal(p.states.get(2),null);assert.equal(p.states.get(0).total,0);
    resolveList();await p.flush();assert.deepEqual(p.states.get(0).conversations,[]);assert.equal(p.states.get(0).total,0);
  }finally{p.dispose();}
  let resolveDetail,firstDetail=true;const q=workspaceSectionProbe({respond:(request,base)=>{if(!request.url.includes("?")&&firstDetail){firstDetail=false;return new Promise(resolve=>{resolveDetail=()=>resolve(base);});}return base;}});
  try{
    await q.runDetail();await q.click("Cerrados");await q.runDetail();q.setStatus("closed");await q.runList();q.selectCurrent();await q.runDetail();assert.equal(q.states.get(1).conversation.status,"closed");
    resolveDetail();await q.flush();assert.equal(q.states.get(8),"closed");assert.equal(q.states.get(1).conversation.status,"closed");assert.equal(q.states.get(16)[q.otherId].text,"Borrador de otro cliente");
  }finally{q.dispose();}
});

test("Grupos ofrece navegación al equipo vigente y una conexión pendiente sin nombres ni mensajes inventados",()=>{
  for(const role of ["advisor","admin","auditor"])assert.match(renderWorkspace(`${role}-chat`),/<button[^>]*aria-label="Grupos"/);
  assert.doesNotMatch(renderWorkspace("advisor-retired"),/<button[^>]*aria-label="Grupos"/);
  const pending=groupsProbe({data:{configured:false,group:null,messages:[],hasMore:false}});
  assert.match(pending.html(),/Conexión de grupos pendiente/);assert.doesNotMatch(pending.html(),/Grupo piloto|Participante · prueba|<textarea/);
  const p=groupsProbe();assert.match(p.html(),/aria-label="Mensajes del grupo"/);assert.match(p.html(),/Participante<\/span><strong>Participante · prueba/);
  assert.match(p.html(),/Enviado por<\/span><strong>Asesora remitente · prueba/);assert.match(p.html(),/Asesor: Asesora remitente/);assert.match(p.html(),/Leído por un participante/);
  assert.equal(p.nodes(node=>node.type==="input"&&node.props.type==="file").length,1);
  p.updateProps({enabled:false});assert.doesNotMatch(p.html(),/Mensaje entrante del fixture|Asesora remitente|<textarea/);
});
test("Grupos sólo confirma la respuesta real y recupera una respuesta perdida con el mismo cuerpo al volver al apartado",async()=>{
  let finish,posted=false;const ack=new Promise(resolve=>{finish=resolve;}),message={...groupFixture.messages[1],id:"group-confirmed-reply",deliveryStatus:"accepted"};
  const p=groupsProbe({respond:(request,body)=>request.method==="POST"?ack:posted?{...groupFixture,messages:[...groupFixture.messages,message]}:body});
  await p.input("   Respuesta del asesor   ");const submit=p.nodes(node=>node.type==="form")[0].props.onSubmit;submit({preventDefault(){}});submit({preventDefault(){}});await p.flush();
  assert.equal(p.calls.filter(call=>call.method==="POST").length,1);assert.doesNotMatch(p.html(),/WhatsApp aceptó el mensaje/);assert.equal(p.nodes(node=>node.type==="textarea")[0].props.disabled,true);
  posted=true;finish({message});await p.flush();assert.equal(p.recovery.current.attempt,null);assert.equal(p.recovery.current.text,"");assert.match(p.html(),/WhatsApp aceptó el mensaje/);
  const body=JSON.parse(p.calls.find(call=>call.method==="POST").body);assert.deepEqual(Object.keys(body).sort(),["groupId","requestId","text"]);assert.equal(body.groupId,groupFixture.group.id);assert.equal(body.text,"Respuesta del asesor");assert.match(body.requestId,/^[a-f\d-]{36}$/i);
  const first=groupsProbe({respond:request=>{if(request.method==="POST")throw new Error("Respuesta perdida");return groupFixture;}});await first.input("Mismo intento");await first.submit();const firstBody=first.calls.find(call=>call.method==="POST").body,recovery=first.recovery;first.unmount();
  const second=groupsProbe({recovery,respond:(request,base)=>request.url.includes("?")?{message:null}:request.method==="POST"?{message}:base});
  await second.click("Consultar estado");assert.match(second.html(),/Aún no hay registro/);const query=new URL(second.calls[0].url,"https://qa.invalid").searchParams;assert.equal(query.get("groupId"),JSON.parse(firstBody).groupId);assert.equal(query.get("requestId"),JSON.parse(firstBody).requestId);
  await second.click("Reintentar mismo envío");assert.equal(second.calls.find(call=>call.method==="POST").body,firstBody);assert.equal(second.recovery.current.attempt,null);
});
test("Grupos conserva ambigüedad, permite corregir rechazos previos y consulta el intento aunque se cierre la ventana",async()=>{
  for(const [status,code] of [[400,"INVALID_INPUT"],[409,"GROUP_WINDOW_CLOSED"],[409,"GROUP_SUSPENDED"],[409,"GROUP_DELETED"]]){
    const p=groupsProbe({respond:()=>Response.json({error:"Rechazo previo al envío",code},{status})});await p.input("Texto para corregir");await p.submit();assert.equal(p.recovery.current.attempt,null);assert.equal(p.nodes(node=>node.type==="textarea")[0].props.disabled,false);
  }
  let attempt=0;const p=groupsProbe({respond:(request,base)=>request.url.includes("?")?{message:{...groupFixture.messages[1],deliveryStatus:"accepted"}}:request.method==="POST"?++attempt===1?null:Response.json({error:"Ventana cerrada",code:"GROUP_WINDOW_CLOSED"},{status:409}):base});
  await p.input("Conservar solicitud incierta");await p.submit();const id=p.recovery.current.attempt.requestId;await p.click("Reintentar mismo envío");assert.equal(p.recovery.current.attempt.requestId,id);
  p.setInbox({...groupFixture,group:{...groupFixture.group,canSend:false,reason:"Ventana cerrada"}});await p.click("Consultar estado");assert.equal(p.recovery.current.attempt,null);assert.equal(p.calls.filter(call=>call.method==="POST").length,2);
});
test("Grupos no redirige borradores si cambia el grupo y borra contenido al revocar acceso o llegar una respuesta vieja",async()=>{
  const p=groupsProbe();await p.input("Texto del grupo anterior");const submit=p.nodes(node=>node.type==="form")[0].props.onSubmit;
  p.setInbox({...groupFixture,group:{...groupFixture.group,id:"different-group-fixture",name:"Otro grupo real del fixture"}});submit({preventDefault(){}});await p.flush();assert.deepEqual(p.calls,[]);assert.match(p.html(),/No lo enviaremos al grupo actual/);
  await p.click("Descartar borrador local");assert.equal(p.recovery.current.text,"");assert.match(p.html(),/El historial y el estado del envío se conservan/);assert.deepEqual(p.calls,[]);
  for(const status of [401,403]){const denied=groupsProbe({respond:()=>Response.json({error:"Acceso revocado"},{status})});await denied.input("Borrador protegido");await denied.click("Actualizar grupo");assert.equal(denied.recovery.current,null);assert.doesNotMatch(denied.html(),/Mensaje entrante del fixture|Asesora remitente|Borrador protegido/);assert.match(denied.html(),/Acceso revocado/);}
  let finish;const delayed=groupsProbe({respond:()=>new Promise(resolve=>{finish=resolve;})});const load=delayed.click("Actualizar grupo");await delayed.flush();delayed.updateProps({enabled:false});await delayed.runLoad();finish(groupFixture);await load;await delayed.flush();assert.doesNotMatch(delayed.html(),/Asesora remitente|Mensaje entrante del fixture/);
});
test("Grupos limita sondeos visibles y sólo consulta el estado de un intento pendiente con SSE conectado",async()=>{
  const intervals=new Map(),listeners=new Map();let visible="hidden",timer=0;
  const environment={setInterval:(callback,ms)=>{const id=++timer;intervals.set(id,{callback,ms});return id;},clearInterval:id=>intervals.delete(id),document:{get visibilityState(){return visible;},addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:name=>listeners.delete(name)},window:{addEventListener(){},removeEventListener(){}},navigator:{onLine:true}};
  const p=groupsProbe({environment});p.updateProps({connected:false});const cleanup=p.effects[2].callback();assert.equal([...intervals.values()][0].ms,20000);[...intervals.values()][0].callback();await p.flush();assert.deepEqual(p.calls,[]);
  visible="visible";[...intervals.values()][0].callback();await p.flush();assert.equal(p.calls[0].method,"GET");cleanup();
  const recovery={current:{actorKey:actors.advisor.key,groupId:groupFixture.group.id,text:"Pendiente",attempt:{groupId:groupFixture.group.id,requestId:"88888888-8888-4888-8888-888888888888",text:"Pendiente",messageId:null,failed:false,ambiguous:true}}};
  const q=groupsProbe({recovery,environment,respond:()=>({message:null})});q.tree();const stop=q.effects[3].callback();assert.equal([...intervals.values()][0].ms,10000);[...intervals.values()][0].callback();await q.flush();assert.equal(q.calls[0].method,"GET");assert.match(q.calls[0].url,/requestId=/);assert.equal(q.calls.filter(call=>call.method==="POST").length,0);stop();
});

test("ranking real de equipo ordena conversión, desempata por ventas y nombre y conserva controles sin mutar datos",async()=>{
  const advisor={key:"fixture",active:true,enabled:true,available:false,online:false,sedeIds:[1],assigned:0,averageResponseSeconds:null,conversionWindowDays:30};
  const team=[{...advisor,profileId:1,name:"Beatriz · prueba",attended:2,sales:2,conversion:100},{...advisor,profileId:2,name:"Cero ventas · prueba",attended:3,sales:0,conversion:0},{...advisor,profileId:3,name:"Sin atendidos · prueba",attended:0,sales:0,conversion:0},{...advisor,profileId:4,name:"Ángela · prueba",attended:2,sales:2,conversion:100},{...advisor,profileId:5,name:"Ventas mayores · prueba",attended:20,sales:12,conversion:60},{...advisor,profileId:6,name:"Ventas menores · prueba",attended:10,sales:6,conversion:60}];
  const original=JSON.stringify(team),p=rankingProbe(team),rows=p.rows();
  assert.deepEqual(rows.map(row=>Number(row.key)),[4,1,5,6,2,3]);assert.equal(JSON.stringify(team),original);
  const cells=row=>row.props.children.filter(child=>child&&typeof child==="object");
  assert.equal(cells(rows[0])[0].props.children.props["aria-label"],"Posición 1");assert.equal(cells(rows[0])[5].props.children,2);assert.equal(cells(rows[0])[6].props.children,2);
  assert.equal(cells(rows[4])[7].props.children,"0%");assert.equal(cells(rows[5])[7].props.children,"Sin datos");assert.equal(cells(rows[5])[0].props.children.props.children,"Sin posición");
  assert.match(p.html(),/Ranking de conversión · 30 días/);assert.match(p.html(),/Sin clientes atendidos no se asigna posición/);
  const open=p.nodes(node=>typeof node.props?.onClick==="function"&&node.props.children==="Ver bandeja")[0];open.props.onClick();assert.deepEqual(p.actions,[{open:4}]);
  const remove=p.nodes(node=>typeof node.props?.onClick==="function"&&node.props.children==="Retirar")[0];remove.props.onClick();await p.click("Confirmar retiro");assert.deepEqual(p.actions[1],{profileId:4,enabled:false});
  for(const role of ["admin","auditor"])assert.match(renderWorkspace(`${role}-team`),/Ranking de conversión/);
  assert.doesNotMatch(renderWorkspace("advisor-chat"),/Ranking de conversión/);
});

test("imagen de Grupos usa multipart canónico y conserva archivo/UUID tras perder ACK; QR respeta el grupo inspeccionado",async()=>{
  const image=new File(["image-unit-fixture"],"foto-grupo.png",{type:"image/png"}),message={...groupFixture.messages[1],id:"22222222-2222-4222-8222-222222222222",deliveryStatus:"accepted",attachment:{kind:"image",mimeType:"image/png",fileName:"foto-grupo.png",url:`/api/crm/groups/messages/22222222-2222-4222-8222-222222222222/media?groupId=${encodeURIComponent(groupFixture.group.id)}`}};
  let posts=0;const p=groupsProbe({respond:(request,base)=>{if(request.method==="POST"){if(++posts===1)throw new Error("ACK perdido");return {message,canResume:false,canCancel:false};}return {...base,messages:[...groupFixture.messages,message]};}});
  await p.input("Texto de la imagen");await p.attach(image);await p.submit();assert.equal(p.recovery.current.file,image);assert.equal(p.recovery.current.attempt.file,image);await p.click("Reintentar mismo envío");
  const requests=p.calls.filter(call=>call.method==="POST");assert.deepEqual([...requests[0].body.keys()].sort(),["file","groupId","requestId","text"]);assert.equal(requests[0].headers["Content-Type"],undefined);assert.equal(requests[0].body.get("text"),"Texto de la imagen");assert.equal(requests[0].body.get("requestId"),requests[1].body.get("requestId"));assert.deepEqual(await requests[0].body.get("file").arrayBuffer(),await requests[1].body.get("file").arrayBuffer());
  assert.equal(p.recovery.current.file,null);assert.match(p.html(),/foto-grupo.png/);assert.match(p.html(),/Enviado por<\/span><strong>Asesora remitente/);
  const qr=p.nodes(node=>node.props?.kind==="group")[0];assert.equal(qr.props.targetId,groupFixture.group.id);assert.equal(qr.props.onUse(image),null);assert.equal(p.recovery.current.file,image);
  const oldUse=qr.props.onUse;p.setInbox({...groupFixture,group:{...groupFixture.group,id:"changed-group-fixture"}});assert.match(oldUse(image),/grupo o el permiso cambió/);
});
test("audio de Grupos conserva texto y sólo continúa con JSON y flags del servidor sin reanexar bytes",async()=>{
  const audio=new File(["ogg-unit-fixture"],"voz.ogg",{type:"audio/ogg"}),parent={...groupFixture.messages[1],id:"33333333-3333-4333-8333-333333333333",text:"",deliveryStatus:"queued",attachment:{kind:"audio",mimeType:"audio/ogg",fileName:"voz.ogg",url:`/api/crm/groups/messages/33333333-3333-4333-8333-333333333333/media?groupId=${encodeURIComponent(groupFixture.group.id)}`}};
  let completed=false;const p=groupsProbe({respond:(request,base)=>request.url.includes("?")?{message:parent,canResume:true,canCancel:false}:request.method==="POST"?typeof request.body==="string"?(completed=true,{message:{...parent,deliveryStatus:"accepted"},canResume:false,canCancel:false}):{message:parent,canResume:false,canCancel:false}:{...base,messages:[{...parent,deliveryStatus:completed?"accepted":"queued"}]}});
  await p.input("Texto para después del audio");await p.attach(audio);await p.submit();const upload=p.calls.find(call=>call.method==="POST");assert.equal(upload.body.get("text"),"");assert.equal(p.recovery.current.text,"Texto para después del audio");assert.doesNotMatch(p.html(),/>Continuar envío</);assert.doesNotMatch(p.html(),/>Cancelar intento</);
  await p.click("Consultar estado");await p.click("Continuar envío");const resume=p.calls.filter(call=>call.method==="POST")[1];assert.deepEqual(JSON.parse(resume.body),{action:"resume",groupId:groupFixture.group.id,requestId:upload.body.get("requestId")});assert.equal(p.recovery.current.file,null);assert.equal(p.recovery.current.text,"Texto para después del audio");assert.equal(p.recovery.current.attempt,null);
});
test("cancelación de Grupos exige flag real, confirma DELETE y conserva archivo para revisar; medios ajenos no se renderizan",async()=>{
  const file=new File(["photo-unit-fixture"],"foto.png",{type:"image/png"}),queued={...groupFixture.messages[1],deliveryStatus:"queued"};
  const p=groupsProbe({respond:(request,base)=>request.method==="DELETE"?{message:{...queued,deliveryStatus:"failed"},cancelled:true,canResume:false,canCancel:false}:request.method==="POST"?{message:queued,canResume:false,canCancel:true}:{...base,messages:[queued]}});
  await p.attach(file);await p.submit();assert.match(p.html(),/>Cancelar intento</);await p.click("Cancelar intento");const cancel=p.calls.find(call=>call.method==="DELETE");assert.deepEqual(JSON.parse(cancel.body),{groupId:groupFixture.group.id,requestId:p.calls.find(call=>call.method==="POST").body.get("requestId")});assert.equal(p.recovery.current.attempt,null);assert.equal(p.recovery.current.file,file);assert.match(p.html(),/Intento cancelado/);
  const bad=groupsProbe({data:{...groupFixture,messages:[{...queued,attachment:{kind:"image",mimeType:"image/png",fileName:"otro.png",url:"https://invalid.example/otro.png"}}]}});assert.match(bad.html(),/El archivo aún no está disponible/);assert.doesNotMatch(bad.html(),/src="https:\/\/invalid.example/);
});
test("grabación de Grupos usa su endpoint sin alterar el individual y respuestas rápidas guardan la variable del asesor",async()=>{
  for(const groupId of [undefined,groupFixture.group.id]){const p=recordingProbe(groupId);assert.deepEqual(p.calls,[]);await p.click("Usar audio");assert.equal(p.calls[0].url,groupId?"/api/crm/groups/audio":"/api/crm/11111111-1111-4111-8111-111111111111/audio");assert.deepEqual([...p.calls[0].body.keys()].sort(),groupId?["file","groupId"]:["file"]);if(groupId)assert.equal(p.calls[0].body.get("groupId"),groupId);assert.equal(p.files[0].type,"audio/ogg");}
  const p=quickReplyVariableProbe();await p.fill("Bienvenida","Hola, soy ");await p.click("Insertar nombre del asesor");assert.match(p.html(),/Usa .*nombre_asesor/);await p.submit();assert.equal(JSON.parse(p.calls[0].body).text,"Hola, soy {nombre_asesor}");
});

test("revocar acceso a Grupos durante un envío impide que ACK o error tardío recupere texto o archivos privados",async()=>{
  for(const status of [200,500]){
    let finish;const response=new Promise(resolve=>{finish=resolve;}),p=groupsProbe({respond:request=>request.method==="POST"?response:Response.json({error:"Acceso revocado"},{status:403})});
    await p.input("Nota privada para después del audio");await p.attach(new File(["ogg-unit-fixture"],"privado.ogg",{type:"audio/ogg"}));await p.submit();
    p.updateProps({revision:1});await p.runLoad();assert.equal(p.recovery.current,null);
    finish(status===200?{message:{...groupFixture.messages[1],deliveryStatus:"accepted"},canResume:false,canCancel:false}:Response.json({error:"Respuesta tardía"},{status}));await p.flush();
    assert.equal(p.recovery.current,null);assert.equal(p.states.get(1).file,null);assert.equal(p.states.get(1).text,"");assert.doesNotMatch(p.html(),/Nota privada|privado.ogg|Asesora remitente/);
  }
});

test("No leídos tiene acceso rápido y contador personal accesible junto a la hora, independiente de Sin responder",async()=>{
  const html=renderWorkspace("advisor-unread"),rows=[...html.matchAll(/<button type="button" class="crm_conversation[\s\S]*?<\/button>/g)].map(match=>match[0]);
  assert.equal(rows.length,2);assert.match(html,/aria-label="Filtros rápidos de conversaciones"/);assert.match(html,/>No leídos<\/button>/);
  assert.match(rows[0],/crm_conversationUnread/);assert.match(rows[0],/<time[^>]*>[^<]+<\/time><span class="crm_unreadBadge" aria-hidden="true">7<\/span>/);assert.match(rows[0],/7 mensajes sin leer/);assert.doesNotMatch(rows[0],/Sin responder/);
  assert.doesNotMatch(rows[1],/crm_unreadBadge/);assert.match(rows[1],/Sin responder/);assert.match(renderWorkspace("admin-unread"),/1 mensaje sin leer/);
  const p=workspaceSectionProbe({seeds:{7:3}});try{await p.click("No leídos");assert.equal(p.states.get(4),"unread");assert.equal(p.states.get(7),1);await p.runList();const query=new URL(p.calls.at(-1).url,"https://qa.invalid").searchParams;assert.equal(query.get("filter"),"unread");assert.equal(query.get("section"),"active");assert.equal(p.states.get(16)[p.otherId].text,"Borrador de otro cliente");}finally{p.dispose();}
});

test("la bandeja central muestra chats activos y sin responder por asesor", () => {
  for (const role of ["admin", "auditor"]) {
    const html = renderWorkspace(`${role}-chat`);
    assert.match(html, /Asesor · prueba aislada · 3 activos · 2 sin responder/);
    assert.match(html, /aria-label="Sin asignar, 0 chats">Sin asignar <span class="crm_quickFilterCount" aria-hidden="true">0<\/span>/);
  }
  const advisor = renderWorkspace("advisor-chat");
  assert.doesNotMatch(advisor, /Bandeja de asesor|aria-label="Sin asignar|crm_quickFilterCount/);
});

test("Sin asignar reemplaza el asesor seleccionado y conserva la búsqueda y etapa", async () => {
  const p = workspaceSectionProbe({
    role:"auditor", seeds:{3:"Ibagué",5:"nuevo_cliente",6:"2",7:3},
    respond: (request, base) => request.url.startsWith("/api/crm?")
      ? {...base,metrics:{...base.metrics,unassigned:8,activeUnassigned:7}}
      : base,
  });
  try {
    await p.runList();
    assert.match(p.html(), /aria-label="Sin asignar, 7 chats">Sin asignar <span class="crm_quickFilterCount" aria-hidden="true">7<\/span>/);
    await p.click("Sin asignar 7");
    await p.runList();
    const unassigned = new URL(p.calls.at(-1).url, "https://qa.invalid").searchParams;
    assert.equal(unassigned.get("filter"), "unassigned");
    assert.equal(unassigned.get("section"), "active");
    assert.equal(unassigned.get("search"), "Ibagué");
    assert.equal(unassigned.get("stage"), "nuevo_cliente");
    assert.equal(unassigned.get("page"), "1");
    assert.equal(unassigned.has("assigneeProfileId"), false);
    assert.equal(p.states.get(16)[p.otherId].text, "Borrador de otro cliente");

    const label = p.nodes(node => node.type === "label" && node.props.children?.[0]?.props?.children === "Bandeja de asesor")[0];
    label.props.children[1].props.onChange({target:{value:"2"}});
    await p.flush();
    await p.runList();
    const assigned = new URL(p.calls.at(-1).url, "https://qa.invalid").searchParams;
    assert.equal(assigned.get("assigneeProfileId"), "2");
    assert.equal(assigned.get("filter"), "all");
    assert.match(p.html(), /aria-label="Sin asignar, 7 chats"/);
  } finally { p.dispose(); }
});

test("Venta realizada enlaza el total real del otro apartado sin mezclar chats y conserva filtros y borradores en ambos sentidos",async()=>{
  const p=workspaceSectionProbe({role:"admin",seeds:{3:"cliente",4:"unread",5:"venta_realizada",6:"2",7:3},respond:(request,base)=>{if(!request.url.startsWith("/api/crm?"))return base;const closed=new URL(request.url,"https://qa.invalid").searchParams.get("section")==="closed";return {...base,total:0,conversations:[],otherSection:{section:closed?"active":"closed",total:closed?3:55}};}});
  try{
    await p.runList();assert.equal(p.states.get(7),1);await p.runList(); // React reruns the query after clamping an empty unread page.
    assert.match(p.html(),/Sin coincidencias en Bandeja/);assert.match(p.html(),/>Ver 55 en Cerrados<\/button>/);assert.doesNotMatch(p.html(),/Los mensajes del canal conectado aparecerán aquí/);
    await p.click("Ver 55 en Cerrados");assert.equal(p.states.get(8),"closed");assert.equal(p.states.get(2),null);assert.equal(p.states.get(7),1);assert.doesNotMatch(p.html(),/>Ver 55 en Cerrados/);await p.runList();
    let query=new URL(p.calls.at(-1).url,"https://qa.invalid").searchParams;for(const [key,value] of Object.entries({section:"closed",search:"cliente",filter:"unread",stage:"venta_realizada",assigneeProfileId:"2",page:"1"}))assert.equal(query.get(key),value);
    assert.match(p.html(),/Sin coincidencias en Cerrados/);await p.click("Ver 3 en Bandeja");await p.runList();query=new URL(p.calls.at(-1).url,"https://qa.invalid").searchParams;assert.equal(query.get("section"),"active");assert.equal(query.get("stage"),"venta_realizada");assert.equal(query.get("filter"),"unread");assert.equal(p.states.get(16)[p.otherId].text,"Borrador de otro cliente");
  }finally{p.dispose();}
  for(const filter of ["unanswered","closed"]){const q=workspaceSectionProbe({role:"admin",view:filter==="closed"?"closed":"inbox",seeds:{4:filter,5:"venta_realizada"},respond:(_request,base)=>({...base,total:0,conversations:[],otherSection:{section:filter==="closed"?"active":"closed",total:5}})});try{await q.runList();assert.doesNotMatch(q.html(),/>Ver 5 en (Bandeja|Cerrados)/);}finally{q.dispose();}}
});
test("cambiar etapa no reutiliza un total anterior ni admite errores o conteos de una consulta tardía",async()=>{
  for(const status of [200,403]){
    let finish,first=true;const p=workspaceSectionProbe({role:"admin",seeds:{5:"venta_realizada"},respond:(_request,base)=>{if(first){first=false;return new Promise(resolve=>{finish=()=>resolve(status===403?Response.json({error:"Error antiguo"},{status}):{...base,total:99,otherSection:{section:"closed",total:77}});});}return {...base,total:0,conversations:[],otherSection:{section:"closed",total:5}};}});
    try{
      await p.runList();p.nodes(node=>node.type==="select"&&node.props.value==="venta_realizada")[0].props.onChange({target:{value:"en_atencion"}});p.tree();assert.match(p.html(),/Cargando conversaciones/);assert.doesNotMatch(p.html(),/>Ver 77 en Cerrados/);
      finish();await p.flush();assert.equal(p.states.get(13),"");assert.notEqual(p.states.get(2),null);assert.doesNotMatch(p.html(),/Error antiguo|>Ver 77 en Cerrados/);
      await p.runList();assert.match(p.html(),/>Ver 5 en Cerrados/);assert.equal(new URL(p.calls.at(-1).url,"https://qa.invalid").searchParams.get("stage"),"en_atencion");
    }finally{p.dispose();}
  }
});
