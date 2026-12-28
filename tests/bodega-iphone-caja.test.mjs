import assert from "node:assert/strict";
import test from "node:test";
import { crearBaseIphone } from "./helpers/bodega-iphone-db.mjs";

test("la caja de Bodega iPhone suma ingresos y egresos exactos, permite saldo negativo y limita únicamente el historial", async (t) => {
  const db = await crearBaseIphone(t, { aplicarMigracion: false });
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" ADD COLUMN "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  const { obtenerCajaIphone } = db.load("lib/bodega-iphone-caja.ts");
  assert.deepEqual(await obtenerCajaIphone(), { ingresos: 0, egresos: 0, saldo: 0, cantidad: 0, movimientos: [] });

  await db.pg.exec(`
    INSERT INTO "CajaMovimiento" (tipo, concepto, valor, descripcion, "sedeId", "createdAt") VALUES
      ('EGRESO', 'EGRESO BODEGA IPHONE', 100.25, 'Pago proveedor', 1, '2027-01-05T10:00:00Z'),
      ('EGRESO', 'PAGO IPHONE ANGIE', 3000, 'Histórico de sede', 2, '2027-01-05T10:00:00Z'),
      ('EGRESO', 'INGRESO BODEGA IPHONE', 4000, 'Concepto cruzado', 1, '2027-01-05T10:00:00Z'),
      ('INGRESO', 'EGRESO BODEGA IPHONE', 5000, 'Concepto cruzado', 1, '2027-01-05T10:00:00Z'),
      ('EGRESO', 'egreso bodega iphone', 6000, 'Otro concepto', 1, '2027-01-05T10:00:00Z');
  `);
  const soloEgreso = await obtenerCajaIphone();
  assert.deepEqual(soloEgreso, {
    ingresos: 0, egresos: 100.25, saldo: -100.25, cantidad: 1,
    movimientos: [{ id: 1, fecha: "2027-01-05T10:00:00.000Z", tipo: "EGRESO", valor: 100.25, descripcion: "Pago proveedor" }],
  });

  await db.pg.exec(`
    INSERT INTO "CajaMovimiento" (tipo, concepto, valor, descripcion, "sedeId", "createdAt")
    SELECT 'INGRESO', 'INGRESO BODEGA IPHONE', 0.1, 'Ingreso ' || n, 1, '2027-01-04T10:00:00Z'
    FROM generate_series(1, 35) AS n;
  `);
  const caja = await obtenerCajaIphone();
  assert.equal(caja.ingresos, 3.5);
  assert.equal(caja.egresos, 100.25);
  assert.equal(caja.saldo, -96.75);
  assert.equal(caja.cantidad, 36);
  assert.equal(caja.movimientos.length, 30);
  assert.equal(caja.movimientos[0].tipo, "EGRESO");
  assert.equal(caja.movimientos[1].descripcion, "Ingreso 35");
  assert.equal(caja.movimientos.at(-1).descripcion, "Ingreso 7");
  assert.ok(caja.movimientos.slice(1).every((item) => item.tipo === "INGRESO"));
});
