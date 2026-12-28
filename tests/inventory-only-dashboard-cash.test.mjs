import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

const cutoff = new Date("2026-11-01T05:00:00Z");
const at = new Date("2026-10-15T15:00:00Z");
const empty = { cajaGeneralVentas: 0, saldoCaja: 0, cajaDisponible: 0, transferenciasVentas: 0,
  abonosTransferencia: 0, saldoTransferencias: 0, deudaEquipos: 200, financieras: {}, valorPendiente: 0,
  valorGarantia: 0, valorBodega: 200, totalGastosCartera: 0, prestamosPorCobrar: 0 };
function fixture({ snapshot = null, snapshotExists = Boolean(snapshot), cajaIphone = false } = {}) {
  const sedes = [
    { id: 1, nombre: "BODEGA PRINCIPAL", soloInventarioPorCobrar: false },
    { id: 2, nombre: "Sucursal inventario", soloInventarioPorCobrar: true },
    { id: 3, nombre: "Stand con caja real", soloInventarioPorCobrar: false },
  ];
  const ventas = [
    { sedeId: 2, cajaOficina: 700, ingreso1: "TRANSFERENCIA", primerValor: 1500, financierasDetalle: [{ financiera: "PAYJOY", valor: 2000 }], fecha: at, createdAt: at },
    { sedeId: 3, cajaOficina: 500.25, fecha: at, createdAt: at },
  ].map(row => ({ ...row, sede: sedes.find(s => s.id === row.sedeId) }));
  const cash = [
    { sedeId: 2, tipo: "EGRESO", valor: 193484000, concepto: "PAGO DEUDA INVENTARIO", createdAt: at },
    { sedeId: 2, tipo: "INGRESO", valor: 50, concepto: "HISTORICO", createdAt: at },
    { sedeId: 3, tipo: "EGRESO", valor: 200, concepto: "GASTO", createdAt: at },
    { sedeId: 1, tipo: "INGRESO", valor: 193484000, concepto: "PAGO PRESTAMO ENTRE SEDES", createdAt: at },
  ];
  if (cajaIphone) {
    const { CONCEPTO_CAJA_IPHONE_ANGIE, CONCEPTO_EGRESO_CAJA_IPHONE } = modules({}).load("lib/cash-sede-policy.ts");
    cash.push(
      { sedeId: 1, tipo: "INGRESO", valor: 400, concepto: CONCEPTO_CAJA_IPHONE_ANGIE, createdAt: at },
      { sedeId: 1, tipo: "EGRESO", valor: 175, concepto: CONCEPTO_EGRESO_CAJA_IPHONE, createdAt: at },
      { sedeId: 1, tipo: "EGRESO", valor: 50, concepto: "PAGO IPHONE ANGIE", createdAt: at },
    );
  }
  const calls = [], writes = [];
  const matches = (row, where = {}) => {
    if (where.AND && !where.AND.every(part => matches(row, part))) return false;
    if (where.OR && !where.OR.some(part => matches(row, part))) return false;
    if (where.concepto && row.concepto !== where.concepto) return false;
    if (typeof where.tipo === "string" && row.tipo !== where.tipo) return false;
    if (where.sedeId && (typeof where.sedeId === "number" ? row.sedeId !== where.sedeId : !where.sedeId.in.includes(row.sedeId))) return false;
    if (where.sede && sedes.find(s => s.id === row.sedeId)?.soloInventarioPorCobrar !== where.sede.soloInventarioPorCobrar) return false;
    if (where.createdAt?.lt && row.createdAt >= where.createdAt.lt) return false;
    if (where.fecha?.lt && row.fecha >= where.fecha.lt) return false;
    if (where.tipo?.in && !where.tipo.in.includes(row.tipo)) return false;
    return !(where.NOT && matches(row, where.NOT));
  };
  const snapshotRow = (summary, sedeId) => ({ periodKey: "2026-10", sedeId, fechaCorte: cutoff, capturedAt: cutoff, summary });
  const prisma = {
    venta: {
      aggregate: async args => { calls.push(["ventas", args]); return { _sum: { cajaOficina: ventas.filter(v => matches(v, args.where)).reduce((sum, v) => sum + v.cajaOficina, 0) } }; },
      findMany: async args => ventas.filter(v => matches(v, args.where)),
    },
    cajaMovimiento: {
      groupBy: async args => {
        calls.push(["cash", args]);
        return ["INGRESO", "EGRESO"].map(tipo => ({ tipo, _sum: { valor: cash.filter(v => v.tipo === tipo && matches(v, args.where)).reduce((sum, v) => sum + v.valor, 0) } }));
      },
      findMany: async args => { calls.push(["cash", args]); return cash.filter(v => matches(v, args.where)); },
    },
    sede: { findFirst: async () => sedes[0], findUnique: async ({ where }) => sedes.find(s => s.id === where.id),
      findMany: async ({ where }) => sedes.filter(s => s.soloInventarioPorCobrar === where.soloInventarioPorCobrar) },
    inventarioSede: { findMany: async args => [{ sedeId: 2, costo: 200, estadoFinanciero: "DEUDA", estadoActual: "BODEGA", createdAt: at }].filter(v => matches(v, args.where)) },
    abonoFinanciero: { findMany: async () => [] }, gastoCartera: { findMany: async () => [] },
    prestamoSede: { findMany: async () => [] }, movimientoInventario: { findMany: async () => [] },
    $executeRawUnsafe: async sql => /INSERT INTO dashboard_financial_monthly_snapshots/.test(sql) ? 1 : 0,
    $queryRawUnsafe: async (sql, ...values) => {
      if (/INSERT INTO dashboard_financial_monthly_snapshots/.test(sql)) {
        const stored = JSON.parse(values[4]); writes.push(stored);
        return [snapshotRow(stored, values[2])];
      }
      return snapshotExists ? [snapshotRow(snapshot, values[1] || null)] : [];
    },
  };
  return { helper: modules(prisma).load("lib/dashboard-financial-summary.ts"), calls, writes, snapshot, sedes };
}

test("caja de sede sólo inventario siempre es cero, incluso con ingresos, ventas y pagos antiguos", async () => {
  const x = fixture();
  for (const fechaCorte of [null, cutoff]) {
    assert.deepEqual(await x.helper.getDashboardCashSummary({ sedeId: 2, fechaCorte }), { cajaGeneralVentas: 0, saldoCaja: 0, cajaDisponible: 0 });
  }
  assert.ok(x.calls.every(([, args]) => args.where.sede.soloInventarioPorCobrar === false));
});

test("caja normal con nombre Stand conserva su saldo y el consolidado conserva ingreso del acreedor", async () => {
  const x = fixture();
  assert.deepEqual(await x.helper.getDashboardCashSummary({ sedeId: 3 }), { cajaGeneralVentas: 500.25, saldoCaja: -200, cajaDisponible: 300.25 });
  assert.deepEqual(await x.helper.getDashboardCashSummary(), { cajaGeneralVentas: 500.25, saldoCaja: 193483800, cajaDisponible: 193484300.25 });
});

test("saldo acumulado y snapshot preservan ambos movimientos de la cuenta iPhone fuera de caja física", async () => {
  const x = fixture({ cajaIphone: true });
  assert.equal((await x.helper.getDashboardCashSummary()).saldoCaja, 193483975);
  assert.equal((await x.helper.getDashboardCashSummary({ sedeId: 1 })).saldoCaja, 193483950);
  assert.equal((await x.helper.getFinancialDashboardSummary({ sedeId: 1, fechaCorte: cutoff })).saldoCaja, 193483950);
  const captured = await x.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.equal(captured.summary.saldoCaja, 193483975);
  const frozen = fixture({ cajaIphone: true, snapshot: x.writes[0] });
  frozen.sedes[0].soloInventarioPorCobrar = true;
  assert.equal((await frozen.helper.getDashboardCashSummary()).saldoCaja, 25);
  assert.equal((await frozen.helper.getDashboardCashSummary({ sedeId: 1 })).saldoCaja, 0);
  const normalized = await frozen.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.equal(normalized.summary.saldoCaja, 25);
  assert.equal(frozen.writes.length, 0);
});

test("resumen financiero aplica caja cero y conserva inventario y deuda para la sede marcada", async () => {
  const x = fixture();
  const summary = await x.helper.getFinancialDashboardSummary({ sedeId: 2, fechaCorte: cutoff });
  assert.equal(summary.cajaDisponible, 0); assert.equal(summary.saldoCaja, 0); assert.equal(summary.cajaGeneralVentas, 0);
  assert.equal(summary.deudaEquipos, 200); assert.equal(summary.valorBodega, 200); assert.equal(summary.transferenciasVentas, 1500);
});

test("snapshot antiguo de inventario expone caja cero sin modificar la copia ni los demás importes", async () => {
  const stored = { ...empty, cajaGeneralVentas: 700, saldoCaja: -193483950, cajaDisponible: -193483250 };
  const x = fixture({ snapshot: stored });
  const result = await x.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", sedeId: 2, fechaCorte: cutoff });
  assert.deepEqual(result.summary, empty); assert.deepEqual(result.snapshot.summary, empty);
  assert.equal(stored.cajaDisponible, -193483250); assert.equal(x.writes.length, 0);
});

test("snapshot normal permanece congelado y el global antiguo descuenta sólo la contribución de inventario", async () => {
  const stored = { ...empty, cajaGeneralVentas: 1200.25, saldoCaja: -150, cajaDisponible: 1050.25 };
  const x = fixture({ snapshot: stored });
  assert.deepEqual((await x.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", sedeId: 3, fechaCorte: cutoff })).summary, stored);
  const result = await x.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.equal(result.summary.cajaGeneralVentas, 500.25); assert.equal(result.summary.saldoCaja, 193483800);
  assert.equal(result.summary.cajaDisponible, 193484300.25); assert.equal(result.summary.deudaEquipos, 200);
  const repeated = await x.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.deepEqual(repeated.summary, result.summary); assert.equal(stored.cajaDisponible, 1050.25);
});

test("snapshots nuevos identifican la política y no descuentan otra vez el historial excluido", async () => {
  const x = fixture({ snapshotExists: false });
  const created = await x.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.equal(x.writes[0].cashSedePolicyVersion, 1);
  const next = fixture({ snapshot: x.writes[0] });
  const saved = await next.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.deepEqual(saved.summary, created.summary); assert.equal(next.calls.length, 0);
});

test("el consolidado congelado se adapta si después una sede cambia su configuración de caja", async () => {
  const x = fixture({ snapshotExists: false });
  const created = await x.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.deepEqual(x.writes[0].cashInventorySedeIds, [2]);
  const next = fixture({ snapshot: x.writes[0] });
  next.sedes.find(s => s.id === 3).soloInventarioPorCobrar = true;
  const changed = await next.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff });
  assert.equal(changed.summary.cajaGeneralVentas, 0);
  assert.equal(changed.summary.cajaDisponible, created.summary.cajaDisponible - 300.25);
  assert.equal(changed.summary.deudaEquipos, created.summary.deudaEquipos);
  assert.equal((await next.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", sedeId: 3, fechaCorte: cutoff })).summary.cajaDisponible, 0);
  next.sedes.find(s => s.id === 3).soloInventarioPorCobrar = false;
  assert.deepEqual((await next.helper.getFinancialDashboardSummaryForMonthlyReport({ periodKey: "2026-10", fechaCorte: cutoff })).summary, created.summary);
  assert.equal(next.writes.length, 0);
});
