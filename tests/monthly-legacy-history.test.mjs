import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "./invoice-payments-test-helpers.mjs";

test("el histórico respeta el periodo de cada préstamo, separa devoluciones y ediciones, y señala ventas modificadas", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    SET TIME ZONE 'America/Bogota';
    CREATE TABLE "Venta" ("sedeId" int, fecha timestamp, "createdAt" timestamp, "updatedAt" timestamp);
    INSERT INTO "Venta" VALUES
      (4,'2026-10-25','2026-10-25','2026-11-01 05:00'),
      (4,'2026-10-30','2026-11-01 05:00','2026-11-01 05:00'),
      (8,'2026-10-20','2026-10-20','2026-11-01 04:59:59.999'),
      (8,'2026-11-01 05:00','2026-11-01 05:00','2026-11-01 05:00');
    CREATE TABLE "PrestamoSede" (id int,imei text,estado text,costo float8,"sedeOrigenId" int,
      "sedeDestinoId" int,"createdAt" timestamp,"updatedAt" timestamp,"fechaAprobacionPago" timestamp);
    INSERT INTO "PrestamoSede" VALUES
      (1,'a','CANCELADO',350,1,4,'2026-10-01','2026-11-03',NULL),
      (2,'b','PAGADO',490,1,8,'2026-10-04','2026-12-01','2026-12-01'),
      (3,'c','DEVUELTO',240,4,8,'2026-10-10','2026-11-10',NULL),
      (4,'d','CANCELADO',150,4,8,'2026-10-10','2026-11-05',NULL),
      (5,'e','CANCELADO',570,4,8,'2026-10-12','2026-10-20',NULL),
      (6,'f','PAGADO',650,1,4,'2026-10-13','2026-11-10','2026-10-30');
    CREATE TABLE "MovimientoInventario" (id serial,imei text,"sedeId" int,"tipoMovimiento" text,
      "createdAt" timestamp,costo float8,"estadoFinanciero" text);
    INSERT INTO "MovimientoInventario" (imei,"sedeId","tipoMovimiento","createdAt",costo,"estadoFinanciero") VALUES
      ('a',4,'SALIDA_PRINCIPAL_A_SEDE','2026-10-01',350,'DEUDA'),
      ('a',1,'CORRECCION_RETORNO_PRINCIPAL','2026-11-03',350,'PAGO'),
      ('a',4,'SALIDA_PRINCIPAL_A_SEDE','2026-11-06',650,'DEUDA'),
      ('b',8,'SALIDA_PRINCIPAL_A_SEDE','2026-10-04',500,'DEUDA'),
      ('b',NULL,'EDICION_PRINCIPAL','2026-10-29',530,NULL),
      ('b',NULL,'EDICION_PRINCIPAL','2026-11-02',490,NULL),
      ('c',8,'PRESTAMO_RECIBIDO','2026-10-14',240,'DEUDA'),
      ('c',8,'PRESTAMO_DEVUELTO_SALIDA','2026-11-10',240,'PAGO');
  `);
  const tx = { async $queryRaw(parts,...values) {
    return (await db.query(parts.reduce((sql,p,i) => sql+(i ? "$"+i : "")+p, ""), values)).rows;
  }};
  const { commercialChanges, loanHistory } = modules({}).load("lib/monthly-legacy-history.ts");
  const cut = new Date("2026-11-01T05:00:00Z");
  assert.deepEqual(await commercialChanges(tx,new Date("2026-10-01T05:00:00Z"),cut), [
    { sede:4, edited:1, late:1 },
  ]);
  assert.deepEqual(await loanHistory(tx, cut), [
    { origin:1, restored:1, repriced:1, delta:390, uncertain:0 },
    { origin:4, restored:1, repriced:0, delta:240, uncertain:1 },
  ]);
});
