// Isolated component probes. All channel data is synthetic and stays in tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { ROOT, actors } from "./crm-ui-harness.mjs";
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
  return [...(predicate(node) ? [node] : []), ...visit(node.props?.children, predicate)];
}
const text = node => Array.isArray(node) ? node.map(text).join("") : node && typeof node === "object" ? text(node.props?.children) : typeof node === "string" || typeof node === "number" ? String(node) : "";
function probe(path, seeds, props, respond) {
  const states = new Map(Object.entries(seeds).map(([key, value]) => [Number(key), value])), refs = [], calls = [], storage = new Map();
  let stateIndex = 0, refIndex = 0;
  const hooks = { ...React, useState(initial) { const key = stateIndex++; if (!states.has(key)) states.set(key, typeof initial === "function" ? initial() : initial); return [states.get(key), value => states.set(key, typeof value === "function" ? value(states.get(key)) : value)]; }, useRef(initial) { const key = refIndex++; return refs[key] ||= { current: initial }; }, useEffect() {}, useCallback: callback => callback };
  const imports = { react: hooks, "react/jsx-runtime": jsx, "next/link": Link, "next/image": Image, "../_components/dashboard-icon": Icon, "@/lib/crm-types": constants, "@/lib/crm-template-types": templateTypes };
  imports["./crm-ui"] = compile("app/dashboard/crm/crm-ui.tsx", imports);
  for (const name of ["./image-viewer", "./composer-tools", "./quick-replies", "./template-composer", "./team-panel"]) imports[name] = emptyModule;
  const Component = compile(path, imports, { sessionStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }, fetch: async (url, init = {}) => {
    const request = { url, ...init, method: init.method || "GET" }; calls.push(request);
    const response = url.startsWith("/api/crm?") ? inbox : url === `/api/crm/${id}` ? detail : await respond(request);
    return response instanceof Response ? response : Response.json(response);
  } }).default;
  const tree = () => { stateIndex = 0; refIndex = 0; return Component(props); };
  return { calls, states, tree, html: () => renderToStaticMarkup(tree()), nodes: predicate => visit(tree(), predicate),
    async click(label) { const matches = visit(tree(), node => typeof node.props?.onClick === "function" && text(node.props.children) === label); assert.equal(matches.length, 1, `Expected one button ${label}`); assert.ok(!matches[0].props.disabled, `Button ${label} must be available`); matches[0].props.onClick(); await this.flush(); },
    async flush() { for (let index = 0; index < 4; index++) await new Promise(resolve => setImmediate(resolve)); },
  };
}
export function workspaceComposerProbe({ canResume = false, canCancel = false, respond = () => ({ message: pendingMessage, uncertain: true, canResume: false, canCancel: false }) } = {}) {
  const draft = { text: "Texto conservado", file: new File(["audio-prueba"], "audio-prueba.ogg", { type: "audio/ogg" }), quote: null, requestId, version: 4, locked: true, outcome: "pending", error: "La identificación del archivo está pendiente de confirmación.", canResume, canCancel };
  const chat = { ...detail, messages: [{ ...pendingMessage, id: "99999999-9999-4999-8999-999999999999", text: `Asesor: ${actors.advisor.name}`, deliveryStatus: canResume ? "accepted" : "uncertain" },
    { ...pendingMessage, attachment: { id: pendingMessage.id, kind: "audio", mimeType: "audio/ogg", fileName: "audio-prueba.ogg", url: `/api/crm/${id}/messages/${pendingMessage.id}/media` } }] };
  return probe("app/dashboard/crm/workspace.tsx", { 0: inbox, 1: chat, 2: id, 10: false, 11: false, 16: { [id]: draft } }, { actor: actors.advisor }, respond);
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
export function publicPolicyProbe(name) {
  const content = compile("lib/crm-privacy-content.ts", {});
  const imports = { "react/jsx-runtime": jsx, "next/link": Link, "next/image": Image, "@/app/dashboard/_components/dashboard-icon": Icon, "@/lib/crm-privacy-content": content };
  imports["@/app/_components/crm-public-policy"] = compile("app/_components/crm-public-policy.tsx", imports);
  const page = compile(`app/${name}/page.tsx`, imports);
  return { metadata: page.metadata, html: renderToStaticMarkup(React.createElement(page.default)) };
}
