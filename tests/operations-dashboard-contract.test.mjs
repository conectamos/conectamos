import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// The same assertions can also run against an isolated pre-redesign source snapshot.
const PAGE_SOURCE = process.env.OPERATIONS_DASHBOARD_TEST_SOURCE || "app/dashboard/page.tsx";
const require = createRequire(import.meta.url);
const jsxRuntime = require("react/jsx-runtime");
function loadTypeScript(path, imports = {}) {
  const source = ts.transpileModule(readFileSync(join(ROOT, path), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const testModule = { exports: {} };
  const requireMock = (name) => {
    if (name === "react/jsx-runtime") return jsxRuntime;
    assert.ok(name in imports, `Dependencia inesperada: ${name}`);
    return imports[name];
  };
  new Function("require", "module", "exports", "console", source)(
    requireMock, testModule, testModule.exports, { error() {} },
  );
  return testModule.exports;
}
const financieras = loadTypeScript("lib/ventas-financieras.ts");
const utilsOriginal = loadTypeScript("lib/ventas-utils.ts", {
  "@/lib/ventas-financieras": financieras,
});
const periodoActual = utilsOriginal.getBogotaMonthRangeFromInput("2026-10");
const utils = { ...utilsOriginal, getCurrentBogotaMonthRange: () => periodoActual };
const access = loadTypeScript("lib/access-control.ts");
const payjoyAccess = loadTypeScript("lib/payjoy-access.ts");
const iphoneAccess = loadTypeScript("lib/bodega-iphone-access.ts", {
  "@/lib/access-control": access,
  "@/lib/bodega-iphone-domain": loadTypeScript("lib/bodega-iphone-domain.ts", {
    "@/lib/credit-date-utils": loadTypeScript("lib/credit-date-utils.ts"),
    "@/lib/inventory-imeis": loadTypeScript("lib/inventory-imeis.ts"),
  }),
});
const crmAccess = loadTypeScript("lib/crm-core.ts", {
  "@/lib/auth": { getSessionUser: async () => null },
  "@/lib/access-control": access,
  "./crm-types": loadTypeScript("lib/crm-types.ts"),
});
const crmInternalAccess = loadTypeScript("lib/crm-internal-access.ts", {
  "server-only": {}, "@/lib/auth": { getSessionUser: async () => null },
  "@/lib/access-control": access, "./crm-core": crmAccess,
});
const extensionsAccess = loadTypeScript("lib/payjoy-extensions-access.ts", { "@/lib/access-control": access, "@/lib/payjoy-access": payjoyAccess });
const sedesHelpers = loadTypeScript("lib/sedes.ts");
const sedes = [
  { id: 4, nombre: "BODEGA PRINCIPAL" },
  { id: 2, nombre: "SEDE 2" },
  { id: 3, nombre: "Stand Solutions" },
];
const baseSession = {
  id: 10, perfilId: 23, nombre: "Ana Pérez", rolNombre: "CAJA",
  perfilTipo: "OPERATIVO", perfilTipoLabel: "Operativo", perfilNombre: "Operación",
  sedeId: 2, sedeNombre: "SEDE 2", sedeSoloInventarioPorCobrar: false,
  sessionKey: "session-qa",
};
const operationalFixture = {
  equiposEnBodega: 19, aprobacionesPendientes: 7, prestamosActivos: 2,
  inventarioAtencion: 3, pendientesTotal: 12,
  detalleAprobaciones: { prestamos: 4, ventas: 3, pagosProveedor: 0 },
};
const financialFixture = { cajaGeneralVentas: 90_000_000.25, saldoCaja: -3_000_000.5, cajaDisponible: 86_999_999.75 };
function comercialFixture(period) {
  const ranking = [{ nombre: "PAYJOY", total: 11, monto: 47_005_000.5 }];
  return {
    periodo: utils.getBogotaMonthRangeFromInput(period), utilidad: 5_002_300.75,
    caja: 9_100_000, ingresos: 51_105_000.5, ventas: 17, cajaVentas: 9_000_000,
    cajaOperativa: 100_000, topSedesJalador: [], topVentasSede: [], topJaladores: [],
    topCerradores: [], topAsesoresPayJoy: [{ nombre: "Asesor PAYJOY QA", total: 3 }], topFinancieras: ranking,
    topMarcasVendidas: [], topReferenciasVendidas: [], referenciasVendidas: [],
    tendenciaDiaria: [{ fecha: "2026-09-01", etiqueta: "1", ventas: 17, ingresos: 51_105_000.5, utilidad: 5_002_300.75 }],
    rendimientoPorSede: [{ sedeId: 2, nombre: "SEDE 2", ventas: 17, ingresos: 51_105_000.5, utilidad: 5_002_300.75 }],
    detalleMarcasPorSede: {},
  };
}
function probePage(session, failures = []) {
  const calls = [];
  const component = () => null;
  const defaultComponent = { __esModule: true, default: component };
  const record = (name, value) => async (args) => {
    calls.push({ name, args });
    if (failures.includes(name)) throw new Error(`QA ${name}`);
    return typeof value === "function" ? value(args) : value;
  };
  const imports = {
    "next/link": defaultComponent,
    "./_components/bodega-dashboard": defaultComponent,
    "@/lib/bodega-dashboard": { getBodegaDashboard: record("bodega", { metrics: { equiposEnBodega: 4 }, deudores: [], equiposConDeuda: [] }) },
    "@/lib/auth": { getSessionUser: record("session", session) },
    "@/lib/bodega-iphone-access": iphoneAccess,
    "@/lib/crm-core": crmAccess,
    "@/lib/crm-internal-access": crmInternalAccess,
    "@/lib/marketing-access": { marketingAccessFor: async (user) => access.esAdministradorCentral(user) || user?.marketingGrant === true ? { name: user.nombre } : null },
    "@/lib/inventory-intake-policy": { consultarPermisoIngresoInventario: async (user) => user.puedeIngresarInventario === true },
    "@/lib/prisma": { __esModule: true, default: { sede: { findMany: record("sedes", sedes) } } },
    "@/lib/access-control": access,
    "@/lib/payjoy-extensions-access": extensionsAccess,
    "@/lib/payjoy-access": payjoyAccess,
    "@/lib/ventas-utils": utils,
    "@/lib/dashboard-commercial-summary": { getMonthlyCommercialSummary: record("commercial", (args) => comercialFixture(args.period)) },
    "@/lib/dashboard-financial-summary": { getDashboardCashSummary: record("financial", financialFixture) },
    "@/lib/iva-dashboard": {
      consultarBolsaIva: (_user, periodo, sedeId) => record("bolsaIva", {
        mes: "19000.00", acumulado: "57000.00", primerDocumento: "10/08/2026",
      })({ period: periodo.key, sedeId }),
    },
    "@/lib/dashboard-overview": { getDashboardOperationalSummary: record("operational", operationalFixture) },
    "@/lib/vendor-welcome-message": { getVendorWelcomeMessage: record("welcome", "Mensaje real") },
    "@/lib/vendor-earnings": {
      getVendorEarningsSummary: (profileId, period) => record("earnings", { total: 99 })({ profileId, period }),
    },
    "@/lib/dashboard-sales-role-summary": { getSalesRoleActivitySummary: record("activity", { pendientes: 3, registrosPeriodo: 12, convertidos: 8 }) },
    "@/lib/prestamos": { NOMBRE_SEDE_BODEGA: "BODEGA PRINCIPAL" },
    "@/lib/sedes": sedesHelpers,
    "@/app/_components/invoice-due-notifications": defaultComponent,
  };
  for (const name of [
    "dashboard-utility-gate", "logout-button", "vendor-welcome-modal",
    "pending-loan-alert-modal", "operations-dashboard", "dashboard-icon", "sales-role-dashboard",
  ]) imports[`./_components/${name}`] = defaultComponent;
  return { page: loadTypeScript(PAGE_SOURCE, imports).default, calls };
}
function findProps(node, predicate) {
  if (node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) { const found = findProps(child, predicate); if (found) return found; }
    return null;
  }
  if (node.props && predicate(node.props)) return node.props;
  return findProps(node.props?.children, predicate);
}
async function runPage(session, params = { period: "2026-09" }, failures = []) {
  const probe = probePage(session, failures);
  const tree = await probe.page({ searchParams: Promise.resolve(params) });
  return {
    ...probe, tree,
    props: findProps(tree, (props) => "commercial" in props && "operational" in props),
  };
}
function getCall(result, name) { return result.calls.find((call) => call.name === name)?.args; }

function operationsNavigation(props) {
  const stub = { __esModule: true, default: () => null };
  const css = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
  const Component = loadTypeScript("app/dashboard/_components/operations-dashboard.tsx", {
    "next/image": stub, "next/link": stub, "./dashboard-filters": stub,
    "./dashboard-icon": stub, "./dashboard-utility-gate": stub, "./logout-button": stub,
    "@/lib/monthly-reports-view": { formatoPesos: String, formatoNumero: String },
    "./home-interactions": { HomeDetailDialog: () => null, HomeProfile: () => null, OperationsTabs: () => null },
    "./home.module.css": css, "./sidebar-white.module.css": css, "./operations-tool-center": stub,
    "./obligations-navigation": loadTypeScript("app/dashboard/_components/obligations-navigation.ts"),
  }).default;
  const tree = Component(props);
  const sidebar = findProps(tree, item => "items" in item && "panelLabel" in item);
  const tools = findProps(tree, item => "groups" in item && "quickActions" in item)
    || findProps(tree, item => "toolGroups" in item && "quickActions" in item);
  const sidebarItems = sidebar.items;
  const catalogGroups = tools.groups || tools.toolGroups;
  return {
    tree, sidebarItems, catalogGroups,
    sidebar: sidebarItems.flatMap(item => item.subItems ?? [item]),
    quick: tools.quickActions,
    catalog: catalogGroups.flatMap(group => group.links),
  };
}

test("CRM aparece para administración central y auditores sin herencia de otros perfiles", async () => {
  for (const identity of [
    { rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", allowed: true },
    { rolNombre: "ADMIN", perfilTipo: null, allowed: true },
    { rolNombre: "AUDITOR", perfilTipo: "AUDITOR", allowed: true },
    { rolNombre: "AUDITOR", perfilTipo: null, allowed: true },
    { rolNombre: "AUDITOR", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
    { rolNombre: "ADMIN", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
    { rolNombre: "CAJA", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
  ]) {
    const result = await runPage({ ...baseSession, ...identity });
    assert.equal(result.props.canAccessCrm, identity.allowed);
    const navigation = operationsNavigation(result.props);
    for (const key of ["sidebar", "catalog"]) {
      assert.equal(navigation[key].filter(item => item.href === "/dashboard/crm").length, identity.allowed ? 1 : 0);
    }
  }
});

test("el perfil con PAYJOY oculto conserva sus otros módulos y las cifras comerciales", async () => {
  for (const [perfilNombre, rolNombre, perfilTipo, payjoyOculto] of [
    ["Laura QA", "AUDITOR", "AUDITOR", true],
    ["Otro auditor QA", "AUDITOR", "AUDITOR", false],
    ["Admin QA", "ADMIN", "ADMINISTRADOR", false],
  ]) {
    const result = await runPage({ ...baseSession, perfilNombre, rolNombre, perfilTipo, payjoyOculto });
    assert.equal(result.props.puedeVerPayJoy, !payjoyOculto);
    assert.equal(result.props.puedeVerExtensionesPayJoy, !payjoyOculto);
    const navigation = operationsNavigation(result.props);
    for (const area of ["sidebar", "catalog", "quick"]) {
      const payjoy = navigation[area].filter(item => /payjoy/i.test(item.href));
      if (area === "sidebar" || payjoyOculto) assert.equal(payjoy.length, 0, area);
      else assert.ok(payjoy.length > 0, area);
    }
    assert.ok(navigation.catalog.some(item => item.href === "/dashboard/sumaspay"));
    assert.equal(Boolean(findProps(navigation.tree, props => "asesores" in props)), !payjoyOculto);
    assert.equal(result.props.commercial.ventas, 17);
    assert.equal(result.props.commercial.topFinancieras[0].nombre, "PAYJOY");
    assert.equal(result.props.commercial.topAsesoresPayJoy.length, payjoyOculto ? 0 : 1);
    assert.equal(result.props.esAdmin, true);
    assert.equal(findProps(navigation.tree, props => props.label === "Utilidad")?.value, String(result.props.commercial.utilidad));
    assert.equal(findProps(navigation.tree, props => props.label === "Utilidad antes de notas crédito"), null);
  }
});

test("los perfiles elegibles de operaciones abren Mensajes internos desde el menú y el catálogo", async () => {
  for (const [perfilTipo, rolNombre, allowed, sessionChanges] of [
    ["SUPERVISOR_TIENDA", "CAJA", true],
    ["SUPERVISOR_TIENDA", "SUPERVISOR", true],
    ["ADMINISTRADOR", "ADMIN", true],
    ["AUDITOR", "AUDITOR", true],
    ["ADMINISTRADOR", "ADMIN", false, { perfilId: null }],
    ["AUDITOR", "AUDITOR", false, { activo: false }],
  ]) {
    const { props } = await runPage({ ...baseSession, perfilTipo, rolNombre, ...sessionChanges });
    assert.equal(props.canAccessCrmInternal, allowed);
    const navigation = operationsNavigation(props);
    for (const key of ["sidebar", "catalog"]) {
      assert.equal(navigation[key].filter(item => item.href === "/dashboard/crm/mensajes").length, allowed ? 1 : 0);
    }
  }
});

test("Marketing IA se abre desde un único grupo CRM y mantiene su categoría en el catálogo", async () => {
  for (const identity of [
    { rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", allowed: true },
    { rolNombre: "AUDITOR", perfilTipo: "AUDITOR", allowed: false },
    { rolNombre: "AUDITOR", perfilTipo: "AUDITOR", marketingGrant: true, allowed: true },
    { rolNombre: "ADMIN", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
    { rolNombre: "CAJA", perfilTipo: "SUPERVISOR_TIENDA", perfilId: null, marketingGrant: true, allowed: true },
  ]) {
    const { props } = await runPage({ ...baseSession, ...identity });
    assert.equal(props.canAccessMarketing, identity.allowed);
    const navigation = operationsNavigation(props);
    const marketingHref = "/dashboard/marketing-ia";
    const crmItems = navigation.sidebarItems.filter(item => item.label === "CRM");
    assert.equal(navigation.sidebar.filter(item => item.href === marketingHref).length, identity.allowed ? 1 : 0);
    assert.ok(navigation.sidebarItems.every(item => item.subItems?.length || item.href !== marketingHref));
    assert.equal(navigation.catalogGroups.some(group => group.title === "MARKETING IA" &&
      group.links.some(item => item.href === marketingHref)), identity.allowed);
    if (identity.allowed) {
      assert.equal(crmItems.length, 1);
      assert.deepEqual(crmItems[0].subItems.map(({ href, label }) => ({ href, label })), [
        ...(props.canAccessCrm ? [{ href: "/dashboard/crm", label: "Conversaciones" }] : []),
        ...(props.canAccessCrmInternal ? [{ href: "/dashboard/crm/mensajes", label: "Mensajes internos" }] : []),
        { href: marketingHref, label: "Marketing IA" },
      ]);
    }
  }
});

test("CIERRE queda fuera del menú y del catálogo de supervisores, incluso con rol base ADMIN", async () => {
  for (const identity of [
    { rolNombre: "SUPERVISOR", perfilTipo: null },
    { rolNombre: "CAJA", perfilTipo: "SUPERVISOR_TIENDA" },
    { rolNombre: "ADMIN", perfilTipo: "SUPERVISOR_TIENDA" },
    { rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", allowed: true },
    { rolNombre: "AUDITOR", perfilTipo: "AUDITOR", allowed: true },
  ]) {
    const result = await runPage({ ...baseSession, ...identity });
    assert.equal(result.props.canAccessCierre, Boolean(identity.allowed));
    const navigation = operationsNavigation(result.props);
    assert.equal(navigation.catalog.some(item => item.href === "/cierre"), Boolean(identity.allowed));
    if (!identity.allowed) {
      for (const key of ["sidebar", "quick", "catalog"]) {
        assert.ok(navigation[key].every(item => item.href !== "/cierre"));
      }
    }
    assert.ok(navigation.catalog.some(item => item.href === "/caja/cierre-dia"), "Conserva el cierre de caja independiente");
  }
});

test("IVA y utilidad se ofrece una vez por menú solo al administrador central, sin tarjeta ni consulta de Bolsa IVA en Inicio", async () => {
  for (const [rolNombre, perfilTipo, permitido] of [
    ["ADMIN", "ADMINISTRADOR", true], ["AUDITOR", "AUDITOR", false], ["AUDITOR", null, false],
    ["ADMIN", "SUPERVISOR_TIENDA", false], ["AUDITOR", "SUPERVISOR_TIENDA", false],
    ["CAJA", "OPERATIVO", false],
  ]) {
    const result = await runPage({ ...baseSession, rolNombre, perfilTipo });
    const navigation = operationsNavigation(result.props);
    assert.equal(result.props.canViewIva, permitido);
    assert.equal(getCall(result, "bolsaIva"), undefined);
    assert.equal(result.props.bolsaIva, undefined);
    assert.equal(findProps(navigation.tree, props => props["aria-label"] === "Bolsa IVA"), null);
    for (const links of [navigation.sidebar, navigation.catalog]) {
      assert.equal(links.filter(item => item.href === "/dashboard/iva").length, Number(permitido));
    }
  }
});

test("Bodega iPhone aparece en el menú y el centro de herramientas de administradores y auditores", async () => {
  for (const identity of [
    { rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", allowed: true },
    { rolNombre: "AUDITOR", perfilTipo: "AUDITOR", allowed: true },
    { rolNombre: "AUDITOR", perfilTipo: null, perfilId: null, allowed: true },
    { rolNombre: "ADMIN", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
    { rolNombre: "AUDITOR", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
    { rolNombre: "CAJA", perfilTipo: "OPERATIVO", allowed: false },
  ]) {
    const result = await runPage({ ...baseSession, ...identity });
    const navigation = operationsNavigation(result.props);
    for (const links of [navigation.sidebar, navigation.catalog]) {
      assert.equal(links.filter((item) => item.href === iphoneAccess.bodegaIphoneNavigation.href).length, identity.allowed ? 1 : 0);
    }
  }
  assert.equal(iphoneAccess.puedeGestionarBodegaIphone({ rolNombre: "BODEGA", perfilTipo: "BODEGA", perfilId: 23 }), false);
  assert.equal(iphoneAccess.puedeGestionarBodegaIphone({ rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", perfilId: null }), false);
});

test("Obligaciones agrupa el pago a proveedores, el registro mensual y los soportes para administración central", async () => {
  const destinations = [
    { href: "/pago-facturas", label: "Pago de proveedores" },
    { href: "/dashboard/obligaciones", label: "Obligaciones del mes" },
    { href: "/dashboard/obligaciones?vista=soportes", label: "Soporte de pagos" },
  ];
  for (const identity of [
    { rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", allowed: true },
    { rolNombre: "ADMIN", perfilTipo: null, allowed: true },
    { rolNombre: "ADMIN", perfilTipo: "AUDITOR", allowed: false },
    { rolNombre: "AUDITOR", perfilTipo: "ADMINISTRADOR", allowed: false },
    { rolNombre: "ADMIN", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
    { rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA", allowed: false },
  ]) {
    const result = await runPage({ ...baseSession, ...identity });
    assert.equal(result.props.canManageInvoices, identity.allowed);
    const invoiceNotification = findProps(result.tree, (props) => "userKey" in props);
    assert.equal(Boolean(invoiceNotification), identity.allowed, "Los avisos no se montan para identidades sin permiso central");
    if (identity.allowed) assert.equal(invoiceNotification.userKey, `${baseSession.id}:${baseSession.perfilId}`);
    const navigation = operationsNavigation(result.props);
    const groups = navigation.sidebarItems.filter(item => item.label === "Obligaciones");
    assert.equal(groups.length, identity.allowed ? 1 : 0);
    if (identity.allowed) {
      assert.deepEqual(groups[0].subItems.map(({ href, label }) => ({ href, label })), destinations);
    }
    for (const { href } of destinations) {
      assert.equal(navigation.sidebar.filter(item => item.href === href).length, identity.allowed ? 1 : 0);
    }
    assert.ok(navigation.sidebarItems.every(item => item.subItems?.length ||
      !destinations.some(({ href }) => href === item.href)), "Las tres opciones de Obligaciones solo están en el submenú");
    assert.equal(navigation.catalog.filter(item => item.href === "/pago-facturas").length, identity.allowed ? 1 : 0);
  }
});

test("ADMIN y AUDITOR conservan Extensiones PayJoy en acciones y catálogo, fuera del menú lateral", async () => {
  for (const identity of [
    { rolNombre: "AUDITOR", perfilTipo: "AUDITOR", perfilTipoLabel: "Auditor" },
    { rolNombre: "ADMIN", perfilTipo: "AUDITOR", perfilTipoLabel: "Auditor" },
    { rolNombre: "AUDITOR", perfilTipo: null, perfilId: null },
    { rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR" },
  ]) {
    const result = await runPage({ ...baseSession, ...identity });
    assert.equal(result.props.puedeVerExtensionesPayJoy, true);
    const navigation = operationsNavigation(result.props);
    assert.ok(navigation.sidebar.every(item => item.href !== "/vendedor/payjoy/extensiones"));
    for (const key of ["sidebar", "quick", "catalog"]) {
      const values = navigation[key];
      if (key !== "sidebar") assert.ok(values.some(item => item.href === "/vendedor/payjoy/extensiones"));
      assert.ok(values.every(item => !/^\/vendedor\/payjoy\/(?:credito|seguimiento)/.test(item.href) && !/Ficha del crédito|Crédito PayJoy|Seguimiento de extensiones/.test(item.label)));
      assert.equal(new Set(values.map(item => item.href)).size, values.length);
    }
  }
});

test("el permiso PayJoy controla extensiones y ningún tipo de stand conserva accesos a ficha o seguimiento", async () => {
  const result = await runPage({ ...baseSession, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" });
  for (const stand of [{}, { esStand: true }, { esStand: true, esStandSoloInventario: true }]) {
    const restricted = operationsNavigation({ ...result.props, ...stand, puedeVerExtensionesPayJoy: false });
    const allowed = operationsNavigation({ ...result.props, ...stand, puedeVerExtensionesPayJoy: true });
    assert.ok(allowed.sidebar.every(item => !item.href.startsWith("/vendedor/payjoy/")));
    for (const key of ["sidebar", "quick", "catalog"]) {
      assert.ok(restricted[key].every(item => !item.href.startsWith("/vendedor/payjoy/")));
      if (key !== "sidebar") assert.ok(allowed[key].some(item => item.href === "/vendedor/payjoy/extensiones"));
      assert.ok(allowed[key].every(item => !/^\/vendedor\/payjoy\/(?:credito|seguimiento)/.test(item.href)));
    }
  }
});

test("BODEGA recibe su dashboard antes de consultar resúmenes comerciales, caja, ventas o sedes ajenas", { skip: Boolean(process.env.OPERATIONS_DASHBOARD_TEST_SOURCE) }, async () => {
  for (const rolNombre of ["BODEGA", " bodega "]) {
    for (const perfilTipo of ["BODEGA", "VENDEDOR", "ADMINISTRADOR"]) {
      const probe = probePage({ ...baseSession, rolNombre, perfilTipo }, ["sedes", "commercial", "financial", "operational", "welcome", "earnings", "activity"]);
      const tree = await probe.page({ searchParams: Promise.resolve({ sedeId: "999", period: "2026-09" }) });
      const props = findProps(tree, props => "initialData" in props);
      assert.equal(props.initialData.metrics.equiposEnBodega, 4);
      assert.equal(props.initialError, "");
      assert.deepEqual(probe.calls, [
        { name: "session", args: undefined },
        { name: "bodega", args: undefined },
      ]);
    }
  }
});

test("un fallo del dashboard BODEGA permite reintentar sin consultar fuentes financieras", { skip: Boolean(process.env.OPERATIONS_DASHBOARD_TEST_SOURCE) }, async () => {
  const probe = probePage({ ...baseSession, rolNombre: "BODEGA" }, ["bodega"]);
  const tree = await probe.page({});
  const props = findProps(tree, props => "initialData" in props);
  assert.equal(props.initialData, null);
  assert.match(props.initialError, /No se pudo cargar/);
  assert.deepEqual(probe.calls.map(call => call.name), ["session", "bodega"]);
});

test("ADMIN y AUDITOR conservan alcance total, sedes activas y las tres fuentes con el mismo corte", async () => {
  for (const rolNombre of ["ADMIN", "AUDITOR"]) {
    const result = await runPage({ ...baseSession, rolNombre, perfilTipo: "ADMINISTRADOR" });
    const props = result.props;
    assert.ok(props);
    assert.equal(props.esAdmin, true);
    assert.equal(props.coverageLabel, "Todas las sedes");
    assert.equal(props.period, "2026-09");
    assert.equal(props.sedeId, null);
    assert.deepEqual(props.sedes, sedes);
    const expectedOrder = process.env.OPERATIONS_DASHBOARD_TEST_SOURCE ? { nombre: "asc" } : sedesHelpers.ORDEN_CATALOGO_SEDES;
    assert.deepEqual(getCall(result, "sedes"), { where: { activa: true }, select: { id: true, nombre: true }, orderBy: expectedOrder });
    assert.deepEqual(getCall(result, "commercial"), { period: "2026-09", sedeId: null });
    const end = new Date("2026-10-01T05:00:00.000Z");
    assert.deepEqual(getCall(result, "financial"), { sedeId: null, fechaCorte: end });
    assert.deepEqual(getCall(result, "operational"), { sedeId: null, incluirBodegaPrincipal: true, puedeVerAprobacionesVenta: true, fechaCorte: end });
    assert.equal(props.commercial.utilidad, 5_002_300.75);
    assert.equal(props.commercial.caja, 9_100_000);
    assert.equal(props.financial.cajaDisponible, 86_999_999.75);
    assert.equal(props.operational.pendientesTotal, 12);
    assert.ok(props.navigationItems.some((item) => item.href === "/dashboard/reportes"));
    assert.ok(props.navigationItems.some((item) => item.href === "/dashboard/sedes"));
  }
});

test("cobertura ADMIN válida limita todas las fuentes; principal sólo Todas o BODEGA PRINCIPAL", async () => {
  for (const id of [2, 3, 4]) {
    const result = await runPage({ ...baseSession, rolNombre: "ADMIN" }, { period: "2026-09", sedeId: String(id) });
    assert.equal(result.props.sedeId, id);
    assert.equal(result.props.coverageLabel, sedes.find((sede) => sede.id === id).nombre);
    for (const name of ["commercial", "financial", "operational"]) assert.equal(getCall(result, name).sedeId, id);
    assert.equal(getCall(result, "operational").incluirBodegaPrincipal, id === 4);
  }
});

test("cobertura inexistente/incorrecta conserva Todas; periodo inválido y espacios aplican un único mes Bogotá", async () => {
  for (const sedeId of ["999", "-1", "1.5", "NaN", "TODAS", "0"]) {
    const result = await runPage({ ...baseSession, rolNombre: "AUDITOR" }, { period: "invalido", sedeId });
    assert.equal(result.props.sedeId, null);
    assert.equal(result.props.period, "2026-10");
    assert.equal(getCall(result, "commercial").period, "2026-10");
    assert.equal(getCall(result, "financial").fechaCorte.toISOString(), "2026-11-01T05:00:00.000Z");
    assert.equal(getCall(result, "operational").fechaCorte.toISOString(), "2026-11-01T05:00:00.000Z");
  }
  const valid = await runPage({ ...baseSession, rolNombre: "ADMIN" }, { period: " 2026-09 " });
  assert.equal(valid.props.period, "2026-09");
});

test("supervisor por perfil o rol siempre usa su sede e ignora sedeId de la URL", async () => {
  for (const identity of [{ perfilTipo: "SUPERVISOR_TIENDA" }, { rolNombre: "SUPERVISOR" }]) {
    const result = await runPage({ ...baseSession, ...identity }, { period: "2026-09", sedeId: "4" });
    assert.equal(result.props.esAdmin, false);
    assert.equal(result.props.esSupervisor, true);
    assert.equal(result.props.sedeId, null);
    assert.deepEqual(result.props.sedes, []);
    assert.equal(result.props.coverageLabel, "SEDE 2");
    assert.equal(result.props.puedeVerEquality, true);
    for (const name of ["commercial", "financial", "operational"]) assert.equal(getCall(result, name).sedeId, 2);
    assert.equal(getCall(result, "operational").incluirBodegaPrincipal, false);
    assert.equal(getCall(result, "operational").puedeVerAprobacionesVenta, true);
    assert.ok(!result.calls.some((call) => call.name === "sedes"));
    assert.ok(!result.props.navigationItems.some((item) => ["/dashboard/reportes", "/dashboard/sedes"].includes(item.href)));
    assert.equal(result.props.detailedRankings.props.mostrarAccionesMonetarias, false);
  }
});

test("stand ordinario mantiene ventas/inventario/caja y no consulta caja ni aprobaciones de venta", async () => {
  const result = await runPage({ ...baseSession, sedeId: 3, sedeNombre: "Stand Solutions" }, { period: "2026-09", sedeId: "4" });
  assert.equal(result.props.esStand, true);
  assert.equal(result.props.esStandSoloInventario, false);
  assert.equal(result.props.financial, null);
  assert.equal(result.props.financialAvailable, true);
  assert.equal(getCall(result, "commercial").sedeId, 3);
  assert.equal(getCall(result, "operational").puedeVerAprobacionesVenta, false);
  assert.ok(!result.calls.some((call) => call.name === "financial"));
  assert.deepEqual(result.props.navigationItems.map((item) => item.href), ["/dashboard", "/ventas", "/inventario", "/caja", "/dashboard/analitico"]);
});

test("stand sólo inventario omite negocio comercial/financiero aun siendo supervisor y conserva préstamos", async () => {
  const result = await runPage({ ...baseSession, perfilTipo: "SUPERVISOR_TIENDA", sedeId: 3, sedeNombre: "Stand Solutions", sedeSoloInventarioPorCobrar: true });
  assert.equal(result.props.esStandSoloInventario, true);
  assert.equal(result.props.commercial.ventas, 0);
  assert.equal(result.props.commercial.utilidad, 0);
  assert.equal(result.props.financial, null);
  assert.equal(result.props.puedeVerEquality, false);
  assert.equal(result.props.detailedRankings, null);
  assert.deepEqual(result.props.navigationItems.map((item) => item.href), ["/dashboard", "/inventario", "/prestamos"]);
  assert.deepEqual(result.calls.map((call) => call.name), ["session", "operational"]);
  assert.equal(getCall(result, "operational").sedeId, 3);
  assert.equal(getCall(result, "operational").puedeVerAprobacionesVenta, false);
});

test("vendedor/apoyo mantienen resumen propio; facturador y sólo-inventario no STAND conservan su rama", async () => {
  for (const perfilTipo of ["VENDEDOR", "APOYO_OPERATIVO"]) {
    const result = await runPage({ ...baseSession, perfilTipo });
    assert.equal(result.props, null);
    const sales = findProps(result.tree, (props) => "activity" in props && "earnings" in props);
    assert.equal(sales.role, perfilTipo);
    assert.deepEqual(getCall(result, "earnings"), {
      profileId: 23, period: perfilTipo === "VENDEDOR" ? "2026-09" : undefined,
    });
    assert.equal(sales.canAccessCrm, perfilTipo === "VENDEDOR");
    assert.equal(sales.profileId, 23);
    assert.equal(getCall(result, "activity"), 23);
    assert.deepEqual(result.calls.map((call) => call.name), ["session", "welcome", "earnings", "activity"]);
  }
  for (const session of [
    { ...baseSession, perfilTipo: "FACTURADOR" },
    { ...baseSession, sedeSoloInventarioPorCobrar: true },
  ]) {
    const result = await runPage(session);
    assert.equal(result.props, null);
    assert.deepEqual(result.calls.map((call) => call.name), ["session"]);
  }
});

test("sin sesión no se consultan datos; ADMIN+perfil ventas conserva precedencia de la rama vendedor", async () => {
  const missing = await runPage(null);
  assert.equal(missing.props, null);
  assert.deepEqual(missing.calls.map((call) => call.name), ["session"]);
  const mixed = await runPage({ ...baseSession, rolNombre: "ADMIN", perfilTipo: "VENDEDOR" });
  assert.equal(mixed.props, null);
  assert.ok(findProps(mixed.tree, (props) => props.role === "VENDEDOR"));
  assert.ok(!mixed.calls.some((call) => ["commercial", "financial", "operational"].includes(call.name)));
});

test("un fallo parcial conserva las otras fuentes y marca explícitamente el indicador no disponible", async () => {
  for (const name of ["commercial", "financial", "operational"]) {
    const result = await runPage({ ...baseSession, rolNombre: "ADMIN" }, { period: "2026-09" }, [name]);
    assert.equal(result.props[`${name}Available`], false);
    for (const other of ["commercial", "financial", "operational"].filter((item) => item !== name)) assert.equal(result.props[`${other}Available`], true);
    if (name === "commercial") { assert.equal(result.props.commercial.ventas, 0); assert.equal(result.props.detailedRankings, null); }
    if (name === "financial") assert.equal(result.props.financial, null);
    if (name === "operational") assert.equal(result.props.operational.pendientesTotal, 0);
  }
});

test("pendientes reales incluyen pagos a proveedores y aplican sede/corte a inventario y préstamos", async () => {
  const calls = [];
  const record = (name, result) => async (args) => { calls.push({ name, args }); return result; };
  const prisma = {
    inventarioSede: { count: async (args) => { calls.push({ name: "inventario", args }); return args.where.estadoActual === "BODEGA" ? 19 : 3; } },
    inventarioPrincipal: { count: record("principal", 5) },
    prestamoSede: { count: async (args) => { calls.push({ name: "prestamo", args }); return args.where.estado.in.includes("APROBADO") ? 2 : 4; } },
    registroVendedorVenta: { groupBy: record("registros", [
      { estadoVentaRegistro: "PENDIENTE", _count: { _all: 3 } },
      { estadoVentaRegistro: " convertido_en_venta ", _count: { _all: 9 } },
      { estadoVentaRegistro: "CANCELADO", _count: { _all: 8 } },
      { estadoVentaRegistro: null, _count: { _all: 1 } },
    ]) },
  };
  const providerCalls = [];
  const helper = loadTypeScript("lib/dashboard-overview.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/inventario-pagos-proveedor": {
      contarSolicitudesPagoProveedorPendientes: async (scope) => {
        providerCalls.push(scope);
        return scope.sedeId === 2 ? 3 : 1;
      },
    },
  });
  const fechaCorte = new Date("2026-10-01T05:00:00Z");
  const summary = await helper.getDashboardOperationalSummary({ sedeId: 2, fechaCorte, incluirBodegaPrincipal: true, puedeVerAprobacionesVenta: true });
  assert.deepEqual(summary, { equiposEnBodega: 24, aprobacionesPendientes: 11, prestamosActivos: 2, inventarioAtencion: 3, pendientesTotal: 16, detalleAprobaciones: { prestamos: 4, ventas: 4, pagosProveedor: 3 } });
  assert.deepEqual(providerCalls, [{ sedeId: 2, fechaCorte }]);
  for (const call of calls) {
    assert.deepEqual(call.args.where.createdAt, { lt: fechaCorte });
    if (call.name === "prestamo") assert.deepEqual(call.args.where.OR, [{ sedeOrigenId: 2 }, { sedeDestinoId: 2 }]);
    else if (call.name !== "principal") assert.equal(call.args.where.sedeId, 2);
  }
  const loanStates = calls.filter((call) => call.name === "prestamo").map((call) => call.args.where.estado.in);
  assert.deepEqual(loanStates, [["PENDIENTE", "PAGO_PENDIENTE_APROBACION", "DEVOLUCION_PENDIENTE"], ["APROBADO"]]);
  assert.deepEqual(calls.find((call) => call.name === "inventario" && typeof call.args.where.estadoActual === "object").args.where.estadoActual.in, ["PENDIENTE", "GARANTIA"]);
  calls.length = 0;
  const restricted = await helper.getDashboardOperationalSummary({ sedeId: 3, fechaCorte });
  assert.equal(restricted.equiposEnBodega, 19);
  assert.equal(restricted.detalleAprobaciones.ventas, 0);
  assert.equal(restricted.detalleAprobaciones.pagosProveedor, 1);
  assert.deepEqual(providerCalls.at(-1), { sedeId: 3, fechaCorte });
  assert.ok(!calls.some((call) => ["principal", "registros"].includes(call.name)));
});

test("caja acumulada real suma caja de ventas e ingresos menos egresos, excluye gasto cartera y conserva decimales", async () => {
  const calls = [];
  const decimal = (number) => ({ toNumber: () => number });
  const prisma = {
    venta: { aggregate: async (args) => { calls.push({ name: "ventas", args }); return { _sum: { cajaOficina: decimal(500.25) } }; } },
    cajaMovimiento: { groupBy: async (args) => { calls.push({ name: "movimientos", args }); return [
      { tipo: "INGRESO", _sum: { valor: decimal(20.5) } },
      { tipo: "EGRESO", _sum: { valor: decimal(700.75) } },
    ]; } },
  };
  const helper = loadTypeScript("lib/dashboard-financial-summary.ts", {
    "@/lib/abonos-financieros-saldos": loadTypeScript("lib/abonos-financieros-saldos.ts", {
      "@/lib/abonos-financieros": loadTypeScript("lib/abonos-financieros.ts"),
    }),
    "@/lib/cash-sede-policy": loadTypeScript("lib/cash-sede-policy.ts"),
    "@/lib/bodega-iphone-balance": {},
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/prestamos": {}, "@/lib/ventas-financieras": financieras,
  });
  const fechaCorte = new Date("2026-10-01T05:00:00Z");
  const result = await helper.getDashboardCashSummary({ sedeId: 2, fechaCorte });
  assert.deepEqual(result, { cajaGeneralVentas: 500.25, saldoCaja: -680.25, cajaDisponible: -180 });
  assert.deepEqual(calls[0].args.where, { sedeId: 2, sede: { soloInventarioPorCobrar: false }, fecha: { lt: fechaCorte }, createdAt: { lt: fechaCorte } });
  assert.deepEqual(calls[1].args.where, {
    sedeId: 2, sede: { soloInventarioPorCobrar: false },
    AND: [{ NOT: loadTypeScript("lib/cash-sede-policy.ts").whereMovimientoCajaBodegaIphone() }],
    createdAt: { lt: fechaCorte }, tipo: { in: ["INGRESO", "EGRESO"] }, NOT: { concepto: "GASTO CARTERA" },
  });
});
