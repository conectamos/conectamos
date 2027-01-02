import assert from "node:assert/strict";
import test from "node:test";
import { crearBaseIphone } from "./helpers/bodega-iphone-db.mjs";
import {
  ErrorCompra, comprasPorEquipo, costoContableInventario, ivaIncluidoCompra, registrarCompras, validarCompra, validarCompraEquipo,
} from "../lib/iva-compras.ts";
import { liquidarLinea } from "../lib/iva.ts";

const gravada = {
  soporte: "FV 0001", fechaAdquisicion: "2026-01-01", tratamiento: "GRAVADA",
  ivaProveedor: "190000.05", ivaDescontable: "100000,01",
};

test("el IVA incluido al 19 % redondea una vez por equipo y exige acreditar cualquier descuento", () => {
  for (const costo of [0.04, 1, 100.51, 1190000, 1700000, 1950000.99, 9999999999.99]) {
    const iva = ivaIncluidoCompra(costo);
    assert.equal(iva, liquidarLinea({ categoria: "TELEFONIA", tratamiento: "GRAVADO", porcentaje: 19 }, "QA", costo).iva);
    const datos = { ...gravada, conIva: true, ivaProveedor: iva, ivaDescontable: 0 };
    assert.equal(validarCompraEquipo(datos, costo).costoContable, costo);
    const total = { ...datos, ivaDescontable: iva };
    assert.throws(() => validarCompraEquipo(total, costo), ErrorCompra);
    const compra = validarCompraEquipo({ ...total, recuperacion: "TOTAL" }, costo);
    assert.equal(compra.costoContable, compra.base);
    assert.equal(compra.total, costo);
  }
  for (const costo of [null, -3, "1.999", 10000000000, "1.190.000"]) {
    assert.throws(() => ivaIncluidoCompra(costo), ErrorCompra);
  }
});

test("el costo contable descuenta únicamente el IVA recuperable de la factura de compra", () => {
  const parcial = validarCompra(gravada, 1190000.05);
  assert.equal(parcial.base, 1000000);
  assert.equal(parcial.ivaProveedor, 190000.05);
  assert.equal(parcial.ivaDescontable, 100000.01);
  assert.equal(parcial.costoContable, 1090000.04);
  assert.equal(validarCompra({ ...gravada, ivaDescontable: "0" }, parcial.total).costoContable, parcial.total);
  assert.equal(validarCompra({ ...gravada, ivaDescontable: gravada.ivaProveedor }, parcial.total).costoContable, parcial.base);
  for (const tratamiento of ["EXCLUIDA", "EXENTA", "NO_SUJETA"]) {
    const sinIva = validarCompra({ ...gravada, tratamiento, ivaProveedor: 0, ivaDescontable: 0 }, 810000.99);
    assert.equal(sinIva.costoContable, 810000.99);
  }
});

test("rechaza tratamiento implícito, soporte ausente, fecha inválida e IVA inconsistente", () => {
  assert.throws(() => validarCompra(undefined, 1190000), ErrorCompra);
  for (const datos of [
    { fechaAdquisicion: "2999-01-01" }, { tratamiento: "EXCLUIDA" }, { tratamiento: "OTRA" }, { soporte: " " }, { fechaAdquisicion: "2026-02-29" },
    { ivaProveedor: 0, ivaDescontable: 0 }, { ivaProveedor: -1 }, { ivaProveedor: 1190000 },
    { ivaDescontable: -1 }, { ivaDescontable: 190000.06 }, { ivaDescontable: null }, { ivaDescontable: "0.001" },
  ]) assert.throws(() => validarCompra({ ...gravada, ...datos }, 1190000), ErrorCompra);
});

test("PostgreSQL aislado conserva el costo anterior y asigna una sola compra al IMEI trasladado", async (t) => {
  const { pg, prisma, aplicarMigracion } = await crearBaseIphone(t);
  const compra = validarCompra(gravada, 1190000.05);
  const principal = { id: 11, imei: "000012345678901" };
  await pg.exec(`
    INSERT INTO "InventarioPrincipal" (id, imei, costo) VALUES (11, '000012345678901', 1190000.05);
    INSERT INTO "InventarioSede" (id, imei, costo, "sedeId") VALUES
      (1, '000012345678910', 711111.99, 2),
      (2, '000012345678912', 1190000.05, 2),
      (3, '000012345678901', 1190000.05, 3);
  `);
  await aplicarMigracion();
  assert.equal(await costoContableInventario(prisma, 1, 711111.99), 711111.99);
  assert.equal((await comprasPorEquipo(prisma, "SEDE", [1])).has(1), false);
  await assert.rejects(pg.exec('UPDATE "InventarioSede" SET costo = 100 WHERE id = 1'));
  await prisma.$transaction(async tx => {
    await registrarCompras(tx, {
      origen: "PRINCIPAL", equipos: [principal], proveedor: "Mayorista", compra, usuarioId: 1,
    });
    await registrarCompras(tx, {
      origen: "SEDE", equipos: [{ id: 2, imei: "000012345678912" }], proveedor: "Mayorista", compra, usuarioId: 2, sedeId: 2,
    });
    await tx.$executeRaw`UPDATE "InventarioSede" d SET "ivaCompraId" = p."ivaCompraId"
      FROM "InventarioPrincipal" p WHERE p.id = 11 AND d.id = 3`;
  });
  const sede = await comprasPorEquipo(prisma, "SEDE", [1, 2, 3]);
  assert.equal(sede.size, 2);
  await assert.rejects(prisma.$transaction(tx => registrarCompras(tx, {
    origen: "SEDE", equipos: [{ id: 3, imei: principal.imei }], usuarioId: 1, sedeId: 3,
    proveedor: "MAYORISTA", compra: { ...compra, soporte: compra.soporte.toLowerCase() },
  })), /Ya existe una adquisición/);
  assert.deepEqual(sede.get(3), compra);
  assert.deepEqual((await comprasPorEquipo(prisma, "PRINCIPAL", [11])).get(11), compra);
  assert.equal(await costoContableInventario(prisma, 3, 1190000.05), 1090000.04);
  assert.equal(await costoContableInventario(prisma, 2, 1190000.05), 1090000.04);
  await assert.rejects(pg.exec('UPDATE "InventarioPrincipal" SET costo = 555555 WHERE id = 11'));
  await assert.rejects(pg.exec('UPDATE "InventarioSede" SET "ivaCompraId" = NULL WHERE id = 3'));
  await assert.rejects(pg.exec('DELETE FROM "IvaCompra"'));
  await assert.rejects(pg.exec('UPDATE "IvaCompra" SET "ivaDescontable" = 0'));
  await pg.exec('DELETE FROM "InventarioSede" WHERE id = 3');
  assert.equal((await pg.query('SELECT COUNT(*)::int AS cantidad FROM "IvaCompra"')).rows[0].cantidad, 2);
  assert.equal((await pg.query('SELECT costo FROM "InventarioSede" WHERE id = 1')).rows[0].costo, 711111.99);
});
