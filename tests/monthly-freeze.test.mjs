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
    CREATE TABLE "Sede" (id int PRIMARY KEY, nombre text);
    INSERT INTO "Sede" VALUES (4,'SEDE 3'),(7,'BODEGA PRINCIPAL'),(8,'SEDE 7');
    CREATE TABLE "PrestamoSede" (id int PRIMARY KEY, imei text, estado text, costo float8,
      "sedeOrigenId" int, "sedeDestinoId" int, "createdAt" timestamp, "updatedAt" timestamp, "fechaAprobacionPago" timestamp);
    CREATE TABLE "InventarioSede" (id int, imei text, "sedeId" int, "estadoActual" text, "estadoAnterior" text,
      "estadoFinanciero" text, costo float8, "createdAt" timestamp, "fechaMovimiento" timestamp, "updatedAt" timestamp);
    INSERT INTO "InventarioSede" VALUES
      (1,'qa',4,'VENDIDO','BODEGA','PAGO',550000,'2026-11-01','2026-12-27','2026-12-27');
    CREATE TABLE "Venta" ("inventarioSedeId" int, fecha timestamp, "createdAt" timestamp, "updatedAt" timestamp, "sedeId" int);
    INSERT INTO "Venta" VALUES (1,'2026-11-30','2026-12-01 04:59:59.999','2026-12-01 04:59:59.999',4);
    CREATE TABLE "MovimientoInventario" (id serial,imei text,"sedeId" int,"tipoMovimiento" text,
      "createdAt" timestamp,costo float8,"estadoFinanciero" text,observacion text);
    INSERT INTO "MovimientoInventario" VALUES (1,'qa',4,'PAGO_PRESTAMO_APROBADO_LOTE','2026-12-27',550000,'PAGO',NULL);
  `);
  const sedes = (await db.query('SELECT id,nombre FROM "Sede" ORDER BY id')).rows;
  const sale = (sede, at, utilidad) => ({
    sede, fecha: new Date(at), createdAt: new Date(at), utilidad, cajaOficina: 12_000, payjoy: 600_000,
  });
  const sales = [
    sale(sedes[0], "2026-12-01T04:59:59.999Z", 100),
    sale(sedes[1], "2026-12-01T05:00:00Z", 200),
    sale(sedes[2], "2027-01-01T04:59:59.999Z", 300),
    sale(sedes[0], "2027-01-01T05:00:00Z", 400),
  ];
  const movements = [];
  const list = ({ where }) => sales.filter(v => (!where.sedeId || v.sede.id === where.sedeId || where.sedeId.in?.includes(v.sede.id)) &&
    (!where.fecha.gte || v.fecha >= where.fecha.gte) && v.fecha < where.fecha.lt && v.createdAt < where.createdAt.lt);
  const empty = async () => [];
  let reads = 0;
  const prisma = {
    ...raw(db),
    $transaction: (callback, options) => db.transaction(tx => {
      assert.equal(options.isolationLevel, "RepeatableRead");
      return callback({
        ...raw(tx),
        sede: {
          findMany: async ({ where }) => {
            reads++;
            if (where.soloInventarioPorCobrar) return sedes.filter(s => s.soloInventarioPorCobrar).map(({ id }) => ({ id }));
            return sedes.map(({ id, nombre }) => ({ id, nombre }));
          },
          findUnique: async ({ where }) => sedes.find(s => s.id === where.id) ?? null,
          findFirst: async ({ where }) => sedes.find(s => s.nombre === where.nombre.equals) ?? null,
        },
        venta: {
          findMany: list,
          aggregate: args => {
            const rows = list(args);
            return { _count: { id: rows.length }, _sum: {
              utilidad: rows.reduce((a, v) => a + v.utilidad, 0), ingreso: 0,
              cajaOficina: rows.reduce((a, v) => a + v.cajaOficina, 0),
            } };
          },
        },
        inventarioSede: { findMany: async ({ where }) => (await tx.query(
          'SELECT * FROM "InventarioSede" WHERE ($1::int IS NULL OR "sedeId"=$1) AND "createdAt"<$2',
          [where.sedeId ?? null, where.createdAt.lt],
        )).rows },
        cajaMovimiento: {
          groupBy: async ({ where }) => !where.sedeId?.in ? [] : where.tipo.in.map(tipo => ({
            tipo, _sum: { valor: movements.filter(m => m.tipo === tipo && where.sedeId.in.includes(m.sedeId) &&
              m.createdAt < where.createdAt.lt && m.concepto !== where.NOT.concepto)
              .reduce((sum, m) => sum + m.valor, 0) },
          })),
          findMany: empty,
        },
        prestamoSede: { findMany: empty },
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
  return { db, sedes, sales, sale, movements, captureMonthlyReports, readMonthlyFreeze, readAll, stored, reads: () => reads };
}

test("reconstruye abril a junio sin respaldos, rechaza marzo y respeta el corte de Bogotá en ventas y caja", async t => {
  const { db, sedes, sales, sale, captureMonthlyReports, readMonthlyFreeze, readAll, stored } = await fixture(t);
  await assert.rejects(captureMonthlyReports("2026-03"), /inválido/);
  await assert.rejects(readAll("2026-03"), /historial/);
  assert.equal(await readMonthlyFreeze("2026-04", 0), null);
  await assert.rejects(readAll("2026-04"), /guardado/);
  await db.exec(`INSERT INTO "Venta" VALUES
    (NULL,'2026-06-21','2026-07-01 05:00','2026-07-01 05:00',4),
    (NULL,'2026-07-01 04:59:59.999','2026-07-01 04:59:59.999','2026-07-01 05:00',8)`);
  sales.push(
    sale(sedes[0], "2026-05-01T04:59:59.999Z", 100),
    sale(sedes[1], "2026-05-01T05:00:00Z", 200),
    sale(sedes[2], "2026-07-01T04:59:59.999Z", 300),
    { ...sale(sedes[0], "2026-06-21T14:00:00Z", 400), createdAt: new Date("2026-07-01T05:00:00Z") },
  );
  for (const [i, key] of ["2026-04", "2026-05", "2026-06"].entries()) {
    assert.equal((await captureMonthlyReports(key)).busy, false);
    const all = await readAll(key);
    assert.deepEqual(all.map(v => v.mensual.ventas), [+(i === 0), +(i === 1), +(i === 2), 1]);
    assert.equal(all[3].mensual.utilidad, 100 * (i + 1));
    assert.equal(all[3].financiero.cajaDisponible, 12_000 * (i + 1));
    assert.equal(all[3].financiero.valorBodega, 0);
    assert.equal((await stored(key)).audit.previous, 0);
    for (const view of all) {
      assert.equal(view.cierre.reconstructed, true);
      assert.equal(view.cierre.commercialFrozen, true);
      assert.ok(!view.cierre.preservedBalance);
    }
  }
  assert.equal(await stored("2026-03"), undefined);
  assert.deepEqual((await stored("2026-06")).audit.legacy.changes, [
    { sede: 4, edited: 0, late: 1 }, { sede: 8, edited: 1, late: 0 },
  ]);
  assert.deepEqual((await readAll("2026-06")).map(v => v.cierre.needsReview), [true, false, true, true]);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM dashboard_financial_monthly_snapshots")).rows[0].n, 2);
});

test("julio conserva tres balances anteriores al corte y reconstruye aparte el consolidado sin respaldo", async t => {
  const { db, sedes, captureMonthlyReports, readMonthlyFreeze, stored } = await fixture(t);
  sedes[1].nombre = "SEDE 6";
  await db.exec(`UPDATE "Sede" SET nombre='SEDE 6' WHERE id=7`);
  const captured = "2026-08-01T04:50:31.000Z";
  const cutoff = "2026-08-01T05:00:00.000Z";
  const balances = [
    [4, 100_182_332, 66_950_941, 538_660_000, 874_310_477.4, 4_390_000, 1_335_000, 71_055_000, 273_591_552, 33_530_000, 328_052_198.4],
    [7, 88_526_098, 82_123_300, 713_355_000, 1_234_296_394.82, 15_507_000, 2_840_000, 64_255_000, -70_046_617, 29_775_000, 837_320_409.82],
    [8, 73_475_514, 66_554_500, 358_760_000, 571_350_647.06, 900_000, 330_000, 87_160_000, 6_179_970, 36_740_000, 469_110_691.06],
  ];
  for (const [scope, cash, transfers, deudaEquipos, credits, valorPendiente, valorGarantia,
    valorBodega, totalGastosCartera, prestamosPorCobrar] of balances) {
    const summary = {
      cajaGeneralVentas: cash, saldoCaja: 0, cajaDisponible: cash,
      transferenciasVentas: transfers, abonosTransferencia: 0, saldoTransferencias: transfers, deudaEquipos,
      financieras: { "TOTAL CIERRE JULIO 2026": credits }, valorPendiente, valorGarantia, valorBodega,
      totalGastosCartera, prestamosPorCobrar,
    };
    await db.query("INSERT INTO dashboard_financial_monthly_snapshots VALUES ('2026-07',$1,$2,$3,$4)",
      [cutoff, scope, captured, JSON.stringify(summary)]);
  }
  await captureMonthlyReports("2026-07");
  assert.equal((await stored("2026-07")).audit.previous, 3);
  for (const row of balances) {
    const report = await readMonthlyFreeze("2026-07", row[0]);
    assert.equal(report.cierre.fechaCorte, cutoff);
    assert.equal(report.cierre.capturedAt, captured);
    assert.equal(report.cierre.preservedBalance, true);
    assert.equal(report.financiero.valorBodega, row[7]);
    assert.equal(report.financiero.totalGastosCartera, row[8]);
    assert.equal(report.financiero.financieras["TOTAL CIERRE JULIO 2026"], row[4]);
    assert.ok(Math.abs(report.totales.resultadoNeto - row[10]) < 0.005);
  }
  const all = await readMonthlyFreeze("2026-07", 0);
  assert.ok(!all.cierre.preservedBalance);
  assert.equal(all.cierre.reconstructed, true);
  assert.equal(all.cierre.needsReview, true);
});

test("octubre copia el balance entero con la política de caja vigente una sola vez y deja intactos los cierres posteriores", async t => {
  const { db, sedes, sales, sale, movements, captureMonthlyReports, readMonthlyFreeze, readAll, stored, reads } = await fixture(t);
  const later = ["2026-11", "2026-12"];
  for (const key of later) await captureMonthlyReports(key);
  const savedLater = await Promise.all(later.map(stored));
  const cutoff = "2026-11-01T05:00:00.000Z";
  const captured = "2026-11-01T05:10:11.000Z";
  const before = "2026-11-01T04:59:59.999Z";
  sedes[2].soloInventarioPorCobrar = true;
  sales.push(sale(sedes[2], before, 100), sale(sedes[2], cutoff, 200));
  const expense = { tipo: "EGRESO", valor: 19_000, sedeId: 8, concepto: "PAGO DEUDA INVENTARIO" };
  movements.push({ ...expense, createdAt: new Date(before) }, { ...expense, createdAt: new Date(cutoff) });
  const original = {
    cajaGeneralVentas: 100_000, saldoCaja: 20_000, cajaDisponible: 120_000,
    transferenciasVentas: 21_000, abonosTransferencia: 3_000, saldoTransferencias: 18_000,
    financieras: { PAYJOY: 502_123.75, ADDI: 30_000 }, deudaEquipos: 110_000, valorPendiente: 21_000,
    valorGarantia: 18_000, valorBodega: 700_000, totalGastosCartera: -20_000, prestamosPorCobrar: 12_000,
  };
  const cash = { cajaGeneralVentas: 12_000, saldoCaja: -19_000, cajaDisponible: -7_000 };
  for (const [scope, summary] of [[4, original], [8, cash], [0, {
    ...original, cajaGeneralVentas: 112_000, saldoCaja: 1_000, cajaDisponible: 113_000,
  }]]) {
    await db.query("INSERT INTO dashboard_financial_monthly_snapshots VALUES ('2026-10',$1,$2,$3,$4)",
      [cutoff, scope, captured, JSON.stringify(summary)]);
  }
  const legacy = async () => (await db.query("SELECT * FROM dashboard_financial_monthly_snapshots ORDER BY period_key,sede_scope")).rows;
  const old = await legacy();
  await captureMonthlyReports("2026-10");
  const frozen = await stored("2026-10");
  assert.deepEqual(frozen.audit.legacy.missing, [7]);
  assert.deepEqual(frozen.audit.legacy.cashPolicy, { 0: 7_000, 4: 0, 8: 7_000 });
  const views = await readAll("2026-10");
  assert.deepEqual(views.map(v => v.mensual.ventas), [0, 0, 1, 1]);
  for (const view of [views[0], views[3]]) {
    assert.deepEqual(view.financiero, original);
    assert.equal(view.cierre.preservedBalance, true);
    assert.equal(view.cierre.capturedAt, captured);
  }
  assert.ok(!views[1].cierre.preservedBalance);
  assert.equal(views[2].cierre.preservedBalance, true);
  for (const field of Object.keys(cash)) assert.equal(views[2].financiero[field], 0);
  assert.deepEqual(await legacy(), old);
  const readsAtFreeze = reads();
  sedes[2].soloInventarioPorCobrar = false;
  sales.length = 0;
  movements.length = 0;
  await db.exec(`UPDATE dashboard_financial_monthly_snapshots SET summary_json='{}' WHERE period_key='2026-10'`);
  await captureMonthlyReports("2026-10");
  assert.deepEqual(await readAll("2026-10"), views);
  assert.deepEqual(await stored("2026-10"), frozen);
  assert.equal(await readMonthlyFreeze("2026-10", 999), null);
  assert.equal(reads(), readsAtFreeze);
  assert.deepEqual(await Promise.all(later.map(stored)), savedLater);
});

test("captura noviembre y diciembre, preserva el original y lee cada cierre sin reescribirlo tras correcciones posteriores", async t => {
  const { db, sedes, sales, captureMonthlyReports, readMonthlyFreeze, readAll, stored, reads } = await fixture(t);
  assert.equal(await readMonthlyFreeze("2026-11", 0), null);
  await assert.rejects(captureMonthlyReports("2027-01"), /abierto/);
  for (const key of ["2026-12", "2026-11"]) {
    assert.equal((await captureMonthlyReports(key)).busy, false);
    assert.equal((await stored(key)).audit.version, 3);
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

const maintenance = { repairNovember2026: true };

test("preserva noviembre v1 por defecto y solo repara su inventario en mantenimiento, sin alterar diciembre v1", async t => {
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
  assert.deepEqual(await stored("2026-11"), before);
  assert.deepEqual(await stored("2026-12"), december);
  for (const key of ["2026-12", "2026-11"]) assert.equal((await captureMonthlyReports(key, maintenance)).busy, false);
  const repaired = await stored("2026-11");
  assert.equal(repaired.audit.version, 3);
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
  for (const key of ["2026-11", "2026-12"]) assert.equal((await captureMonthlyReports(key, maintenance)).busy, false);
  assert.deepEqual(await stored("2026-11"), repaired);
  assert.deepEqual(await stored("2026-12"), december);
});

test("preserva noviembre v2 por defecto y solo en mantenimiento recupera una vez el préstamo cancelado en diciembre", async t => {
  const { db, sales, captureMonthlyReports, stored, readAll } = await fixture(t);
  await db.exec(`
    INSERT INTO "PrestamoSede" VALUES
      (1,'qa-retorno','CANCELADO',100000,7,4,'2026-11-20 14:00','2026-12-05 14:00',NULL);
    INSERT INTO "MovimientoInventario" VALUES
      (2,'qa-retorno',4,'SALIDA_PRINCIPAL_A_SEDE','2026-11-20 14:00',100000,'DEUDA',NULL),
      (3,'qa-retorno',7,'CORRECCION_RETORNO_PRINCIPAL','2026-12-05 14:00',100000,'PAGO',NULL);
    UPDATE dashboard_financial_monthly_snapshots
      SET summary_json = jsonb_set(summary_json, '{prestamosPorCobrar}', '100000')
      WHERE period_key='2026-11' AND sede_scope=0;
  `);
  await captureMonthlyReports("2026-11");
  // The v2 consolidated balance already counted the loan. The original
  // branch computation missed it because its status had changed by then.
  await db.exec(`
    UPDATE dashboard_monthly_report_freezes
      SET captured_at = '2027-01-01 05:00:06+00',
          audit = jsonb_set(audit, '{version}', '2'),
          reports = jsonb_set(jsonb_set(jsonb_set(reports,
            '{7,financiero,prestamosPorCobrar}', '0'), '{7,totales,activos}', '0'),
            '{7,totales,resultadoNeto}', '0')
      WHERE period_key='2026-11';
  `);
  const before = await stored("2026-11");
  assert.equal(before.audit.version, 2);
  assert.equal(before.reports[0].financiero.prestamosPorCobrar, 100_000);
  assert.equal(before.reports[7].financiero.prestamosPorCobrar, 0);
  sales[0].utilidad = 10_000;
  sales[0].cajaOficina = 90_000;
  await db.exec('UPDATE "InventarioSede" SET costo=777');
  assert.equal((await captureMonthlyReports("2026-11")).busy, false);
  assert.deepEqual(await stored("2026-11"), before);
  assert.equal((await captureMonthlyReports("2026-11", maintenance)).busy, false);
  const repaired = await stored("2026-11");
  assert.equal(repaired.audit.version, 3);
  assert.deepEqual(repaired.audit.previousFreeze.reports, before.reports);
  assert.deepEqual(repaired.audit.previousFreeze.audit, before.audit);
  assert.equal(Date.parse(repaired.audit.previousFreeze.capturedAt), before.captured_at.getTime());
  for (const scope of [0, 4, 7, 8]) {
    const { financiero, totales, mensual, rankings } = before.reports[scope];
    const diff = scope === 7 ? 100_000 : 0;
    const result = repaired.reports[scope];
    assert.deepEqual(result.financiero, { ...financiero, prestamosPorCobrar: financiero.prestamosPorCobrar + diff });
    assert.deepEqual(result.totales, { ...totales, activos: totales.activos + diff, resultadoNeto: totales.resultadoNeto + diff });
    assert.deepEqual(result.mensual, mensual);
    assert.deepEqual(result.rankings, rankings);
  }
  const views = await readAll("2026-11");
  assert.deepEqual(views.map(v => v.financiero.prestamosPorCobrar), [0, 100_000, 0, 100_000]);
  await captureMonthlyReports("2026-11", maintenance);
  assert.deepEqual(await stored("2026-11"), repaired);
});

test("restaura solo el cambio de costo comprobado y deja una diferencia sin soporte en revisión", async t => {
  const { db, captureMonthlyReports, stored } = await fixture(t);
  await captureMonthlyReports("2026-11");
  await db.exec(`
    INSERT INTO "PrestamoSede" VALUES
      (2,'qa-costo','PAGADO',460000,7,4,'2026-11-20','2026-12-27','2026-12-27');
    INSERT INTO "MovimientoInventario" VALUES
      (4,'qa-costo',4,'SALIDA_PRINCIPAL_A_SEDE','2026-11-20',480000,'DEUDA',NULL),
      (5,'qa-costo',NULL,'EDICION_PRINCIPAL','2026-12-08',460000,NULL,NULL);
  `);
  for (const globalAmount of [490000,480000]) {
    await db.query(`
      UPDATE dashboard_monthly_report_freezes
      SET audit = '{"version":2}', reports=jsonb_set(jsonb_set(jsonb_set(reports,
        '{7,financiero,prestamosPorCobrar}', '460000'), '{0,needsReview}', 'false'),
        '{0,financiero,prestamosPorCobrar}', to_jsonb($1::int))
      WHERE period_key='2026-11'
    `, [globalAmount]);
    await captureMonthlyReports("2026-11", maintenance);
    const { reports, audit } = await stored("2026-11");
    assert.equal(reports[0].financiero.prestamosPorCobrar, globalAmount);
    assert.equal(reports[0].needsReview, globalAmount !== 480000);
    assert.equal(reports[7].financiero.prestamosPorCobrar, globalAmount === 480000 ? 480000 : 460000);
    if (globalAmount === 480000) assert.equal(audit.warehouseLoans.repriced, 20000);
  }
});
