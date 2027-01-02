import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "./invoice-payments-test-helpers.mjs";

const beforeCut = new Date("2026-12-20T15:00:00Z");
const afterCut = new Date("2027-01-05T15:00:00Z");
const cutoff = new Date("2027-01-01T05:00:00Z");
const locations = [
  { id: 1, nombre: "SEDE 1", soloInventarioPorCobrar: false },
  { id: 2, nombre: "SEDE 2", soloInventarioPorCobrar: false },
  { id: 3, nombre: "STAND QA", soloInventarioPorCobrar: true },
  { id: 9, nombre: "BODEGA PRINCIPAL", soloInventarioPorCobrar: false },
];

function sale(sedeId, cajaOficina, transferencia, credito) {
  return {
    sedeId, cajaOficina,
    sede: locations.find(item => item.id === sedeId),
    ingreso1: "TRANSFERENCIA", primerValor: transferencia, segundoValor: 0,
    financierasDetalle: [{ nombre: "PAYJOY", valorBruto: credito, valorNeto: credito }],
    fecha: beforeCut, createdAt: beforeCut,
  };
}

function abono(id, sedeId, tipo, entidad, valor, createdAt = beforeCut) {
  return { id, sedeId, tipo, entidad, valor, createdAt };
}

function cashForAbono(item) {
  if (item.tipo === "FINANCIERA_TRANSFERENCIA") return null;
  return {
    id: item.id, sedeId: item.sedeId, tipo: "INGRESO", valor: item.valor,
    concepto: item.tipo === "FINANCIERA" ? "ABONO FINANCIERA" : "ABONO TRANSFERENCIA",
    sede: locations.find(location => location.id === item.sedeId),
    createdAt: item.createdAt,
  };
}

function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return (Array.isArray(value) ? value : [value]).every(part => matches(row, part));
    if (key === "OR") return value.some(part => matches(row, part));
    if (key === "NOT") return !matches(row, value);
    if (value && typeof value === "object") {
      if ("in" in value) return value.in.includes(row[key]);
      if ("lt" in value) return row[key] < value.lt;
      if ("equals" in value) return String(row[key]).toUpperCase() === String(value.equals).toUpperCase();
      return matches(row[key], value);
    }
    return row[key] === value;
  });
}

function project(row, select) {
  if (!select) return structuredClone(row);
  return Object.fromEntries(Object.entries(select).filter(([, value]) => value).map(([key, value]) => [
    key, value === true || row[key] == null ? row[key] : project(row[key], value.select),
  ]));
}

function fixture({ esAdmin = true, sedeId = 1, abonos = [] } = {}) {
  const state = {
    sede: locations,
    venta: [sale(1, 150, 100, 1000), sale(2, 100, 200, 2000), sale(3, 500, 40, 100)],
    abonoFinanciero: structuredClone(abonos),
    inventarioSede: [],
    gastoCartera: [],
    prestamoSede: [],
    movimientoInventario: [],
  };
  const calls = [];
  const prisma = Object.fromEntries([...Object.keys(state), "cajaMovimiento"].map(name => {
    const selected = args => {
      calls.push({ name, where: args.where });
      const rows = name === "cajaMovimiento"
        ? state.abonoFinanciero.map(cashForAbono).filter(Boolean)
        : state[name];
      return rows.filter(row => matches(row, args.where)).map(row => project(row, args.select));
    };
    return [name, {
      findMany: async args => selected(args),
      findFirst: async args => selected(args)[0] ?? null,
    }];
  }));
  prisma.$queryRaw = async sql => {
    assert.match(sql.join("?"), /FROM "Iva(?:SaldoAcumulado|MovimientosReservaOperativa)"/);
    return [{ ivaEstimadoPorPagar: 0, ivaSaldoAFavor: 0, valorBodega: 0, totalGastosCartera: 0 }];
  };
  const loader = modules(prisma, { mocks: {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/financial-access": {
      requireFinancialAccess: async () => ({ ok: true, esAdmin, user: { id: 1, sedeId } }),
    },
    "@/lib/bodega-iphone-balance": {
      obtenerCobroIphoneParaBalance: async () => ({
        inventariosInternos: new Set(), prestamosInternos: new Set(), porCobrar: 0, porPagar: 0,
      }),
    },
  } });
  const route = loader.load("app/api/financiero/route.ts");
  const dashboard = loader.load("lib/dashboard-financial-summary.ts");
  const live = async sede => {
    const response = await route.GET(new Request(`https://qa.local/api/financiero${sede ? `?sedeId=${sede}` : ""}`));
    assert.equal(response.status, 200);
    return (await response.json()).resumen;
  };
  const report = (sede, fechaCorte) => dashboard.getFinancialDashboardSummary({ sedeId: sede, fechaCorte });
  return { state, calls, live, report, totals: dashboard.calcularTotalesFinancieros, prisma, dashboard };
}

test("Reportes conserva el IVA del corte Bogotá y concilia cartera, inventario y saldo con el panel", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const h = fixture();
  h.state.inventarioSede.push({
    id: 1, sedeId: 1, imei: "abc", costo: 1190, estadoActual: "BODEGA", estadoFinanciero: "DEUDA", createdAt: beforeCut,
  });
  await db.exec(`
    SET TIME ZONE 'Pacific/Kiritimati';
    CREATE TABLE "IvaMovimientosReservaOperativa" ("sedeId" int, fecha date, valor numeric);
    INSERT INTO "IvaMovimientosReservaOperativa" VALUES
      (1,'2027-01-31',700), (1,'2027-01-31',-190), (1,'2027-01-31',-100),
      (1,'2027-02-01',50), (2,'2027-01-31',-75), (NULL,'2027-01-30',-10), (1,'2027-02-15',99999);
    CREATE VIEW "IvaSaldoAcumulado" AS SELECT "sedeId", sum(valor) AS saldo
      FROM "IvaMovimientosReservaOperativa" WHERE fecha < '2027-02-15' GROUP BY 1;
    CREATE TABLE "GastoCartera" (id int, "sedeId" int, valor float8, "createdAt" timestamp);
    INSERT INTO "GastoCartera" VALUES
      (1,1,100,'2027-02-01 05:00:01'), (2,1,40,'2027-02-01 04:59:59'), (3,1,50,'2027-02-01 05:00:00');
    CREATE TABLE "IvaPagoCartera" ("pagoId" int, "gastoId" int);
    INSERT INTO "IvaPagoCartera" VALUES (1,1);
    CREATE TABLE "IvaPago" (id int, fecha date);
    INSERT INTO "IvaPago" VALUES (1,'2027-01-31');
    CREATE TABLE "InventarioSede" (id int, "sedeId" int, imei text, "ivaCompraId" int, costo float8, "estadoActual" text);
    INSERT INTO "InventarioSede" VALUES (1,1,'abc',1,1190,'BODEGA');
    CREATE TABLE "IvaCompra" (id int, imei text, total numeric, "ivaDescontable" numeric, "costoContable" numeric, "fechaAdquisicion" date);
    INSERT INTO "IvaCompra" VALUES (1,'abc',1190,190,1000,'2027-01-31');
  `);
  h.prisma.$queryRaw = async (partes, ...valores) => {
    const sql = partes.reduce((q, parte, i) => q + (i ? "$" + i : "") + parte, "");
    return (await db.query(sql.replaceAll("CURRENT_TIMESTAMP", "timestamptz '2027-02-15 04:59:59+00'"), valores)).rows;
  };
  const enero = new Date("2027-02-01T05:00:00Z");
  const febrero = new Date("2027-03-01T05:00:00Z");
  const capturado = await h.dashboard.getFinancialDashboardSummary({ fechaCorte: enero, capture: h.prisma });
  assert.equal(capturado.ivaEstimadoPorPagar, 325);
  assert.equal(capturado.ivaSaldoAFavor, 0);
  assert.equal(capturado.totalGastosCartera, 140);
  assert.equal(capturado.valorBodega, 1000);
  assert.equal(capturado.deudaEquipos, 1190);
  assert.equal(h.totals(capturado).pasivos, 1190 + 140 + 325);
  assert.equal(h.totals(capturado).resultadoNeto, h.totals(capturado).activos - 1655);
  const congelado = JSON.stringify(capturado);
  const credito = await h.report(2, enero);
  assert.equal(credito.ivaSaldoAFavor, 75);
  assert.equal(credito.ivaEstimadoPorPagar, 0);
  assert.equal(h.totals(credito).pasivos, 0);
  assert.equal((await h.report(1, enero)).ivaEstimadoPorPagar, 410);
  for (const sede of [1, 2, undefined]) assert.deepEqual(await h.report(sede, febrero), await h.live(sede));
  assert.equal((await h.report(undefined, febrero)).ivaEstimadoPorPagar, 375);
  assert.deepEqual(h.dashboard.normalizeFinancialSummary(JSON.parse(congelado)), capturado);
  const previo = h.dashboard.normalizeFinancialSummary(await h.report(undefined, cutoff));
  assert.ok(!("ivaEstimadoPorPagar" in previo) && !("ivaSaldoAFavor" in previo));
});

test("cada abono de financiera disminuye el saldo de su entidad y aumenta sólo el destino seleccionado", async () => {
  const history = [
    abono(1, 1, "FINANCIERA", " payjoy ", 100),
    abono(2, 1, "FINANCIERA_TRANSFERENCIA", "PAYJOY", 200),
    abono(3, 1, "FINANCIERA", "SUMASPAY", 30),
    abono(4, 1, "FINANCIERA_TRANSFERENCIA", "SUMASPAY", 20),
    abono(5, 2, "FINANCIERA_TRANSFERENCIA", "PAYJOY", 175),
    abono(6, 3, "FINANCIERA_TRANSFERENCIA", "PAYJOY", 25),
    abono(7, 1, "TRANSFERENCIA", null, 50),
  ];
  const h = fixture({ abonos: history });
  const initial = fixture();
  for (const sedeId of [1, 2, 3, undefined]) {
    const live = await h.live(sedeId);
    assert.deepEqual(await h.report(sedeId), live);
    // Los abonos trasladan valor entre activos sin duplicar ni omitir contrapartidas.
    assert.equal(h.totals(live).activos, initial.totals(await initial.live(sedeId)).activos);
  }

  const first = await h.live(1);
  assert.equal(first.cajaDisponible, 330);
  assert.equal(first.transferenciasVentas, 100);
  assert.equal(first.abonosTransferencia, 50);
  assert.equal(first.saldoTransferencias, 270);
  assert.deepEqual(first.financieras, { PAYJOY: 700, SUMASPAY: -50 });
  const second = await h.live(2);
  assert.equal(second.cajaDisponible, 100);
  assert.equal(second.saldoTransferencias, 375);
  assert.deepEqual(second.financieras, { PAYJOY: 1825 });
  const stand = await h.live(3);
  assert.equal(stand.cajaDisponible, 0);
  assert.equal(stand.saldoTransferencias, 65);
  assert.equal(stand.financieras.PAYJOY, 75);
  const consolidated = await h.live();
  assert.equal(consolidated.cajaDisponible, 430);
  assert.equal(consolidated.saldoTransferencias, 710);
  assert.deepEqual(consolidated.financieras, { PAYJOY: 2600, SUMASPAY: -50 });
  assert.deepEqual(h.state.abonoFinanciero, history);
});

test("reclasificar, mover y quitar un abono recalcula las sedes sin duplicar saldos", async () => {
  const h = fixture({ abonos: [abono(1, 1, "FINANCIERA_TRANSFERENCIA", "PAYJOY", 200)] });
  const initial = await h.live(1);
  assert.equal(initial.cajaDisponible, 150);
  assert.equal(initial.saldoTransferencias, 300);
  assert.equal(initial.financieras.PAYJOY, 800);
  // La modificación de método se refleja en su contrapartida.
  h.state.abonoFinanciero[0].tipo = "FINANCIERA";
  const cash = await h.live(1);
  assert.equal(cash.cajaDisponible, 350);
  assert.equal(cash.saldoTransferencias, 100);
  assert.equal(cash.financieras.PAYJOY, 800);
  // Si se corrige la sede y el importe, la primera queda sin ese abono.
  Object.assign(h.state.abonoFinanciero[0], { sedeId: 2, tipo: "FINANCIERA_TRANSFERENCIA", valor: 125 });
  assert.equal((await h.live(1)).financieras.PAYJOY, 1000);
  const moved = await h.live(2);
  assert.equal(moved.financieras.PAYJOY, 1875);
  assert.equal(moved.saldoTransferencias, 325);
  assert.equal(moved.cajaDisponible, 100);
  // Al retirar el registro, también desaparecen las dos contrapartidas.
  h.state.abonoFinanciero.length = 0;
  assert.deepEqual(await h.report(), await fixture().report());
});

test("el corte excluye abonos posteriores y la sede de sesión limita la consulta", async () => {
  const history = [
    abono(1, 1, "FINANCIERA_TRANSFERENCIA", "PAYJOY", 200),
    abono(2, 1, "FINANCIERA_TRANSFERENCIA", "PAYJOY", 50, afterCut),
    abono(3, 2, "FINANCIERA_TRANSFERENCIA", "PAYJOY", 300),
  ];
  const h = fixture({ abonos: history });
  const historical = await h.report(1, cutoff);
  assert.equal(historical.saldoTransferencias, 300);
  assert.equal(historical.financieras.PAYJOY, 800);
  assert.equal((await h.live(1)).saldoTransferencias, 350);
  assert.equal((await h.live(1)).financieras.PAYJOY, 750);
  assert.ok(h.calls.some(call => call.name === "abonoFinanciero"
    && call.where.sedeId === 1 && call.where.createdAt?.lt.getTime() === cutoff.getTime()));
  const restricted = fixture({ abonos: history, esAdmin: false, sedeId: 2 });
  const result = await restricted.live(1);
  assert.equal(result.saldoTransferencias, 500);
  assert.equal(result.financieras.PAYJOY, 1700);
});
