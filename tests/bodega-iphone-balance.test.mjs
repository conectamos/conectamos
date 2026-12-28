import assert from "node:assert/strict";
import test from "node:test";
import { crearBaseIphone, iphoneAdmin, iphoneOperadorSede } from "./helpers/bodega-iphone-db.mjs";

test("el balance consolida saldos internos y reconoce el cobro de la bodega desde el envío directo", async (t) => {
  const { load, pg, prisma } = await crearBaseIphone(t);
  await pg.exec(`
    INSERT INTO "BodegaIphoneEquipo" (imei, referencia, capacidad, condicion, color, costo, "fechaIngreso", "creadoPorId", "creadoPor")
    VALUES ('012345678900001', 'iPhone 15', '128 GB', 'NUEVO', 'Verde', 1800000, '2026-12-01', 1, 'QA');
    INSERT INTO "InventarioSede" (imei, costo, "sedeId", "deboA", "estadoFinanciero")
    VALUES ('012345678900002', 900000, 2, 'IPHONE ANGIE', 'DEUDA');
  `);
  const { enviarIphones, procesarPrestamoIphone } = load("lib/bodega-iphone-logistica.ts");
  const { obtenerCobroIphoneParaBalance } = load("lib/bodega-iphone-balance.ts");
  const cobertura = () => obtenerCobroIphoneParaBalance(prisma, 1);
  assert.equal((await cobertura()).porCobrar, 0);

  const { prestamoIds: [id] } = await enviarIphones([1], 2, iphoneAdmin);
  assert.equal((await cobertura()).porCobrar, 1_800_000);
  const fechaEvento = async (tipo) => {
    const { rows: [evento] } = await pg.query('SELECT "createdAt" FROM "BodegaIphoneEvento" WHERE tipo = $1', [tipo]);
    return new Date(evento.createdAt).getTime();
  };
  const recepcion = await fechaEvento("PRESTAMO_RECIBIDO");
  assert.equal(recepcion, await fechaEvento("ENVIO"));
  const consolidado = await obtenerCobroIphoneParaBalance(prisma, null);
  const sedeDeudora = await obtenerCobroIphoneParaBalance(prisma, 2);
  assert.deepEqual([...consolidado.inventariosInternos], [2]);
  assert.deepEqual([...consolidado.prestamosInternos], [id]);
  assert.equal(consolidado.porCobrar, 0);
  assert.equal(consolidado.porPagar, 0);
  assert.deepEqual([...sedeDeudora.inventariosInternos], [2]);
  assert.equal(sedeDeudora.porCobrar, 0);
  assert.equal(sedeDeudora.porPagar, 1_800_000);
  assert.equal((await cobertura()).porCobrar, 1_800_000);
  assert.equal((await obtenerCobroIphoneParaBalance(prisma, 1, new Date(recepcion - 1))).porCobrar, 0);

  await pg.query('UPDATE "InventarioSede" SET "deboA" = $1 WHERE id = $2', [" proveedor  iPhone Angie ", 2]);
  assert.equal((await cobertura()).porCobrar, 1_800_000);
  assert.equal((await obtenerCobroIphoneParaBalance(prisma, 2)).porPagar, 1_800_000);
  await pg.query('UPDATE "InventarioSede" SET "deboA" = $1 WHERE id = $2', ["IPHONE ANGIE", 2]);

  await procesarPrestamoIphone(id, "SOLICITAR_DEVOLUCION", iphoneOperadorSede);
  assert.equal((await cobertura()).porCobrar, 1_800_000);
  assert.equal((await obtenerCobroIphoneParaBalance(prisma, 2)).porPagar, 1_800_000);
  await procesarPrestamoIphone(id, "DEVOLVER", iphoneAdmin);
  const devolucion = await fechaEvento("PRESTAMO_DEVUELTO");
  assert.equal((await cobertura()).porCobrar, 0);
  assert.equal((await obtenerCobroIphoneParaBalance(prisma, 1, new Date(recepcion + 1))).porCobrar, 1_800_000);
  assert.equal((await obtenerCobroIphoneParaBalance(prisma, 1, new Date(devolucion + 1))).porCobrar, 0);
  assert.equal((await obtenerCobroIphoneParaBalance(prisma, 2, new Date(recepcion + 1))).porPagar, 1_800_000);
  assert.equal((await obtenerCobroIphoneParaBalance(prisma, 2, new Date(devolucion + 1))).porPagar, 0);
});
