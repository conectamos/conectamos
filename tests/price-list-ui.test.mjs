import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { modules } from "./invoice-payments-test-helpers.mjs";

const jsx = createRequire(import.meta.url)("react/jsx-runtime");
const adminPath = "app/dashboard/lista-precios/workspace.tsx";
const vendorPath = "app/vendedor/lista-precios/workspace.tsx";
const adminUser = { nombre: "Administrador QA", usuario: "admin", sedeNombre: "Bodega principal", rolNombre: "ADMIN" };
const items = [
  { id: 1, marca: "HONOR", referencia: "HONOR QA", precioFinanciado: 1300000, precioContado: null, updatedAt: "2026-12-01T00:00:00.000Z" },
  { id: 2, marca: "VIVO", referencia: "VIVO QA", precioFinanciado: 1700000, precioContado: 0, updatedAt: "2026-12-02T00:00:00.000Z" },
];

function resolve(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(resolve);
  if (typeof node.type === "function") return resolve(node.type(node.props));
  return { ...node, props: { ...node.props, children: resolve(node.props?.children) } };
}

function elements(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  return typeof node === "object" ? textOf(node.props?.children) : String(node);
}

function probe(path, overrides = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const component = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.modifiers?.some((item) => item.kind === ts.SyntaxKind.DefaultKeyword));
  const declarations = component.body.statements.flatMap((node) => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
  const stateNames = declarations.flatMap((node) => ts.isArrayBindingPattern(node.name) && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(ast) === "useState" ? [node.name.elements[0].name.getText(ast)] : []);
  const capturePoint = component.body.statements.findLast(ts.isReturnStatement);
  const captures = declarations.filter((node) => ts.isIdentifier(node.name) && node.getStart(ast) < capturePoint.getStart(ast)).map((node) => node.name.getText(ast));
  const instrumented = source.slice(0, capturePoint.getStart(ast)) + `__capture({${captures.join(",")}});\n` + source.slice(capturePoint.getStart(ast));
  const compiled = ts.transpileModule(instrumented, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: path }).outputText;
  const state = { items: structuredClone(items), cargando: false, user: adminUser, puedeEliminar: true, ...overrides };
  const calls = [];
  let cursor = 0;
  let captured;
  const helperLoader = modules({});
  const imports = {
    react: {
      useState(initial) {
        const key = stateNames[cursor++];
        assert.ok(key);
        if (!(key in state)) state[key] = typeof initial === "function" ? initial() : initial;
        return [state[key], (next) => { state[key] = typeof next === "function" ? next(state[key]) : next; }];
      },
      useEffect() {},
      useMemo(fn) { return fn(); },
      useCallback(fn) { return fn; },
    },
    "react/jsx-runtime": jsx,
    "next/link": { __esModule: true, default: (props) => jsx.jsx("a", props) },
    "@/app/dashboard/_components/dashboard-icon": { __esModule: true, default: () => null },
    "@/app/dashboard/_components/logout-button": { __esModule: true, default: () => null },
    "@/app/dashboard/_components/operations-dashboard": { DashboardSidebar: () => null },
    "@/lib/access-control": helperLoader.load("lib/access-control.ts"),
    "@/lib/monthly-reports-view": helperLoader.load("lib/monthly-reports-view.ts"),
    "@/lib/price-list-view": helperLoader.load("lib/price-list-view.ts"),
  };
  const loaded = { exports: {} };
  const fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return Response.json({ ok: true, items, puedeEliminar: true });
  };
  new Function("require", "module", "exports", "fetch", "window", "__capture", compiled)((name) => {
    assert.ok(name in imports, `Unexpected dependency: ${name}`);
    return imports[name];
  }, loaded, loaded.exports, fetch, { scrollTo() {}, confirm: () => true }, (value) => { captured = value; });
  const ui = { state, calls, get view() { return captured; }, render() {
    cursor = 0;
    return resolve(loaded.exports.default({ session: { perfilNombre: "Asesor QA", sedeNombre: "VENTAS" } }));
  } };
  ui.render();
  return ui;
}

test("administración presenta los dos precios, distingue pendiente de cero y mantiene búsqueda", () => {
  const ui = probe(adminPath, { items: [items[1], items[0]] });
  const tree = ui.render();
  const text = textOf(tree);
  assert.match(text, /Precio financiado/i);
  assert.match(text, /Precio de contado/i);
  assert.doesNotMatch(text, /comisi[oó]n/i);
  assert.match(text, /\$\s*1\.300\.000/);
  assert.match(text, /Pendiente/i);
  assert.match(text, /\$\s*0/);
  const orderedTable = textOf(elements(tree).find((node) => node.type === "table"));
  assert.ok(orderedTable.indexOf("VIVO QA") < orderedTable.indexOf("HONOR QA"));
  assert.equal(ui.view.referenciasConPrecioContado, 1);
  assert.ok(elements(tree).some((node) => node.type === "form" && /grid/.test(node.props.className)));
  ui.state.busqueda = "vivo";
  const table = elements(ui.render()).find((node) => node.type === "table");
  assert.match(textOf(table), /VIVO QA/);
  assert.doesNotMatch(textOf(table), /HONOR QA/);
});

test("el formulario administrativo guarda ambos precios por separado y permite dejar contado pendiente", async () => {
  const ui = probe(adminPath);
  ui.view.editarPrecio(items[0]);
  ui.render();
  assert.equal(ui.state.form.precioFinanciado, "1300000");
  assert.equal(ui.state.form.precioContado, "");
  ui.view.setField("precioContado", "1100000");
  ui.render();
  await ui.view.guardarPrecio({ preventDefault() {} });
  assert.deepEqual(ui.calls[0], { url: "/api/lista-precios", method: "PATCH", body: { id: 1, marca: "HONOR", referencia: "HONOR QA", precioFinanciado: 1300000, precioContado: 1100000 } });
  ui.render();
  ui.view.editarPrecio(items[1]);
  ui.render();
  assert.equal(ui.state.form.precioContado, "0");
  ui.view.setField("precioContado", "");
  ui.render();
  await ui.view.guardarPrecio({ preventDefault() {} });
  assert.equal(ui.calls[1].body.precioContado, null);
  assert.equal(ui.calls[1].body.precioFinanciado, 1700000);
  ui.render();
  ui.view.setField("marca", "MOTOROLA");
  ui.view.setField("referencia", "MOTO QA");
  ui.view.setField("precioFinanciado", "800000");
  ui.view.setField("precioContado", "0");
  ui.render();
  await ui.view.guardarPrecio({ preventDefault() {} });
  assert.equal(ui.calls[2].method, "POST");
  assert.equal(ui.calls[2].body.precioContado, 0);
  assert.equal(ui.calls[2].body.precioFinanciado, 800000);

  ui.render();
  ui.view.editarPrecio(items[0]);
  for (const invalid of ["-1000", "1e3", "0x10", "1.200,50"]) {
    const label = elements(ui.render()).find((node) => node.type === "label" && textOf(node).trim() === "Precio de contado");
    assert.ok(label);
    elements(label).find((node) => node.type === "input").props.onChange({ target: { value: invalid } });
    ui.render();
    await ui.view.guardarPrecio({ preventDefault() {} });
    assert.equal(ui.calls.length, 3);
    assert.match(ui.state.mensaje, /precio de contado válido/i);
  }
});

test("el asesor consulta ambos precios en escritorio y móvil sin acciones de administración", () => {
  const ui = probe(vendorPath, { items: [items[1], items[0]] });
  const tree = ui.render();
  const table = elements(tree).find((node) => node.type === "table");
  const mobile = elements(tree).find((node) => typeof node.props?.className === "string" && node.props.className.includes("md:hidden") && textOf(node).includes("HONOR QA"));
  assert.ok(table && mobile);
  for (const panel of [table, mobile]) {
    const text = textOf(panel);
    assert.match(text, /Precio financiado/i);
    assert.match(text, /Precio de contado/i);
    assert.match(text, /\$\s*1\.300\.000/);
    assert.match(text, /Pendiente/i);
    assert.match(text, /\$\s*0/);
    assert.doesNotMatch(text, /comisi[oó]n|editar|eliminar/i);
    assert.ok(text.indexOf("VIVO QA") < text.indexOf("HONOR QA"));
  }
  assert.ok(!elements(tree).some((node) => node.type === "form"));
  ui.state.busqueda = "vivo";
  const filteredTable = elements(ui.render()).find((node) => node.type === "table");
  assert.match(textOf(filteredTable), /VIVO QA/);
  assert.doesNotMatch(textOf(filteredTable), /HONOR QA/);
});

test("administración y vendedor filtran por marca y referencia combinadas, conservando el orden del precio", () => {
  const catalogo = [
    { ...items[0], id: 3, marca: " Honor ", referencia: "MAGIC 8 QA", precioFinanciado: 2400000 },
    items[1],
    items[0],
    { ...items[0], id: 4, marca: "MÓVIL QA", referencia: "REFERENCIA QA", precioFinanciado: 500000 },
    { ...items[0], id: 5, marca: "movil   qa", referencia: "OTRO QA", precioFinanciado: 400000 },
  ];
  const selector = (tree) => elements(tree).find((node) => node.type === "select" && elements(node).some((option) => option.type === "option" && textOf(option) === "Todas las marcas"));
  for (const path of [adminPath, vendorPath]) {
    const ui = probe(path, { items: catalogo });
    const control = selector(ui.render());
    assert.ok(control, `Falta filtro de marca en ${path}`);
    assert.deepEqual(elements(control).filter((node) => node.type === "option").map((node) => node.props.value), ["", "honor", "movil qa", "vivo"]);
    assert.equal(control.props.value, "");
    control.props.onChange({ target: { value: "honor" } });
    const honor = ui.render();
    assert.equal(selector(honor).props.value, "honor");
    assert.deepEqual(ui.view.itemsFiltrados.map((row) => row.id), [3, 1]);
    assert.match(textOf(honor), path === adminPath ? /2\s+de\s+5\s+referencia\s*s/i : /2\s+resultados/i);
    const table = elements(honor).find((node) => node.type === "table");
    const tableText = textOf(table);
    assert.ok(tableText.indexOf("MAGIC 8 QA") < tableText.indexOf("HONOR QA"));
    assert.doesNotMatch(tableText, /VIVO QA/);

    ui.state.busqueda = "magic";
    ui.render();
    assert.deepEqual(ui.view.itemsFiltrados.map((row) => row.id), [3]);
    ui.state.busqueda = "vivo";
    ui.render();
    assert.deepEqual(ui.view.itemsFiltrados, []);
    selector(ui.render()).props.onChange({ target: { value: "" } });
    ui.render();
    assert.deepEqual(ui.view.itemsFiltrados.map((row) => row.id), [2]);
    ui.state.busqueda = "";
    selector(ui.render()).props.onChange({ target: { value: "movil qa" } });
    ui.render();
    assert.deepEqual(ui.view.itemsFiltrados.map((row) => row.id), [4, 5]);
    const remaining = catalogo.filter((row) => row.id !== 4 && row.id !== 5);
    if (path === adminPath) {
      ui.view.actualizarItems(remaining);
      assert.equal(ui.state.marcaFiltro, "");
    } else {
      ui.state.items = remaining;
    }
    const updated = ui.render();
    assert.equal(selector(updated).props.value, "");
    assert.deepEqual(ui.view.itemsFiltrados.map((row) => row.id), [3, 2, 1]);
  }
});
