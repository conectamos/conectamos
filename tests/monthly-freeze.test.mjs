import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

// Execute the application's tagged SQL against PostgreSQL in memory.
function raw(db) {
  const run = (parts, ...params) => db.query(
    parts.reduce((sql, part, i) => sql + (i ? "$" + i : "") + part, ""), params,
  );
  return {
    $queryRaw: async (...args) => (await run(...args)).rows,
    $executeRaw: async (...args) => (await run(...args)).affectedRows,
  };
}

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  t.mock.method(Date, "now", () => Date.parse("2027-01-01T05:00:10Z"));
  // Fix both clocks even when the host has not reached 2027.
  await db.exec(`
    SET search_path=public,pg_catalog;
    CREATE FUNCTION public.transaction_timestamp() RETURNS timestamptz LANGUAGE SQL
      AS $$ SELECT '2027-01-01 05:00:10+00'::timestamptz $$;
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz LANGUAGE SQL
      AS $$ SELECT public.transaction_timestamp() $$;
    CREATE TABLE dashboard_financial_monthly_snapshots (
      period_key text, fecha_corte timestamptz, sede_scope int, captured_at timestamptz, summary_json jsonb
    );
    INSERT INTO dashboard_financial_monthly_snapshots VALUES
      ('2026-11','2026-12-01 05:00+00',4,'2027-01-01 05:00:02+00','{"valorBodega":550000,"cajaDisponible":11000}'),
      ('2026-11','2026-12-01 05:00+00',0,'2026-12-01 17:09:10+00','{"valorBodega":550000,"cajaDisponible":11000}');
    CREATE TABLE "InventarioSede" (id int, imei text, "sedeId" int, "estadoActual" text, "estadoAnterior" text,
      "estadoFinanciero" text, costo float8, "createdAt" timestamp, "fechaMovimiento" timestamp, "updatedAt" timestamp);
    INSERT INTO "InventarioSede" VALUES
      (1,'qa',4,'VENDIDO','BODEGA','PAGO',550000,'2026-11-01','2026-12-27','2026-12-27');
    CREATE TABLE "Venta" ("inventarioSedeId" int, fecha timestamp, "createdAt" timestamp);
    INSERT INTO "Venta" VALUES (1,'2026-11-30','2026-12-01 04:59:59.999');
    CREATE TABLE "MovimientoInventario" (id serial,imei text,"sedeId" int,"tipoMovimiento" text,
      "createdAt" timestamp,costo float8,"estadoFinanciero" text,observacion text);
    INSERT INTO "MovimientoInventario" VALUES (1,'qa',4,'PAGO_PRESTAMO_APROBADO_LOTE','2026-12-27',550000,'PAGO',NULL);
  `);
  const sedes = [{ id: 4, nombre: "SEDE 3" }, { id: 7, nombre: "SEDE 6" }, { id: 8, nombre: "SEDE 7" }];
  const sale = (sede, at, utilidad) => ({
    sede, fecha: new Date(at), createdAt: new Date(at), utilidad, cajaOficina: 12_000, payjoy: 600_000,
  });
  const sales = [
    sale(sedes[0], "2026-12-01T04:59:59.999Z", 100),
    sale(sedes[1], "2026-12-01T05:00:00Z", 200),
    sale(sedes[2], "2027-01-01T04:59:59.999Z", 300),
    sale(sedes[0], "2027-01-01T05:00:00Z", 400),
  ];
  const list = ({ where }) => sales.filter(v => (!where.sedeId || v.sede.id === where.sedeId) &&
    (!where.fecha.gte || v.fecha >= where.fecha.gte) && v.fecha < where.fecha.lt && v.createdAt < where.createdAt.lt);
  const empty = async () => [];
  let reads = 0;
  const prisma = {
    ...raw(db),
    $transaction: (callback, options) => db.transaction(tx => {
      assert.equal(options.isolationLevel, "RepeatableRead");
      return callback({
        ...raw(tx),
        sede: { findMany: async () => { reads++; return sedes; }, findFirst: async () => null },
        venta: {
          findMany: list,
          aggregate: args => {
            const rows = list(args);
            return { _count: { id: rows.length }, _sum: { utilidad: rows.reduce((a, v) => a + v.utilidad, 0), ingreso: 0 } };
          },
        },
        inventarioSede: { findMany: async ({ where }) => (await tx.query(
          'SELECT * FROM "InventarioSede" WHERE $1::int IS NULL OR "sedeId"=$1', [where.sedeId ?? null],
        )).rows },
        cajaMovimiento: { groupBy: empty, findMany: empty }, prestamoSede: { findMany: empty },
        abonoFinanciero: { findMany: empty }, gastoCartera: { findMany: empty }, movimientoInventario: { findMany: empty },
      });
    }),
  };
  const { load } = modules(prisma, { mocks: {
    "./prisma": prisma, "@/lib/prestamos": { NOMBRE_SEDE_BODEGA: "BODEGA PRINCIPAL" },
    "@/lib/bodega-iphone-balance": { obtenerCobroIphoneParaBalance: async () => ({
      porCobrar: 0, porPagar: 0, prestamosInternos: new Set(), inventariosInternos: new Set(),
    }) },
  } });
  const { captureMonthlyReports, readMonthlyFreeze } = load("lib/monthly-report-freeze.ts");
  const { getMonthlyReportsView } = load("lib/monthly-reports-report.ts");
  const readAll = period => Promise.all([4, 7, 8, 0].map(sedeId => getMonthlyReportsView(admin, { period, sedeId })));
  const stored = async period => (await db.query(
    "SELECT * FROM dashboard_monthly_report_freezes WHERE period_key=$1", [period],
  )).rows[0];
  return { db, sedes, sales, captureMonthlyReports, readMonthlyFreeze, readAll, stored, reads: () => reads };
}

test("captura noviembre y diciembre, preserva el original y lee cada cierre sin reescribirlo tras correcciones posteriores", async t => {
  const { db, sedes, sales, captureMonthlyReports, readMonthlyFreeze, readAll, stored, reads } = await fixture(t);
  assert.equal(await readMonthlyFreeze("2026-11", 0), null);
  await assert.rejects(captureMonthlyReports("2027-01"), /abierto/);
  for (const key of ["2026-12", "2026-11"]) {
    assert.equal((await captureMonthlyReports(key)).busy, false);
    assert.equal((await stored(key)).audit.version, 2);
  }
  const nov = await readAll("2026-11");
  const dec = await readAll("2026-12");
  assert.deepEqual(nov.map(v => v.mensual.ventas), [1, 0, 0, 1]);
  assert.deepEqual(dec.map(v => v.mensual.ventas), [0, 1, 1, 2]);
  assert.equal(dec[3].mensual.utilidad, 500);
  assert.equal(dec[3].mensual.financieraLider.total, 2);
  for (const view of [nov[0], nov[3]]) {
    assert.equal(view.financiero.valorBodega, 0);
    assert.equal(view.financiero.deudaEquipos, 550_000);
    assert.equal(view.financiero.cajaDisponible, 11_000);
    assert.equal(view.totales.resultadoNeto, -539_000);
  }
  assert.equal(dec[0].financiero.deudaEquipos, 0);
  assert.equal(nov[0].cierre.commercialFrozen, true);
  assert.equal(nov[0].cierre.capturedAt, "2027-01-01T05:00:02.000Z");
  assert.equal(nov[0].cierre.revisionAt, "2027-01-01T05:00:10.000Z");

  sedes[0].nombre = "NOMBRE MODIFICADO";
  sales[0].utilidad = 1_000_000;
  sales.pop();
  sales[1].payjoy = 1;
  await db.exec('UPDATE "InventarioSede" SET costo=5000');
  for (const key of ["2026-11", "2026-12"]) assert.equal((await captureMonthlyReports(key)).busy, false);
  assert.equal(reads(), 2);
  assert.deepEqual(await readAll("2026-11"), nov);
  assert.deepEqual(await readAll("2026-12"), dec);
  assert.equal((await db.query("SELECT period_key FROM dashboard_monthly_report_freezes")).rows.length, 2);
  const old = await db.query("SELECT summary_json FROM dashboard_financial_monthly_snapshots");
  assert.deepEqual(old.rows.map(r => r.summary_json.valorBodega), [550_000, 550_000]);
});

test("repara una vez el inventario de noviembre v1, conserva la auditoría y deja intacto diciembre v1", async t => {
  const { db, sedes, sales, captureMonthlyReports, readAll, stored } = await fixture(t);
  for (const key of ["2026-11", "2026-12"]) await captureMonthlyReports(key);
  const expected = await readAll("2026-11");

  // Simulate the old freeze, with both a branch and the consolidated stock
  // incorrect. Give the original capture a timestamp distinct from the repair.
  await db.exec(`
    UPDATE dashboard_monthly_report_freezes SET audit = jsonb_set(audit, '{version}', '1');
    UPDATE dashboard_monthly_report_freezes
      SET captured_at = '2027-01-01 05:00:05+00',
          reports = jsonb_set(jsonb_set(jsonb_set(jsonb_set(
            reports, '{4,financiero,valorBodega}', '550000'), '{0,financiero,valorBodega}', '550000'),
            '{4,totales,resultadoNeto}', '11000'), '{0,totales,resultadoNeto}', '11000')
      WHERE period_key = '2026-11';
  `);
  const before = await stored("2026-11");
  const december = await stored("2026-12");
  assert.equal(before.audit.version, 1);
  assert.equal(december.audit.version, 1);
  assert.equal(before.reports[4].financiero.valorBodega, 550_000);
  assert.equal(before.reports[0].financiero.valorBodega, 550_000);

  // Newly edited live sources must not replace any frozen non-inventory data.
  sedes[0].nombre = "NOMBRE POSTERIOR";
  sales[0].utilidad = 900_000;
  sales[0].payjoy = 50;
  sales[0].cajaOficina = 90_000;
  sales.push({ ...sales[0], sede: sedes[1] });
  await db.exec(`UPDATE dashboard_financial_monthly_snapshots
    SET summary_json = jsonb_set(summary_json, '{cajaDisponible}', '999999')`);
  for (const key of ["2026-12", "2026-11"]) assert.equal((await captureMonthlyReports(key)).busy, false);
  const repaired = await stored("2026-11");
  assert.equal(repaired.audit.version, 2);
  assert.deepEqual(repaired.audit.previousFreeze.reports, before.reports);
  assert.deepEqual(repaired.audit.previousFreeze.audit, before.audit);
  assert.equal(Date.parse(repaired.audit.previousFreeze.capturedAt), before.captured_at.getTime());
  assert.deepEqual(repaired.sedes, before.sedes);
  const actual = await readAll("2026-11");
  for (const [i, view] of actual.entries()) {
    assert.deepEqual(view.mensual, expected[i].mensual);
    assert.deepEqual(view.rankings, expected[i].rankings);
    assert.deepEqual(view.financiero, expected[i].financiero);
    assert.deepEqual(view.totales, expected[i].totales);
  }
  assert.deepEqual(await stored("2026-12"), december);
  await db.exec('UPDATE "InventarioSede" SET costo=777');
  for (const key of ["2026-11", "2026-12"]) assert.equal((await captureMonthlyReports(key)).busy, false);
  assert.deepEqual(await stored("2026-11"), repaired);
  assert.deepEqual(await stored("2026-12"), december);
});
