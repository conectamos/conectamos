import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const jsxRuntime = require("react/jsx-runtime");
function loadTypeScript(path, imports = {}, injected = {}, transform = (source) => source) {
  const source = ts.transpileModule(transform(readFileSync(join(ROOT, path), "utf8")), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const testModule = { exports: {} };
  const requireMock = (name) => {
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name.endsWith(".module.css")) return { __esModule: true, default: new Proxy({}, { get: (_target, key) => String(key) }) };
    assert.ok(name in imports, `Dependencia inesperada: ${name}`);
    return imports[name];
  };
  new Function("require", "module", "exports", "console", ...Object.keys(injected), source)(
    requireMock, testModule, testModule.exports, { error() {} }, ...Object.values(injected),
  );
  return testModule.exports;
}
const financieras = loadTypeScript("lib/ventas-financieras.ts");
const utilsOriginal = loadTypeScript("lib/ventas-utils.ts", { "@/lib/ventas-financieras": financieras });
const utils = { ...utilsOriginal, getTodayBogotaDateKey: () => "2026-09-17" };
const access = loadTypeScript("lib/access-control.ts");
const nullComponent = { __esModule: true, default: () => null };
const salesParts = loadTypeScript("app/ventas/_components/sales-dashboard-parts.tsx", {
  react: { Fragment: Symbol.for("react.fragment"), useRef: (initial) => ({ current: initial }), useEffect() {} },
  "next/link": { __esModule: true, default: ({ children, ...props }) => jsxRuntime.jsx("a", { ...props, children }) },
  "@/app/dashboard/_components/dashboard-icon": nullComponent,
  "@/app/dashboard/_components/logout-button": { __esModule: true, default: () => jsxRuntime.jsx("button", { children: "Cerrar sesión" }) },
  "@/lib/monthly-reports-view": loadTypeScript("lib/monthly-reports-view.ts"),
  "@/lib/ventas-utils": utils, "@/lib/ventas-financieras": financieras,
});
const saleDeleteDialog = loadTypeScript("app/ventas/_components/sale-delete-dialog.tsx", {
  react: { useRef: (initial) => ({ current: initial }), useEffect() {} },
  "./sales-dashboard-parts": salesParts,
});
const baselineMode = Boolean(process.env.SALES_DASHBOARD_TEST_SOURCE);
const session = { id: 10, nombre: "Ana Pérez", usuario: "ana", sedeId: 2, sedeNombre: "SEDE 2", rolId: 1, rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR" };
const sales = [
  { id: 4, idVenta: "V-004", fecha: "2026-09-18T05:00:00Z", servicio: "CONTADO", descripcion: "Equipo futuro", serial: "000000000000004", ingreso: 100, cajaOficina: 50, utilidad: 0, sede: { id: 2, nombre: "SEDE 2" } },
  { id: 3, idVenta: "V-003", fecha: "2026-09-17T04:59:59Z", servicio: "ACTIVACIÓN", descripcion: "Equipo anterior", serial: "000000000000003", ingreso: 500, cajaOficina: -100, utilidad: -10, sede: { id: 3, nombre: "SEDE 3" } },
  { id: 2, idVenta: "V-002", fecha: "2026-09-18T04:59:59Z", servicio: "CONTADO", descripcion: "Moto G", serial: "000000000000002", ingreso: 2500, cajaOficina: 200, utilidad: 200, sede: { id: 2, nombre: "SEDE 2" } },
  { id: 1, idVenta: "V-001", fecha: "2026-09-17T05:00:00Z", hora: "00:00", servicio: "FINANCIERA", descripcion: "TECNO SPARK", serial: "001234567890123", jalador: "JALADOR Carlos", cerrador: "CERRADOR Luisa", ingreso: "1000.25", cajaOficina: "100.5", utilidad: "-50.25", comision: "25.5", salida: "10", tipoIngreso: "EFECTIVO / TRANSFERENCIA", ingreso1: "EFECTIVO", ingreso2: "TRANSFERENCIA", primerValor: "500", segundoValor: "500.25", payjoy: 999_999, financierasDetalle: [
    { nombre: "PAYJOY", nombreNormalizado: "PAYJOY", valorBruto: 800, valorNeto: 800, aplicaIntermediacion: false, porcentajeIntermediacion: 0 },
    { nombre: "SUMASPAY", nombreNormalizado: "SUMASPAY", valorBruto: 200, valorNeto: 200, aplicaIntermediacion: false, porcentajeIntermediacion: 0 },
  ], sede: { id: 2, nombre: "SEDE 2" } },
];

function pageProbe(initialState = {}, responses = {}, confirm = true) {
  const path = process.env.SALES_DASHBOARD_TEST_SOURCE || "app/ventas/page.tsx";
  const sourceText = readFileSync(join(ROOT, path), "utf8");
  const ast = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const page = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword));
  assert.ok(page?.body, "La página conserva una función real para verificar su contrato");
  const stateNames = page.body.statements.flatMap((node) => ts.isVariableStatement(node) ? node.declarationList.declarations.flatMap((declaration) => {
    const initializer = declaration.initializer;
    return ts.isArrayBindingPattern(declaration.name) && initializer && ts.isCallExpression(initializer) && initializer.expression.getText(ast) === "useState"
      ? [declaration.name.elements[0].name.getText(ast)] : [];
  }) : []);
  const returnStatement = page.body.statements.find((node) => ts.isReturnStatement(node));
  assert.ok(returnStatement);
  const declaredNames = page.body.statements.flatMap((node) => ts.isVariableStatement(node)
    ? node.declarationList.declarations.filter((declaration) => ts.isIdentifier(declaration.name)).map((declaration) => declaration.name.text) : []);
  const captureNames = [
    "esAdmin", "ventasHoy", "ventasMostradas", "totalUtilidadHoy", "totalCajaHoy", "totalIngresosHoy",
    "totalCajaGeneral", "totalCajaAcumulada", "totalIngresos", "cargarVentas", "cargarCajaResumen", "navigationItems",
    "cargarUsuario", "cargarSedes", "ventasDisponibles", "cajaDisponible", "valorMetrica", "valorCajaAcumulada",
    "totalResultados", "totalPaginas", "paginaActual", "ventasPaginadas", "cambiarVista", "alternarDetalle", "reintentar", "consultaScope",
    "puedeEliminarVentas", "abrirEliminacion", "cargarPlanEliminacion", "cerrarEliminacion", "confirmarEliminacion",
  ].filter((name) => declaredNames.includes(name));
  const state = { ventas: sales, cajaNetaMovimientos: -75.25, user: session, sedesReporte: [{ id: 2, nombre: "SEDE 2" }, { id: 3, nombre: "SEDE 3" }], ventasCargadas: true, cajaResumenCargada: true, ventasScope: "admin:TODAS", cajaScope: "admin:TODAS", ...initialState };
  const calls = [];
  let cursor = 0;
  let refCursor = 0;
  const refs = [];
  let captured;
  const hooks = {
    useState(initial) {
      const name = stateNames[cursor++];
      assert.ok(name, "El probe sólo ejecuta los estados de la página");
      if (!(name in state)) state[name] = typeof initial === "function" ? initial() : initial;
      return [state[name], (value) => { state[name] = typeof value === "function" ? value(state[name]) : value; }];
    },
    useMemo: (fn) => fn(), useCallback: (fn) => fn, useEffect() {}, useRef: (initial) => {
      const index = refCursor++;
      return refs[index] ??= { current: initial };
    }, useId: () => "sales-test",
  };
  const Page = loadTypeScript(path, {
    react: hooks, "next/link": nullComponent, "@/lib/ventas-utils": utils,
    "@/lib/access-control": access,
    "@/lib/use-live-refresh": { useLiveRefresh: (_callback, options) => { calls.push({ name: "refresh", options }); } },
    "@/app/dashboard/_components/operations-dashboard": { DashboardSidebar: props => { calls.push({ name: "sidebar", props }); return null; } },
    "@/app/dashboard/_components/dashboard-icon": nullComponent,
    "@/app/dashboard/_components/logout-button": nullComponent,
    "./_components/sales-dashboard-parts": salesParts,
    "./_components/sale-delete-dialog": saleDeleteDialog,
  }, {
    __capture: (value) => { captured = value; },
    window: { confirm: () => confirm },
    crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000001" },
    fetch: async (url, options) => {
      calls.push({ name: "fetch", url, options });
      const configured = responses[url];
      const response = await (typeof configured === "function" ? configured(url, options) : configured ?? { ok: true, data: url.startsWith("/api/caja") ? { resumen: { saldo: -75.25 } } : sales });
      return { ok: response.ok, json: async () => response.data };
    },
  }, (text) => `${text.slice(0, returnStatement.getStart(ast))}__capture({${captureNames.join(",")}});\n${text.slice(returnStatement.getStart(ast))}`).default;
  const render = () => { cursor = 0; refCursor = 0; const tree = Page(); return { tree, view: captured }; };
  render();
  return { state, calls, render, get view() { return captured; } };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function elements(node) {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  if (typeof node !== "object") return [node];
  if (typeof node.type === "function") return elements(node.type(node.props));
  return [node, ...elements(node.props?.children)];
}

function textOf(node) {
  return elements(node).filter((value) => typeof value === "string" || typeof value === "number").join("");
}

test("la página de ventas conserva CIERRE excluido por rol o perfil restringido usando el permiso real", { skip: baselineMode }, () => {
  for (const [user, allowed] of [
    [session, true], [{ ...session, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }, true],
    [{ ...session, rolNombre: "SUPERVISOR", perfilTipo: null }, false],
    [{ ...session, perfilTipo: "SUPERVISOR_TIENDA" }, false],
    [{ ...session, perfilTipo: "VENDEDOR" }, false], [null, false],
  ]) {
    const p = pageProbe({ user });
    textOf(p.render().tree);
    assert.equal(p.calls.findLast(call => call.name === "sidebar").props.includeCierre, allowed);
  }
});

test("respuesta HTTP o estructura inválida no fabrica ceros y la última carga válida conserva su cobertura", { skip: baselineMode }, async () => {
  for (const invalid of [{ ok: false, data: { error: "Servicio no disponible" } }, { ok: true, data: { inesperado: true } }]) {
    const probe = pageProbe({ ventas: [], ventasCargadas: false, cajaResumenCargada: false, ventasScope: null, cajaScope: null }, {
      "/api/ventas": invalid, "/api/caja?resumen=1&limit=0": invalid,
    });
    await Promise.all([probe.view.cargarVentas(), probe.view.cargarCajaResumen()]);
    probe.render();
    assert.equal(probe.state.ventasCargadas, false);
    assert.equal(probe.state.cajaResumenCargada, false);
    assert.equal(probe.view.valorMetrica(0), "—");
    assert.equal(probe.view.valorCajaAcumulada, "—");
    assert.match(probe.state.errorVentas, /Reintenta/);
    assert.match(probe.state.errorCaja, /Reintenta/);
    assert.equal(probe.state.cargandoVentas, false);
  }
  const existing = pageProbe({}, {
    "/api/ventas": { ok: false, data: { error: "Caída" } },
    "/api/caja?resumen=1&limit=0": { ok: false, data: { error: "Caída" } },
  });
  await Promise.all([existing.view.cargarVentas(), existing.view.cargarCajaResumen()]);
  const { tree } = existing.render();
  assert.deepEqual(existing.state.ventas, sales);
  assert.equal(existing.state.cajaNetaMovimientos, -75.25);
  assert.equal(existing.view.valorCajaAcumulada, "$ 175,25");
  assert.match(textOf(tree), /últimas ventas cargadas para esta cobertura/);
  assert.match(textOf(tree), /último saldo cargado para esta cobertura/);
});

test("respuestas fuera de orden y fallos tardíos no reemplazan ventas ni caja de la nueva sede", { skip: baselineMode }, async () => {
  for (const oldResponseFails of [false, true]) {
    const oldSales = deferred();
    const oldCash = deferred();
    const newSales = deferred();
    const newCash = deferred();
    const selectedSales = sales.filter((sale) => sale.sede.id === 2);
    const probe = pageProbe({ vistaSedeId: "3", ventasScope: "admin:3", cajaScope: "admin:3" }, {
      "/api/ventas?sedeId=3": () => oldSales.promise,
      "/api/caja?sedeId=3&resumen=1&limit=0": () => oldCash.promise,
      "/api/ventas?sedeId=2": () => newSales.promise,
      "/api/caja?sedeId=2&resumen=1&limit=0": () => newCash.promise,
    });
    const previousRequests = Promise.all([probe.view.cargarVentas(), probe.view.cargarCajaResumen()]);
    probe.state.vistaSedeId = "2";
    probe.render();
    assert.equal(probe.view.ventasDisponibles, false);
    assert.equal(probe.view.cajaDisponible, false);
    assert.equal(probe.view.valorMetrica(2), "—");
    assert.equal(probe.view.valorCajaAcumulada, "—");
    assert.deepEqual(probe.view.ventasPaginadas, []);
    const currentRequests = Promise.all([probe.view.cargarVentas(), probe.view.cargarCajaResumen()]);
    newSales.resolve({ ok: true, data: selectedSales });
    newCash.resolve({ ok: true, data: { resumen: { saldo: 100.25 } } });
    await currentRequests;
    probe.render();
    assert.equal(probe.view.ventasDisponibles, true);
    assert.equal(probe.view.valorCajaAcumulada, "$ 450,75");
    oldSales.resolve({ ok: !oldResponseFails, data: oldResponseFails ? { error: "Caída sede anterior" } : [] });
    oldCash.resolve({ ok: !oldResponseFails, data: oldResponseFails ? { error: "Caída sede anterior" } : { resumen: { saldo: -9999 } } });
    await previousRequests;
    probe.render();
    assert.deepEqual(probe.state.ventas, selectedSales);
    assert.equal(probe.state.cajaNetaMovimientos, 100.25);
    assert.equal(probe.state.ventasScope, "admin:2");
    assert.equal(probe.state.cajaScope, "admin:2");
    assert.equal(probe.state.errorVentas, "");
    assert.equal(probe.state.errorCaja, "");
    assert.equal(probe.state.cargandoVentas, false);
  }
});

test("paginación y filtros conservan todos los registros para métricas y detalles por id", { skip: baselineMode }, () => {
  const manySales = Array.from({ length: 23 }, (_, index) => ({ ...sales[3], id: 23 - index, idVenta: `V-${23 - index}` }));
  const probe = pageProbe({ ventas: manySales, vista: "TODAS", pagina: 3, detallesAbiertos: [1] });
  assert.equal(probe.view.totalResultados, 23);
  assert.equal(probe.view.totalPaginas, 3);
  assert.deepEqual(probe.view.ventasPaginadas.map((sale) => sale.id), [3, 2, 1]);
  assert.equal(probe.view.totalIngresosHoy, 23005.75);
  probe.view.cambiarVista("FECHA");
  assert.equal(probe.state.pagina, 1);
  assert.deepEqual(probe.state.detallesAbiertos, [1]);
  probe.state.busqueda = "no existe";
  probe.render();
  assert.equal(probe.view.totalResultados, 0);
  assert.deepEqual(probe.view.ventasPaginadas, []);
  assert.equal(probe.view.totalIngresosHoy, 23005.75);
});

test("filas reales conservan cobros, IMEI, financieras históricas, comisión, salida y acciones según rol", { skip: baselineMode }, () => {
  const fixture = {
    ...sales[3], inventarioSede: { id: 12, referencia: "TECNO SPARK", color: "NEGRO", costo: 501.5 },
    financierasDetalle: [...sales[3].financierasDetalle, { nombre: "FINANCIERA HISTÓRICA", nombreNormalizado: "FINANCIERA HISTÓRICA", valorBruto: 90.5, valorNeto: 81.45, aplicaIntermediacion: true, porcentajeIntermediacion: 10 }],
  };
  for (const rolNombre of ["ADMIN", "AUDITOR", "SUPERVISOR"]) {
    const row = salesParts.SaleRows({ sale: fixture, expanded: true, esAdmin: rolNombre !== "SUPERVISOR", puedeEliminar: rolNombre === "ADMIN", eliminando: false, onToggle() {}, onDelete() {} });
    const nodes = elements(row);
    const text = textOf(row);
    for (const expected of ["V-001", "17/09/2026 00:00", "001234567890123", "JALADOR Carlos", "CERRADOR Luisa", "PAYJOY", "SUMASPAY", "FINANCIERA HISTÓRICA", "$ 90,50", "$ 81,45", "-$ 50,25", "$ 100,50", "Comisión", "$ 25,50", "Salida", "$ 10", "EFECTIVO: $ 500 | TRANSFERENCIA: $ 500,25", "NEGRO"]) assert.ok(text.includes(expected), `${rolNombre}: falta ${expected}`);
    const edit = nodes.find((node) => node?.type === "a" && node.props.href === "/ventas/editar/1");
    const deletion = nodes.find((node) => node?.type === "button" && node.props.children === "Eliminar venta");
    assert.equal(Boolean(edit), rolNombre !== "SUPERVISOR");
    if (edit) assert.match(text, /Consultar venta/);
    assert.equal(Boolean(deletion), rolNombre === "ADMIN");
    assert.equal(text.includes("Costo del equipo"), rolNombre !== "SUPERVISOR");
  }
  const profile = elements(salesParts.SalesProfile({ name: session.nombre, role: session.rolNombre }));
  assert.ok(profile.some((node) => node?.type === "a" && node.props.href === "/dashboard"));
  assert.ok(profile.some((node) => node?.type === "button" && node.props.children === "Cerrar sesión"));
  assert.equal(salesParts.formatoPesos(-87_007_927.5), "-$ 87.007.927,50");
});

test("KPI diarios usan Bogotá hoy y caja acumulada conserva todo historial más movimientos, sin depender de filtros de filas", () => {
  for (const filters of [
    { vista: "HOY" }, { vista: "TODAS", busqueda: "0012345" },
    { vista: "FECHA", fechaFiltro: "2026-09-16" }, { vista: "TODAS", busqueda: "no existe" },
  ]) {
    const { view } = pageProbe(filters);
    assert.deepEqual(view.ventasHoy.map((venta) => venta.id), [2, 1]);
    assert.equal(view.totalIngresosHoy, 3500.25);
    assert.equal(view.totalCajaHoy, 300.5);
    assert.equal(view.totalUtilidadHoy, 149.75);
    assert.equal(view.totalCajaGeneral, 250.5);
    assert.equal(view.totalCajaAcumulada, 175.25);
    assert.equal(view.totalIngresos, 4100.25);
  }
  assert.deepEqual(pageProbe({ vista: "FECHA", fechaFiltro: "2026-09-16" }).view.ventasMostradas.map((venta) => venta.id), [3]);
  assert.deepEqual(pageProbe({ vista: "TODAS", busqueda: "0012345" }).view.ventasMostradas.map((venta) => venta.id), [1]);
});

test("búsqueda y vista conservan orden y buscan IMEI como texto sin perder ceros iniciales", () => {
  const queries = ["V-001", "TECNO", "001234567890123", "FINANCIERA", "JALADOR CARLOS", "cerrador luisa"];
  for (const busqueda of queries) {
    const result = pageProbe({ vista: "TODAS", busqueda });
    assert.deepEqual(result.view.ventasMostradas.map((venta) => venta.id), [1]);
    assert.equal(result.view.ventasMostradas[0].serial, "001234567890123");
  }
  assert.deepEqual(pageProbe({ vista: "TODAS", busqueda: "SEDE 2" }).view.ventasMostradas.map((venta) => venta.id), [4, 2, 1]);
});

test("carga cliente mantiene sede sólo administrativa y caja histórica resumen=1 limit=0 sin fecha de lista", async () => {
  for (const rolNombre of ["ADMIN", "AUDITOR", "SUPERVISOR"]) {
    const probe = pageProbe({ user: { ...session, rolNombre }, vistaSedeId: "3", vista: "FECHA", fechaFiltro: "2026-09-16", busqueda: "tecno" });
    await probe.view.cargarVentas();
    await probe.view.cargarCajaResumen();
    const urls = probe.calls.filter((call) => call.name === "fetch").map((call) => call.url);
    assert.deepEqual(urls, rolNombre === "SUPERVISOR" ? ["/api/ventas", "/api/caja?resumen=1&limit=0"] : ["/api/ventas?sedeId=3", "/api/caja?sedeId=3&resumen=1&limit=0"]);
    assert.ok(probe.calls.some((call) => call.name === "refresh" && call.options.intervalMs === 30000));
    assert.equal(probe.view.esAdmin, rolNombre !== "SUPERVISOR");
    assert.equal(probe.view.puedeEliminar, undefined);
  }
});

test("detalle monetario preserva dos ingresos, financieras múltiples históricas y preferencia de JSON sobre columnas legacy", () => {
  assert.equal(utils.detalleIngresosTexto(sales[3]), "EFECTIVO: $ 500 | TRANSFERENCIA: $ 500,25");
  assert.equal(utils.financierasTexto(sales[3]), "PAYJOY: $ 800 | SUMASPAY: $ 200");
  assert.equal(utils.financierasTexto({ payjoy: 1000, sumaspay: 50.5 }), "PAYJOY: $ 1.000 | SUMASPAY: $ 50,5");
  assert.equal(utils.financierasTexto({}), "Sin financieras");
  assert.equal(utils.formatoFechaHoraVenta(sales[3].fecha, sales[3].hora), "17/09/2026 00:00");
});

const deletionPlan = {
  ok: true, venta: { id: 1, idVenta: "V-001", serial: sales[3].serial, sedeNombre: "SEDE 2", total: 1700000, updatedAt: "2027-01-01T20:00:00.000Z" },
  requiereNotaCredito: true, factura: "FV-QA-1", bloqueo: null, yaEliminada: false,
};
const deleteButton = tree => elements(tree).find(node => node?.type === "button" && node.props.children === "Confirmar eliminación");

test("eliminar está disponible solo para ADMIN central y conserva la consulta del auditor", { skip: baselineMode }, async () => {
  for (const [user, permitido] of [[session, true], [{ ...session, perfilTipo: null }, true],
    [{ ...session, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }, false],
    [{ ...session, perfilTipo: "VENDEDOR" }, false], [{ ...session, perfilTipo: "FACTURADOR" }, false],
    [{ ...session, rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA" }, false], [null, false]]) {
    const probe = pageProbe({ user, detallesAbiertos: [1] }, { "/api/ventas/eliminacion?id=1": { ok: true, data: deletionPlan } });
    assert.equal(probe.view.puedeEliminarVentas, permitido);
    await probe.view.abrirEliminacion(sales[3]);
    assert.equal(probe.calls.filter(call => call.name === "fetch").length, permitido ? 1 : 0);
    assert.equal(Boolean(probe.state.ventaEliminar), permitido);
    assert.equal(probe.calls.some(call => call.options?.method === "DELETE"), false);
  }
});

test("abrir y cancelar la confirmación solo consulta la revisión y conserva la venta", { skip: baselineMode }, async () => {
  const probe = pageProbe({ detallesAbiertos: [1] }, { "/api/ventas/eliminacion?id=1": { ok: true, data: deletionPlan } });
  await probe.view.abrirEliminacion(sales[3]);
  const tree = probe.render().tree;
  const dialog = elements(tree).find(node => node?.type === "dialog");
  assert.equal(dialog.props["aria-labelledby"], "delete-sale-title-1");
  assert.match(textOf(dialog), /Eliminar venta.*V-001/);
  assert.match(textOf(dialog), /1\.700\.000/);
  assert.match(textOf(dialog), /FV-QA-1/);
  assert.match(textOf(dialog), /nota crédito en Siigo/);
  assert.equal(deleteButton(tree).props.disabled, true);
  probe.view.cerrarEliminacion();
  probe.render();
  assert.equal(probe.state.ventaEliminar, null);
  assert.equal(probe.state.ventas.length, sales.length);
  assert.deepEqual(probe.calls.filter(call => call.name === "fetch").map(call => call.url), ["/api/ventas/eliminacion?id=1"]);
});

test("una revisión tardía cancelada no vuelve a abrir el diálogo ni habilita eliminar", { skip: baselineMode }, async () => {
  const pending = deferred();
  const probe = pageProbe({}, { "/api/ventas/eliminacion?id=1": () => pending.promise });
  const abrir = probe.view.abrirEliminacion(sales[3]);
  let tree = probe.render().tree;
  assert.equal(deleteButton(tree).props.disabled, true);
  assert.match(textOf(tree), /Revisando la venta/);
  await probe.view.confirmarEliminacion();
  probe.view.cerrarEliminacion();
  pending.resolve({ ok: true, data: deletionPlan });
  await abrir;
  tree = probe.render().tree;
  assert.equal(probe.state.ventaEliminar, null);
  assert.equal(elements(tree).some(node => node?.type === "dialog"), false);
  assert.equal(probe.calls.some(call => call.options?.method === "DELETE"), false);
});

test("confirmar exige motivo y emite una sola eliminación aunque haya doble clic", { skip: baselineMode }, async () => {
  const pending = deferred();
  const remaining = sales.filter(sale => sale.id !== 1);
  const probe = pageProbe({ detallesAbiertos: [1] }, {
    "/api/ventas/eliminacion?id=1": { ok: true, data: deletionPlan },
    "/api/ventas?id=1": () => pending.promise,
    "/api/ventas": { ok: true, data: remaining },
    "/api/caja?resumen=1&limit=0": { ok: true, data: { resumen: { saldo: 10 } } },
  });
  await probe.view.abrirEliminacion(sales[3]);
  let tree = probe.render().tree;
  await probe.view.confirmarEliminacion();
  assert.equal(probe.calls.some(call => call.options?.method === "DELETE"), false);
  elements(tree).find(node => node?.type === "textarea").props.onChange({ target: { value: "  Corrección solicitada  " } });
  tree = probe.render().tree;
  assert.equal(deleteButton(tree).props.disabled, false);
  const first = probe.view.confirmarEliminacion();
  const second = probe.view.confirmarEliminacion();
  probe.view.cerrarEliminacion();
  tree = probe.render().tree;
  assert.equal(probe.state.ventaEliminar.id, 1);
  assert.equal(probe.state.eliminandoVenta, true);
  const requests = probe.calls.filter(call => call.options?.method === "DELETE");
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].options.body), { motivo: "Corrección solicitada", confirmar: true,
    requestId: "00000000-0000-4000-8000-000000000001", expectedUpdatedAt: deletionPlan.venta.updatedAt });
  pending.resolve({ ok: true, data: { ok: true, mensaje: "Venta eliminada y nota crédito confirmada." } });
  await Promise.all([first, second]);
  probe.render();
  assert.equal(probe.state.ventaEliminar, null);
  assert.equal(probe.state.eliminandoVenta, false);
  assert.deepEqual(probe.state.ventas, remaining);
  assert.deepEqual(probe.state.detallesAbiertos, []);
  assert.equal(probe.view.ventasHoy.length, 1);
  assert.equal(probe.view.totalCajaHoy, 200);
  assert.equal(probe.view.totalCajaAcumulada, 160);
  assert.equal(probe.state.mensajeOperacion, "Venta eliminada y nota crédito confirmada.");
  assert.equal(probe.state.constanciaVentaId, 1);
  assert.equal(probe.calls.filter(call => call.name === "fetch" && call.url === "/api/ventas").length, 1);
  assert.equal(probe.calls.filter(call => call.name === "fetch" && call.url.startsWith("/api/caja")).length, 1);
});

test("error del servidor conserva motivo, datos y venta para conciliar antes de reintentar", { skip: baselineMode }, async () => {
  const probe = pageProbe({}, {
    "/api/ventas/eliminacion?id=1": { ok: true, data: deletionPlan },
    "/api/ventas?id=1": { ok: false, data: { error: "Revisa la nota crédito pendiente en Siigo." } },
  });
  await probe.view.abrirEliminacion(sales[3]);
  probe.state.motivoEliminacion = "Cliente solicitó anulación";
  probe.render();
  await probe.view.confirmarEliminacion();
  const tree = probe.render().tree;
  assert.equal(probe.state.ventaEliminar.id, 1);
  assert.equal(probe.state.motivoEliminacion, "Cliente solicitó anulación");
  assert.deepEqual(probe.state.ventas, sales);
  assert.equal(probe.state.eliminandoVenta, false);
  assert.match(textOf(tree), /Revisa la nota crédito pendiente en Siigo/);
  assert.equal(probe.calls.some(call => call.url === "/api/ventas"), false);
});

test("los bloqueos de conciliación y una revisión incompleta impiden DELETE sin inventar importes", { skip: baselineMode }, async () => {
  for (const plan of [{ ...deletionPlan, bloqueo: "Consulta el estado de la factura." }, { ...deletionPlan, venta: { ...deletionPlan.venta, id: 999 } }]) {
    const probe = pageProbe({}, { "/api/ventas/eliminacion?id=1": { ok: true, data: plan } });
    await probe.view.abrirEliminacion(sales[3]);
    probe.state.motivoEliminacion = "Corrección";
    const tree = probe.render().tree;
    assert.equal(deleteButton(tree).props.disabled, true);
    await probe.view.confirmarEliminacion();
    assert.equal(probe.calls.some(call => call.options?.method === "DELETE"), false);
  }
  const legacy = pageProbe({}, { "/api/ventas/eliminacion?id=1": { ok: true, data: { ...deletionPlan, venta: { ...deletionPlan.venta, total: null }, requiereNotaCredito: false, factura: null } } });
  await legacy.view.abrirEliminacion(sales[3]);
  legacy.state.motivoEliminacion = "Corrección";
  const tree = legacy.render().tree;
  assert.equal(deleteButton(tree).props.disabled, false);
  assert.match(textOf(tree), /Valor de la ventaNo disponible/);
  assert.doesNotMatch(textOf(elements(tree).find(node => node?.type === "dialog")), /nota crédito en Siigo/);
});

test("la consulta de una venta eliminada conserva el original y muestra la constancia según la cobertura", { skip: baselineMode }, async () => {
  const archived = {
    venta: { ...sales[3], fecha: "2027-01-01T18:00:00.000Z", sedeId: 2,
      sede: { id: 2, nombre: "SEDE 2", soloInventarioPorCobrar: false },
      inventarioSede: null, usuario: { id: 10, nombre: "Administrador QA" } },
    eliminacion: { fecha: "2027-01-02T18:00:00.000Z", autor: "Administrador QA", motivo: "Corrección solicitada", notaCreditoId: "nc-qa", notaCreditoNombre: "NC-QA-1" },
    yaEliminada: true,
  };
  for (const [user, permitido] of [[session, true], [{ ...session, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }, true],
    [{ ...session, rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA" }, true],
    [{ ...session, rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA", sedeId: 3 }, false]]) {
    const calls = [];
    const Component = loadTypeScript("app/ventas/editar/[id]/page.tsx", {
      "next/link": { __esModule: true, default: ({ children, ...props }) => jsxRuntime.jsx("a", { ...props, children }) },
      "next/navigation": { notFound: () => { throw Error("NOT_FOUND"); } },
      "@/lib/access-control": access,
      "@/lib/page-access": { requireNonVendorPage: async () => user },
      "@/lib/prisma": { __esModule: true, default: { venta: { findFirst: async args => { calls.push(args); return null; } }, $queryRaw: async () => { calls.push("fiscal"); return []; } } },
      "@/lib/venta-eliminacion": { leerVentaArchivada: async id => { assert.equal(id, 1); return archived; } },
    }).default;
    if (!permitido) {
      await assert.rejects(Component({ params: Promise.resolve({ id: "1" }) }), /NOT_FOUND/);
      assert.equal(calls.includes("fiscal"), false);
      continue;
    }
    const tree = await Component({ params: Promise.resolve({ id: "1" }) });
    const text = textOf(tree);
    for (const expected of ["Venta eliminada", "Administrador QA", "Corrección solicitada", "NC-QA-1", "V-001", "001234567890123", "Utilidad original"]) assert.ok(text.includes(expected), expected);
    assert.match(text, /Utilidad original-\$\s*50,25/);
    assert.equal(elements(tree).some(node => node?.type === "input" || node?.type === "textarea" || node?.type === "button"), false);
    assert.deepEqual(calls[0].where, user.rolNombre === "SUPERVISOR" ? { id: 1, sedeId: 2 } : { id: 1 });
  }
});

function apiProbe(user, row = { ...sales[3], sedeId: 2, inventarioSede: { id: 12, estadoActual: "VENDIDO", referencia: "TECNO SPARK", costo: 500 } }, list = sales) {
  const calls = [];
  class VentaEliminacionError extends Error {
    constructor(message, status = 409) { super(message); this.status = status; }
  }
  const eliminacion = {
    VentaEliminacionError,
    leerVentaArchivada: async () => null,
    eliminarVenta: async (actor, id, input) => {
      calls.push({ name: "delete-service", args: { actor, id, input } });
      if (input.confirmar !== true)
        throw new VentaEliminacionError("Confirma la eliminación de la venta.", 400);
      return { ok: true, yaEliminada: false, mensaje: "Venta eliminada. Se conserva el historial." };
    },
  };
  const record = (name, result) => async (args) => { calls.push({ name, args }); return result; };
  const transaction = {
    venta: { delete: record("delete", {}) }, inventarioSede: { update: record("inventory-update", {}) },
    movimientoInventario: { create: record("movement", {}) }, registroVendedorVenta: { updateMany: record("registration-update", {}) },
  };
  const prisma = {
    venta: { findMany: record("list", list), findUnique: record("detail", row) },
    registroVendedorVenta: { findFirst: record("invoice-check", null) },
    $transaction: async (callback) => { calls.push({ name: "transaction" }); return callback(transaction); },
    cajaMovimiento: { groupBy: record("cash-group", [{ tipo: "INGRESO", _sum: { valor: "100.25" } }, { tipo: "EGRESO", _sum: { valor: "175.5" } }]), count: record("cash-count", 2) },
  };
  const next = { NextResponse: { json: (data, options) => Response.json(data, options) } };
  const imports = {
    "next/server": next, "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/auth": { getSessionUser: async () => user }, "@/lib/access-control": access,
    "@/lib/cash-sede-policy": loadTypeScript("lib/cash-sede-policy.ts"),
    "@/lib/bodega-iphone-access": loadTypeScript("lib/bodega-iphone-access.ts", { "@/lib/access-control": access, "@/lib/bodega-iphone-domain": {} }),
    "@/app/generated/prisma/client": { Prisma: { JsonNull: null } },
    "@/lib/ventas-financieras": financieras, "@/lib/ventas-personal": {},
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: record("ensure-schema", undefined) },
    "@/lib/venta-eliminacion": eliminacion,
    "@/lib/iva": loadTypeScript("lib/iva.ts"), "@/lib/iva-utilidad-equipo": { esIphoneParaUtilidad: () => assert.fail("La consulta no clasifica equipos para venta") }, "@/lib/iva-server": {}, "@/lib/iva-compras": {}, "@/lib/siigo-fiscal": {}, "@/lib/siigo": {}, "@/lib/siigo-sales-billing": {},
  };
  let calculation;
  const ventasApi = loadTypeScript("app/api/ventas/route.ts", imports,
    { __captureCalculation: (value) => { calculation = value; } },
    (source) => `${source}\n__captureCalculation({buildVentaData});`);
  const cajaHelpers = loadTypeScript("lib/caja-movimientos.ts", { "@/lib/ventas-utils": utilsOriginal, "@/lib/cash-sede-policy": loadTypeScript("lib/cash-sede-policy.ts") });
  const cajaApi = loadTypeScript("app/api/caja/route.ts", { ...imports, "@/lib/caja-movimientos": cajaHelpers });
  return { ventasApi, cajaApi, calls, calculation };
}

test("KPI de ventas consume caja cero del servidor para inventario por cobrar sin alterar ingresos ni utilidad", async () => {
  const historic = sales.map(sale => ({ ...sale, sede: { ...sale.sede, soloInventarioPorCobrar: true } }));
  const before = structuredClone(historic);
  const api = apiProbe(session, historic[3], historic);
  const response = await api.ventasApi.GET(new Request("http://qa.test/api/ventas"));
  assert.equal(response.status, 200); const payload = await response.json();
  assert.ok(payload.every(sale => sale.cajaOficina === 0));
  const client = pageProbe({ ventas: [], ventasCargadas: false, cajaResumenCargada: false, ventasScope: null, cajaScope: null }, {
    "/api/ventas": { ok: true, data: payload },
    "/api/caja?resumen=1&limit=0": { ok: true, data: { resumen: { saldo: 0 } } },
  });
  await Promise.all([client.view.cargarVentas(), client.view.cargarCajaResumen()]); client.render();
  assert.equal(client.view.totalCajaHoy, 0); assert.equal(client.view.totalCajaGeneral, 0); assert.equal(client.view.totalCajaAcumulada, 0);
  assert.equal(client.view.totalIngresosHoy, 3500.25); assert.equal(client.view.totalUtilidadHoy, 149.75); assert.equal(client.view.totalIngresos, 4100.25);
  assert.equal(client.state.ventas.length, sales.length); assert.deepEqual(historic, before);
  assert.ok(!api.calls.some(call => ["transaction", "delete", "inventory-update", "movement"].includes(call.name)));
});

test("cálculo guardado distingue ingresos netos, caja y utilidad con voucher, transferencia, intermediación y gastos", () => {
  const { calculation } = apiProbe(session);
  const input = {
    servicio: "FINANCIERA", tipoIngreso1: "VOUCHER", ingreso1Base: 1000,
    tipoIngreso2: "TRANSFERENCIA", ingreso2Base: 500.25, comision: 100.5, salida: 25.75,
    finanzas: [{ nombre: "PAYJOY", valor: 800 }, { nombre: "SUMASPAY", valor: 200 }],
  };
  const result = calculation.buildVentaData(input, [
    { id: 1, nombre: "PAYJOY", aplicaIntermediacion: true, porcentajeIntermediacion: 10 },
    { id: 2, nombre: "SUMASPAY", aplicaIntermediacion: false, porcentajeIntermediacion: 50 },
  ]);
  assert.equal(result.ingreso1Neto, 950);
  assert.equal(result.ingreso2Neto, 500.25);
  assert.equal(result.totalIngresosNetos, 1450.25);
  assert.equal(result.cajaOficina, 823.75);
  assert.equal(result.utilidad, undefined, "La utilidad requiere el desglose tributario completo");
  assert.deepEqual(result.detalleFinancieras.map(({ nombre, valorBruto, valorNeto }) => ({ nombre, valorBruto, valorNeto })), [
    { nombre: "PAYJOY", valorBruto: 800, valorNeto: 720 },
    { nombre: "SUMASPAY", valorBruto: 200, valorNeto: 200 },
  ]);
  assert.equal(result.payloadFinancieras.payjoy, 800);
  assert.equal(result.payloadFinancieras.sumaspay, 200);
  const cash = calculation.buildVentaData({ ...input, servicio: "CONTADO", tipoIngreso1: "EFECTIVO", ingreso1Base: 500.25 }, []);
  assert.equal(cash.totalIngresosNetos, 1000.5);
  assert.equal(cash.cajaOficina, 374);
  assert.equal(cash.utilidad, undefined);
  assert.deepEqual(cash.detalleFinancieras, []);
});

test("layout de ventas y sesión conservan guardia servidor aun si el cliente no tiene datos cargados", async () => {
  for (const user of [null, session, ...["VENDEDOR", "APOYO_OPERATIVO", "FACTURADOR"].map((perfilTipo) => ({ ...session, perfilTipo }))]) {
    const redirects = [];
    const auth = { getSessionUser: async () => user };
    const pageAccess = loadTypeScript("lib/page-access.ts", {
      "@/lib/auth": auth, "@/lib/access-control": access,
      "next/navigation": { redirect: (href) => { redirects.push(href); throw new Error(`REDIRECT ${href}`); } },
    });
    const Layout = loadTypeScript("app/ventas/layout.tsx", { "@/lib/page-access": pageAccess }).default;
    if (user === session) assert.equal(await Layout({ children: "contenido autorizado" }), "contenido autorizado");
    else await assert.rejects(() => Layout({ children: "contenido autorizado" }), /REDIRECT/);
    assert.deepEqual(redirects, user === session ? [] : [user ? "/dashboard" : "/"]);
    let consultasPermiso = 0;
    const sessionApi = loadTypeScript("app/api/session/route.ts", {
      "@/lib/auth": auth, "next/server": { NextResponse: { json: (data, options) => Response.json(data, options) } },
      "@/lib/inventory-intake-policy": {
        consultarPermisoIngresoInventario: async () => {
          consultasPermiso++;
          return user === session;
        },
      },
    });
    const response = await sessionApi.GET(new Request("http://qa.test/api/session"));
    assert.equal(response.status, user ? 200 : 401);
    assert.equal(consultasPermiso, 0);
    if (user) assert.deepEqual(await response.json(), user);
    const scoped = await sessionApi.GET(new Request("http://qa.test/api/session?permiso=ingreso-inventario"));
    assert.equal(scoped.status, user ? 200 : 401);
    assert.equal(consultasPermiso, user ? 1 : 0);
    if (user) assert.deepEqual(await scoped.json(), { ...user, puedeIngresarInventario: user === session });
  }
});

test("API ventas/caja rechazan sesión ausente y perfiles no operativos antes de consultar datos", async () => {
  for (const user of [null, ...["VENDEDOR", "APOYO_OPERATIVO", "FACTURADOR"].map((perfilTipo) => ({ ...session, perfilTipo }))]) {
    const probe = apiProbe(user);
    const status = user ? 403 : 401;
    assert.equal((await probe.ventasApi.GET(new Request("http://qa.test/api/ventas"))).status, status);
    assert.equal((await probe.cajaApi.GET(new Request("http://qa.test/api/caja?resumen=1&limit=0"))).status, status);
    assert.equal((await probe.ventasApi.PUT(new Request("http://qa.test/api/ventas", { method: "PUT", body: "{}" }))).status, status);
    assert.equal((await probe.ventasApi.DELETE(new Request("http://qa.test/api/ventas?id=1", { method: "DELETE" }))).status, status);
    assert.deepEqual(probe.calls, []);
  }
});

test("API ADMIN/AUDITOR mantienen filtros reales de sede y contrato completo; supervisor no puede ampliar su alcance", async () => {
  for (const rolNombre of ["ADMIN", "AUDITOR", "SUPERVISOR"]) {
    const probe = apiProbe({ ...session, rolNombre, perfilTipo: "OPERATIVO" });
    const response = await probe.ventasApi.GET(new Request("http://qa.test/api/ventas?sedeId=3"));
    assert.equal(response.status, 200);
    const query = probe.calls.find((call) => call.name === "list").args;
    assert.deepEqual(query.where, { sedeId: rolNombre === "SUPERVISOR" ? 2 : 3 });
    assert.deepEqual(query.orderBy, { id: "desc" });
    assert.equal(query.take, undefined);
    for (const field of ["serial", "comision", "salida", "utilidad", "cajaOficina", "ingreso1", "ingreso2", "primerValor", "segundoValor", "financierasDetalle"]) assert.equal(query.select[field], true);
    assert.equal((await response.json())[3].serial, "001234567890123");
    const cash = await probe.cajaApi.GET(new Request("http://qa.test/api/caja?sedeId=3&resumen=1&limit=0"));
    assert.equal(cash.status, 200);
    assert.deepEqual(probe.calls.find((call) => call.name === "cash-group").args.where, {
      sedeId: rolNombre === "SUPERVISOR" ? 2 : 3, sede: { soloInventarioPorCobrar: false },
      AND: [{ NOT: loadTypeScript("lib/cash-sede-policy.ts").whereMovimientoCajaBodegaIphone() }],
      NOT: { concepto: "GASTO CARTERA" },
    });
    assert.equal((await cash.json()).resumen.saldo, -75.25);
  }
});

test("detalle de venta ajena no es visible para supervisor; ADMIN/AUDITOR pueden leerlo sin reescribirla", async () => {
  for (const rolNombre of ["ADMIN", "AUDITOR", "SUPERVISOR"]) {
    const probe = apiProbe({ ...session, rolNombre, perfilTipo: "OPERATIVO" }, { ...sales[3], sedeId: 3 });
    assert.equal((await probe.ventasApi.GET(new Request("http://qa.test/api/ventas?id=1"))).status, rolNombre === "SUPERVISOR" ? 404 : 200);
    if (rolNombre !== "ADMIN") {
      const response = await probe.ventasApi.DELETE(new Request("http://qa.test/api/ventas?id=1", { method: "DELETE" }));
      assert.equal(response.status, 403);
      assert.ok(!probe.calls.some((call) => call.name === "transaction"));
    }
    if (rolNombre === "SUPERVISOR") assert.equal((await probe.ventasApi.PUT(new Request("http://qa.test/api/ventas", { method: "PUT", body: "{}" }))).status, 403);
  }
});

test("ADMIN conserva consulta y no revalúa ventas; eliminar exige confirmación y delega al archivo auditado", async () => {
  const probe = apiProbe(session);
  const put = await probe.ventasApi.PUT(new Request("http://qa.test/api/ventas?id=1", { method: "PUT" }));
  assert.equal(put.status, 409);
  assert.match((await put.json()).error, /nota crédito/);
  const withoutConfirmation = await probe.ventasApi.DELETE(new Request("http://qa.test/api/ventas?id=1", { method: "DELETE" }));
  assert.equal(withoutConfirmation.status, 400);
  assert.match((await withoutConfirmation.json()).error, /Confirma/);
  const input = { confirmar: true, motivo: "Corrección de un registro duplicado", requestId: "12345678-1234-4123-8123-123456789abc" };
  const response = await probe.ventasApi.DELETE(new Request("http://qa.test/api/ventas?id=1", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.deepEqual(probe.calls.filter(c => c.name === "delete-service").at(-1).args, { actor: session, id: 1, input });
  assert.equal(probe.calls.some(c => ["delete", "inventory-update", "movement", "registration-update"].includes(c.name)), false);
});
