import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { esDestino, instalarIva } from "../scripts/instalar-iva-railway.mjs";

// Esquema reducido a columnas operativas del ensayo. Todas las filas son ficticias.
// Las dos instancias viven en memoria. No se utiliza la conexión de la aplicación.
const migraciones = ["apply-iva.sql", "apply-iva-compras.sql", "apply-iva-siigo.sql"];
const existencias = ["InventarioPrincipal", "InventarioSede", "BodegaIphoneEquipo"];
const tablas = [
  "Sede", ...existencias, "FacturaProveedor", "FacturaAdministrativa", "Venta",
  "RegistroVendedorVenta", "FacturaInventarioStand", "FacturaInventarioStandItem",
  "CierreCredito", "CierreEvento", "CierreAjuste", "ArqueoDiario",
  "RegistroCarteraNuovo", "AbonoFinanciero", "GastoCartera",
];

const escenario = `
  CREATE TABLE "Sede" (id integer PRIMARY KEY, nombre text NOT NULL);
  INSERT INTO "Sede" VALUES (1, 'SEDE PRUEBA A'), (2, 'SEDE PRUEBA B');
  CREATE TABLE "InventarioPrincipal" (
    id integer PRIMARY KEY, imei text UNIQUE NOT NULL, costo float8 NOT NULL,
    "numeroFactura" text, estado text, "createdAt" timestamp
  );
  INSERT INTO "InventarioPrincipal" VALUES
    (1,'000000000000001',1100000.25,'COMPRA-01','PAGO','2026-11-02 08:30'),
    (2,'000000000000002',730000.45,'COMPRA-02','BODEGA','2026-12-20 08:15');
  CREATE TABLE "InventarioSede" (
    id integer PRIMARY KEY, imei text, costo float8 NOT NULL, "sedeId" integer REFERENCES "Sede",
    "inventarioPrincipalId" integer REFERENCES "InventarioPrincipal", "estadoActual" text
  );
  INSERT INTO "InventarioSede" VALUES
    (3,'000000000000001',1100000.25,1,1,'VENDIDO'),
    (4,'000000000000004',829000.10,2,NULL,'BODEGA'),
    (5,'000000000000005',980000.99,2,NULL,'VENDIDO');
  CREATE TABLE "BodegaIphoneEquipo" (
    id integer PRIMARY KEY, imei text UNIQUE, costo numeric(12,2), "fechaIngreso" date, archivado boolean
  );
  INSERT INTO "BodegaIphoneEquipo" VALUES (6,'000000000000006',1450000.08,'2026-12-15',false);
  CREATE TABLE "FacturaProveedor" (
    id integer PRIMARY KEY, aliado text, "numeroFactura" text, "valorPagar" numeric(14,2), estado text
  );
  INSERT INTO "FacturaProveedor" VALUES (7,'Proveedor de prueba','COMPRA-01',1100000.25,'PENDIENTE');
  CREATE TABLE "FacturaAdministrativa" (
    id integer PRIMARY KEY, number text, amount numeric(14,2), "paidAmount" numeric(14,2), "creditAmount" numeric(14,2)
  );
  INSERT INTO "FacturaAdministrativa" VALUES (8,'COMPRA-02',730000.45,200000.25,1000.01);
  CREATE TABLE "Venta" (
    id integer PRIMARY KEY, "idVenta" text UNIQUE, fecha timestamp, "sedeId" integer REFERENCES "Sede",
    "inventarioSedeId" integer REFERENCES "InventarioSede", serial text, ingreso numeric(12,2),
    payjoy numeric(12,2), comision numeric(12,2), salida numeric(12,2), utilidad numeric(12,2)
  );
  INSERT INTO "Venta" VALUES
    (11,'VENTA-11','2026-12-01 13:47',1,3,'000000000000001',350000.25,1200000.05,7500.10,100.25,341231.77),
    (12,'VENTA-12','2026-12-31 23:59',2,5,'000000000000005',970000.50,NULL,5000.00,0.00,-15000.49);
  CREATE TABLE "RegistroVendedorVenta" (
    id integer PRIMARY KEY, "ventaIdRelacionada" integer REFERENCES "Venta", "numeroFactura" text,
    "siigoInvoiceId" text, "siigoInvoiceAttempt" integer, "estadoFacturacion" text
  );
  INSERT INTO "RegistroVendedorVenta" VALUES
    (21,11,'FV-000007','PRUEBA-07',1,'FACTURADA'), (22,12,NULL,NULL,0,'PENDIENTE');
  CREATE TABLE "FacturaInventarioStand" (
    id integer PRIMARY KEY, "sedeId" integer REFERENCES "Sede", "siigoInvoiceId" text, total numeric(14,2), estado text
  );
  INSERT INTO "FacturaInventarioStand" VALUES (23,2,'STAND-PRUEBA',829000.10,'EMITIDA');
  CREATE TABLE "FacturaInventarioStandItem" (
    id integer PRIMARY KEY, "facturaId" integer REFERENCES "FacturaInventarioStand", "inventarioSedeId" integer REFERENCES "InventarioSede",
    imei text, costo numeric(12,2)
  );
  INSERT INTO "FacturaInventarioStandItem" VALUES (24,23,4,'000000000000004',829000.10);
  CREATE TABLE "CierreCredito" (
    id text PRIMARY KEY, "ventaId" integer REFERENCES "Venta", "registroId" integer REFERENCES "RegistroVendedorVenta",
    financial text, amount numeric(16,2), status text, evidence jsonb
  );
  INSERT INTO "CierreCredito" VALUES ('C-1',11,21,'PAYJOY',1200000.05,'APROBADO','{"ref":"CR-001"}');
  CREATE TABLE "CierreEvento" (id integer PRIMARY KEY, "creditId" text, snapshot jsonb, "createdAt" timestamp);
  INSERT INTO "CierreEvento" VALUES (31,'C-1','{"estado":"APROBADO","valor":"1200000.05"}','2026-12-02 07:00');
  CREATE TABLE "CierreAjuste" (
    key text PRIMARY KEY, "periodFrom" text, "periodTo" text, "correctedAmount" numeric(16,2),
    "collectedAmount" numeric(16,2), payments jsonb, version integer
  );
  INSERT INTO "CierreAjuste" VALUES ('AJ-1','2026-12-01','2026-12-31',1190000.01,800000.11,'[{"abono":"800000.11"}]',2);
  CREATE TABLE "ArqueoDiario" (
    id integer PRIMARY KEY, "sedeId" integer REFERENCES "Sede", "fechaCorte" timestamp, "totalContado" float8,
    "cajaSistema" float8, diferencia float8, estado text
  );
  INSERT INTO "ArqueoDiario" VALUES (32,1,'2026-12-01 20:00',342400.00,342399.90,0.10,'CERRADO');
  CREATE TABLE "RegistroCarteraNuovo" (
    id integer PRIMARY KEY, "numeroCredito" text, "saldoObligacion" float8, "saldoCapital" float8, "diasVencido" integer
  );
  INSERT INTO "RegistroCarteraNuovo" VALUES (41,'CR-001',400000.25,360000.11,9);
  CREATE TABLE "AbonoFinanciero" (id integer PRIMARY KEY, entidad text, valor float8, "sedeId" integer REFERENCES "Sede");
  INSERT INTO "AbonoFinanciero" VALUES (42,'PAYJOY',800000.11,1);
  CREATE TABLE "GastoCartera" (id integer PRIMARY KEY, valor float8, "sedeId" integer REFERENCES "Sede");
  INSERT INTO "GastoCartera" VALUES (43,7500.15,1);
`;

async function corte(db) {
  const detalle = {};
  for (const nombre of tablas) {
    // Comparar texto JSONB canónico conserva centavos y nulos. xmin detecta hasta
    // una reescritura que dejara los mismos importes en una fila preexistente.
    const datos = existencias.includes(nombre) ? `to_jsonb(t) - 'ivaCompraId'` : "to_jsonb(t)";
    const { rows } = await db.query(`
      SELECT (${datos})::text AS fila, t.xmin::text AS version
      FROM "${nombre}" t ORDER BY 1, 2
    `);
    assert.ok(rows.length > 0, `Faltan registros en ${nombre}`);
    detalle[nombre] = rows;
  }
  const { rows: [totales] } = await db.query(`
    SELECT
      (SELECT sum(ingreso + coalesce(payjoy,0))::text FROM "Venta") AS bruto,
      (SELECT sum(utilidad)::text FROM "Venta") AS utilidad,
      (SELECT sum(costo::numeric)::text FROM "InventarioPrincipal") AS principal,
      (SELECT sum(costo::numeric)::text FROM "InventarioSede") AS sedes,
      (SELECT sum(costo)::text FROM "BodegaIphoneEquipo") AS iphone,
      (SELECT sum("valorPagar")::text FROM "FacturaProveedor") AS compras,
      (SELECT sum(total)::text FROM "FacturaInventarioStand") AS stand,
      (SELECT sum(amount)::text FROM "CierreCredito") AS cierre,
      (SELECT sum("correctedAmount")::text FROM "CierreAjuste") AS ajuste,
      (SELECT sum("saldoObligacion"::numeric)::text FROM "RegistroCarteraNuovo") AS cartera
  `);
  return { detalle, totales };
}

test("restaurar la copia sintética y aplicar el IVA dos veces conserva íntegros los históricos", async (t) => {
  const origen = new PGlite();
  let antes, copia;
  try {
    await origen.exec(escenario);
    antes = await corte(origen);
    assert.deepEqual(antes.totales, {
      bruto: "2520000.80", utilidad: "326231.28", principal: "1830000.70", sedes: "2909001.34",
      iphone: "1450000.08", compras: "1100000.25", stand: "829000.10", cierre: "1200000.05",
      ajuste: "1190000.01", cartera: "400000.25",
    });
    copia = await origen.dumpDataDir("none");
    assert.ok(copia.size > 0);
  } finally {
    await origen.close();
  }

  // Restauración física en otra instancia, sin ejecutar de nuevo el escenario.
  const destino = new PGlite({ loadDataDir: copia });
  t.after(() => destino.close());
  assert.deepEqual(await corte(destino), antes, "La restauración cambió el histórico");
  const nuevas = ["ReglaIva", "VentaFiscal", "ReversionFiscal", "IvaCompra", "SiigoEventoFiscal", "SiigoLoteFiscal", "IvaFacturado"];
  for (const tabla of nuevas) {
    assert.equal((await destino.query(`SELECT to_regclass('"${tabla}"') AS objeto`)).rows[0].objeto, null);
  }
  for (let pasada = 1; pasada <= 2; pasada++) {
    for (const archivo of migraciones) {
      await destino.exec(readFileSync(new URL("../scripts/" + archivo, import.meta.url), "utf8"));
      assert.deepEqual(await corte(destino), antes, `Cambió el corte en ${archivo}, pasada ${pasada}`);
    }
    for (const tabla of nuevas) {
      const { rows } = await destino.query(`SELECT count(*)::int AS altas FROM "${tabla}"`);
      assert.equal(rows[0].altas, 0, `Se introdujeron datos sin autorización en ${tabla}`);
    }
    for (const nombre of existencias) {
      const { rows } = await destino.query(`SELECT "ivaCompraId" FROM "${nombre}"`);
      assert.ok(rows.every(fila => fila.ivaCompraId === null), nombre);
    }
  }
  for (const nombre of existencias) {
    await assert.rejects(destino.exec(`UPDATE "${nombre}" SET costo = costo + 1`), /costos históricos/);
  }
  assert.deepEqual(await corte(destino), antes);
  const cantidad = Object.values(antes.detalle).reduce((suma, filas) => suma + filas.length, 0);
  t.diagnostic(`Copia sintética en memoria de ${copia.size} bytes. ${cantidad} filas en ${tablas.length} tablas verificadas.`);
});

test("el instalador de Railway solo aplica al servicio de CONECTAMOS en su entorno autorizado", () => {
  const env = { RAILWAY_ENVIRONMENT_ID: "89a6df5d-934e-4a08-849f-604387c7927d",
    RAILWAY_SERVICE_ID: "2b347e3f-00ee-4ffe-b572-73ffa6c426ba" };
  assert.equal(esDestino({}), false);
  assert.equal(esDestino({...env, RAILWAY_ENVIRONMENT_ID: "desarrollo"}), false);
  assert.equal(esDestino({...env, RAILWAY_SERVICE_ID: "notificaciones"}), false);
  assert.equal(esDestino(env), true);
});

test("la activación inicial valida 15 sedes, revierte fallos, conserva históricos y se ejecuta una sola vez", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(escenario);
  await pg.exec(`
    INSERT INTO "Sede" SELECT i, 'QA ' || i FROM generate_series(3,15) AS i;
    ALTER TABLE "Sede" ADD COLUMN "eliminadoEn" timestamp,
      ADD COLUMN "siigoEnabled" boolean DEFAULT true,
      ADD COLUMN "siigoItemCode" text DEFAULT '001',
      ADD COLUMN "siigoInvoiceDocumentId" int DEFAULT 3971,
      ADD COLUMN "siigoCostCenterId" int DEFAULT 100,
      ADD COLUMN "siigoPaymentTypeId" int DEFAULT 910,
      ADD COLUMN "siigoSellerId" int DEFAULT 103;
    UPDATE "Sede" SET "siigoItemCode" = '002' WHERE id = 15;
  `);
  let fallo = true;
  const db = { async query(sql, args) {
    if (sql.includes('INSERT INTO "ReglaIva"') && fallo) throw new Error("interrupción de prueba");
    if (sql.includes("CREATE TABLE")) return pg.exec(sql);
    return pg.query(sql,args);
  }};
  const sinInstalar = async () => assert.equal(
    (await pg.query(`SELECT to_regclass('"ReglaIva"') AS tabla`)).rows[0].tabla, null);
  await assert.rejects(instalarIva(db,"qa"), /14\/15/);
  await sinInstalar();
  await pg.exec(`UPDATE "Sede" SET "siigoItemCode"='001' WHERE id=15`);
  const original = await corte(pg);
  await assert.rejects(instalarIva(db,"qa"), /interrupción de prueba/);
  await sinInstalar();
  assert.deepEqual(await corte(pg), original);
  fallo = false;
  assert.deepEqual(await instalarIva(db,"qa"), {estado:"instalado",sedes:15,reglas:2,historicos:"sin diferencias"});
  assert.deepEqual(await instalarIva(db,"segunda"), {estado:"ya_instalado"});
  const {rows} = await pg.query(`SELECT categoria, desde::text, porcentaje::int AS tarifa, "codigoSiigo", "impuestoSiigoId", autor
    FROM "ReglaIva" ORDER BY categoria`);
  assert.deepEqual(rows, ["ELECTRODOMESTICO","TELEFONIA"].map(categoria=>({
    categoria,desde:"2027-01-01",tarifa:19,codigoSiigo:"001",impuestoSiigoId:2131,autor:"Despliegue CONECTAMOS qa",
  })));
  assert.deepEqual(await corte(pg), original);
});
