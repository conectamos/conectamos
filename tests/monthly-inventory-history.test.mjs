import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "./invoice-payments-test-helpers.mjs";

const { inventoryAtClose } = modules({}).load("lib/monthly-inventory-history.ts");
const cutoff = new Date("2026-12-01T05:00:00Z");

test("reconstruye noviembre con el historial físico y financiero de cada sede usando PostgreSQL", async t => {
  const db = new PGlite();
  t.after(async () => db.close());
  // Use a non-UTC session to catch accidental timestamp conversions.
  await db.exec(`
    SET TIME ZONE 'America/Bogota';
    CREATE TABLE "InventarioSede" (id integer, imei text, "sedeId" integer, "estadoActual" text,
      "estadoFinanciero" text, costo float8, "createdAt" timestamp DEFAULT '2026-11-01',
      "fechaMovimiento" timestamp DEFAULT '2026-12-27', "updatedAt" timestamp DEFAULT '2026-12-27');
    CREATE TABLE "Venta" ("inventarioSedeId" integer, fecha timestamp, "createdAt" timestamp);
    CREATE TABLE "MovimientoInventario" (id serial, imei text, "sedeId" integer,
      "tipoMovimiento" text,"createdAt" timestamp,costo float8,"estadoFinanciero" text,observacion text);
    INSERT INTO "InventarioSede" (id,imei,"sedeId","estadoActual","estadoFinanciero",costo) VALUES
      (1,'a',4,'VENDIDO','PAGO',250000), (2,'b',4,'VENDIDO','PAGO',210000),
      (3,'c',7,'TRASLADO','PAGO',310000), (4,'d',8,'VENDIDO','PAGO',90000),
      (5,'e',7,'VENDIDO','PAGO',600000), (6,'f',7,'GARANTIA','DEUDA',250000),
      (7,'g',7,'PRESTAMO','PAGO',160000);
    INSERT INTO "InventarioSede" (id,imei,"sedeId","estadoActual","estadoFinanciero",costo,"createdAt")
      VALUES (8,'c',8,'BODEGA','DEUDA',310000,'2026-12-04');
    INSERT INTO "Venta" VALUES (1,'2026-11-30 14:30','2026-12-01 04:59:59.999'),
      (2,'2026-12-10','2026-12-10'),(4,'2026-12-01 05:00','2026-12-01 05:00');
    INSERT INTO "MovimientoInventario" (imei,"sedeId","tipoMovimiento","createdAt",costo,"estadoFinanciero",observacion) VALUES
      ('a',4,'SALIDA_PRINCIPAL_A_SEDE','2026-11-05',250000,'DEUDA',null),
      ('a',4,'PRESTAMO_SOLICITA_PAGO','2026-12-26',250000,'DEUDA',null),
      ('a',4,'PAGO_PRESTAMO_APROBADO_LOTE','2026-12-27',250000,'PAGO',null),
      ('b',4,'CAMBIO_ESTADO_INVENTARIO','2026-12-03',210000,'DEUDA','Cambio: GARANTIA -> BODEGA'),
      ('b',4,'VENTA','2026-12-10',210000,'DEUDA',null),
      ('b',4,'PAGO_DEUDA_INVENTARIO','2026-12-27',210000,'PAGO',null),
      ('c',7,'PRESTAMO_RECIBIDO','2026-11-05',310000,'DEUDA',null),
      ('c',7,'PRESTAMO_ENTRE_SEDES','2026-12-02',310000,'DEUDA',null),
      ('c',8,'PRESTAMO_RECIBIDO','2026-12-04',310000,'DEUDA',null),
      ('d',8,'VENTA','2026-12-01 05:00',90000,'PAGO',null),
      ('e',7,'VENTA','2026-11-20',600000,'DEUDA',null),
      ('e',7,'PAGO_DEUDA_INVENTARIO','2026-12-27',600000,'PAGO',null),
      ('f',7,'CAMBIO_ESTADO_INVENTARIO','2026-12-01 05:00',250000,'DEUDA','BODEGA -> GARANTIA'),
      ('g',7,'PRESTAMO_ENTRE_SEDES','2026-12-12',160000,'PAGO',null),
      ('p',4,'CAMBIO_ESTADO_INVENTARIO','2026-11-15',3100000,'DEUDA','BODEGA -> PENDIENTE'),
      ('p',1,'CORRECCION_RETORNO_PRINCIPAL','2026-12-06',3100000,'PAGO',null),
      ('q',7,'CAMBIO_ESTADO_INVENTARIO','2026-11-14',1000000,'DEUDA','BODEGA -> PENDIENTE'),
      ('q',1,'CORRECCION_RETORNO_PRINCIPAL','2026-12-07',1000000,'PAGO',null),
      ('s',12,'SALIDA_PRINCIPAL_A_SEDE','2026-11-20',500000,'DEUDA',null),
      ('s',12,'PRESTAMO_SOLICITA_PAGO','2026-12-24',500000,'DEUDA',null),
      ('s',12,'PAGO_PRESTAMO_APROBADO_LOTE','2026-12-27',500000,'PAGO','Inventario del stand retirado por pago.'),
      ('h',3,'CAMBIO_ESTADO_INVENTARIO','2026-11-29',110000,'PAGO','BODEGA -> GARANTIA'),
      ('h',3,'CAMBIO_ESTADO_INVENTARIO','2026-12-01 05:00',110000,'PAGO','GARANTIA -> BODEGA'),
      ('h',1,'CORRECCION_RETORNO_PRINCIPAL','2026-12-05',110000,'PAGO',null),
      ('x',8,'SALIDA_PRINCIPAL_A_SEDE','2026-11-10',650000,'DEUDA',null),
      ('x',8,'PRESTAMO_DEVUELTO_SALIDA','2026-11-11',650000,'DEUDA',null),
      ('x',1,'CORRECCION_RETORNO_PRINCIPAL','2026-12-10',650000,'PAGO',null),
      ('y',3,'SALIDA_PRINCIPAL_A_SEDE','2026-11-15',750000,'DEUDA',null),
      ('y',1,'CORRECCION_RETORNO_PRINCIPAL','2026-11-16',750000,'PAGO',null),
      ('y',3,'SALIDA_PRINCIPAL_A_SEDE','2026-12-15',750000,'DEUDA',null),
      ('y',1,'CORRECCION_RETORNO_PRINCIPAL','2026-12-16',750000,'PAGO',null);
  `);
  const tx = { async $queryRaw(parts, ...params) {
    const sql = parts.reduce((s,part,i) => s+(i ? "$"+i : "")+part, "");
    return (await db.query(sql, params)).rows;
  }};
  const { changes, removed, uncertainSedes } = await inventoryAtClose(tx, cutoff);
  const item = (state, financial, cost) => ({state,financial,cost});
  assert.deepEqual([...changes].sort(([a],[b])=>a-b), [
    [1,item("VENDIDO","DEUDA",250000)],
    [2,item("GARANTIA","DEUDA",210000)],
    [3,item("BODEGA","DEUDA",310000)],
    [4,item("BODEGA","PAGO",90000)],
    [5,item("VENDIDO","DEUDA",600000)],
    [6,item("BODEGA","DEUDA",250000)],
    [7,item("BODEGA","PAGO",160000)],
  ]);
  assert.deepEqual(removed.sort((a,b)=>a.sedeId-b.sedeId), [
    {sedeId:3,...item("GARANTIA","PAGO",110000)},
    {sedeId:4,...item("PENDIENTE","DEUDA",3100000)},
    {sedeId:7,...item("PENDIENTE","DEUDA",1000000)},
    {sedeId:12,...item("BODEGA","DEUDA",500000)},
  ]);
  assert.deepEqual(uncertainSedes,[]);
  assert.deepEqual(await inventoryAtClose(tx,new Date("2027-01-01T05:00:00Z")), {
    changes:new Map(),removed:[],uncertainSedes:[],
  });
});
