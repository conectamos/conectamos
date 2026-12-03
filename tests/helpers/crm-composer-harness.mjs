// Isolated component probes. All channel data is synthetic and stays in tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { ROOT, actors, boardFixture } from "./crm-ui-harness.mjs";
const require = createRequire(import.meta.url), React = require("react"), jsx = require("react/jsx-runtime");
const { renderToStaticMarkup } = require("react-dom/server");
const id = "11111111-1111-4111-8111-111111111111", requestId = "88888888-8888-4888-8888-888888888888";
const css = { __esModule: true, default: new Proxy({}, { get: (_target, key) => `crm_${String(key)}` }) };
const Icon = { __esModule: true, default: () => React.createElement("svg", { "aria-hidden": true }) };
const Link = { __esModule: true, default: ({ children, ...props }) => React.createElement("a", props, children) };
const Image = { __esModule: true, default: props => { const safe = { ...props }; delete safe.priority; return React.createElement("img", safe); } };
function compile(path, imports, globals = {}) {
  const output = ts.transpileModule(readFileSync(join(ROOT, path), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", ...Object.keys(globals), output)(name => {
    if (name.endsWith(".module.css")) return css;
    assert.ok(name in imports, `Unexpected import: ${name} in ${path}`); return imports[name];
  }, loaded, loaded.exports, ...Object.values(globals));
  return loaded.exports;
}
const constants = compile("lib/crm-types.ts", {}), templateTypes = compile("lib/crm-template-types.ts", {});
const detail = { conversation: { id, name: "Contacto de prueba", phone: "573000000000", status: "open", version: 4, stage: "en_atencion", assigneeName: "Asesor de prueba", tags: [] }, messages: [], notes: [], tasks: [], permissions: { manage: true, assign: false, canSend: true }, messaging: { canReply: true, windowExpiresAt: "2099-11-29T16:59:00Z", reason: null } };
const inbox = { actor: actors.advisor, schemaReady: true, conversations: [], total: 0, page: 1, pageSize: 40, team: [], quickReplies: [], metrics: { pending: 0, open: 1, closed: 0, conversion: 0 }, integration: { canSend: true, canTemplates: false } };
export const pendingMessage = { id: "55555555-5555-4555-8555-555555555555", direction: "outbound", text: "", author: actors.advisor.name, sentAt: "2026-11-28T16:59:00Z", deliveryStatus: "queued", deliveryError: null, canReplyTo: false };
const emptyModule = { __esModule: true, default: () => null };
function visit(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(item => visit(item, predicate));
  if (!node || typeof node !== "object") return [];
  const attachments=typeof node.props?.attachments==='function'?node.props.attachments(()=>{}):node.props?.attachments;
  return [...(predicate(node) ? [node] : []), ...visit(node.props?.children, predicate), ...visit(attachments, predicate), ...visit(node.props?.replies, predicate)];
}
const text = node => Array.isArray(node) ? node.map(text).join("") : node && typeof node === "object" ? text(node.props?.children) : typeof node === "string" || typeof node === "number" ? String(node) : "";
function probe(path, seeds, props, respond, rawRequests = false, refSeeds = []) {
  const states = new Map(Object.entries(seeds).map(([key, value]) => [Number(key), value])), refs = [...refSeeds], calls = [], storage = new Map();
  let stateIndex = 0, refIndex = 0, effects = [];
  const hooks = { ...React, useState(initial) { const key = stateIndex++; if (!states.has(key)) states.set(key, typeof initial === "function" ? initial() : initial); return [states.get(key), value => states.set(key, typeof value === "function" ? value(states.get(key)) : value)]; }, useRef(initial) { const key = refIndex++; return refs[key] ||= { current: initial }; }, useEffect(callback, deps) { effects.push({ callback, deps }); }, useEffectEvent: callback => callback, useCallback: callback => callback };
  const imports = { react: hooks, "react/jsx-runtime": jsx, "next/link": Link, "next/image": Image, "../_components/dashboard-icon": Icon, "@/lib/crm-types": constants, "@/lib/crm-template-types": templateTypes };
  imports["./crm-ui"] = compile("app/dashboard/crm/crm-ui.tsx", imports);
  imports["@/lib/crm-quick-replies"] = compile("lib/crm-quick-replies.ts", imports);
  for (const name of ["./image-viewer", "./composer-tools", "./quick-replies", "./template-composer", "./team-panel", "./commercial-board", "./delete-conversation", "./client-name-editor", "./financial-tags", "./groups-workspace", "./photo-capture", "./desktop-camera", "./store-invitation", "./internal-unread"]) imports[name] = emptyModule;
  imports["./composer-tools"]={...compile("app/dashboard/crm/composer-tools.tsx",imports),__esModule:true,default:()=>null};
  imports["./composer-actions"]=compile("app/dashboard/crm/composer-actions.tsx",imports);
  const Component = compile(path, imports, { sessionStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }, fetch: async (url, init = {}) => {
    const request = { url, ...init, method: init.method || "GET" }; calls.push(request);
    const response = rawRequests ? await respond(request) : url.startsWith("/api/crm?") ? inbox : url === `/api/crm/${id}` && request.method === "GET" ? detail : await respond(request);
    return response instanceof Response ? response : Response.json(response);
  } }).default;
  const tree = () => { stateIndex = 0; refIndex = 0; effects = []; return Component(props); };
  return { calls, states, storage, tree, html: () => renderToStaticMarkup(tree()), nodes: predicate => visit(tree(), predicate),
    updateProps(next) { Object.assign(props, next); return tree(); },
    async click(label) { const matches = visit(tree(), node => typeof node.props?.onClick === "function" && text(node.props.children) === label); assert.equal(matches.length, 1, `Expected one button ${label}`); assert.ok(!matches[0].props.disabled, `Button ${label} must be available`); matches[0].props.onClick(); await this.flush(); },
    async runEffect(dependency) { tree(); const matches = effects.filter(effect => effect.deps?.includes(dependency)); assert.equal(matches.length, 1, "Expected the selected effect"); const cleanup = matches[0].callback(); await this.flush(); cleanup?.(); },
    async flush() { for (let index = 0; index < 4; index++) await new Promise(resolve => setImmediate(resolve)); },
  };
}
export function workspaceComposerProbe({ canResume = false, canCancel = false, restored = false, respond = () => ({ message: pendingMessage, uncertain: true, canResume: false, canCancel: false }) } = {}) {
  const draft = { text: restored ? "" : "Texto conservado", file: restored ? null : new File(["audio-prueba"], "audio-prueba.ogg", { type: "audio/ogg" }), quote: null, requestId, version: 4, locked: true, restored, outcome: "pending", error: "La identificación del archivo está pendiente de confirmación.", canResume, canCancel };
  const chat = { ...detail, messages: [{ ...pendingMessage, id: "99999999-9999-4999-8999-999999999999", text: `Asesor: ${actors.advisor.name}`, deliveryStatus: canResume ? "accepted" : "uncertain" },
    { ...pendingMessage, attachment: { id: pendingMessage.id, kind: "audio", mimeType: "audio/ogg", fileName: "audio-prueba.ogg", url: `/api/crm/${id}/messages/${pendingMessage.id}/media` } }] };
  const p = probe("app/dashboard/crm/workspace.tsx", { 0: inbox, 1: chat, 2: id, 10: false, 11: false, 16: { [id]: draft } }, { actor: actors.advisor }, respond, false, [{ current: id }]);
  p.storage.set(`conectamos-crm-send:${actors.advisor.key}:${id}`, JSON.stringify({ requestId, version: 4 }));
  return { ...p, runRestore: () => p.runEffect(draft) };
}
export function workspaceWelcomeProbe({ file = null, respond = () => ({ message: { ...pendingMessage, deliveryStatus: "accepted" }, uncertain: false }), updatedVersion = null } = {}) {
  const text = `¡Hola! 👋\n\nMi nombre es ${actors.advisor.name}.`;
  const draft = { text: "Este texto se conserva para después", file, quote: null, requestId: null, version: null, locked: false, outcome: null, error: "", canResume: false, canCancel: false, photoFromQr: Boolean(file) };
  const p = probe("app/dashboard/crm/workspace.tsx", { 0: inbox, 1: { ...detail, welcome: { text } }, 2: id, 10: false, 11: false, 16: { [id]: draft } },
    { actor: actors.advisor }, request => {
      if (request.url.startsWith("/api/crm?")) return inbox;
      if (request.url === `/api/crm/${id}` && request.method === "GET") {
        return updatedVersion === null ? detail : { ...detail, conversation: { ...detail.conversation, version: updatedVersion }, welcome: { text } };
      }
      return respond(request);
    }, true, [{ current: id }]);
  return { ...p, text, async submit() { const form = p.nodes(node => node.type === "form" && node.props.className === "crm_composer")[0]; form.props.onSubmit({ preventDefault() {} }); await p.flush(); } };
}
export function workspaceAvailabilityProbe(code = "CRM_ADVISOR_NOT_IN_TEAM") {
  const memberInbox = { ...inbox, team: [{ profileId: 2, enabled: true }] };
  const chat = { ...detail, conversation: { ...detail.conversation, status: "closed" }, permissions: { manage: false, assign: false, canSend: false } };
  const p = probe("app/dashboard/crm/workspace.tsx", { 0: memberInbox, 1: chat, 2: id, 10: false, 11: false }, { actor: actors.advisor }, () => Response.json({ error: "Cambio de acceso", code }, { status: 403 }));
  return { ...p, async markAvailable() { const checkbox = p.nodes(node => node.type === "input" && node.props.type === "checkbox")[0]; assert.ok(!checkbox.props.disabled); checkbox.props.onChange({ target: { checked: true } }); await p.flush(); } };
}
export function templateComposerProbe({ pending = null, canResume = false, canCancel = false, serverName = "Asesora autenticada", respond = () => ({ message: { ...pendingMessage, deliveryStatus: "accepted" } }) } = {}) {
  const template = { key: "prueba", name: "atencion_prueba", language: "es", category: "MARKETING", revision: "revision-de-prueba", header: null, body: "Hola {{1}}\nAsesor: {{2}}", footer: null, buttons: [], available: true, reason: null, parameters: [{ key: "body:1", label: "Cliente", maxLength: 80 }, { key: "body:2", label: "Asesor", maxLength: 80, autoFill: "advisor", value: serverName }] };
  return probe("app/dashboard/crm/template-composer.tsx", { 0: true, 1: false, 2: { templates: [template], canSend: true, conversationVersion: 4 }, 3: "prueba", 4: { "body:1": "Cliente de prueba", "body:2": "Nombre manipulado" }, 5: true, 8: pending, 9: pending ? "pending" : null, 10: { canResume, canCancel } }, { actorKey: actors.advisor.key, detail, disabled: false, sent() {}, denied() {}, busyChanged() {} }, respond);
}
export function teamPanelProbe({ canManage = true, result = true, candidateCount = 1, assigned = 4 } = {}) {
  const actions = [];
  const team = [{ profileId: 2, name: "Asesora del equipo · prueba", active: true, enabled: true, online: false, available: false, assigned, attended: 3, sales: 1, conversion: 33.33, averageResponseSeconds: null }];
  const candidates = candidateCount ? [{ profileId: 4, name: "Asesor externo al equipo · prueba", sedeIds: [1] }] : [];
  const p = probe("app/dashboard/crm/team-panel.tsx", {}, { team, candidates, canManage, busy: false, ready: true, loading: false,
    setMembership: async (profileId, enabled) => { actions.push({ profileId, enabled }); return result; }, openInbox: profileId => actions.push({ inbox: profileId }) }, () => { throw new Error("El panel no debe enviar solicitudes por sí solo"); });
  return { ...p, actions, async chooseCandidate() { const select = p.nodes(node => node.type === "select")[0]; assert.ok(!select.props.disabled); select.props.onChange({ target: { value: "4" } }); await p.flush(); },
    async submitAdd() { const form = p.nodes(node => node.type === "form")[0]; form.props.onSubmit({ preventDefault() {} }); await p.flush(); } };
}
export const boardDragMime = "application/x-conectamos-crm-card";
export function boardDataTransfer(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { effectAllowed: "uninitialized", dropEffect: "none", files: [], items: [],
    get types() { return [...values.keys()]; }, setData(type, value) { values.set(type, String(value)); },
    getData(type) { return values.get(type) || ""; }, clearData(type) { if (type) values.delete(type); else values.clear(); }, setDragImage() {},
  };
}
export function boardDragEvent(dataTransfer = boardDataTransfer()) {
  return { dataTransfer, defaultPrevented: false, propagationStopped: false, relatedTarget: null, currentTarget: { contains: () => false },
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; },
  };
}
export function boardProbe({actor=actors.advisor,canMove=true,enabled=true,board=boardFixture(actor),seeds={},respond}={}) {
  const actions=[],props={actorKey:actor.key,central:actor.central,canMove,enabled,team:[],refreshToken:null,openChat:(id,status)=>actions.push({open:id,status}),changed:()=>actions.push({changed:true}),denied:(message,status)=>actions.push({denied:status,message})};
  const p=probe("app/dashboard/crm/commercial-board.tsx",{0:board,...seeds},props,respond|| (request=>{
    const url=new URL(request.url,"https://qa.invalid"),stage=url.searchParams.get("stage"),page=Number(url.searchParams.get("page")||1);
    const result=boardFixture(actor,{page});if(stage)result.columns=result.columns.filter(column=>column.stage===stage);return result;
  }));
  const dragHandle = (conversationId = id) => p.nodes(node=>node.props?.["data-crm-drag-handle"]===conversationId)[0];
  const dropTarget = stage => p.nodes(node=>node.props?.["data-crm-drop-stage"]===stage)[0];
  return {...p,actions,dragHandle,dropTarget,
    startDrag(conversationId=id,transfer=boardDataTransfer()) { const handle=dragHandle(conversationId);assert.ok(handle,"Expected a drag handle for the conversation");const event=boardDragEvent(transfer);handle.props.onDragStart?.(event);p.tree();return {transfer,event,handle}; },
    async dragOver(stage,transfer) { const event=boardDragEvent(transfer);dropTarget(stage)?.props.onDragOver?.(event);await p.flush();return event; },
    async drop(stage,transfer) { const event=boardDragEvent(transfer);dropTarget(stage)?.props.onDrop?.(event);await p.flush();return event; },
    async endDrag(conversationId=id) { dragHandle(conversationId)?.props.onDragEnd?.(boardDragEvent());await p.flush(); },
    async changeFilter(label,value) { const labelled=p.nodes(node=>node.type==="label"&&text(node.props.children).startsWith(label))[0];const field=p.nodes(node=>node.props?.["aria-label"]===label)[0]||visit(labelled,node=>["input","select"].includes(node.type))[0];assert.ok(field,`Expected filter ${label}`);field.props.onChange({target:{value}});await p.flush();p.tree(); },
    async pageNext(stage="nuevo_cliente"){const button=p.nodes(node=>node.props?.["aria-label"]===`Página siguiente de ${constants.CRM_STAGES[stage]}`)[0];assert.ok(!button.props.disabled);button.props.onClick();await p.flush();},
    async move(stage){const select=p.nodes(node=>node.type==="select"&&node.props["aria-label"]?.startsWith("Mover a etapa"))[0];assert.ok(!select.props.disabled);select.props.onChange({target:{value:stage}});await p.flush();}};
}
export function deleteProbe({ canDelete = true, respond, restored = false } = {}) {
  const actions=[],chat={...detail,permissions:{...detail.permissions,canDelete:true}};
  const p=probe("app/dashboard/crm/delete-conversation.tsx",{}, {actorKey:actors.admin.key,detail:chat,canDelete,disabled:false,deleted:id=>actions.push({deleted:id}),denied:(message,status)=>actions.push({denied:status,message}),checked:()=>actions.push({checked:true}),lockChanged:locked=>actions.push({locked})}, respond|| (request=>request.method==="DELETE"?{ok:true,deleted:true}:chat),true);
  if(restored)p.storage.set(`conectamos-crm-delete:${actors.admin.key}:${id}`,JSON.stringify({requestId,version:4}));
  return {...p,actions,async confirm(value="ELIMINAR"){const input=p.nodes(node=>node.type==="input")[0];input.props.onChange({target:{value}});await p.flush();}};
}
export function workspaceDeletionProbe() {
  const data={...inbox,actor:actors.admin},chat={...detail,permissions:{...detail.permissions,assign:true,canDelete:true}};
  const p=probe("app/dashboard/crm/workspace.tsx",{0:data,1:chat,2:id,10:false,11:false,16:{[id]:{text:"Borrador privado",file:null,quote:null,requestId:null,version:null,locked:false,outcome:null,error:"",canResume:false,canCancel:false}},20:{url:`/api/crm/${id}/messages/${pendingMessage.id}/media`,name:"adjunto de prueba"}},{actor:actors.admin},()=>data,true,[{current:id}]);
  return {...p,async acknowledgeDelete(){const action=p.nodes(node=>typeof node.props?.deleted==="function")[0];action.props.deleted(id);await p.flush();}};
}
export function publicPolicyProbe(name) {
  const content = compile("lib/crm-privacy-content.ts", {});
  const imports = { "react/jsx-runtime": jsx, "next/link": Link, "next/image": Image, "@/app/dashboard/_components/dashboard-icon": Icon, "@/lib/crm-privacy-content": content };
  imports["@/app/_components/crm-public-policy"] = compile("app/_components/crm-public-policy.tsx", imports);
  const page = compile(`app/${name}/page.tsx`, imports);
  return { metadata: page.metadata, html: renderToStaticMarkup(React.createElement(page.default)) };
}
