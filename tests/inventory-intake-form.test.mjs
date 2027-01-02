import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import * as imeis from "../lib/inventory-imeis.ts";
import * as compras from "../lib/iva-compras.ts";
import * as bodegaNavigation from "../lib/bodega-navigation.ts";
import * as accessControl from "../lib/access-control.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const jsx = createRequire(import.meta.url)("react/jsx-runtime");
const intakeAccess = {};
const intakeAccessSource = ts.transpileModule(readFileSync(join(ROOT, "lib/inventory-intake-access.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
new Function("require", "exports", intakeAccessSource)((name) => {
  assert.equal(name, "@/lib/access-control");
  return accessControl;
}, intakeAccess);
const path = "app/inventario/nuevo/page.tsx";
const source = readFileSync(join(ROOT, path), "utf8");
const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.modifiers?.some(item => item.kind === ts.SyntaxKind.DefaultKeyword));
const declarations = component.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const states = declarations.flatMap(node => ts.isArrayBindingPattern(node.name) && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(ast) === "useState" ? [node.name.elements[0].name.getText(ast)] : []);
const locals = declarations.filter(node => ts.isIdentifier(node.name)).map(node => node.name.text);
const finalReturn = component.body.statements.find(ts.isReturnStatement);
const instrumented = source.slice(0, finalReturn.getStart(ast)) + `__capture({${locals.join(",")}});\n` + source.slice(finalReturn.getStart(ast));
const output = ts.transpileModule(instrumented, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
function resolve(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(resolve);
  if (typeof node.type === "function") return resolve(node.type(node.props));
  return { ...node, props: { ...node.props, children: resolve(node.props?.children) } };
}
function elements(node) { if (!node || typeof node !== "object") return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
function textOf(node) { if (node == null || typeof node === "boolean") return ""; if (Array.isArray(node)) return node.map(textOf).join(" "); return typeof node === "object" ? textOf(node.props?.children) : String(node); }
function control(tree, id) { const found = elements(tree).find(node => node.props?.id === id); assert.ok(found, `Falta ${id}`); return found; }
function referenceSelector(tree) { const found = elements(tree).find(node => node.type === "reference-selector"); assert.ok(found, "Falta el selector de referencias"); return found.props; }
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const event = () => ({ preventDefault() {} });
const admin = { id: 4, nombre: "Administrador QA", usuario: "adminqa", sedeId: 1, sedeNombre: "BODEGA PRINCIPAL", rolNombre: "ADMIN", puedeIngresarInventario: true };
const supervisor = { ...admin, id: 8, sedeId: 2, sedeNombre: "SEDE QA", rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA" };
const catalogo = [{ id: 1, nombre: "Referencia QA", activo: true }, { id: 2, nombre: "Referencia oculta QA", activo: false }];
const valid = "001234567890123";
const existing = "101234567890123";
const valid2 = "201234567890123";
const initial = { compra: { fechaAdquisicion: "2026-12-12", tratamiento: "EXCLUIDA", ivaProveedor: "0", ivaDescontable: "0", soporte: "QA-741" }, user: admin, catalogo, loading: false, referencia: "Referencia QA", costo: "610000", numeroFactura: "QA-741", distribuidor: "COMUNICARIBE", color: "GRIS" };
const storageKey = userId => `conectamos:inventario-ingreso:pendiente:${userId}`;
const sessionPath = "/api/session?permiso=ingreso-inventario";

function probe({ state: stateInput = {}, fetchImpl, session = admin, storage = new Map() } = {}) {
  const state = { ...stateInput }; const refs = []; const effects = []; const calls = []; const refreshes = [];
  let cursor = 0; let refCursor = 0; let captured; let routerRefreshes = 0;
  const imports = {
    react: {
      useState(value) { const name = states[cursor++]; assert.ok(name); if (!(name in state)) state[name] = typeof value === "function" ? value() : value; return [state[name], next => { state[name] = typeof next === "function" ? next(state[name]) : next; }]; },
      useEffect(fn) { if (!effects.length) effects.push(fn); }, useMemo: fn => fn(), useRef(value) { return refs[refCursor++] ??= { current: value }; },
    },
    "react/jsx-runtime": jsx,
    "next/image": { __esModule: true, default: props => jsx.jsx("img", { src: props.src, alt: props.alt }) },
    "next/link": { __esModule: true, default: props => jsx.jsx("a", props) },
    "next/navigation": { useRouter: () => ({ refresh() { routerRefreshes++; } }) },
    "@/app/dashboard/_components/dashboard-icon": { __esModule: true, default: () => null },
    "@/app/ventas/_components/sales-dashboard-parts": { SalesProfile: () => null },
    "@/lib/product-types": { TIPOS_PRODUCTO: ["TELEFONIA", "ELECTRODOMESTICO"] },
    "@/lib/inventory-imeis": imeis,
    "@/lib/iva-compras": compras,
    "@/lib/bodega-navigation": bodegaNavigation,
    "@/lib/access-control": accessControl,
    "@/lib/inventory-intake-access": intakeAccess,
    "@/lib/use-live-refresh": { triggerLiveRefresh: source => refreshes.push(source) },
    "./nuevo.module.css": { __esModule: true, default: new Proxy({}, { get: (_target, key) => String(key) }) },
    "./distributor-selector": { __esModule: true, default: props => jsx.jsx("select", { id: "ingreso-distribuidor", value: props.value, disabled: props.disabled, onChange: event => props.onChange(event.target.value) }) },
    "./reference-selector": { __esModule: true, default: props => jsx.jsx("reference-selector", props) },
  };
  const loaded = { exports: {} };
  new Function("require", "module", "exports", "__capture", "crypto", "sessionStorage", "fetch", output)(name => { assert.ok(name in imports, `Import inesperado ${name}`); return imports[name]; }, loaded, loaded.exports, value => { captured = value; }, { randomUUID }, {
    getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
  }, async (url, options = {}) => {
    calls.push({ url, options });
    if (fetchImpl) return fetchImpl(url, options);
    if (url === sessionPath) return response(session);
    if (url === "/api/inventario-principal/referencias") return response({ referencias: catalogo });
    if (url === "/api/inventario/revisar") return response({ ok: true, ...imeis.revisarEntradasImeis(JSON.parse(options.body).imeis, new Set([existing])) });
    return response({ ok: true, insertados: JSON.parse(options.body).imeis.length, omitidos: 0 });
  });
  const instance = {
    state, calls, storage, refreshes,
    render() { cursor = 0; refCursor = 0; return resolve(loaded.exports.default()); },
    get view() { return captured; }, get routerRefreshes() { return routerRefreshes; },
    async init() { effects[0](); await new Promise(resolve => setImmediate(resolve)); return this.render(); },
    async review() { await this.view.revisarLista(); return this.render(); },
    async save() { await this.view.guardar(event()); return this.render(); },
  };
  instance.render(); return instance;
}

test("la compra de bodega y sede distingue IVA incluido y descontable por equipo en altas individuales y masivas", async () => {
  for (const user of [admin, supervisor]) {
    for (const modo of ["individual", "masiva"]) {
      const instance = probe({ state: {
        ...initial, user, modo, imei: valid, imeisMasivos: [valid, valid2].join("\n"), costo: "1190000",
        compra: { ...initial.compra, tratamiento: "" },
      } });
      const change = (id, value) => control(instance.render(), id).props.onChange({ target: { value } });
      for (const id of ["ingreso-iva-si", "ingreso-iva-no"]) {
        const radio = control(instance.render(), id);
        assert.equal(radio.props.checked, false);
        assert.equal(radio.props.required, true);
      }
      await instance.save();
      assert.equal(instance.calls.length, 0);
      change("ingreso-iva-si");
      assert.match(textOf(instance.render()), /¿CON IVA\?/);
      assert.equal(instance.view.impuesto, 190000);
      assert.equal(instance.view.descuento, 0);
      change("ingreso-recuperacion", "TOTAL");
      change("ingreso-costo", "1700000");
      assert.match(textOf(instance.render()), /271.428,57/);
      assert.equal(instance.view.impuesto, 271428.57);
      assert.equal(instance.view.descuento, 271428.57);
      change("ingreso-recuperacion", "PARCIAL");
      change("ingreso-iva-parcial", "271428.57");
      await instance.save();
      assert.equal(instance.calls.length, 0);
      change("ingreso-iva-parcial", "80000.15");
      assert.match(textOf(instance.render()), /1.619.999,85/);
      const revisado = await instance.review();
      if (modo === "masiva") {
        assert.match(textOf(revisado), /IVA del lote.*542\.857,14/);
        assert.match(textOf(revisado), /IVA descontable del lote.*160\.000,3/);
      }
      await instance.save();
      const write = instance.calls.at(-1);
      assert.equal(write.url, user === admin ? "/api/inventario-principal" : "/api/inventario");
      const body = JSON.parse(write.options.body);
      assert.equal(body.costo, 1700000);
      assert.deepEqual(body.imeis, modo === "masiva" ? [valid, valid2] : [valid]);
      assert.deepEqual(body.compra, {
        ...initial.compra, tratamiento: "GRAVADA", conIva: true, recuperacion: "PARCIAL",
        ivaProveedor: "271428.57", ivaDescontable: "80000.15",
      });
      assert.equal(instance.view.conIva, undefined);
    }
  }
});

test("cambiar de Sí a No elimina el IVA anterior y exige el tratamiento sin impuesto", async () => {
  const instance = probe({ state: { ...initial, imei: valid } });
  control(instance.render(), "ingreso-iva-si").props.onChange();
  control(instance.render(), "ingreso-recuperacion").props.onChange({ target: { value: "TOTAL" } });
  control(instance.render(), "ingreso-iva-no").props.onChange();
  instance.render();
  await instance.save();
  assert.equal(instance.calls.length, 0);
  assert.equal(instance.view.impuesto, 0);
  assert.equal(instance.view.descuento, 0);
  control(instance.render(), "ingreso-tratamiento").props.onChange({ target: { value: "EXCLUIDA" } });
  await instance.review();
  await instance.save();
  assert.deepEqual(JSON.parse(instance.calls.at(-1).options.body).compra, {
    ...initial.compra, conIva: false, recuperacion: "NINGUNA",
  });
});

test("carga sesión y catálogo; navegación completa conserva Inventario activo y referencias ocultas excluidas", async () => {
  const instance = probe(); let tree = instance.render();
  assert.ok(!elements(tree).some(node => node.type === "form"));
  tree = await instance.init();
  assert.deepEqual(instance.calls.map(call => call.url), [sessionPath, "/api/inventario-principal/referencias"]);
  assert.ok(elements(tree).some(node => node.type === "a" && node.props.href === "/inventario" && node.props["aria-current"] === "page"));
  assert.ok(elements(tree).some(node => node.type === "a" && node.props.href === "/dashboard/aprobaciones"));
  assert.ok(elements(tree).some(node => node.type === "a" && node.props.href === "/dashboard/sedes"));
  assert.deepEqual(referenceSelector(tree).options.map(({ id, nombre }) => ({ id, nombre })), [{ id: 1, nombre: "Referencia QA" }]);
});

test("bodega exige una referencia seleccionada y usa su nombre de catálogo al cambiar de modalidad", async () => {
  const bodega = { ...admin, rolNombre: "BODEGA" };
  const instance = probe({ state: { ...initial, user: bodega, imei: valid, imeisMasivos: `${valid}\n${valid2}` } });
  referenceSelector(instance.render()).onChange("");
  instance.render();
  await instance.save();
  assert.equal(instance.state.notice.text, "Selecciona una referencia activa del catálogo.");
  assert.deepEqual(instance.calls, []);

  let tree = instance.render();
  const selector = referenceSelector(tree);
  selector.onChange(selector.options[0].nombre);
  tree = instance.render();
  control(tree, "tab-masiva").props.onClick();
  tree = instance.render();
  assert.equal(referenceSelector(tree).value, "Referencia QA");

  await instance.review();
  await instance.save();
  const write = instance.calls.at(-1);
  assert.equal(write.url, "/api/inventario-principal");
  assert.equal(JSON.parse(write.options.body).referencia, "Referencia QA");
});

test("alternar pestañas conserva borradores independientes y no repara ni redondea IMEI incorrectos", () => {
  const instance = probe({ state: initial }); let tree = instance.render();
  control(tree, "imei-individual").props.onChange({ target: { value: valid } }); tree = instance.render();
  control(tree, "tab-masiva").props.onClick(); tree = instance.render();
  assert.ok(!elements(tree).some(node => node.props?.id === "imei-individual"));
  control(tree, "imei-masivo").props.onChange({ target: { value: `${valid2}; 35A123456789012,3.55123456789012e14` } }); tree = instance.render();
  assert.equal(instance.state.imeisMasivos, `${valid2}\n35A123456789012\n3.55123456789012e14`);
  control(tree, "tab-individual").props.onClick(); tree = instance.render();
  assert.equal(control(tree, "imei-individual").props.value, valid);
  assert.equal(instance.state.imeisMasivos.split("\n").length, 3);
  assert.deepEqual(instance.calls, []);
});

test("revisión identifica incorrectos, repetidos y existentes y suma solamente equipos elegibles", async () => {
  const instance = probe({ state: { ...initial, modo: "masiva", imeisMasivos: `${valid}\n${valid}\n${existing}\nmal\n${valid2}` } });
  const tree = await instance.review();
  assert.equal(instance.view.cantidadValida, 2); assert.equal(instance.view.excluidos, 3);
  assert.deepEqual(instance.state.review.imeisValidos, [valid, valid2]);
  assert.match(textOf(elements(tree).find(node => node.type === "aside")), /\$\s+1\.220\.000/);
  assert.ok(textOf(tree).includes("3 entradas excluidas"));
  assert.deepEqual(instance.calls.map(call => call.url), ["/api/inventario/revisar"]);
  assert.deepEqual(instance.refreshes, []);
});

test("un clic revisa y guarda el equipo con IVA cuando el IMEI es válido", async () => {
  for (const user of [admin, { ...admin, rolNombre: "BODEGA" }, supervisor]) {
    const instance = probe({ state: { ...initial, user, imei: valid, costo: "1190000", compra: {
      ...initial.compra, conIva: true, tratamiento: "GRAVADA", recuperacion: "TOTAL",
      ivaProveedor: "0", ivaDescontable: "0",
    } } });
    assert.match(textOf(instance.render()), /Revisar y guardar/);
    await instance.save();
    assert.deepEqual(instance.calls.map(call => call.url), ["/api/inventario/revisar",
      user === supervisor ? "/api/inventario" : "/api/inventario-principal"]);
    const write = instance.calls[1];
    const body = JSON.parse(write.options.body);
    assert.deepEqual(body.imeis, [valid]);
    assert.equal(body.compra.ivaProveedor, "190000");
    assert.equal(body.compra.ivaDescontable, "190000");
    assert.ok(write.options.headers["Idempotency-Key"]);
    assert.equal(instance.state.resultado, true);
    assert.equal(instance.state.notice.error, false);
    assert.equal(instance.state.imei, "");
    assert.equal(instance.state.pending, false);
    assert.deepEqual(instance.refreshes, ["inventario-ingreso"]);
    assert.equal(instance.routerRefreshes, 1);
  }
});

test("un clic registra el lote limpio completo después de revisarlo", async () => {
  const instance = probe({ state: { ...initial, modo: "masiva", imeisMasivos: `${valid}\n${valid2}` } });
  await instance.save();
  assert.deepEqual(instance.calls.map(call => call.url), ["/api/inventario/revisar", "/api/inventario-principal"]);
  assert.deepEqual(JSON.parse(instance.calls[1].options.body).imeis, [valid, valid2]);
  assert.equal(instance.state.resultado, true);
  assert.equal(instance.state.imeisMasivos, "");
});

test("un lote con exclusiones exige confirmar antes de enviar únicamente los válidos de la pestaña activa", async () => {
  const instance = probe({ state: { ...initial, imei: valid2, modo: "masiva", imeisMasivos: `${valid}\n${existing}\n${valid}` } });
  await instance.save();
  assert.deepEqual(instance.calls.map(call => call.url), ["/api/inventario/revisar"]);
  assert.equal(instance.state.pending, false);
  assert.equal(instance.state.notice.error, true);
  assert.match(instance.state.notice.text, /Aún no se guardó ningún equipo/);
  assert.match(textOf(instance.render()), /Guardar 1 equipo\(s\) válidos/);
  await instance.save();
  const call = instance.calls.at(-1);
  assert.equal(call.url, "/api/inventario-principal");
  assert.deepEqual(JSON.parse(call.options.body).imeis, [valid]);
  assert.ok(call.options.headers["Idempotency-Key"]);
  assert.equal(instance.state.imei, valid2); assert.equal(instance.state.imeisMasivos, "");
  assert.equal(instance.state.notice.error, false); assert.deepEqual(instance.refreshes, ["inventario-ingreso"]);
});

test("doble clic durante la revisión automática continúa con una sola carga", async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const instance = probe({ state: { ...initial, imei: valid }, fetchImpl: async (url, options) =>
    url === "/api/inventario/revisar" ? waiting : response({ ok: true, insertados: JSON.parse(options.body).imeis.length, omitidos: 0 }) });
  const handler = instance.view.guardar;
  const primero = handler(event());
  await handler(event());
  const tree = instance.render();
  assert.equal(instance.state.reviewing, true);
  assert.equal(instance.calls.length, 1);
  assert.match(textOf(elements(tree).find(node => node.type === "button" && node.props.type === "submit")), /Revisando/);
  release(response({ ok: true, ...imeis.revisarEntradasImeis([valid]) }));
  await primero;
  instance.render();
  assert.equal(instance.calls.filter(call => call.url === "/api/inventario-principal").length, 1);
  assert.equal(instance.state.resultado, true);
});

test("doble clic antes del render registra una sola carga; solo confirma después de respuesta íntegra", async () => {
  let release; const waiting = new Promise(resolve => { release = resolve; });
  const instance = probe({ state: { ...initial, imei: valid }, fetchImpl: async (url, options) => url === "/api/inventario/revisar" ? response({ ok: true, ...imeis.revisarEntradasImeis(JSON.parse(options.body).imeis) }) : waiting });
  await instance.review();
  const handler = instance.view.guardar; const first = handler(event()); await handler(event());
  let tree = instance.render();
  assert.equal(instance.calls.filter(call => call.url === "/api/inventario-principal").length, 1);
  assert.equal(instance.state.guardando, true); assert.equal(instance.state.notice, null);
  assert.equal(control(tree, "imei-individual").props.disabled, true);
  release(response({ ok: true, insertados: 1, omitidos: 0 })); await first; tree = instance.render();
  assert.equal(instance.state.notice.error, false); assert.equal(instance.state.imei, "");
  assert.equal(instance.state.pending, false); assert.equal(instance.routerRefreshes, 1);
  assert.equal(instance.storage.has(storageKey(admin.id)), false);
});

test("fallo incierto conserva datos y clave; reintento usa exactamente el mismo cuerpo sin revisar nuevamente", async () => {
  let attempts = 0;
  const instance = probe({ state: { ...initial, imei: valid }, fetchImpl: async (url, options) => {
    if (url === "/api/inventario/revisar") return response({ ok: true, ...imeis.revisarEntradasImeis(JSON.parse(options.body).imeis) });
    if (++attempts === 1) throw Error("Sin conexión QA");
    return response({ ok: true, insertados: 1, omitidos: 0, replayed: true });
  } });
  await instance.review(); const tree = await instance.save();
  assert.equal(instance.state.imei, valid); assert.equal(instance.state.costo, "610000"); assert.equal(instance.state.pending, true);
  assert.equal(control(tree, "imei-individual").props.disabled, true); assert.equal(instance.state.notice.error, true);
  assert.ok(instance.storage.has(storageKey(admin.id))); assert.deepEqual(instance.refreshes, []);
  await instance.save();
  const writes = instance.calls.filter(call => call.url === "/api/inventario-principal");
  assert.equal(writes.length, 2); assert.equal(writes[0].options.body, writes[1].options.body);
  assert.equal(writes[0].options.headers["Idempotency-Key"], writes[1].options.headers["Idempotency-Key"]);
  assert.equal(instance.calls.filter(call => call.url === "/api/inventario/revisar").length, 1);
  assert.equal(instance.state.notice.error, false);
});

test("respuesta parcial no informa éxito ni borra el intento pendiente", async () => {
  const instance = probe({ state: { ...initial, modo: "masiva", imeisMasivos: `${valid}\n${valid2}` }, fetchImpl: async (url, options) => url === "/api/inventario/revisar" ? response({ ok: true, ...imeis.revisarEntradasImeis(JSON.parse(options.body).imeis) }) : response({ ok: true, insertados: 1, omitidos: 1 }) });
  await instance.review(); await instance.save();
  assert.equal(instance.state.notice.error, true); assert.equal(instance.state.pending, true);
  assert.equal(instance.state.imeisMasivos, `${valid}\n${valid2}`); assert.deepEqual(instance.refreshes, []);
});

test("conflicto de inventario conserva campos, invalida revisión y permite corregir antes de reintentar", async () => {
  const instance = probe({ state: { ...initial, imei: valid }, fetchImpl: async (url, options) => url === "/api/inventario/revisar" ? response({ ok: true, ...imeis.revisarEntradasImeis(JSON.parse(options.body).imeis) }) : response({ error: "El inventario cambió. Revisa nuevamente." }, 409) });
  await instance.review(); const tree = await instance.save();
  assert.equal(instance.state.imei, valid); assert.equal(instance.state.pending, false); assert.equal(instance.state.review, null);
  assert.equal(control(tree, "imei-individual").props.disabled, false); assert.deepEqual(instance.refreshes, []);
});

test("un supervisor sin permiso no carga el formulario ni los catálogos y no puede enviar solicitudes de ingreso", async () => {
  for (const rolNombre of ["SUPERVISOR", "ADMIN"]) {
    const instance = probe({ session: { ...supervisor, rolNombre, puedeIngresarInventario: false } });
    const tree = await instance.init();
    assert.ok(textOf(tree).includes("Ingreso de inventario deshabilitado"));
    assert.ok(!elements(tree).some(node => node.type === "form"));
    assert.ok(elements(tree).some(node => node.type === "a" && node.props.href === "/inventario" && textOf(node) === "Volver al inventario"));
    await instance.review();
    await instance.save();
    assert.deepEqual(instance.calls.map(call => call.url), [sessionPath]);
  }
});

test("un supervisor habilitado conserva el destino de su sede incluso si la cuenta base es ADMIN", async () => {
  for (const rolNombre of ["SUPERVISOR", "ADMIN"]) {
    const instance = probe({
      session: { ...supervisor, rolNombre },
      state: { ...initial, user: null, loading: true, imei: valid, distribuidor: "Proveedor FINSER", estadoFinanciero: "DEUDA", deboA: "Proveedor FINSER" },
    });
    const tree = await instance.init();
    assert.deepEqual(instance.calls.map(call => call.url), [sessionPath]);
    assert.equal(instance.view.destino, "SEDE QA");
    assert.ok(control(tree, "ingreso-acreedor"));
    assert.equal(control(tree, "ingreso-referencia").type, "input");
    assert.ok(!elements(tree).some(node => node.props?.id === "ingreso-factura"));
    assert.ok(!elements(tree).some(node => node.type === "a" && node.props.href === "/dashboard/sedes"));
    await instance.review();
    await instance.save();
    assert.equal(instance.calls[1].url, "/api/inventario/revisar");
    assert.equal(JSON.parse(instance.calls[1].options.body).destino, "SEDE");
    const write = instance.calls.at(-1);
    const payload = JSON.parse(write.options.body);
    assert.equal(write.url, "/api/inventario");
    assert.equal(payload.estadoFinanciero, "DEUDA");
    assert.equal(payload.deboA, "Proveedor FINSER");
    assert.deepEqual(payload.compra, initial.compra);
    assert.equal(payload.imei, valid);
  }
});

test("recargar recupera un intento pendiente y confirma su clave sin volver a insertar con otra", async () => {
  const request = { key: randomUUID(), endpoint: "/api/inventario-principal", payload: { imeis: [valid], referencia: "Referencia QA", tipoProducto: "TELEFONIA", color: "GRIS", costo: 610000, numeroFactura: "QA-741", distribuidor: "COMUNICARIBE" }, modo: "individual", entrada: valid };
  const storage = new Map([[storageKey(admin.id), JSON.stringify(request)]]);
  const instance = probe({ storage }); await instance.init();
  assert.equal(instance.state.pending, true); assert.equal(instance.state.imei, valid);
  await instance.save();
  const write = instance.calls.at(-1);
  assert.equal(write.options.headers["Idempotency-Key"], request.key); assert.deepEqual(JSON.parse(write.options.body), request.payload);
  assert.ok(!instance.calls.some(call => call.url === "/api/inventario/revisar")); assert.equal(instance.state.notice.error, false);
});
