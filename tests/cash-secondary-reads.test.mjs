import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
function load(file, imports = {}, cache = new Map()) {
  if (cache.has(file)) return cache.get(file);
  const result = { exports: {} };
  const code = ts.transpileModule(readFileSync(join(root, file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function("require", "module", "exports", code)(name => {
    if (name in imports) return imports[name];
    assert.ok(name.startsWith("@/lib/"), `Import inesperado: ${name}`);
    return load(`${name.slice(2)}.ts`, imports, cache);
  }, result, result.exports);
  cache.set(file, result.exports);
  return result.exports;
}

const locations = [
  { id: 1, nombre: "Sede normal", soloInventarioPorCobrar: false },
  { id: 2, nombre: "Sede con inventario por cobrar", soloInventarioPorCobrar: true },
  { id: 9, nombre: "BODEGA PRINCIPAL", soloInventarioPorCobrar: false },
];
const at = value => new Date(value);
function sale(id, sedeId, fecha, ingreso, utilidad, cajaOficina, comision, salida, transfer, credit) {
  return { id, sedeId, sede: locations.find(item => item.id === sedeId), fecha: at(fecha), ingreso, utilidad, cajaOficina,
    comision, salida, descripcion: "TECNO QA", inventarioSede: null, jalador: "JALADOR QA", cerrador: "CERRADOR QA",
    ingreso1: "TRANSFERENCIA", primerValor: transfer, ingreso2: null, segundoValor: 0,
    financierasDetalle: [{ nombre: "PAYJOY", valorBruto: credit, valorNeto: credit }] };
}
const sales = [
  sale(1, 1, "2026-11-12T15:00:00Z", 1000, 120, 300, 30, 20, 200, 700),
  sale(2, 2, "2026-11-12T15:00:00Z", 2000, 250, 900, 40, 30, 400, 1200),
  sale(3, 2, "2024-01-12T15:00:00Z", 600, 60, 100, 10, 5, 60, 300),
  sale(4, 1, "2024-01-12T15:00:00Z", 800, 80, 120, 15, 5, 80, 500),
];
const movement = (id, sedeId, tipo, valor, createdAt = "2026-11-12T15:00:00Z", concepto = "OPERACIÓN QA") =>
  ({ id, sedeId, sede: locations.find(item => item.id === sedeId), tipo, valor, createdAt: at(createdAt), concepto });
const movements = [
  movement(1, 1, "INGRESO", 50), movement(2, 1, "EGRESO", 20),
  movement(3, 2, "EGRESO", 1000), movement(4, 2, "INGRESO", 15),
  movement(5, 1, "EGRESO", 999, undefined, "GASTO CARTERA"),
  movement(6, 1, "INGRESO", 25, "2024-01-12T15:00:00Z"),
  movement(7, 2, "EGRESO", 700, "2024-01-12T15:00:00Z"),
];

// Respect requested projection and relation predicates so omitting either the
// relation filter or the selected branch flag changes the observable totals.
function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return (Array.isArray(value) ? value : [value]).every(part => matches(row, part));
    if (key === "OR") return value.some(part => matches(row, part));
    if (key === "NOT") return !matches(row, value);
    if (value && typeof value === "object") {
      if ("in" in value) return value.in.includes(row[key]);
      if ("gte" in value || "lt" in value) return (!value.gte || row[key] >= value.gte) && (!value.lt || row[key] < value.lt);
      if ("equals" in value) return String(row[key]).toLowerCase() === String(value.equals).toLowerCase();
      return matches(row[key], value);
    }
    return row[key] === value;
  });
}
function project(row, select) {
  if (!select) return structuredClone(row);
  return Object.fromEntries(Object.entries(select).filter(([, value]) => value).map(([key, value]) =>
    [key, value === true || row[key] == null ? row[key] : project(row[key], value.select)]));
}
function harness({ esAdmin = true, sedeId = 1, authorized = true, saleRows = sales, movementRows = movements } = {}) {
  const calls = [];
  const tables = {
    sede: locations, venta: saleRows, cajaMovimiento: movementRows,
    inventarioSede: [
      { id: 1, sedeId: 2, costo: 490, estadoActual: "BODEGA", estadoFinanciero: "DEUDA" },
      { id: 2, sedeId: 1, costo: 700, estadoActual: "BODEGA", estadoFinanciero: "DEUDA" },
    ],
    abonoFinanciero: [{ sedeId: 2, tipo: "FINANCIERA", entidad: "PAYJOY", valor: 100 }, { sedeId: 2, tipo: "TRANSFERENCIA", valor: 50 }],
    gastoCartera: [{ sedeId: 2, valor: 55 }], prestamoSede: [],
  };
  const initial = structuredClone(tables);
  const prisma = Object.fromEntries(Object.entries(tables).map(([name, rows]) => {
    const selected = args => {
      calls.push({ name, args });
      return rows.filter(row => matches(row, args.where));
    };
    return [name, {
      findMany: async args => selected(args).map(row => project(row, args.select)),
      findFirst: async args => { const row = selected(args)[0]; return row ? project(row, args.select) : null; },
      findUnique: async args => { const row = selected(args)[0]; return row ? project(row, args.select) : null; },
      aggregate: async args => {
        const found = selected(args);
        return { _sum: Object.fromEntries(Object.keys(args._sum).map(key => [key, found.reduce((sum, row) => sum + row[key], 0)])), _count: { id: found.length } };
      },
      groupBy: async args => {
        const found = selected(args);
        return [...new Set(found.map(row => row.tipo))].map(tipo => ({ tipo, _sum: { valor: found.filter(row => row.tipo === tipo).reduce((sum, row) => sum + row.valor, 0) } }));
      },
    }];
  }));
  prisma.$queryRaw = async (sql, sede) => {
    if (sql.join("?").includes("to_regclass")) return [{ disponible: false }];
    assert.match(sql.join("?"), /FROM "IvaSaldoAcumulado"/);
    const valorBodega = tables.inventarioSede.filter(i => i.estadoActual === "BODEGA" && (sede === null || i.sedeId === sede))
      .reduce((total, item) => total + item.costo, 0);
    const totalGastosCartera = tables.gastoCartera.filter(gasto => sede === null || gasto.sedeId === sede)
      .reduce((total, item) => total + item.valor, 0);
    return [{ ivaEstimadoPorPagar: 0, ivaSaldoAFavor: 0, valorBodega, totalGastosCartera }];
  };
  const imports = {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/app/generated/prisma/client": { Prisma: { JsonNull: null } },
    "@/lib/auth": { getSessionUser: async () => authorized ? { id: 1, sedeId, rolNombre: esAdmin ? "ADMIN" : "SUPERVISOR", perfilTipo: esAdmin ? "ADMINISTRADOR" : "SUPERVISOR_TIENDA", perfilId: 1 } : null },
    "@/lib/ventas-personal": {}, "@/lib/vendor-profile-schema": {},
    "@/lib/iva": {}, "@/lib/iva-server": {}, "@/lib/iva-compras": {}, "@/lib/siigo-fiscal": {}, "@/lib/siigo": {}, "@/lib/siigo-sales-billing": {},
    "@/lib/financial-access": { requireFinancialAccess: async () => authorized
      ? { ok: true, esAdmin, user: { id: 1, sedeId, rolNombre: esAdmin ? "ADMIN" : "SUPERVISOR", perfilTipo: esAdmin ? "ADMINISTRADOR" : "SUPERVISOR_TIENDA", perfilId: 1 } }
      : { ok: false, response: Response.json({ error: "No autorizado" }, { status: 403 }) } },
  };
  return {
    calls, tables, initial,
    financial: load("app/api/financiero/route.ts", imports).GET,
    dashboard: load("app/api/dashboard/financiero/route.ts", imports).GET,
    commercial: load("lib/dashboard-commercial-summary.ts", imports).getMonthlyCommercialSummary,
    sales: load("app/api/ventas/route.ts", imports).GET,
  };
}
const financial = async (h, sedeId) => {
  const response = await h.financial(new Request(`https://qa.local/api/financiero${sedeId ? `?sedeId=${sedeId}` : ""}`));
  assert.equal(response.status, 200);
  return (await response.json()).resumen;
};

test("panel financiero deja caja histórica en cero para la sede marcada y conserva deuda, transferencia y financiera", async () => {
  const h = harness(); const result = await financial(h, 2);
  assert.equal(result.cajaGeneralVentas, 0); assert.equal(result.saldoCaja, 0); assert.equal(result.cajaDisponible, 0);
  assert.equal(result.deudaEquipos, 490); assert.equal(result.valorBodega, 490); assert.equal(result.totalGastosCartera, 55);
  assert.equal(result.transferenciasVentas, 460); assert.equal(result.saldoTransferencias, 410); assert.equal(result.financieras.PAYJOY, 1400);
  assert.deepEqual(h.tables, h.initial, "La lectura conserva todo el historial de pagos");
});

test("panel global excluye sólo caja de la sede marcada, y filtro normal mantiene caja y otras operaciones", async () => {
  const h = harness(); const global = await financial(h); const normal = await financial(h, 1);
  assert.equal(global.cajaDisponible, 475); assert.equal(normal.cajaDisponible, 475);
  assert.equal(global.deudaEquipos, 1190); assert.equal(normal.deudaEquipos, 700);
  assert.equal(global.financieras.PAYJOY, 2600); assert.equal(normal.financieras.PAYJOY, 1200);
  assert.equal(global.transferenciasVentas, 740); assert.equal(normal.transferenciasVentas, 280);
});

test("sede restringida no obtiene caja de otra sede aunque manipule sedeId", async () => {
  const h = harness({ esAdmin: false, sedeId: 2 }); const result = await financial(h, 1);
  assert.equal(result.cajaDisponible, 0); assert.equal(result.deudaEquipos, 490);
  const dashboard = await (await h.dashboard()).json();
  assert.equal(dashboard.saldo, 0); assert.equal(dashboard.detalle.ingresosCaja, 0); assert.equal(dashboard.detalle.egresosCaja, 0);
  assert.equal(dashboard.detalle.ingresosVentas, 2600); assert.equal(dashboard.detalle.egresosVentas, 85); assert.equal(dashboard.deuda, 490);
});

test("dashboard global conserva ingresos y egresos comerciales de todas las sedes y caja sólo operativa", async () => {
  const h = harness(); const result = await (await h.dashboard()).json();
  assert.equal(result.saldo, 475); assert.equal(result.detalle.cajaVentas, 420);
  assert.equal(result.detalle.ingresosCaja, 75); assert.equal(result.detalle.egresosCaja, 20);
  assert.equal(result.detalle.ingresosVentas, 4400); assert.equal(result.detalle.egresosVentas, 155);
  assert.equal(result.ingresos, 4475); assert.equal(result.egresos, 175); assert.equal(result.deuda, 1190);
});

test("los resúmenes comerciales y financieros incluyen Bodega iPhone en global y la excluyen de Bodega principal", async () => {
  const { CONCEPTO_CAJA_IPHONE_ANGIE: concepto, CONCEPTO_EGRESO_CAJA_IPHONE: conceptoEgreso } = load("lib/cash-sede-policy.ts");
  const movementRows = [
    ...movements,
    movement(100, 9, "INGRESO", 400, undefined, concepto),
    movement(101, 9, "INGRESO", 200, undefined, "PAGO PRESTAMO ENTRE SEDES"),
    movement(102, 9, "EGRESO", 50, undefined, "PAGO IPHONE ANGIE"),
    movement(103, 1, "EGRESO", 400, undefined, "PAGO PRESTAMO ENTRE SEDES"),
    movement(104, 9, "EGRESO", 175, undefined, conceptoEgreso),
  ];
  const h = harness({ movementRows });
  assert.equal((await financial(h)).cajaDisponible, 450);
  assert.equal((await financial(h, 9)).cajaDisponible, 150);
  const dashboard = await (await h.dashboard()).json();
  assert.equal(dashboard.saldo, 450);
  assert.equal(dashboard.detalle.ingresosCaja, 675);
  assert.equal(dashboard.detalle.egresosCaja, 645);
  const scoped = harness({ esAdmin: false, sedeId: 9, movementRows });
  assert.equal((await (await scoped.dashboard()).json()).saldo, 150);
  const globalCommercial = await h.commercial({ period: "2026-11" });
  const principalCommercial = await h.commercial({ period: "2026-11", sedeId: 9 });
  assert.equal(globalCommercial.caja, 305);
  assert.equal(principalCommercial.caja, 150);
  assert.deepEqual(h.tables, h.initial);
});

test("resumen mensual preserva ventas, utilidad, rankings y financieras mientras pone caja marcada en cero", async () => {
  const h = harness(); const scoped = await h.commercial({ period: "2026-11", sedeId: 2 });
  assert.equal(scoped.caja, 0); assert.equal(scoped.cajaVentas, 0); assert.equal(scoped.cajaOperativa, 0);
  assert.equal(scoped.ventas, 1); assert.equal(scoped.ingresos, 2000); assert.equal(scoped.utilidad, 250);
  assert.equal(scoped.topFinancieras[0].monto, 1200); assert.equal(scoped.topJaladores[0].monto, 40);
  assert.equal(scoped.rendimientoPorSede[0].sedeId, 2); assert.equal(scoped.topMarcasVendidas[0].total, 1);
  const global = await h.commercial({ period: "2026-11" });
  assert.equal(global.caja, 330); assert.equal(global.cajaVentas, 300); assert.equal(global.cajaOperativa, 30);
  assert.equal(global.ventas, 2); assert.equal(global.ingresos, 3000); assert.equal(global.utilidad, 370);
  assert.equal(global.topFinancieras[0].monto, 1900); assert.equal(global.rendimientoPorSede.length, 2);
});

test("periodos anteriores aplican la política actual sin borrar ni trasladar ventas o movimientos", async () => {
  const h = harness(); const global = await h.commercial({ period: "2024-01" });
  const flagged = await h.commercial({ period: "2024-01", sedeId: 2 });
  assert.equal(global.caja, 145); assert.equal(global.ventas, 2); assert.equal(global.ingresos, 1400);
  assert.equal(flagged.caja, 0); assert.equal(flagged.ventas, 1); assert.equal(flagged.ingresos, 600);
  const empty = await h.commercial({ period: "2024-02", sedeId: 2 });
  assert.equal(empty.caja, 0); assert.equal(empty.ventas, 0);
  assert.deepEqual(h.tables, h.initial);
});

test("ambas rutas conservan autorización previa a cualquier consulta", async () => {
  const h = harness({ authorized: false });
  assert.equal((await h.financial(new Request("https://qa.local/api/financiero?sedeId=2"))).status, 403);
  assert.equal((await h.dashboard()).status, 403);
  assert.equal(h.calls.length, 0);
});

test("GET ventas normaliza sólo caja del DTO marcado, preserva negativos normales y todo el listado histórico", async () => {
  const rows = sales.map(row => ({ ...row, cajaOficina: row.id === 1 ? "-42.25" : row.id === 2 ? "-900.50" : row.cajaOficina }));
  const h = harness({ saleRows: rows });
  const response = await h.sales(new Request("https://qa.local/api/ventas"));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.length, rows.length);
  assert.equal(result.find(row => row.id === 1).cajaOficina, "-42.25", "Conserva importe y formato decimal de sedes normales");
  assert.equal(result.find(row => row.id === 2).cajaOficina, 0);
  assert.equal(result.find(row => row.id === 3).cajaOficina, 0, "También normaliza el histórico anterior a la política");
  assert.equal(result.find(row => row.id === 4).cajaOficina, 120);
  for (const row of result) {
    const original = rows.find(value => value.id === row.id);
    for (const field of ["ingreso", "utilidad", "comision", "salida", "primerValor", "segundoValor", "financierasDetalle"]) assert.deepEqual(row[field], original[field], field);
  }
  assert.deepEqual(h.tables, h.initial, "No actualiza las filas guardadas ni sus datos de crédito");
});

test("GET venta individual aplica la misma caja sin modificar lookup almacenado ni ampliar permisos de sede", async () => {
  const h = harness();
  const detail = await h.sales(new Request("https://qa.local/api/ventas?id=2"));
  assert.equal(detail.status, 200); const row = await detail.json();
  assert.equal(row.cajaOficina, 0); assert.equal(row.ingreso, 2000); assert.equal(row.utilidad, 250);
  assert.equal(h.tables.venta.find(value => value.id === 2).cajaOficina, 900);
  const scoped = harness({ esAdmin: false, sedeId: 2 });
  const listing = await (await scoped.sales(new Request("https://qa.local/api/ventas?sedeId=1"))).json();
  assert.deepEqual(listing.map(value => value.id), [2, 3]); assert.ok(listing.every(value => value.cajaOficina === 0));
  assert.equal((await scoped.sales(new Request("https://qa.local/api/ventas?id=1"))).status, 404);
  const denied = harness({ authorized: false });
  assert.equal((await denied.sales(new Request("https://qa.local/api/ventas"))).status, 401); assert.equal(denied.calls.length, 0);
});
