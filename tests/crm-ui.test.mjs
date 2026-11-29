import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderWorkspace, renderSalesRole, stages, actors, ROOT, clientNameProbe, workspaceRenameProbe, financialTagsProbe, financialOptions, workspaceSectionProbe } from "./helpers/crm-ui-harness.mjs";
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
    assert.match(p.html(),/>Cerrados<\/button>/);await p.runList();const team=p.states.get(0).team;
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
