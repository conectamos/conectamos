// Isolated SSR fixtures for UI verification; never imported by the application.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import ts from "typescript";
const require = createRequire(import.meta.url);
const React = require("react"), jsx = require("react/jsx-runtime");
const { renderToStaticMarkup } = require("react-dom/server");
export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const uiRoot = "app/dashboard/crm/";
function cssPrefix(name) { return name.split(/[\\/]/).at(-1).replace(".module.css", "").replace(/[^a-z0-9_]/gi,"_"); }
export function compile(path, imports, globals = {}) {
  const output = ts.transpileModule(readFileSync(join(ROOT, path), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const testModule = { exports: {} };
  new Function("require", "module", "exports", ...Object.keys(globals), output)(name => {
    if (name.endsWith(".module.css")) return { __esModule:true, default:new Proxy({}, { get:(_target,key)=>`${cssPrefix(name)}_${String(key)}` }) };
    if (!(name in imports)) throw new Error(`Unexpected UI test import: ${name} in ${path}`);
    return imports[name];
  }, testModule, testModule.exports, ...Object.values(globals));
  return testModule.exports;
}
const Link = { __esModule:true, default:({ children,...props }) => React.createElement("a", props, children) };
const Image = { __esModule:true, default:props => { const safe={...props}; delete safe.priority;delete safe.preload;delete safe.unoptimized;return React.createElement("img",safe); } };
const Icon = { __esModule:true, default:() => React.createElement("svg", {"aria-hidden":"true",width:20,height:20,viewBox:"0 0 24 24"},React.createElement("path",{d:"M4 12h16M12 4v16",stroke:"currentColor",fill:"none"})) };
const modules = () => ({ "react/jsx-runtime":jsx, "next/link":Link, "next/image":Image, "../_components/dashboard-icon":Icon });
const constantModule = compile("lib/crm-types.ts", {});
export const stages = constantModule.CRM_STAGES;
const id = "11111111-1111-4111-8111-111111111111";
const now = Date.parse("2026-11-28T17:00:00Z");
export const actors = {
  admin:{userId:1,profileId:1,key:"profile:1",name:"Administración · prueba aislada",central:true,sedeId:1,role:"admin",canManageAdvisors:true,canManageQuickReplies:true},
  advisor:{userId:2,profileId:2,key:"profile:2",name:"Asesor · prueba aislada",central:false,sedeId:1,role:"advisor",canManageAdvisors:false,canManageQuickReplies:false},
  auditor:{userId:3,profileId:3,key:"profile:3",name:"Auditor · prueba aislada",central:true,sedeId:1,role:"auditor",canManageAdvisors:true,canManageQuickReplies:false},
};
const conversation = { id, contactId:"22222222-2222-4222-8222-222222222222",name:"Contacto de prueba aislada con nombre extenso",customName:null,phone:"573000000000",status:"open",stage:"en_estudio_credito",channel:"whatsapp",assigneeProfileId:2,assigneeName:actors.advisor.name,sedeId:1,version:4,lastInboundAt:"2026-11-28T16:59:00Z",waitingSince:"2026-11-28T16:59:00Z",lastContactAt:"2026-11-28T16:59:00Z",createdAt:"2026-11-26T16:00:00Z",updatedAt:"2026-11-28T16:59:00Z",preview:"Mensaje de prueba para validar líneas extensas y distribución responsive.",tags:["Prueba de presentación"] };
const team = [{ profileId:2,key:"profile:2",name:actors.advisor.name,active:true,enabled:true,available:true,online:true,sedeIds:[1],assigned:4,activeAssigned:3,unansweredAssigned:2,attended:5,sales:2,conversion:40,averageResponseSeconds:83,conversionWindowDays:30 }];
export const financialOptions = [{id:71,name:"Financiera del catálogo · prueba"},{id:72,name:`Financiera de nombre completo · ${"prueba extensa ".repeat(12)}`}];
function inbox(actor) { return {schemaReady:true,conversations:[conversation],total:1,page:1,pageSize:40,metrics:{pending:1,open:1,closed:0,mine:1,unassigned:0,activeUnassigned:0,unanswered:1,attended:3,sales:1,conversion:25},team,advisorCandidates:actor.canManageAdvisors?[{profileId:4,name:"Asesora por incorporar · prueba",sedeIds:[1]}]:[],quickReplies:[{id:"33333333-3333-4333-8333-333333333333",title:"Saludo de prueba",text:"Respuesta de prueba para verificar el selector.",approvedBy:"Administración de prueba",approvedAt:"2026-11-28T12:00:00Z"}],tagOptions:financialOptions,tagOptionsError:null,actor,integration:{configured:true,canSend:true,canAudio:false,canTemplates:true,message:"Canal configurado en el escenario de prueba aislado."}}; }
function detail(central=false) { return {conversation,messages:[{id:"44444444-4444-4444-8444-444444444444",direction:"inbound",text:"Mensaje de prueba recibido, con suficiente contenido para revisar el ajuste del texto.",author:null,sentAt:"2026-11-28T16:58:00Z",deliveryStatus:"delivered",deliveryError:null,canReplyTo:true},{id:"55555555-5555-4555-8555-555555555555",direction:"outbound",text:"Respuesta de prueba con estado real de entrega representado por el fixture.",author:actors.advisor.name,sentAt:"2026-11-28T16:59:00Z",deliveryStatus:"delivered",deliveryError:null,canReplyTo:true}],notes:[{id:"66666666-6666-4666-8666-666666666666",text:"Nota de prueba para revisar el panel lateral.",author:actors.advisor.name,createdAt:"2026-11-28T16:50:00Z"}],tasks:[{id:"77777777-7777-4777-8777-777777777777",title:"Tarea de prueba aislada",dueAt:"2026-11-29T16:00:00Z",completedAt:null,author:actors.advisor.name}],permissions:{manage:true,assign:central,canSend:true,canDelete:central},messaging:{canReply:true,windowExpiresAt:"2026-11-29T16:59:00Z",reason:null},historyTruncated:false,notesTruncated:false,tasksTruncated:false}; }
export function boardFixture(actor=actors.advisor,{stage="nuevo_cliente",page=1,total=45,name="Contacto de tablero · prueba",version=4}={}) {
  const totals=Object.fromEntries(Object.keys(stages).map(key=>[key,key===stage?total:0]));
  return {schemaReady:true,actor,totals,totalAll:total,pageSize:20,columns:Object.entries(stages).map(([key,title])=>({stage:key,title,total:totals[key],page:key===stage?page:1,pageSize:20,conversations:key===stage?[{...conversation,stage:key,name,version}]:[]}))};
}
export function renderWorkspace(name, {canAccessInternal=true}={}) {
  const actor = name.startsWith("admin") ? actors.admin : name.startsWith("auditor") ? actors.auditor : actors.advisor;
  const hasDetail = ["advisor-chat","advisor-contact","advisor-expired","advisor-uncertain","advisor-bogota","advisor-authors","advisor-author-missing","advisor-retired","admin-chat","admin-delete","admin-offline-chat","admin-retired-chat","auditor-chat"].includes(name);
  const data = inbox(actor), chat = detail(actor.central);
  if(name.includes('-automatic-'))data.assignmentPolicy={mode:'automatic',version:2,updatedAt:'2026-11-28T17:00:00Z'};
  if (name === "advisor-empty") { data.conversations=[];data.total=0; }
  if (name.endsWith("-unread")) { data.conversations=[{...conversation,name:"Remitente nuevo · prueba",unreadCount:actor.central?1:7,waitingSince:null},{...conversation,id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",name:"Remitente leído · prueba",unreadCount:0}];data.total=2; }
  if (name === "advisor-pending") data.integration={configured:false,canSend:false,canTemplates:false,canAudio:false,message:"Conexión de WhatsApp pendiente: falta configuración propia."};
  if (name === "advisor-expired") { chat.messaging={canReply:false,windowExpiresAt:"2026-11-27T16:00:00Z",reason:"La ventana de respuesta terminó."}; }
  if (name === "advisor-bogota") { chat.messages[0].sentAt="2026-11-28T23:59:00Z";chat.messages[1].sentAt="2026-11-29T00:01:00Z"; }
  if (name === "advisor-author-missing") chat.messages[1].author=null;
  if (name === "admin-offline-chat") data.team=data.team.map(item=>({...item,online:false,available:false}));
  if (["advisor-retired","admin-retired-chat"].includes(name)) { data.team=[];chat.conversation={...chat.conversation,status:"closed"}; }
  if (name === "advisor-retired") { chat.permissions={manage:false,assign:false,canSend:false};chat.messaging={canReply:false,windowExpiresAt:null,reason:"Tu perfil ya no forma parte del equipo del CRM."}; }
  if (name === "advisor-authors") {
    chat.messages[1].author="Asesor anterior · prueba";
    chat.messages.push({...chat.messages[1],id:"99999999-9999-4999-8999-999999999999",author:"Asesora de documentos · prueba",text:"",attachment:{id:"99999999-9999-4999-8999-999999999999",kind:"document",mimeType:"application/pdf",fileName:"documento-prueba.pdf",url:`/api/crm/${id}/messages/99999999-9999-4999-8999-999999999999/media`}});
    chat.messages.push({...chat.messages[1],id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",author:actors.advisor.name,text:"Otro mensaje de la misma persona."});
  }
  const fixtureStates = {0:data,1:hasDetail?chat:null,2:hasDetail?id:null,4:actor.central?"all":"mine",8:name.endsWith("-team")?"team":["advisor-retired","admin-retired-chat"].includes(name)?"closed":"inbox",9:name==="advisor-contact",10:false,11:false,19:"connected",21:now};
  if (name.endsWith("-board")) { fixtureStates[8]="board";fixtureStates[23]=boardFixture(actor); }
  if (name==="advisor-retired-board") { data.team=[];fixtureStates[23]=boardFixture(actor);fixtureStates[23].columns[0].conversations[0].status="closed"; }
  if (name === "admin-remove-team") fixtureStates[24] = team[0];
  if (name === "admin-delete") fixtureStates[23] = true;
  if (name === "advisor-uncertain") fixtureStates[16] = {[id]:{text:"Borrador de prueba sin resultado confirmado",file:null,quote:null,requestId:"88888888-8888-4888-8888-888888888888",version:4,locked:true,outcome:"pending",error:"Envío pendiente de confirmación."}};
  let call = 0;
  const mockReact = {...React,useState:init => {const index=call++;return [Object.hasOwn(fixtureStates,index)?fixtureStates[index]:typeof init==="function"?init():init,()=>{}];},useEffect(){},useRef:initial=>({current:initial}),useEffectEvent:callback=>callback,useCallback:callback=>callback};
  const common={...modules(),react:mockReact};
  const ui = compile(`${uiRoot}crm-ui.tsx`,common);
  const imports={...common,"./crm-ui":ui,"@/lib/crm-types":constantModule};
  imports["@/lib/crm-quick-replies"] = compile("lib/crm-quick-replies.ts", imports);
  imports["./image-viewer"] = compile(`${uiRoot}image-viewer.tsx`,imports);
  imports["./composer-tools"] = compile(`${uiRoot}composer-tools.tsx`,imports);
  imports["./composer-actions"] = compile(`${uiRoot}composer-actions.tsx`,imports);
  imports["./quick-replies"] = compile(`${uiRoot}quick-replies.tsx`,imports);
  imports["./team-panel"] = compile(`${uiRoot}team-panel.tsx`,imports);
  imports["./commercial-board"] = compile(`${uiRoot}commercial-board.tsx`,imports);
  imports["./delete-conversation"] = compile(`${uiRoot}delete-conversation.tsx`,imports);
  imports["./client-name-editor"] = compile(`${uiRoot}client-name-editor.tsx`,imports);
  imports["./financial-tags"] = compile(`${uiRoot}financial-tags.tsx`,imports);
  imports["./photo-capture"] = { __esModule:true,default:()=>null };
  imports["./desktop-camera"] = compile(`${uiRoot}desktop-camera.tsx`,imports);
  imports["./store-invitation"] = compile(`${uiRoot}store-invitation.tsx`,{...imports,react:React});
  imports["./groups-workspace"] = compile(`${uiRoot}groups-workspace.tsx`,imports);
  imports["@/lib/crm-template-types"] = compile("lib/crm-template-types.ts",{});
  imports["./template-composer"] = compile(`${uiRoot}template-composer.tsx`,imports);
  const Component = compile(`${uiRoot}workspace.tsx`,imports).default;
  return renderToStaticMarkup(React.createElement(Component,{actor,canAccessInternal}));
}
export function renderSalesRole(role,{canAccessCrmInternal=true}={}) {
  const imports={...modules(),react:React,"./dashboard-icon":Icon,"@/app/ventas/_components/sales-dashboard-parts":{SalesProfile:()=>null}};
  imports["./seller-home-conversations"] = { __esModule:true,default:()=>null };
  imports["./seller-home"] = compile("app/dashboard/_components/seller-home.tsx", imports);
  const Component=compile("app/dashboard/_components/sales-role-dashboard.tsx",imports).default;
  const earnings={ventasMes:1,puestoActual:1,totalGanado:1,totalVentasConComision:1,valorBonoPorVenta:1,periodoLabel:"Prueba",bolsaHabilitada:true};
  return renderToStaticMarkup(React.createElement(Component,{role,roleLabel:"Perfil de prueba",usuario:"Prueba",coverageLabel:"Sede de prueba",canAccessCrm:role==="VENDEDOR",canAccessCrmInternal,profileId:2,sellerPeriod:{key:"2026-11",currentKey:"2026-11"},earnings,activity:{registrosPeriodo:1,pendientes:0,convertidos:1}}));
}
export function qaCss() {
  return ["crm.module.css","composer-tools.module.css","composer-actions.module.css","desktop-camera.module.css","image-viewer.module.css","store-invitation.module.css"].map(name=>readFileSync(join(ROOT,uiRoot,name),"utf8").replace(/\.([_a-zA-Z][\w-]*)/g,(_full,key)=>`.${cssPrefix(name)}_${key}`).replace(/:global\(([^)]+)\)/g,"$1")).join("\n");
}

function visit(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(item => visit(item, predicate));
  if (!node || typeof node !== "object") return [];
  const attachments=typeof node.props?.attachments==='function'?node.props.attachments(()=>{}):node.props?.attachments;
  return [...(predicate(node) ? [node] : []), ...visit(node.props?.children, predicate), ...visit(attachments, predicate), ...visit(node.props?.replies, predicate)];
}
const text = node => Array.isArray(node) ? node.map(text).join("") : node && typeof node === "object" ? text(node.props?.children) : typeof node === "string" || typeof node === "number" ? String(node) : "";
export function hookProbe(path, props, seeds = {}, globals = {}, refSeeds = [], exportName = 'default', extraImports = {}) {
  const states = new Map(Object.entries(seeds).map(([key,value])=>[Number(key),value])), refs = [...refSeeds];
  const effects=[],callbacks=[];
  let stateIndex = 0, refIndex = 0, effectIndex=0, callbackIndex=0;
  const sameDeps=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((value,index)=>Object.is(value,b[index]));
  const hooks = { ...React, useState(initial) { const index=stateIndex++; if(!states.has(index)) states.set(index,typeof initial==="function"?initial():initial); return [states.get(index),next=>states.set(index,typeof next==="function"?next(states.get(index)):next)]; }, useRef(initial) { const index=refIndex++; return refs[index] ||= {current:initial}; }, useId(){const index=refIndex++;return (refs[index]||={current:`crm-fixture-${index}`}).current;},useEffect(callback,deps){effects[effectIndex++]={callback,deps};},useCallback(callback,deps){const index=callbackIndex++,previous=callbacks[index];if(previous&&sameDeps(previous.deps,deps))return previous.callback;callbacks[index]={callback,deps};return callback;} };
  const imports={...modules(),react:hooks,"@/lib/crm-types":constantModule,"../dashboard/_components/dashboard-icon":Icon,"@/lib/crm-photo-capture-types":compile("lib/crm-photo-capture-types.ts",{})};
  hooks.useMemo = compute => compute();
  hooks.useEffectEvent = callback => callback;
  hooks.useLayoutEffect = hooks.useEffect;
  hooks.useSyncExternalStore = (_subscribe, getSnapshot) => getSnapshot();
  imports["@/lib/crm-quick-replies"] = compile("lib/crm-quick-replies.ts", imports);
  imports["./crm-ui"]=compile(`${uiRoot}crm-ui.tsx`,imports);
  for(const name of ["image-viewer","composer-tools","quick-replies","template-composer","team-panel","commercial-board","delete-conversation","client-name-editor","financial-tags","groups-workspace","photo-capture","desktop-camera","store-invitation","internal-unread"]) imports[`./${name}`]={__esModule:true,default:()=>null};
  imports["./composer-tools"]={...compile(`${uiRoot}composer-tools.tsx`,imports),__esModule:true,default:()=>null};
  imports["./composer-actions"]=compile(`${uiRoot}composer-actions.tsx`,imports);
  const Component=compile(path,{...imports,...extraImports},globals)[exportName];
  const tree=()=>{stateIndex=0;refIndex=0;effectIndex=0;callbackIndex=0;const view=Component(props);effects.length=effectIndex;return view;};
  return {states,refs,effects,tree,nodes:predicate=>visit(tree(),predicate),html:()=>renderToStaticMarkup(tree()),updateProps(next){Object.assign(props,next);return tree();},async flush(){for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));},
    async click(label){const node=visit(tree(),node=>typeof node.props?.onClick==="function"&&text(node.props.children)===label)[0];if(!node||node.props.disabled)throw new Error(`Unavailable button: ${label}`);node.props.onClick();await this.flush();},
  };
}
export function clientNameProbe({canManage=true,busy=false,customName=null,result=true,mutate}={}) {
  const actions=[],props={conversation:{...conversation,...(customName!==null?{name:customName}:{}),customName},canManage,busy,mutate:async input=>{actions.push(input);return mutate?mutate(input):result;}};
  const p=hookProbe(`${uiRoot}client-name-editor.tsx`,props);
  return {...p,actions,async edit(value){const input=p.nodes(node=>node.type==="input"&&node.props.id==="crm-client-name")[0];if(!input||input.props.disabled)throw new Error("Name input unavailable");input.props.onChange({target:{value}});await p.flush();},async submit(){const form=p.nodes(node=>node.type==="form")[0];if(!form)throw new Error("Name editor unavailable");form.props.onSubmit({preventDefault(){}});await p.flush();}};
}
export function financialTagsProbe({tags=["Etiqueta histórica · prueba"],options=financialOptions,optionsError=null,loading=false,canManage=true,busy=false,result=true,mutate}={}) {
  const actions=[],props={conversation:{...conversation,tags},options,optionsError,loading,canManage,busy,retry:()=>actions.push({retry:true}),mutate:async input=>{actions.push(input);return mutate?mutate(input):result;}};
  const p=hookProbe(`${uiRoot}financial-tags.tsx`,props);
  return {...p,actions,async choose(value){const select=p.nodes(node=>node.type==="select")[0];if(!select||select.props.disabled)throw new Error("Financial selector unavailable");select.props.onChange({target:{value:String(value)}});await p.flush();},async submit(){const form=p.nodes(node=>node.type==="form")[0];if(!form)throw new Error("Financial tag form unavailable");form.props.onSubmit({preventDefault(){}});await p.flush();},async remove(tag){const button=p.nodes(node=>node.props?.["aria-label"]===`Quitar etiqueta ${tag}`)[0];if(!button||button.props.disabled)throw new Error("Tag removal unavailable");button.props.onClick();await p.flush();}};
}
export function rankingProbe(team) {
  const actions=[],p=hookProbe(`${uiRoot}team-panel.tsx`,{team,candidates:[],canManage:true,busy:false,ready:true,loading:false,setMembership:async(profileId,enabled)=>{actions.push({profileId,enabled});return true;},openInbox:profileId=>actions.push({open:profileId})});
  return {...p,actions,rows:()=>p.nodes(node=>node.type==="tbody")[0].props.children};
}
export function photoPageProbe(){
  const imports={...modules(),react:React,"../dashboard/_components/dashboard-icon":Icon,"@/lib/crm-photo-capture-types":compile("lib/crm-photo-capture-types.ts",{})};
  imports["./photo-capture"]=compile("app/crm-captura/photo-capture.tsx",imports);
  const page=compile("app/crm-captura/page.tsx",imports);return {metadata:page.metadata,html:renderToStaticMarkup(React.createElement(page.default))};
}
export function photoCaptureProbe({hash=`#${"A".repeat(43)}`,respond=()=>({ok:true,count:1})}={}){
  const calls=[],scrub=[],urls=[],location={hash,pathname:"/crm-captura",search:"?discarded=1"};
  const p=hookProbe("app/crm-captura/photo-capture.tsx",{}, {},{window:{location,history:{state:{},replaceState(_state,_title,path){scrub.push(path);location.hash="";location.search="";}}},URL:{createObjectURL(){const url=`blob:photo-unit-${urls.length}`;urls.push({created:url});return url;},revokeObjectURL(url){urls.push({revoked:url});}},fetch:async(url,init)=>{const request={url,...init};calls.push(request);const body=await respond(request);return body instanceof Response?body:Response.json(body);}});
  return {...p,calls,scrub,urls,location,async init(){p.tree();p.effects[0].callback();await new Promise(resolve=>setTimeout(resolve,5));await p.flush();},async choose(file,index=0){const input=p.nodes(node=>node.type==="input"&&node.props.type==="file")[index];if(!input||input.props.disabled)throw new Error("Photo input unavailable");input.props.onChange({target:{files:[file],value:"selected"}});await p.flush();},async submit(){const form=p.nodes(node=>node.type==="form")[0];if(!form)throw new Error("Photo preview unavailable");form.props.onSubmit({preventDefault(){}});await p.flush();},previewLifecycle(){const image={src:"",removeAttribute(){this.src="";}};p.refs[6].current=image;p.tree();const cleanup=p.effects[1].callback();return {image,cleanup};}};
}
export const groupFixture = {configured:true,group:{id:"opaque-group-id-fixture",name:"Grupo piloto · prueba aislada",canSend:true,canAudio:false,reason:null},messages:[{id:"inbound-group-fixture",direction:"inbound",author:"Participante · prueba",text:"Mensaje entrante del fixture aislado",sentAt:"2026-11-28T16:58:00Z",deliveryStatus:"delivered"},{id:"outbound-group-fixture",direction:"outbound",author:"Asesora remitente · prueba",text:"Asesor: Asesora remitente · prueba\nRespuesta registrada",sentAt:"2026-11-28T16:59:00Z",deliveryStatus:"read"}],hasMore:false};
export function groupsProbe({data=groupFixture,enabled=true,recovery={current:null},respond=(_request,body)=>body,environment={}}={}) {
  const calls=[],props={actorKey:actors.advisor.key,enabled,revision:0,connected:true,recovery,photoSessions:new Map()};let server=data;
  const p=hookProbe(`${uiRoot}groups-workspace.tsx`,props,{0:data?{actorKey:props.actorKey,data}:null,2:false},{...environment,fetch:async(url,init={})=>{
    const request={url,...init,method:init.method||"GET"};calls.push(request);const body=await respond(request,request.method==="POST"?{message:{...groupFixture.messages[1],id:"new-message-fixture",deliveryStatus:"accepted"}}:server);return body instanceof Response?body:Response.json(body);
  }});
  return {...p,calls,recovery,setServer(next){server=next;},setInbox(next){p.states.set(0,{actorKey:props.actorKey,data:next});p.tree();},async input(value){const field=p.nodes(node=>node.type==="textarea")[0];if(!field||field.props.disabled)throw new Error("Group composer unavailable");field.props.onChange({target:{value}});await p.flush();},async attach(file){const field=p.nodes(node=>node.type==="input"&&node.props.type==="file")[0];if(!field||field.props.disabled)throw new Error("Group attachment unavailable");field.props.onChange({target:{files:[file],value:"selected"}});await p.flush();},async submit(){p.nodes(node=>node.type==="form")[0].props.onSubmit({preventDefault(){}});await p.flush();},async runLoad(){p.tree();p.effects[1].callback();await new Promise(resolve=>setTimeout(resolve,5));await p.flush();},unmount(){p.tree();const cleanup=p.effects[0].callback();cleanup();}};
}
export function recordingProbe(groupId){
  const calls=[],files=[],p=hookProbe(`${uiRoot}composer-tools.tsx`,{conversationId:id,groupId,disabled:false,audioAvailable:true,audioDisabled:false,onAudio:file=>files.push(file),onEmoji(){}},{3:{file:new File(["recording-unit-fixture"],"grabacion.webm",{type:"audio/webm"}),url:"blob:recording-unit"}},{fetch:async(url,init)=>{calls.push({url,...init});return new Response(new Blob(["ogg-unit-fixture"],{type:"audio/ogg"}),{headers:{"Content-Type":"audio/ogg"}});}});
  return {...p,calls,files};
}
export function quickReplyVariableProbe(){
  const calls=[],p=hookProbe(`${uiRoot}quick-replies.tsx`,{items:[],disabled:false,saved(){},denied(){}},{},{fetch:async(url,init)=>{calls.push({url,...init});return Response.json({quickReplies:[]});}});
  return {...p,calls,async fill(title,text){p.nodes(node=>node.type==="input")[0].props.onChange({target:{value:title}});p.nodes(node=>node.type==="textarea")[0].props.onChange({target:{value:text}});await p.flush();},async submit(){p.nodes(node=>node.type==="form")[0].props.onSubmit({preventDefault(){}});await p.flush();}};
}
export function workspaceRenameProbe({role="advisor",manage=true,respond=()=>({ok:true})}={}) {
  const actor=actors[role],calls=[],data=inbox(actor);
  let chat={...detail(actor.central),permissions:{...detail(actor.central).permissions,manage}};
  const otherId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",other={...conversation,id:otherId,name:"Otro cliente · prueba",version:8};
  data.conversations=[conversation,other];
  const p=hookProbe(`${uiRoot}workspace.tsx`,{actor},{0:data,1:chat,2:id,10:false,11:false,16:{[otherId]:{text:"Borrador del otro cliente",file:null,quote:null,requestId:null,version:null,locked:false,outcome:null,error:"",canResume:false,canCancel:false}}},{fetch:async(url,init={})=>{
    const request={url,...init,method:init.method||"GET"};calls.push(request);
    const response=request.method==="PATCH"?await respond(request):url.startsWith("/api/crm?")?data:url===`/api/crm/${id}`?chat:{...chat,conversation:other};
    return response instanceof Response?response:Response.json(response);
  }},[{current:id}]);
  return {...p,calls,otherId,mutate(input){const panel=p.nodes(node=>typeof node.props?.mutate==="function")[0];return panel.props.mutate(input);},setServerConversation(patch){chat={...chat,conversation:{...chat.conversation,...patch}};},setConversation(patch){chat={...chat,conversation:{...chat.conversation,...patch}};p.states.set(1,chat);p.tree();},
    openOther(){const button=p.nodes(node=>node.type==="button"&&node.props["aria-pressed"]===false&&text(node.props.children).includes(other.name))[0];button.props.onClick();chat={...chat,conversation:other};p.states.set(1,chat);p.tree();},
  };
}
export function workspaceSectionProbe({role="advisor",view="inbox",status=view==="closed"?"closed":"open",retired=false,seeds={},respond=(_request,body)=>body,environment={}}={}) {
  const actor=actors[role],calls=[],otherId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",draft={text:"Borrador de otro cliente",locked:false};
  let serverStatus=status;
  const serverDetail=()=>({...detail(actor.central),conversation:{...conversation,status:serverStatus},permissions:{manage:!retired,assign:actor.central,canSend:!retired&&serverStatus!=="closed",canDelete:actor.central}});
  const serverInbox=section=>{const data=inbox(actor);if(retired)data.team=[];data.conversations=(section==="closed")===(serverStatus==="closed")?[serverDetail().conversation]:[];data.total=data.conversations.length;return data;};
  const p=hookProbe(`${uiRoot}workspace.tsx`,{actor},{0:serverInbox(view==="closed"?"closed":"active"),1:serverDetail(),2:id,8:view,10:false,11:false,16:{[otherId]:draft},21:now,...seeds},{...environment,fetch:async(url,init={})=>{
    const request={url,...init,method:init.method||"GET"};calls.push(request);
    const parsed=new URL(url,"https://qa.invalid"),base=request.method==="PATCH"?{ok:true}:parsed.pathname==="/api/crm"?serverInbox(parsed.searchParams.get("section")):serverDetail();
    const body=await respond(request,base);return body instanceof Response?body:Response.json(body);
  },sessionStorage:{getItem:()=>null} },[{current:id}]);
  const executed=new Map(),cleanups=new Map();
  async function readEffect(index,delay){p.tree();const effect=p.effects[index],previous=executed.get(index);if(previous&&previous.length===effect.deps.length&&previous.every((value,i)=>Object.is(value,effect.deps[i])))return false;cleanups.get(index)?.();executed.set(index,effect.deps);cleanups.set(index,effect.callback());await new Promise(resolve=>setTimeout(resolve,delay));await p.flush();return true;}
  return {...p,calls,otherId,setStatus(next){serverStatus=next;},runList:()=>readEffect(1,265),runDetail:()=>readEffect(2,5),dispose(){for(const cleanup of cleanups.values())cleanup?.();},
    mutate(input){return p.nodes(node=>typeof node.props?.mutate==="function")[0].props.mutate(input);},
    openBoardCard(status){p.nodes(node=>typeof node.props?.openChat==="function")[0].props.openChat(id,status);p.tree();},
    openTeamInbox(profileId){p.nodes(node=>typeof node.props?.openInbox==="function")[0].props.openInbox(profileId);p.tree();},
    selectCurrent(){const button=p.nodes(node=>node.type==="button"&&typeof node.props?.["aria-pressed"]==="boolean"&&text(node.props.children).includes(conversation.name))[0];button.props.onClick();p.tree();},
  };
}

export function workspaceConversationProbe({ role = "admin", pageSize = 40, respond = (_request, body) => body } = {}) {
  const actor = actors[role], calls = [], streams = [], effects = new Map(), timers = new Map();
  const makeDetail = (id, messageId, name, phone, preview, unreadCount, waitingSince, assigneeName) => ({
    ...detail(actor.central),
    conversation: { ...conversation, id, name, phone, preview, unreadCount, waitingSince, assigneeName, assigneeProfileId: assigneeName ? 2 : null },
    messages: [{ ...detail(actor.central).messages[0], id: messageId, text: preview }],
    readThrough: messageId,
  });
  const first = makeDetail(id, "44444444-4444-4444-8444-444444444444", "Cliente Uno", "+573000000091", "Mensaje del cliente uno", 1, null, "Asesora A");
  const second = makeDetail("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "55555555-5555-4555-8555-555555555555", "Cliente Dos", "+573000000092", "Mensaje del cliente dos", 0, conversation.waitingSince, "Asesor B");
  const third = makeDetail("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "66666666-6666-4666-8666-666666666666", "Cliente Tres", "+573000000093", "Mensaje del cliente tres", 0, conversation.waitingSince, null);
  const details = new Map([first, second, third].map(item => [item.conversation.id, item]));
  function inboxResponse(query) {
    const all = [...details.values()].map(item => item.conversation);
    const term = query.get("search")?.toLowerCase() || "";
    const filter = query.get("filter");
    const stage = query.get("stage");
    const rows = all.filter(row => (!term || row.name.toLowerCase().includes(term) || row.phone.includes(term)) &&
      (!stage || row.stage === stage) && (filter !== "unread" || row.unreadCount > 0) &&
      (filter !== "unanswered" || Boolean(row.waitingSince)) && (filter !== "unassigned" || row.assigneeProfileId === null));
    const page = Number(query.get("page") || 1);
    return {
      ...inbox(actor), page, pageSize, total: rows.length, conversations: rows.slice((page - 1) * pageSize, page * pageSize),
      metrics: { ...inbox(actor).metrics, unread: all.filter(x => x.unreadCount > 0).length, unanswered: all.filter(x => x.waitingSince).length, activeUnassigned: 1 },
      integration: { ...inbox(actor).integration, canAudio: true },
    };
  }
  const scrolls = [], focusedRows = [];
  const log = {
    scrollHeight: 1000, clientHeight: 300, scrollTop: 700, getClientRects: () => [{}],
    scrollTo({ top }) { this.scrollTop = Math.min(top, this.scrollHeight - this.clientHeight); scrolls.push(this.scrollTop); },
  };
  const list = {
    scrollHeight: 950, clientHeight: 240, scrollTop: 0, getClientRects: () => [{}],
    scrollTo({ top }) { this.scrollTop = top; }, querySelector: () => ({ focus() {} }),
  };
  let clock = 0, token = 0;
  const timeout = (callback, delay = 0) => { const key = ++token; timers.set(key, { callback, at: clock + delay }); return key; };
  class Stream {
    constructor(url) { this.url = url; this.listeners = new Map(); streams.push(this); }
    addEventListener(event, handler) { this.listeners.set(event, [...this.listeners.get(event) || [], handler]); }
    close() { this.closed = true; }
    emit(event, data) {
      if (event === "open") this.onopen?.();
      else for (const handler of this.listeners.get(event) || []) handler({ data });
    }
  }
  const noop = () => {};
  const focusTarget = { focus: noop };
  const p = hookProbe(`${uiRoot}workspace.tsx`, { actor }, { 0: inboxResponse(new URLSearchParams()), 10: false, 21: now }, {
    EventSource: Stream, setTimeout: timeout, clearTimeout: key => timers.delete(key), setInterval: () => ++token, clearInterval: noop,
    requestAnimationFrame: callback => timeout(callback), cancelAnimationFrame: key => timers.delete(key),
    document: { visibilityState: "visible", addEventListener: noop, removeEventListener: noop, querySelector: () => focusTarget, getElementById: () => ({ querySelector: () => focusTarget }) },
    window: { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: true }) },
    navigator: { onLine: true }, sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    async fetch(url, init = {}) {
      const request = { url, ...init, method: init.method || "GET" };
      calls.push(request);
      const parsed = new URL(url, "https://crm.test"), [, , , conversationId, operation] = parsed.pathname.split("/");
      const item = details.get(conversationId);
      let body;
      if (parsed.pathname === "/api/crm") body = inboxResponse(parsed.searchParams);
      else if (operation === "read") {
        if (item?.readThrough === JSON.parse(request.body).readThrough) item.conversation.unreadCount = 0;
        body = { ok: true, unreadCount: item?.conversation.unreadCount ?? 0 };
      } else if (operation === "messages" && request.method === "POST") {
        body = { message: { ...item.messages[0], direction: "outbound", deliveryStatus: "accepted" } };
      } else if (parsed.pathname === "/api/crm/store-invitations") body = { sedes: [{ id: 2, nombre: "Sede de prueba" }] };
      else body = item;
      const result = await respond(request, structuredClone(body));
      return result instanceof Response ? result : Response.json(result ?? null);
    },
  });
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  function commit() {
    p.tree();
    const messages = p.nodes(node => node.props?.role === "log")[0];
    if (messages?.props.ref) messages.props.ref.current = log;
    const conversations = p.nodes(node => node.props?.["aria-label"] === "Lista de conversaciones")[0];
    if (conversations?.props.ref) conversations.props.ref.current = list;
    for (const [index, effect] of p.effects.entries()) {
      const previous = effects.get(index);
      if (same(previous?.deps, effect.deps)) continue;
      previous?.cleanup?.();
      effects.set(index, { deps: effect.deps, cleanup: effect.callback() });
    }
  }
  return {
    ...p, calls, first, second, third, log, list, scrolls, focusedRows,
    stream: () => streams.at(-1),
    async advance(ms = 0) {
      await p.flush();
      commit();
      const end = clock + ms;
      while (true) {
        const next = [...timers.entries()].filter(([, task]) => task.at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next) break;
        const [key, task] = next;
        clock = task.at; timers.delete(key); task.callback();
        await p.flush(); commit();
      }
      clock = end;
    },
    select(item) {
      const row = p.nodes(node => node.type === "button" && typeof node.props?.["aria-pressed"] === "boolean" && text(node.props.children).includes(item.conversation.name))[0];
      if (!row) throw new Error(`Missing fixture conversation ${item.conversation.name}`);
      row.props.onClick({ currentTarget: { isConnected: true, focus: () => focusedRows.push(item.conversation.id) } });
    },
    dispose() { for (const effect of [...effects.values()].reverse()) effect.cleanup?.(); timers.clear(); },
  };
}
