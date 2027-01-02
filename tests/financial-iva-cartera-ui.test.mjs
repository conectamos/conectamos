import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createRequire } from "node:module";
import * as financial from "../lib/financial-dashboard-view.ts";

const require = createRequire(import.meta.url);
const jsx = require("react/jsx-runtime");
const path = "app/dashboard/financiero/page.tsx";
const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "PanelFinancieroPage");
const returnNode = component.body.statements.find(ts.isReturnStatement);
const namesFor = hook => component.body.statements.flatMap(node => ts.isVariableStatement(node)
  ? node.declarationList.declarations.flatMap(declaration => {
    if (!ts.isCallExpression(declaration.initializer) || declaration.initializer.expression.getText(ast) !== hook) return [];
    return [ts.isArrayBindingPattern(declaration.name) ? declaration.name.elements[0].name.getText(ast) : declaration.name.getText(ast)];
  }) : []);
const stateNames = namesFor("useState"), refNames = namesFor("useRef");
const capture = ["abrirAbonoIva", "cerrarAbonoIva", "guardarAbonoIva", "puedeAbonarIva", "ivaDisponibleParaAbono"];
const transformed = source.slice(0, returnNode.getStart(ast)) + "__capture({" + capture.join(",") + "});\n" +
  source.slice(returnNode.getStart(ast));
const compiled = ts.transpileModule(transformed, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
} }).outputText;
const accessCompiled = ts.transpileModule(readFileSync(new URL("../lib/access-control.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const access = {};
new Function("exports", accessCompiled)(access);
const admin = { id: 7, nombre: "Administrador QA", usuario: "qa", perfilId: 11, perfilTipo: "ADMINISTRADOR",
  rolNombre: "ADMIN", sedeId: 1, sedeNombre: "BODEGA PRINCIPAL", rolId: 1 };
const resumen = {
  cajaGeneralVentas: 1000000, saldoCaja: 0, cajaDisponible: 1000000,
  transferenciasVentas: 0, abonosTransferencia: 0, saldoTransferencias: 0,
  prestamosPorCobrar: 0, deudaEquipos: 500000, financieras: { PAYJOY: 2000000 },
  valorPendiente: 0, valorGarantia: 0, valorBodega: 0, totalGastosCartera: 0,
  ivaEstimadoPorPagar: 200000, ivaSaldoAFavor: 0, ivaDisponibleParaAbono: 150000,
};
const response = (body, status = 200) => Response.json(body, { status });
function probe({ user = admin, summary = resumen, coverage = "TODAS", storage = new Map(), responder } = {}) {
  const state = { user, corte: summary ? { resumen: structuredClone(summary), cobertura: coverage, actualizado: new Date("2027-01-02T12:00:00Z") } : null,
    sedeFiltroId: coverage, sedes: [{ id: 2, nombre: "SEDE 2" }] };
  const refs = {}, calls = [], effects = [], focus = [];
  let stateCursor = 0, refCursor = 0, captured, uuid = 0;
  const hooks = {
    useState(initial) {
      const name = stateNames[stateCursor++];
      if (!(name in state)) state[name] = typeof initial === "function" ? initial() : initial;
      return [state[name], value => { state[name] = typeof value === "function" ? value(state[name]) : value; }];
    },
    useRef(initial) {
      const name = refNames[refCursor++];
      refs[name] ??= { current: initial };
      return refs[name];
    },
    useCallback: fn => fn, useMemo: fn => fn(), useEffect: fn => { effects.push(fn); },
  };
  const stub = { __esModule: true, default: () => null };
  const imports = {
    "react/jsx-runtime": jsx, react: hooks, "next/link": { __esModule: true, default: ({ children, ...props }) => jsx.jsx("a", { ...props, children }) },
    "@/lib/access-control": access, "@/lib/financial-dashboard-view": financial,
    "./_components/financial-password-settings": stub, "@/lib/use-live-refresh": { useLiveRefresh() {} },
    "@/app/dashboard/_components/operations-dashboard": { DashboardSidebar: () => null },
    "@/app/dashboard/_components/dashboard-icon": stub, "@/app/dashboard/_components/logout-button": stub,
    "./financial.module.css": { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) },
  };
  const exported = { exports: {} };
  new Function("require", "module", "exports", "fetch", "window", "crypto", "__capture", compiled)(name => {
    assert.ok(name in imports, "Import no cubierto " + name);
    return imports[name];
  }, exported, exported.exports, async (url, options) => {
    calls.push({ url, options });
    return responder ? responder(url, options, calls) : response({ resumen: summary });
  }, { sessionStorage: { getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } },
  { randomUUID: () => "00000000-0000-4000-8000-" + String(++uuid).padStart(12, "0") },
  value => { captured = value; });
  const render = () => { stateCursor = 0; refCursor = 0; effects.length = 0; return exported.exports.default(); };
  render();
  refs.corteRef.current = state.corte;
  refs.abonoIvaBotonRef.current = { focus: () => focus.push("boton") };
  refs.abonoIvaDialogRef.current = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  return { state, refs, calls, storage, focus, render, get view() { return captured; }, get uuids() { return uuid; },
    identityEffect: () => effects[0](), dialogEffect: () => effects[1](),
    submit: () => captured.guardarAbonoIva({ preventDefault() {} }) };
}
function elements(node) {
  if (node == null || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  if (typeof node !== "object") return [node];
  if (typeof node.type === "function") return elements(node.type(node.props));
  return [node, ...elements(node.props?.children)];
}
const text = node => elements(node).filter(value => typeof value === "string" || typeof value === "number").join("");
const button = (tree, label) => elements(tree).find(node => node?.type === "button" && text(node) === label);
const payloads = local => local.calls.filter(call => call.options?.method === "POST").map(call => JSON.parse(call.options.body));
const storageKey = "conectamos:iva-cartera:7:11";

test("IVA POR PAGAR conserva una fila y solo el administrador central recibe Abonar a cartera", () => {
  for (const [user, allowed] of [[admin, true], [{ ...admin, perfilId: null, perfilTipo: null }, true],
    [{ ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }, false],
    [{ ...admin, perfilTipo: "SUPERVISOR_TIENDA" }, false], [null, false]]) {
    const local = probe({ user });
    const tree = local.render();
    assert.equal(text(tree).split("IVA POR PAGAR").length - 1, 1);
    assert.equal(Boolean(button(tree, "Abonar a cartera")), allowed);
    assert.equal(local.calls.length, 0);
  }
  for (const value of [0, undefined]) {
    const local = probe({ summary: { ...resumen, ivaDisponibleParaAbono: value } });
    assert.equal(button(local.render(), "Abonar a cartera").props.disabled, true);
    local.view.abrirAbonoIva();
    assert.equal(local.state.abonoIva, null);
  }
});

test("el diálogo propone todo el saldo disponible y abrir o cancelar no registra operaciones", () => {
  const local = probe();
  local.view.abrirAbonoIva();
  const tree = local.render();
  assert.equal(local.state.abonoIva.importe, "150000");
  assert.equal(local.state.abonoIva.sedeId, null);
  assert.match(text(tree), /pago ya realizado a la DIAN/);
  assert.match(text(tree), /distribuye entre las sedes/);
  const dialog = elements(tree).find(node => node?.type === "dialog");
  assert.equal(dialog.props["aria-labelledby"], "abono-iva-title");
  assert.equal(dialog.props["aria-describedby"], "abono-iva-description");
  local.dialogEffect();
  assert.equal(local.refs.abonoIvaDialogRef.current.open, true);
  local.view.cerrarAbonoIva();
  assert.equal(local.state.abonoIva, null);
  assert.equal(local.focus.length, 1);
  assert.deepEqual(local.calls, []);
  assert.equal(local.uuids, 0);
});

test("un abono parcial usa la sede visible y refresca el resumen únicamente después de confirmar", async () => {
  const actualizado = { ...resumen, ivaEstimadoPorPagar: 150000, ivaDisponibleParaAbono: 100000, totalGastosCartera: 50000 };
  const local = probe({ coverage: "2", responder: (url, options) => options?.method === "POST"
    ? response({ ok: true, importe: 50000, mensaje: "Abono confirmado", replayed: false, items: [] })
    : response({ resumen: actualizado }) });
  local.view.abrirAbonoIva(); local.render();
  local.state.abonoIva = { ...local.state.abonoIva, importe: "50000", motivo: " Pago DIAN ", soporte: " Recibo QA " };
  local.render();
  await local.submit();
  assert.deepEqual(payloads(local), [{ requestId: "00000000-0000-4000-8000-000000000001",
    importe: 50000, sedeId: 2, motivo: "Pago DIAN", soporte: "Recibo QA" }]);
  assert.equal(local.calls.length, 2);
  assert.equal(local.calls[1].url, "/api/financiero?sedeId=2");
  assert.equal(local.state.abonoIva, null);
  assert.equal(local.state.abonoIvaMensaje, "Abono confirmado");
  assert.deepEqual(local.state.corte.resumen, actualizado);
  assert.equal(local.storage.size, 0);
});

test("los importes inválidos no envían solicitudes ni generan nuevos identificadores", async () => {
  const local = probe();
  local.view.abrirAbonoIva(); local.render();
  for (const importe of ["", "0", "-1", "texto", "0.001", "150000.01"]) {
    local.state.abonoIva = { ...local.state.abonoIva, importe };
    local.render(); await local.submit();
    assert.match(local.state.abonoIvaError, /importe positivo/);
  }
  assert.deepEqual(local.calls, []);
  assert.equal(local.uuids, 0);
});

test("el doble clic y un fallo de red conservan el mismo abono para reintentar sin duplicarlo", async () => {
  let rechazar;
  const pendiente = new Promise((_, reject) => { rechazar = reject; });
  let post = 0;
  const local = probe({ responder: (url, options) => options?.method === "POST"
    ? ++post === 1 ? pendiente : response({ ok: true, mensaje: "Reintento conciliado", replayed: true })
    : response({ resumen }) });
  local.view.abrirAbonoIva(); local.render();
  const primero = local.submit(), segundo = local.submit();
  assert.equal(payloads(local).length, 1);
  local.view.cerrarAbonoIva();
  assert.ok(local.state.abonoIva);
  rechazar(new Error("Respuesta de red perdida"));
  await Promise.all([primero, segundo]);
  assert.equal(local.state.abonoIvaEnviado, true);
  assert.ok(local.storage.has(storageKey));
  const tree = local.render();
  assert.equal(elements(tree).find(node => node?.type === "input" && node.props.type === "number").props.disabled, true);
  local.view.cerrarAbonoIva(); local.render();
  local.view.abrirAbonoIva(); local.render();
  await local.submit();
  assert.equal(payloads(local).length, 2);
  assert.deepEqual(payloads(local)[0], payloads(local)[1]);
  assert.equal(local.uuids, 1);
  assert.equal(local.storage.size, 0);
});

test("un intento guardado se puede conciliar con saldo cero y sobrevive a errores de sesión", async () => {
  const request = { requestId: "12345678-1234-4234-8234-123456789012", importe: 100000, sedeId: 2, motivo: "Pago DIAN", soporte: "" };
  const storage = new Map([[storageKey, JSON.stringify({ request, cobertura: "SEDE 2" })]]);
  let post = 0;
  const local = probe({ storage, summary: { ...resumen, ivaDisponibleParaAbono: 0 },
    responder: (url, options) => options?.method === "POST"
      ? ++post === 1 ? response({ error: "Sesión expirada" }, 401)
        : post === 2 ? response({ error: "Sin permiso", codigo: "SIN_PERMISO" }, 403)
          : response({ ok: true, replayed: true, mensaje: "Abono conciliado" })
      : response({ resumen: { ...resumen, ivaDisponibleParaAbono: 0 } }) });
  local.identityEffect(); local.render();
  assert.equal(button(local.render(), "Abonar a cartera").props.disabled, false);
  local.view.abrirAbonoIva(); local.render();
  assert.equal(local.state.abonoIva.sedeId, 2);
  assert.equal(local.state.abonoIva.cobertura, "SEDE 2");
  await local.submit();
  assert.ok(storage.has(storageKey));
  assert.equal(local.state.abonoIvaEnviado, true);
  local.render(); await local.submit();
  assert.ok(storage.has(storageKey));
  local.render(); await local.submit();
  assert.deepEqual(payloads(local), [request, request, request]);
  assert.equal(local.uuids, 0);
  assert.equal(storage.size, 0);
});

test("un rechazo concluyente libera el intento para corregir el importe", async () => {
  let post = 0;
  const local = probe({ responder: (url, options) => options?.method === "POST"
    ? ++post === 1 ? response({ error: "Saldo insuficiente", codigo: "SALDO_INSUFICIENTE" }, 409)
      : response({ ok: true, mensaje: "Abono corregido" })
    : response({ resumen }) });
  local.view.abrirAbonoIva(); local.render();
  await local.submit();
  assert.equal(local.state.abonoIvaEnviado, false);
  assert.equal(local.storage.size, 0);
  assert.equal(local.state.abonoIvaError, "Saldo insuficiente");
  local.state.abonoIva = { ...local.state.abonoIva, importe: "50000" };
  local.render(); await local.submit();
  assert.equal(payloads(local)[1].importe, 50000);
  assert.notEqual(payloads(local)[1].requestId, payloads(local)[0].requestId);
});
