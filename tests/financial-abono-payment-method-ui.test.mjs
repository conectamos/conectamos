import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const jsx = (type, props) => ({ type, props: props || {} });
const jsxRuntime = { jsx, jsxs: jsx };
const root = "app/dashboard/financiero/abonos/";

function transpile(path) {
  return ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
}

function nodes(node) {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (typeof node.type === "function") return nodes(node.type(node.props));
  return [node, ...nodes(node.props.children)];
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return typeof node.type === "function" ? textOf(node.type(node.props)) : textOf(node.props.children);
}

const payment = (id, extra) => ({
  id,
  tipo: "FINANCIERA",
  entidad: "SUMASPAY",
  valor: 500000,
  observacion: "Registro de prueba",
  sedeId: 2,
  createdAt: "2026-12-01T13:00:00.000Z",
  sede: { nombre: "SEDE 2" },
  ...extra,
});

async function mount(page, { rolNombre = "ADMIN", payments = [], rejectNextPatch = false } = {}) {
  const slots = [];
  const effects = [];
  const calls = [];
  const refreshEvents = [];
  const data = structuredClone(payments);
  let cursor = 0;
  let mounted = false;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value;
      }];
    },
    useEffect(effect) {
      if (!mounted) effects.push(effect);
    },
    useMemo(callback) {
      return callback();
    },
  };
  const response = (body, ok = true) => ({ ok, json: async () => structuredClone(body) });
  async function mockedFetch(path, options = {}) {
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method, body });
    if (path === "/api/session") return response({ id: 8, sedeId: 2, sedeNombre: "SEDE 2", rolNombre });
    if (path === "/api/sedes") return response([{ id: 2, nombre: "SEDE 2" }, { id: 3, nombre: "SEDE 3" }]);
    if (path === "/api/ventas/catalogo-personal") return response({ financieras: [{ nombre: "SUMASPAY" }, { nombre: "ADDI" }] });
    if (path.startsWith("/api/financiero/abonos") && method === "GET") return response({ items: data });
    if (path === "/api/financiero/abonos" && method === "POST") return response({ ok: true });
    if (path === "/api/financiero/abonos" && method === "PATCH") {
      if (rejectNextPatch) {
        rejectNextPatch = false;
        return response({ error: "Actualiza los datos" }, false);
      }
      Object.assign(data.find((item) => item.id === body.id), body);
      return response({ ok: true });
    }
    throw new Error(`Unexpected fetch: ${method} ${path}`);
  }
  const modules = new Map();
  function load(path) {
    if (modules.has(path)) return modules.get(path);
    const loadedModule = { exports: {} };
    const dependencies = (name) => {
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name === "react") return react;
      if (name === "next/link") return { __esModule: true, default: (props) => jsx("a", props) };
      if (name === "@/lib/use-live-refresh") return {
        triggerLiveRefresh: (event) => refreshEvents.push(event),
        useLiveRefresh: () => {},
      };
      if (name === "./medio-pago-abono" || name === "../medio-pago-abono") return load(`${root}medio-pago-abono.tsx`);
      throw new Error(`Unexpected import: ${name}`);
    };
    new Function("require", "module", "exports", "fetch", transpile(path))(dependencies, loadedModule, loadedModule.exports, mockedFetch);
    modules.set(path, loadedModule.exports);
    return loadedModule.exports;
  }
  const Component = load(`${root}${page}`).default;
  let tree;
  function render() {
    cursor = 0;
    tree = Component();
    return tree;
  }
  render();
  mounted = true;
  effects.forEach((effect) => effect());
  await new Promise((resolve) => setImmediate(resolve));
  render();
  const byId = (id) => nodes(tree).find((node) => node.props.id === id);
  function change(id, value) {
    const field = byId(id);
    assert.ok(field, `No está el control ${id}`);
    field.props.onChange({ target: { value } });
    render();
  }
  async function click(label, scope = tree) {
    const button = nodes(scope).find((node) => node.type === "button" && textOf(node) === label);
    assert.ok(button, `No está el botón ${label}`);
    assert.notEqual(button.props.disabled, true);
    await button.props.onClick();
    render();
  }
  function row(id) {
    return nodes(tree).find((node) => node.type === "tr" &&
      nodes(node).find((child) => child.type === "td")?.props.children === id);
  }
  return {
    calls, refreshEvents, byId, change, click, row,
    text: () => textOf(tree),
    renderedNodes: () => nodes(tree),
  };
}

test("registro permite elegir destino de la financiera, conserva sede e importe y reinicia el medio al cambiar el tipo", async () => {
  const ui = await mount("page.tsx");
  assert.equal(ui.byId("abono-medio-pago"), undefined);
  assert.match(ui.text(), /saldo de transferencias a Caja disponible/);
  ui.change("abono-sede", "3");
  ui.change("abono-valor", "$ 500.000");
  ui.change("abono-tipo", "FINANCIERA");
  assert.equal(ui.byId("abono-medio-pago").props.value, "EFECTIVO");
  assert.match(textOf(ui.byId("abono-medio-pago-destino")), /financiera y suma a Caja disponible/);
  ui.change("abono-entidad", "SUMASPAY");
  ui.change("abono-medio-pago", "TRANSFERENCIA");
  assert.match(textOf(ui.byId("abono-medio-pago-destino")), /financiera y suma a Transferencias/);

  ui.change("abono-tipo", "TRANSFERENCIA");
  assert.equal(ui.byId("abono-medio-pago"), undefined);
  ui.change("abono-tipo", "FINANCIERA");
  assert.equal(ui.byId("abono-medio-pago").props.value, "EFECTIVO");
  assert.equal(ui.byId("abono-sede").props.value, "3");
  assert.equal(ui.byId("abono-valor").props.value, "$ 500.000");
  ui.change("abono-entidad", "SUMASPAY");
  ui.change("abono-medio-pago", "TRANSFERENCIA");
  ui.change("abono-observacion", "Abono QA");
  await ui.click("Registrar abono");
  assert.deepEqual(ui.calls.filter(({ method }) => method === "POST").map(({ body }) => body), [{
    tipo: "FINANCIERA", medioPago: "TRANSFERENCIA", entidad: "SUMASPAY",
    valor: 500000, observacion: "Abono QA", sedeId: 3,
  }]);
  assert.match(ui.text(), /Abono registrado correctamente/);
  assert.deepEqual(ui.refreshEvents, ["abono-financiero-creado"]);
  ui.change("abono-tipo", "FINANCIERA");
  assert.equal(ui.byId("abono-medio-pago").props.value, "EFECTIVO");
});

test("registro de una sede mantiene su cobertura y permite el abono financiero en efectivo o el traslado original", async () => {
  const ui = await mount("page.tsx", { rolNombre: "SEDE" });
  assert.equal(ui.byId("abono-sede"), undefined);
  ui.change("abono-tipo", "FINANCIERA");
  await ui.click("Registrar abono");
  assert.match(ui.text(), /Debes seleccionar una financiera/);
  assert.equal(ui.calls.filter(({ method }) => method === "POST").length, 0);
  ui.change("abono-entidad", "ADDI");
  ui.change("abono-valor", "125000");
  await ui.click("Registrar abono");
  ui.change("abono-valor", "45000");
  await ui.click("Registrar abono");
  assert.deepEqual(ui.calls.filter(({ method }) => method === "POST").map(({ body }) => body), [
    { tipo: "FINANCIERA", medioPago: "EFECTIVO", entidad: "ADDI", valor: 125000, observacion: "" },
    { tipo: "TRANSFERENCIA", medioPago: "EFECTIVO", entidad: null, valor: 45000, observacion: "" },
  ]);
});

test("historial distingue el medio y edición conserva la financiera antigua, importe, sede e ID", async () => {
  const ui = await mount("detalle/page.tsx", {
    payments: [payment(1, { entidad: "FINANCIERA HISTÓRICA" }), payment(2, { medioPago: "TRANSFERENCIA" }), payment(3, { tipo: "TRANSFERENCIA", entidad: null, medioPago: "EFECTIVO" })],
  });
  const cells = (id) => nodes(ui.row(id)).filter((node) => node.type === "td");
  assert.ok(ui.renderedNodes().some((node) => node.type === "th" && textOf(node) === "Medio de pago"));
  assert.equal(textOf(cells(1)[4]), "EfectivoCaja disponible");
  assert.equal(textOf(cells(2)[4]), "TransferenciaTransferencias");
  assert.equal(textOf(cells(3)[4]), "EfectivoCaja disponible");

  await ui.click("Editar", ui.row(1));
  assert.equal(ui.byId("editar-abono-medio-pago").props.value, "EFECTIVO");
  assert.ok(nodes(ui.byId("editar-abono-entidad")).some((node) => node.type === "option" && node.props.value === "FINANCIERA HISTÓRICA"));
  ui.change("editar-abono-medio-pago", "TRANSFERENCIA");
  await ui.click("Guardar cambios");
  assert.deepEqual(ui.calls.find(({ method }) => method === "PATCH").body, {
    id: 1, tipo: "FINANCIERA", medioPago: "TRANSFERENCIA", entidad: "FINANCIERA HISTÓRICA",
    valor: 500000, observacion: "Registro de prueba", sedeId: 2,
  });
  assert.equal(textOf(cells(1)[4]), "TransferenciaTransferencias");
  assert.match(ui.text(), /Abono actualizado correctamente/);

  await ui.click("Editar", ui.row(2));
  assert.equal(ui.byId("editar-abono-medio-pago").props.value, "TRANSFERENCIA");
  ui.change("editar-abono-tipo", "TRANSFERENCIA");
  assert.equal(ui.byId("editar-abono-medio-pago"), undefined);
  assert.equal(ui.byId("editar-abono-sede").props.value, "2");
  assert.equal(ui.byId("editar-abono-valor").props.value, "500000");
  await ui.click("Guardar cambios");
  assert.equal(ui.calls.filter(({ method }) => method === "PATCH").at(-1).body.medioPago, "EFECTIVO");
});

test("edición mantiene método e importe si falla y respeta los permisos de historial", async () => {
  const ui = await mount("detalle/page.tsx", {
    rolNombre: "AUDITOR", payments: [payment(2, { medioPago: "EFECTIVO" })], rejectNextPatch: true,
  });
  assert.ok(!ui.renderedNodes().some((node) => node.type === "button" && textOf(node) === "Eliminar"));
  await ui.click("Editar", ui.row(2));
  ui.change("editar-abono-medio-pago", "TRANSFERENCIA");
  await ui.click("Guardar cambios");
  assert.equal(ui.byId("editar-abono-medio-pago").props.value, "TRANSFERENCIA");
  assert.equal(ui.byId("editar-abono-valor").props.value, "500000");
  const alert = ui.renderedNodes().find((node) => node.props.role === "alert");
  assert.match(textOf(alert), /Actualiza los datos/);
  await ui.click("Guardar cambios");
  assert.equal(ui.byId("editar-abono-medio-pago"), undefined);

  const sede = await mount("detalle/page.tsx", { rolNombre: "SEDE", payments: [payment(3, { medioPago: "TRANSFERENCIA" })] });
  assert.match(textOf(sede.row(3)), /TransferenciaTransferencias/);
  assert.ok(!sede.renderedNodes().some((node) => node.type === "button" && ["Editar", "Eliminar"].includes(textOf(node))));
});
