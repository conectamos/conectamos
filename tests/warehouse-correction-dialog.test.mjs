import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const jsx = require("react/jsx-runtime");
const source = readFileSync(new URL("../app/inventario-principal/_components/warehouse-correction-dialog.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const equipo = { id: 73, imei: "001234567890123", referencia: "EQUIPO DE PRUEBA CON REFERENCIA COMPLETA" };
const review = { equipo: { ...equipo, estado: "PAGO", estadoCobro: "PAGADO", sedeDestinoNombre: "SEDE ANTERIOR QA", updatedAt: "2026-11-20T12:00:00.000Z" }, puedeCorregir: true, bloqueos: [], pagosConservados: true };
const saved = { ok: true, equipo: { ...review.equipo, estado: "BODEGA", estadoCobro: null, sedeDestinoNombre: null, updatedAt: "2026-11-29T12:00:00.000Z" }, pagosConservados: true };
const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
function nodes(node) { if (!node || typeof node !== "object") return []; return Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]; }
function text(node) { if (node == null || typeof node === "boolean") return ""; return Array.isArray(node) ? node.map(text).join(" ") : typeof node === "object" ? text(node.props?.children) : String(node); }
function resolve(node) { if (!node || typeof node !== "object") return node; if (Array.isArray(node)) return node.map(resolve); if (typeof node.type === "function") return resolve(node.type(node.props)); return { ...node, props: { ...node.props, children: resolve(node.props?.children) } }; }
const equal = (a, b) => Boolean(a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

function probe({ fetchImpl } = {}) {
  let cursor = 0, effectCursor = 0, tree;
  const slots = [], effects = [], scheduled = [], requests = [], events = [];
  const document = { body: { style: { overflow: "auto" } }, activeElement: null };
  class Element { isConnected = true; focus() { document.activeElement = this; } }
  const trigger = new Element(), closeControl = new Element(); document.activeElement = trigger;
  const nativeDialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }]; },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || !equal(slots[i].deps, deps)) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(fn, deps) { const i = effectCursor++; if (!effects[i] || !equal(effects[i].deps, deps)) scheduled.push(() => { effects[i]?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; }); },
  };
  const loaded = { exports: {} };
  new Function("require", "module", "exports", "document", "HTMLElement", "fetch", compiled)(name => {
    if (name === "react") return hooks;
    if (name === "react/jsx-runtime") return jsx;
    if (name.endsWith(".css")) return { __esModule: true, default: new Proxy({}, { get: (_target, key) => String(key) }) };
    if (name.includes("dashboard-icon")) return { __esModule: true, default: () => null };
    assert.fail(`Dependencia inesperada: ${name}`);
  }, loaded, loaded.exports, document, Element, async (url, options = {}) => { requests.push({ url, options }); return fetchImpl ? fetchImpl(url, options) : response(options.method === "POST" ? saved : review); });
  const props = { equipo, onClose() { events.push("close"); }, async onSuccess(message) { events.push({ success: message }); } };
  const render = () => { cursor = effectCursor = 0; scheduled.length = 0; tree = resolve(loaded.exports.default(props)); for (const node of nodes(tree)) { if (node.type === "dialog") node.props.ref.current = nativeDialog; if (node.type === "button" && node.props.ref) node.props.ref.current = closeControl; } scheduled.splice(0).forEach(run => run()); return tree; };
  const find = predicate => { const node = nodes(tree).find(predicate); assert.ok(node, "Falta control"); return node; };
  render();
  return {
    render, requests, events, nativeDialog, trigger, closeControl, document,
    get tree() { return tree; }, find,
    get reason() { return find(node => node.type === "textarea"); },
    get checkbox() { return find(node => node.type === "input" && node.props.type === "checkbox"); },
    get confirm() { return find(node => node.type === "button" && node.props.type === "submit"); },
    get cancel() { return find(node => node.type === "button" && text(node) === "Cancelar"); },
    fill(reason = "Equipo recibido físicamente en la bodega principal") { this.reason.props.onChange({ target: { value: reason } }); render(); this.checkbox.props.onChange({ target: { checked: true } }); render(); },
    submit() { find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); },
    escape() { find(node => node.type === "dialog").props.onCancel({ preventDefault() {} }); },
    async settle() { for (let i = 0; i < 15; i++) await Promise.resolve(); return render(); },
    unmount() { effects.forEach(effect => effect?.cleanup?.()); },
  };
}

test("abrir sólo revisa por GET y no confirma elegibilidad mientras carga", async () => {
  const pending = deferred(); const p = probe({ fetchImpl: () => pending.promise });
  assert.equal(p.requests.length, 1); assert.equal(p.requests[0].url, "/api/inventario-principal/corregir-bodega?id=73"); assert.equal(p.requests[0].options.method, undefined);
  assert.equal(p.confirm.props.disabled, true); assert.match(text(p.tree), /Revisando/); assert.doesNotMatch(text(p.tree), /Los pagos anteriores se conservan/);
  p.submit(); assert.equal(p.requests.length, 1); pending.resolve(response(review)); await p.settle();
  assert.match(text(p.tree), /SEDE ANTERIOR QA/); assert.match(text(p.tree), /PAGO/); assert.match(text(p.tree), /BODEGA PRINCIPAL/); assert.match(text(p.tree), /Los pagos anteriores se conservan/); assert.match(text(p.tree), /No se anulan ventas ni se modifican movimientos de caja/);
  assert.ok(text(p.tree).includes(equipo.imei)); assert.equal(p.confirm.props.disabled, true); p.unmount();
});

test("la revisión bloqueada no ofrece confirmar ni permite saltarse el bloqueo", async () => {
  const p = probe({ fetchImpl: () => response({ ...review, puedeCorregir: false, bloqueos: ["El equipo tiene una venta vigente."] }) }); await p.settle();
  p.fill(); assert.equal(p.confirm.props.disabled, true); assert.match(text(p.tree), /venta vigente/); p.submit(); assert.equal(p.requests.length, 1); p.unmount();
});

test("motivo de 10 a 500 caracteres y presencia física son obligatorios", async () => {
  const p = probe(); await p.settle();
  p.reason.props.onChange({ target: { value: "Motivo válido de prueba" } }); p.render(); assert.equal(p.confirm.props.disabled, true);
  for (const invalid of ["", "         ", "corto", "x".repeat(501)]) { p.fill(invalid); assert.equal(p.confirm.props.disabled, true); p.submit(); }
  assert.equal(p.requests.length, 1); p.fill(); assert.equal(p.confirm.props.disabled, false); p.unmount();
});

test("confirmar manda motivo y snapshot exactos una sola vez; no elimina ni modifica pagos", async () => {
  const next = deferred(); const p = probe({ fetchImpl: (_url, options) => options.method === "POST" ? next.promise : response(review) }); await p.settle(); p.fill("  Corrección administrativa comprobada  ");
  const form = p.find(node => node.type === "form"); form.props.onSubmit({ preventDefault() {} }); form.props.onSubmit({ preventDefault() {} }); p.escape(); p.render();
  assert.equal(p.requests.length, 2); assert.equal(p.cancel.props.disabled, true); assert.equal(p.confirm.props.disabled, true); assert.deepEqual(p.events, []);
  const mutation = p.requests[1]; assert.equal(mutation.options.method, "POST"); assert.equal(mutation.url, "/api/inventario-principal/corregir-bodega"); assert.deepEqual(JSON.parse(mutation.options.body), { id: equipo.id, motivo: "Corrección administrativa comprobada", expectedUpdatedAt: review.equipo.updatedAt });
  next.resolve(response(saved)); await p.settle(); assert.equal(p.events.filter(event => event.success).length, 1); p.unmount();
});

test("409 conserva motivo y ubicación confirmada y exige una nueva revisión", async () => {
  const p = probe({ fetchImpl: (_url, options) => response(options.method === "POST" ? { error: "El equipo cambió.", bloqueos: ["Revisa el estado actual."] } : review, options.method === "POST" ? 409 : 200) }); await p.settle(); p.fill(); const reason = p.reason.props.value;
  p.submit(); await p.settle(); assert.equal(p.reason.props.value, reason); assert.equal(p.checkbox.props.checked, true); assert.equal(p.confirm.props.disabled, true); assert.match(text(p.tree), /equipo cambió/); assert.match(text(p.tree), /estado actual/);
  p.submit(); assert.equal(p.requests.length, 2); p.find(node => node.type === "button" && text(node) === "Volver a revisar").props.onClick(); await p.settle(); assert.equal(p.requests.length, 3); assert.equal(p.requests[2].options.method, undefined); assert.equal(p.confirm.props.disabled, false); p.unmount();
});

test("errores de red y confirmaciones incompletas no informan éxito ni repiten POST", async () => {
  for (const result of [null, {}, { ok: true }, { ...saved, equipo: { ...saved.equipo, id: 99 } }, { ...saved, pagosConservados: false }]) {
    const p = probe({ fetchImpl: (_url, options) => { if (options.method !== "POST") return response(review); if (result === null) throw new Error("Network failed"); return response(result); } }); await p.settle(); p.fill(); p.submit(); await p.settle();
    assert.deepEqual(p.events, []); assert.equal(p.confirm.props.disabled, true); assert.match(text(p.tree), /No se pudo confirmar el resultado/); assert.ok(p.reason.props.value); p.submit(); assert.equal(p.requests.length, 2); p.unmount();
  }
});

test("error HTTP definido preserva el formulario sin inventar una corrección", async () => {
  const p = probe({ fetchImpl: (_url, options) => response(options.method === "POST" ? { error: "Motivo rechazado por el servidor" } : review, options.method === "POST" ? 400 : 200) }); await p.settle(); p.fill(); p.submit(); await p.settle();
  assert.deepEqual(p.events, []); assert.match(text(p.tree), /Motivo rechazado/); assert.ok(p.reason.props.value); assert.equal(p.checkbox.props.checked, true); p.unmount();
});

test("revisión fallida o malformada nunca habilita corregir y ofrece reintento", async () => {
  for (const result of [response({ error: "Sin permiso" }, 403), response({}), response({ ...review, equipo: { ...review.equipo, id: 99 } }), response({ ...review, pagosConservados: false })]) {
    const p = probe({ fetchImpl: () => result }); await p.settle(); assert.equal(p.confirm.props.disabled, true); assert.ok(p.find(node => node.props?.role === "alert")); assert.ok(p.find(node => node.type === "button" && text(node) === "Volver a revisar")); p.unmount();
  }
});

test("diálogo accesible restaura foco, permite Escape sin guardar y aborta revisión al cerrar", async () => {
  const next = deferred(); const p = probe({ fetchImpl: () => next.promise });
  assert.equal(p.nativeDialog.open, true); assert.equal(p.document.activeElement, p.closeControl); assert.equal(p.document.body.style.overflow, "hidden");
  const dialog = p.find(node => node.type === "dialog"); assert.equal(dialog.props["aria-modal"], "true");
  for (const attribute of ["aria-labelledby", "aria-describedby"]) assert.ok(nodes(p.tree).some(node => node.props?.id === dialog.props[attribute]));
  assert.ok(nodes(p.tree).some(node => node.type === "label" && node.props.htmlFor === p.reason.props.id));
  p.escape(); assert.deepEqual(p.events, ["close"]); p.unmount(); assert.equal(p.document.activeElement, p.trigger); assert.equal(p.nativeDialog.open, false); assert.equal(p.document.body.style.overflow, "auto"); assert.equal(p.requests[0].options.signal.aborted, true);
  next.resolve(response(review)); await p.settle(); assert.doesNotMatch(text(p.tree), /SEDE ANTERIOR QA/); assert.equal(p.requests.length, 1);
});
