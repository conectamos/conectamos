import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const admin = { id: 1, nombre: "Usuario QA", usuario: "qa", rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", sedeId: 7, sedeNombre: "SEDE QA", perfilId: 2 };
const restrictedUsers = [
  ...["VENDEDOR", "SUPERVISOR", "SUPERVISOR_TIENDA"].map(rolNombre => ({ ...admin, rolNombre, perfilTipo: null })),
  ...["VENDEDOR", "SUPERVISOR", "SUPERVISOR_TIENDA", " supervisor_tienda "].map(perfilTipo => ({ ...admin, perfilTipo })),
];
const allowedUsers = [admin, { ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }];
const jsx = (type, props) => ({ type, props: props || {} });

function load(file, { user = null, imports = {} } = {}) {
  const cache = new Map();
  let stateNames = [], stateCursor = 0;
  const hooks = {
    useState(initial) {
      const name = stateNames[stateCursor++];
      return [name === "user" ? user : typeof initial === "function" ? initial() : initial, () => {}];
    },
    useRef: initial => ({ current: initial }), useEffect() {},
    useMemo: fn => fn(), useCallback: fn => fn, useTransition: () => [false, fn => fn()], useId: () => "qa-id",
  };
  function moduleAt(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const input = readFileSync(filename, "utf8");
    const result = { exports: {} }; cache.set(filename, result);
    const compiled = ts.transpileModule(input, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    const required = name => {
      if (name in imports) return imports[name];
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "next/link") return { __esModule: true, default: "a" };
      if (name === "next/image") return { __esModule: true, default: "img" };
      if (name === "next/navigation") return { useRouter: () => ({ push() {}, refresh() {} }), redirect: location => { throw Error(`redirect:${location}`); } };
      if (name.endsWith(".css")) return { __esModule: true, default: new Proxy({}, { get: (_target, key) => String(key) }) };
      if (name.includes("dashboard-icon")) return { __esModule: true, default: "icon" };
      if (name.includes("sales-dashboard-parts")) return { SalesProfile: "profile" };
      if (name === "@/lib/use-live-refresh") return { useLiveRefresh() {}, triggerLiveRefresh() {} };
      const base = name.startsWith("@/") ? join(root, name.slice(2)) : name.startsWith(".") ? resolve(dirname(filename), name) : null;
      assert.ok(base, `Dependencia inesperada: ${name}`);
      const target = [base, `${base}.ts`, `${base}.tsx`].find(existsSync);
      assert.ok(target, `Fuente inexistente: ${name}`);
      return moduleAt(target);
    };
    new Function("require", "module", "exports", compiled)(required, result, result.exports);
    return result.exports;
  }
  const filename = join(root, file), source = readFileSync(filename, "utf8");
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword));
  stateNames = (component?.body?.statements || []).flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [])
    .flatMap(node => ts.isArrayBindingPattern(node.name) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(ast) === "useState" ? [node.name.elements[0].name.getText(ast)] : []);
  const Component = moduleAt(filename).default;
  return props => { stateCursor = 0; return Component(props); };
}

function links(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(links);
  return [...(node.type === "a" ? [node.props.href] : []), ...links(node.props?.children)];
}

for (const page of [
  "app/dashboard/analitico/page.tsx", "app/dashboard/deuda-sedes/page.tsx",
  "app/dashboard/financiero/cartera/detalle/page.tsx", "app/ventas/equipo-comercial/page.tsx",
]) {
  test(`${page}: el perfil restringido prevalece sobre ADMIN en todos sus enlaces`, () => {
    for (const user of restrictedUsers) {
      const hrefs = links(load(page, { user })());
      assert.ok(!hrefs.includes("/cierre"), `${user.rolNombre}/${user.perfilTipo}`);
      if (user.rolNombre === "ADMIN") assert.ok(hrefs.includes("/caja"), "Caja conserva su acceso independiente");
    }
    for (const user of allowedUsers) assert.ok(links(load(page, { user })()).includes("/cierre"), user.rolNombre);
    assert.ok(!links(load(page)()).includes("/cierre"), "No se anticipa el permiso durante la carga de sesión");
  });
}

const brandData = {
  resumen: { periodo: { key: "2026-11", label: "Noviembre" }, ventas: 0, topMarcasVendidas: [], referenciasVendidas: [], referenciasPorMarca: {} },
  coberturas: [], coberturaAplicada: { sedeId: null, nombre: "Todas las sedes" }, detalles: {},
};
for (const [page, componentImport] of [
  ["app/dashboard/top-marcas-vendidas/page.tsx", "./brands-report"],
  ["app/dashboard/payjoy/40-60/page.tsx", "../_components/payjoy-40-60-workspace"],
]) {
  test(`${page}: la frontera servidor-cliente conserva el perfil en el permiso`, async () => {
    for (const user of [...allowedUsers, ...restrictedUsers.filter(user => user.rolNombre === "ADMIN")]) {
      const render = load(page, { imports: {
        "@/lib/auth": { getSessionUser: async () => user },
        "@/lib/page-access": { requireSessionPage: async () => user },
        "@/lib/brand-sales-report": { getBrandSalesReport: async () => brandData },
        [componentImport]: { __esModule: true, default: "workspace" },
      } });
      const tree = await render({ searchParams: Promise.resolve({}) });
      assert.equal(tree.props.puedeVerCierre, allowedUsers.includes(user), `${user.rolNombre}/${user.perfilTipo}`);
    }
  });
}

for (const [file, props] of [
  ["app/dashboard/top-marcas-vendidas/brands-report.tsx", {
    usuario: admin, consulta: { period: "2026-11", periodLabel: "Noviembre", sedeId: "TODAS", cobertura: "Todas" },
    sedes: [], ventas: 0, marcas: [], referencias: [], detalles: {},
  }],
  ["app/dashboard/payjoy/_components/payjoy-40-60-workspace.tsx", { user: admin, puedeEliminar: true }],
]) {
  test(`${file}: el permiso controla todas las variantes de navegación sin ocultar Caja`, () => {
    const render = load(file);
    const allowed = links(render({ ...props, puedeVerCierre: true }));
    assert.ok(allowed.includes("/cierre"));
    for (const puedeVerCierre of [false, undefined]) {
      const denied = links(render({ ...props, puedeVerCierre }));
      assert.ok(!denied.includes("/cierre"));
      assert.deepEqual(denied, allowed.filter(href => href !== "/cierre"));
      assert.ok(denied.includes("/caja"));
    }
  });
}
