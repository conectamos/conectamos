import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { prismaPGlite } from "./helpers/bodega-iphone-db.mjs";
import { modules } from "./invoice-payments-test-helpers.mjs";

export { prismaPGlite };

// Las tablas pertenecen a la misma base en memoria usada para venta y cierre.
// La sede de venta y la Bodega Principal (99) las crea el escenario completo.
export async function prepararCompras(pg) {
  assert.ok(pg instanceof PGlite);
  await pg.exec(`
    CREATE TABLE "InventarioPrincipal" (
      id serial PRIMARY KEY, imei text UNIQUE NOT NULL, referencia text NOT NULL,
      "tipoProducto" text NOT NULL DEFAULT 'TELEFONIA', color text, costo float8 NOT NULL,
      "numeroFactura" text, distribuidor text, estado text NOT NULL DEFAULT 'BODEGA',
      "sedeDestinoId" int REFERENCES "Sede"(id), "estadoCobro" text, "fechaEnvio" timestamp, observacion text,
      "createdAt" timestamp DEFAULT now(), "updatedAt" timestamp DEFAULT now()
    );
    CREATE TABLE "InventarioSede" (
      id serial PRIMARY KEY, imei text NOT NULL, referencia text NOT NULL, "tipoProducto" text NOT NULL,
      color text, costo float8 NOT NULL, distribuidor text, "sedeId" int NOT NULL REFERENCES "Sede"(id),
      "deboA" text, "estadoFinanciero" text NOT NULL, origen text NOT NULL,
      "inventarioPrincipalId" int REFERENCES "InventarioPrincipal"(id), "estadoActual" text NOT NULL DEFAULT 'BODEGA',
      "estadoAnterior" text, "fechaMovimiento" timestamp, observacion text,
      "createdAt" timestamp DEFAULT now(), "updatedAt" timestamp DEFAULT now()
    );
    CREATE TABLE "PrestamoSede" (
      id serial PRIMARY KEY, imei text NOT NULL, referencia text NOT NULL, color text, costo float8 NOT NULL,
      "sedeOrigenId" int NOT NULL, "sedeDestinoId" int NOT NULL, estado text NOT NULL,
      "montoPago" float8, "fechaSolicitudPago" timestamp, "fechaAprobacionPago" timestamp,
      "createdAt" timestamp DEFAULT now(), "updatedAt" timestamp DEFAULT now()
    );
    CREATE TABLE "MovimientoInventario" (
      id serial PRIMARY KEY, imei text NOT NULL, "tipoMovimiento" text NOT NULL, referencia text,
      color text, costo float8, "sedeId" int, "deboA" text, "estadoFinanciero" text, origen text,
      observacion text, "createdAt" timestamp DEFAULT now(), "updatedAt" timestamp DEFAULT now()
    );
    CREATE TABLE "BodegaIphoneEquipo" (
      id serial PRIMARY KEY, imei text, costo float8, archivado boolean DEFAULT false, "createdAt" timestamp DEFAULT now()
    );
    CREATE TABLE "BodegaIphoneTraslado" ("equipoId" int, estado text);
  `);
  await pg.exec(readFileSync(new URL("../scripts/apply-iva-compras.sql", import.meta.url), "utf8"));
}

function rutasBodega(pg, referencia) {
  const db = prismaPGlite(pg);
  const prisma = {
    ...db,
    $transaction: fn => db.$transaction(tx => {
      // La ruta de alta usa creación por lote. Las filas y su reserva se
      // escriben en la misma transacción PostgreSQL, incluso en los reintentos.
      tx.inventarioPrincipal.createManyAndReturn = ({ data, select }) =>
        Promise.all(data.map(fila => tx.inventarioPrincipal.create({ data: fila, select })));
      tx.movimientoInventario.createMany = async ({ data }) => {
        for (const fila of data) await tx.movimientoInventario.create({ data: fila });
        return { count: data.length };
      };
      return fn(tx);
    }),
  };
  const referencias = modules(prisma).load("lib/inventory-references.ts");
  const { load } = modules(prisma, {
    session: { id: 52, usuario: "bodega-qa", sedeId: 99, rolNombre: "BODEGA", perfilTipo: null },
    mocks: {
      "next/server": { NextResponse: Response },
      "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
      "@/lib/inventory-references": {
        ...referencias,
        buscarReferenciaInventarioActiva: async nombre => nombre === referencia ? { nombre } : null,
      },
    },
  });
  const ingreso = load("app/api/inventario-principal/route.ts");
  const despacho = load("app/api/inventario-principal/enviar-a-sede/route.ts");
  return { db, ingreso, despacho, compras: load("lib/iva-compras.ts") };
}

async function invocar(ruta, cuerpo, esperado = 200) {
  const respuesta = await ruta.POST(new Request("https://bodega.invalid/ensayo", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo),
  }));
  const datos = await respuesta.json();
  assert.equal(respuesta.status, esperado, JSON.stringify(datos));
  return datos;
}

export async function comprarYDespachar(pg, {
  imei, fecha = "2027-01-01", sedeId = 1, costo = 1190000, conIva = true,
  ivaDescontable = conIva ? Math.round(costo * 19 / 119 * 100) / 100 : 0, referencia = "TECNO QA",
}) {
  assert.ok(pg instanceof PGlite);
  const { db, ingreso, despacho, compras } = rutasBodega(pg, referencia);
  const ivaProveedor = conIva ? compras.ivaIncluidoCompra(costo) : 0;
  const tratamiento = conIva ? "GRAVADA" : "EXCLUIDA";
  const recuperacion = !ivaDescontable ? "NINGUNA" : ivaProveedor === ivaDescontable ? "TOTAL" : "PARCIAL";
  const solicitud = {
    idempotencyKey: "compra_qa_" + imei, imei, referencia, tipoProducto: "TELEFONIA", color: "Azul",
    costo, distribuidor: "Distribuidor QA", numeroFactura: "SOPORTE-QA-" + imei,
    compra: { fechaAdquisicion: fecha, conIva, tratamiento, recuperacion, ivaProveedor, ivaDescontable },
  };
  const alta = await invocar(ingreso, solicitud);
  assert.equal(alta.insertados, 1);
  assert.equal(alta.replayed, false);
  assert.equal((await invocar(ingreso, solicitud)).replayed, true);
  const conflicto = await invocar(ingreso, { ...solicitud, idempotencyKey: solicitud.idempotencyKey + "_otra" }, 409);
  assert.equal(conflicto.codigo, "INVENTARIO_MODIFICADO");
  const equipo = await db.inventarioPrincipal.findUniqueOrThrow({ where: { imei } });
  assert.equal(equipo.estado, "BODEGA");
  assert.equal(equipo.costo, costo);
  assert.equal(equipo.numeroFactura, solicitud.numeroFactura);
  assert.ok(equipo.ivaCompraId > 0);
  const compra = (await compras.comprasPorEquipo(db, "PRINCIPAL", [equipo.id])).get(equipo.id);
  assert.deepEqual(compra, {
    fechaAdquisicion: fecha, soporte: solicitud.numeroFactura, tratamiento, total: costo,
    base: Math.round((costo - ivaProveedor) * 100) / 100, ivaProveedor, ivaDescontable,
    costoContable: Math.round((costo - ivaDescontable) * 100) / 100,
  });

  // El despacho de principal realiza la recepción en la sede dentro de la misma transacción.
  const envio = { id: equipo.id, sedeDestinoId: sedeId };
  assert.equal((await invocar(despacho, envio)).ok, true);
  assert.match((await invocar(despacho, envio, 400)).error, /no esta disponible/);
  const principal = await db.inventarioPrincipal.findUniqueOrThrow({ where: { imei } });
  assert.deepEqual([principal.estado, principal.estadoCobro, principal.sedeDestinoId], ["PRESTAMO", "PENDIENTE", sedeId]);
  const enSede = await db.inventarioSede.findMany({ where: { imei } });
  const prestamos = await db.prestamoSede.findMany({ where: { imei } });
  assert.equal(enSede.length, 1);
  assert.equal(prestamos.length, 1);
  const [inventario] = enSede, [prestamo] = prestamos;
  assert.deepEqual([inventario.estadoActual, inventario.estadoFinanciero, inventario.deboA, inventario.sedeId],
    ["BODEGA", "DEUDA", "Proveedor Finser", sedeId]);
  assert.deepEqual([inventario.inventarioPrincipalId, inventario.ivaCompraId, inventario.costo],
    [principal.id, equipo.ivaCompraId, costo]);
  assert.deepEqual([prestamo.estado, prestamo.sedeOrigenId, prestamo.sedeDestinoId, prestamo.costo],
    ["APROBADO", 99, sedeId, costo]);
  assert.deepEqual((await compras.comprasPorEquipo(db, "SEDE", [inventario.id])).get(inventario.id), compra);
  assert.equal(await compras.costoContableInventario(db, inventario.id, costo), compra.costoContable);
  const registro = await db.$queryRaw`SELECT id, origen, "sedeId", proveedor FROM "IvaCompra" WHERE imei = ${imei}`;
  assert.deepEqual(registro, [{ id: equipo.ivaCompraId, origen: "PRINCIPAL", sedeId: null, proveedor: solicitud.distribuidor }]);
  const movimientos = await db.movimientoInventario.findMany({ where: { imei }, orderBy: { id: "asc" } });
  assert.deepEqual(movimientos.map(m => [m.tipoMovimiento, m.costo]), [
    ["INGRESO_PRINCIPAL", costo], ["SALIDA_PRINCIPAL_A_SEDE", costo],
  ]);
  return { inventario, principal, compra, prestamo, movimientos };
}
