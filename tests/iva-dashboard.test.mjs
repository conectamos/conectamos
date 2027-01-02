import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

const auditor = { rolNombre: "AUDITOR", perfilTipo: "AUDITOR" };
const loadPanel = db => modules(db).load("lib/iva-dashboard.ts").consultarPanelIva;


function cargarPaginaIva(getSession, consultarPanelIva) {
  const runtime = createRequire(import.meta.url);
  const mocks = {
    "react/jsx-runtime": runtime("react/jsx-runtime"),
    "next/navigation": { redirect(url) { throw Error(url); } },
    "next/link": "a",
    "@/lib/auth": { getSessionUser: async () => getSession() },
    "@/lib/access-control": modules({}).load("lib/access-control.ts"),
    "../_components/operations-dashboard": { DashboardSidebar: ({ activeHref }) =>
      runtime("react/jsx-runtime").jsx("nav", { "data-active": activeHref }) },
    "../_components/dashboard-icon": () => null,
    "./reglas": () => "Configuración central",
    "./iva.module.css": new Proxy({}, { get: (_, nombre) => nombre === "__esModule" ? undefined : nombre }),
    "@/lib/iva-dashboard": { consultarPanelIva },
  };
  const source = readFileSync(new URL("../app/dashboard/iva/page.tsx", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const exports = {};
  new Function("exports", "require", js)(exports, name => mocks[name]);
  return async (filtros = {}) => renderToStaticMarkup(await exports.default({ searchParams: Promise.resolve(filtros) }));
}

const texto = html => html.replace(/<[^>]+>/g, "").trim();
const moneda = new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2,
});

test("el resultado operativo mensual y su acumulado comparten el financiero, sin excluir utilidad ni alterar históricos", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-02-16T04:59:59.999Z") });
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Sede" (id int PRIMARY KEY, nombre text);
    CREATE TABLE "Venta" (id int PRIMARY KEY, fecha timestamp, "sedeId" int, ingreso numeric,
      utilidad numeric, "inventarioSedeId" int);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY, "plataformaCredito" text);
    CREATE TABLE "FacturaInventarioStand" (id int PRIMARY KEY, "sedeId" int,
      "siigoInvoiceCreatedAt" timestamp, "siigoCreditNoteCreatedAt" timestamp);
    CREATE TABLE "InventarioPrincipal" (id int, imei text, costo numeric, estado text, "updatedAt" timestamp);
    CREATE TABLE "InventarioSede" (id int, imei text, costo numeric, "estadoActual" text, "sedeId" int,
      "fechaMovimiento" timestamp, "updatedAt" timestamp, referencia text, "tipoProducto" text, origen text);
    CREATE TABLE "BodegaIphoneEquipo" (id int, imei text, costo numeric, archivado boolean, "createdAt" timestamptz);
    CREATE TABLE "BodegaIphoneTraslado" ("equipoId" int, estado text);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede", valor float8);
    INSERT INTO "Sede" VALUES (1,'Norte'),(2,'Sur'),(99,'BODEGA PRINCIPAL');
    INSERT INTO "Venta"
      SELECT id,fecha::timestamp + interval '17 hours',sede,999,utilidad,id
      FROM (VALUES (1,'2027-01-10',1,100),(2,'2027-01-11',1,200),(3,'2027-01-12',1,300),
        (4,'2027-01-13',1,400),(5,'2027-01-14',1,500),(6,'2027-02-10',2,600),
        (7,'2027-02-20',2,700),(8,'2027-01-15',1,80),(9,'2027-02-14',2,900),
        (10,'2027-01-16',99,1000),(11,'2027-01-17',1,1100),(12,'2027-01-18',1,1200),
        (13,'2027-01-19',1,1300),(14,'2027-01-20',1,1400)) AS v(id,fecha,sede,utilidad);
    INSERT INTO "RegistroVendedorVenta" SELECT id,CASE WHEN id=13 THEN 'CONTADO CLARO' ELSE 'PAYJOY' END FROM "Venta";
    INSERT INTO "InventarioSede" (id,imei,costo,"estadoActual","sedeId",referencia,"tipoProducto",origen)
      SELECT id,lpad(id::text,15,'0'),119,'VENDIDO',"sedeId",
        CASE WHEN id IN (3,5,12) THEN 'IPHONE13 128GB' WHEN id=14 THEN '16 PRO MAX DE EXHIBICION' ELSE 'SAMSUNG A37' END,
        'TELEFONIA',CASE WHEN id=11 THEN 'BODEGA_IPHONE' ELSE 'TRASLADO' END FROM "Venta";
  `);
  for (const sql of ["apply-iva", "apply-iva-compras", "apply-iva-siigo", "apply-iva-pagos", "apply-iva-reserva-mensual"]) {
    await db.exec(readFileSync(new URL(`../scripts/${sql}.sql`, import.meta.url), "utf8"));
  }
  await db.exec(`
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
      SELECT id,id,"sedeId",fecha::date,1190,1000,190,utilidad,
        CASE WHEN id IN (5,11,13,14) THEN '{"lineas":[{}]}'::jsonb
          ELSE jsonb_build_object('lineas',jsonb_build_array('{}'::jsonb),'esIphone',id=3,'contado',id IN (2,9)) END,'QA'
      FROM "Venta" WHERE id NOT IN (4,8);
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
      VALUES (4,4,1,'2027-01-13',3000000,2521008.40,478991.60,400,
        '{"lineas":[{}],"contado":false,"esIphone":false,"pausaFacturacion":"Total superior a $2.500.000"}','QA');
    INSERT INTO "ReversionFiscal" ("ventaId",fecha,autor,motivo) VALUES
      (1,'2027-02-05','QA','Nota normal'),(2,'2027-02-06','QA','Reversión contado'),(3,'2027-02-20','QA','Reversión futura');
    INSERT INTO "IvaCompra" (origen,"origenId",imei,"sedeId","fechaAdquisicion",tratamiento,
      proveedor,soporte,base,"ivaProveedor","ivaDescontable","usuarioId") VALUES
      ('PRINCIPAL',1,'000000000000101',NULL,'2027-01-02','GRAVADA','QA','C-1',100,19,10,1),
      ('SEDE',1,'000000000000001',1,'2027-01-03','GRAVADA','QA','C-2',100,19,5,1),
      ('SEDE',6,'000000000000006',2,'2027-02-02','GRAVADA','QA','C-3',100,19,7,1);
    INSERT INTO "FacturaInventarioStand" VALUES (1,2,'2027-01-31',NULL);
    INSERT INTO "SiigoLoteFiscal" ("loteId",detalle,autor) VALUES (1,'{"fecha":"2027-01-31"}','QA');
    INSERT INTO "IvaFacturado" ("documentoId",tipo,fecha,"sedeId","ventaId","loteId",iva,autor) VALUES
      ('FV-1','FV','2027-01-10',1,1,NULL,190,'QA'),('FV-IPHONE','FV','2027-01-12',1,3,NULL,190,'QA'),
      ('NC-1','NC','2027-02-05',1,1,NULL,190,'QA'),('FV-STAND','FV','2027-01-31',2,NULL,1,999,'QA');
    BEGIN;
    INSERT INTO "IvaPago" ("requestId","usuarioId",importe,fecha) VALUES
      ('00000000-0000-4000-8000-000000000001',7,20,'2027-01-25'),
      ('00000000-0000-4000-8000-000000000002',7,30,'2027-02-12'),
      ('00000000-0000-4000-8000-000000000003',7,40,'2027-02-20');
    INSERT INTO "GastoCartera" ("sedeId",valor) VALUES (1,20),(2,30),(1,40);
    INSERT INTO "IvaPagoCartera" ("pagoId","sedeId","gastoId",valor) VALUES (1,1,1,20),(2,2,2,30),(3,1,3,40);
    COMMIT;
  `);
  const historicos = async () => Object.fromEntries(await Promise.all(["Venta", "VentaFiscal", "ReversionFiscal",
    "IvaCompra", "IvaFacturado", "IvaPago", "IvaPagoCartera", "GastoCartera"].map(async tabla =>
    [tabla,(await db.query(`SELECT to_jsonb(f) AS fila FROM "${tabla}" f ORDER BY to_jsonb(f)::text`)).rows])));
  const antes = await historicos();
  await db.exec('SET default_transaction_read_only = on');
  const consultar = loadPanel({
    sede: { findMany: async () => (await db.query('SELECT * FROM "Sede" ORDER BY id')).rows },
    $queryRaw: async (partes,...valores) => (await db.query(partes.reduce((sql,p,i) => sql+(i?'$'+i:'')+p,''),valores)).rows,
  });
  const enero = await consultar(admin,{period:"2027-01"});
  assert.deepEqual([enero.resumen.ventas,enero.resumen.sinDesglose,enero.resumen.utilidad,enero.resumen.margen], [10,1,"7580.00",null]);
  assert.deepEqual([enero.resumen.total,enero.resumen.neto,enero.resumen.generado,enero.resumen.saldo],
    ["3010710.00","2530958.40","479751.60","479736.60"]);
  assert.deepEqual([enero.resumen.netoFiscal,enero.resumen.generadoFiscal,enero.resumen.saldoFiscal],
    ["2530008.40","480701.60","480686.60"]);
  assert.deepEqual([enero.resumen.saldoAcumulado,enero.resumen.abonosMes,enero.resumen.abonosAcumulados,enero.resumen.fechaCorte],
    ["479716.60","20.00","20.00","2027-01-31"]);
  assert.equal(enero.bolsa.acumulado,"1379.00","la bolsa Siigo mantiene su propia fuente y no determina la reserva");
  const febrero = await consultar(admin,{period:"2027-02"});
  assert.deepEqual([febrero.resumen.ventas,febrero.resumen.reversiones,febrero.resumen.utilidad,febrero.resumen.generado], [2,2,"1200.00","0.00"]);
  assert.deepEqual([febrero.resumen.generadoFiscal,febrero.resumen.saldo,febrero.resumen.saldoAcumulado], ["0.00","-7.00","479679.60"]);
  assert.deepEqual([febrero.resumen.abonosMes,febrero.resumen.abonosAcumulados,febrero.resumen.fechaCorte], ["30.00","50.00","2027-02-15"]);
  const vivo = Number((await db.query('SELECT sum(saldo)::text AS saldo FROM "IvaSaldoAcumulado"')).rows[0].saldo);
  assert.equal(Number(febrero.resumen.saldoAcumulado),vivo,"el mes actual coincide con el saldo vivo del financiero");
  const central = await consultar(admin,{period:"2027-01",sedeId:"central"});
  assert.deepEqual([central.resumen.ventas,central.resumen.utilidad,central.resumen.generado,central.resumen.saldoAcumulado], [0,"0","0","-10.00"]);
  const bodega = await consultar(admin,{period:"2027-01",sedeId:"99"});
  assert.equal(bodega.resumen.saldoAcumulado,"190.00","Bodega Principal no equivale a compras centrales sin sede");
  const futuro = await consultar(admin,{period:"2027-03"});
  assert.deepEqual([futuro.resumen.ventas,futuro.resumen.reversiones,futuro.resumen.generado,futuro.resumen.utilidad], [0,0,"0","0"]);
  assert.equal(futuro.resumen.saldoAcumulado,febrero.resumen.saldoAcumulado);
  assert.equal(futuro.resumen.fechaCorte,"2027-02-15");
  assert.deepEqual(await historicos(),antes,"el panel no modifica importes comerciales, fiscales, pagos ni cartera");
});

function valoresDeLista(markup) {
  return Object.fromEntries([...markup.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/g)]
    .map(([, titulo, valor]) => [texto(titulo), texto(valor)]));
}

function valoresDelResumen(markup) {
  const resumen = markup.match(/<dl\b[^>]*class="[^"]*\bresumen\b[^"]*"[^>]*>[\s\S]*?<\/dl>/);
  assert.ok(resumen, "El resumen ocupa una única franja de indicadores");
  return valoresDeLista(resumen[0]);
}

function detallesCerrados(markup) {
  const detalles = [...markup.matchAll(/<details\b([^>]*)>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>/g)];
  for (const [, atributos, summary] of detalles) {
    assert.doesNotMatch(atributos, /\bopen(?:\s|=|$)/i, `Se abrió por defecto: ${texto(summary)}`);
  }
  return detalles.map(([, , summary]) => texto(summary));
}

test("la página es exclusiva de administración central y conserva utilidad conocida con cobertura fiscal parcial", async () => {
  let session = admin;
  let consultas = 0;
  let bolsa = {
    facturas: 1, notas: 1, ivaFacturas: "19000", ivaNotas: "38000", mes: "-19000", acumulado: "57000",
    ventasMes: "19000", ventasAcumulado: "19000", standsMes: "-38000", standsAcumulado: "38000",
    primerDocumento: "02/08/2026",
  };
  const render = cargarPaginaIva(() => session, async () => {
    consultas++;
    return ({
    bolsa,
    resumen: { ventas: 0, reversiones: 0, compras: 0, sinDesglose: 2, descontable: "0", saldo: "0",
      utilidad: "150000", generadoFiscal: "0", netoFiscal: "0", saldoFiscal: "0",
      saldoAcumulado: "12000", abonosMes: "0", abonosAcumulados: "0", fechaCorte: "2026-10-31",
      conIva: 1, sinIva: 2, sinInformacion: 3, margen: null, lotesStand: 2, ubicacionMultiple: 1 },
    sedes: [], cobertura: "Norte", seleccion: "", periodo: { key: "2026-10", label: "octubre de 2026" },
  }); });
  const lectura = await render();
  assert.match(lectura, /Cobertura parcial/);
  assert.match(lectura, /IVA parcial/);
  assert.match(lectura, /validar el NIT/);
  assert.match(lectura, /ubicaciones simultáneas/);
  assert.match(lectura, /Sin desglose/);
  assert.deepEqual(valoresDelResumen(lectura), {
    "IVA POR PAGAR": moneda.format(12000),
    "Utilidad del mes": moneda.format(150000),
    "Margen sobre ventas netas": "No aplica",
  });
  assert.ok(detallesCerrados(lectura).some(titulo => titulo.startsWith("Bolsa IVA")));
  assert.ok(detallesCerrados(lectura).includes("Cómo se calcula"));
  assert.ok(detallesCerrados(lectura).includes("Reglas de IVA"));

  assert.match(lectura, /Bolsa IVA/);
  assert.match(lectura, /IVA facturado neto del mes/);
  assert.match(lectura, /-\$\s?19\.000/);
  assert.match(lectura, /57\.000/);
  assert.match(lectura, /Facturas de stands/);
  assert.match(lectura, /02\/08\/2026/);
  assert.match(lectura, /Configuración central/);
  assert.doesNotMatch(lectura, /NaN/);
  bolsa = { primerDocumento: null };
  assert.match(await render(), /Sin documentos aceptados/);
  bolsa = null;
  assert.match(await render(), /IVA facturado no disponible/);
  const antes = consultas;
  for (session of [auditor, { ...admin, perfilTipo: "AUDITOR" },
    { ...admin, perfilTipo: "SUPERVISOR_TIENDA" }]) {
    await assert.rejects(render(), /dashboard/);
    assert.equal(consultas, antes, "La página rechaza el perfil antes de leer el resumen");
  }
});

test("el panel bloquea perfiles restringidos antes de consultar y rechaza filtros inválidos", async () => {
  const consultar = loadPanel({ sede: { findMany: async () => [] } });
  const { consultarBolsaIva } = modules({}).load("lib/iva-dashboard.ts");
  for (const perfilTipo of ["VENDEDOR", "APOYO_OPERATIVO", "SUPERVISOR_TIENDA", "FACTURADOR", "BODEGA"]) {
    for (const rolNombre of ["ADMIN", "AUDITOR"]) {
      await assert.rejects(consultar({ rolNombre, perfilTipo }), /Acceso restringido/);
      await assert.rejects(consultarBolsaIva({ rolNombre, perfilTipo }), /Acceso restringido/);
    }
  }
  await assert.rejects(consultar(null), /Acceso restringido/);
  await assert.rejects(consultar(auditor), /Acceso restringido/);
  await assert.rejects(consultarBolsaIva(auditor), /Acceso restringido/);
  assert.match((await consultar(admin, { period: "2027-13" })).error, /mes válido/);
  assert.match((await consultar(admin, { sedeId: "404" })).error, /sede/);
});

test("las consultas fiscales por mes y sede solo leen datos documentados y no duplican equipos trasladados", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-04-01T17:00:00Z") });
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Sede" (id int PRIMARY KEY, nombre text);
    CREATE TABLE "Venta" (id int PRIMARY KEY, fecha timestamp, "sedeId" int, ingreso numeric, utilidad numeric);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY);
    CREATE TABLE "FacturaInventarioStand" (id int PRIMARY KEY, "sedeId" int, "siigoInvoiceCreatedAt" timestamp, "siigoCreditNoteCreatedAt" timestamp);
    CREATE TABLE "InventarioPrincipal" (id int, imei text, costo numeric, estado text, "updatedAt" timestamp);
    CREATE TABLE "InventarioSede" (id int, imei text, costo numeric, "estadoActual" text, "sedeId" int,
      "fechaMovimiento" timestamp, "updatedAt" timestamp);
    CREATE TABLE "BodegaIphoneEquipo" (id int, imei text, costo numeric, archivado boolean, "createdAt" timestamptz);
    CREATE TABLE "BodegaIphoneTraslado" ("equipoId" int, estado text);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede", valor float8);
    INSERT INTO "Sede" VALUES (1,'Norte'), (2,'Sur');
    INSERT INTO "RegistroVendedorVenta" VALUES (1), (2);
    INSERT INTO "Venta" VALUES
      (1, '2027-01-12', 1, 0, 100), (2, '2027-01-25', 2, 10, 500),
      (3, '2027-01-01 04:59:59', 1, 300, 55), (4, '2027-01-01 05:00:00', 2, 410, 57);
    ALTER TABLE "Venta" ADD COLUMN "inventarioSedeId" int;
    ALTER TABLE "RegistroVendedorVenta" ADD COLUMN "plataformaCredito" text;
    ALTER TABLE "InventarioSede" ADD COLUMN referencia text, ADD COLUMN "tipoProducto" text, ADD COLUMN origen text;
  `);
  for (const sql of ["apply-iva", "apply-iva-compras", "apply-iva-siigo", "apply-iva-pagos", "apply-iva-reserva-mensual"]) {
    await db.exec(readFileSync(new URL(`../scripts/${sql}.sql`, import.meta.url), "utf8"));
  }
  await db.exec(`
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor) VALUES
      (1,1,1,'2027-01-12',1700000,1428571.43,271428.57,100000,'{"lineas":[{}]}','QA'),
      (2,2,2,'2027-01-25',500000,500000,0,50000,'{"lineas":[{}]}','QA');
    INSERT INTO "ReversionFiscal" ("ventaId",fecha,autor,motivo) VALUES (1,'2027-02-01','QA','Nota');
    INSERT INTO "FacturaInventarioStand" VALUES
      (1, 2, '2027-02-01 04:59:59', '2027-02-01 05:00:00'), (2, 1, NULL, NULL);
    INSERT INTO "SiigoLoteFiscal" ("loteId",detalle,autor) VALUES
      (1,'{"fecha":"2027-01-31","total":9900000}','QA'), (2,'{"fecha":"2027-01-04","total":100000}','QA');
    INSERT INTO "SiigoEventoFiscal" (clave, autor, accion, detalle) VALUES
      ('venta-2','QA','PAUSA','{"iva":95000}'), ('stand-2','QA','BORRADOR','{"iva":9000}');
    INSERT INTO "IvaFacturado" ("documentoId", tipo, fecha, "sedeId", "ventaId", "loteId", iva, autor) VALUES
      ('fv-1','FV','2027-01-31',1,1,NULL,271428.57,'QA'),
      ('nc-1','NC','2027-02-01',1,1,NULL,271428.57,'QA'),
      ('fv-stand','FV','2027-02-01',2,NULL,1,12345.67,'QA'),
      ('nc-stand','NC','2027-03-01',2,NULL,1,12345.67,'QA');
    INSERT INTO "IvaCompra" (origen,"origenId",imei,"sedeId","fechaAdquisicion",tratamiento,proveedor,soporte,base,"ivaProveedor","ivaDescontable","usuarioId","createdAt") VALUES
      ('PRINCIPAL',1,'111111111111111',NULL,'2027-01-01','GRAVADA','QA','F1',1000000,190000,120000,1,'2027-01-01T15:00Z'),
      ('SEDE',2,'222222222222222',2,'2026-12-01','EXCLUIDA','QA','F2',500000,0,0,1,'2026-12-01T15:00Z'),
      ('SEDE',3,'333333333333333',1,'2027-01-13','GRAVADA','QA','F3',500000,95000,95000,1,'2027-01-13T15:00Z');
    INSERT INTO "InventarioPrincipal" VALUES (1,'111111111111111',1190000,'ENVIADO','2027-01-01',1);
    INSERT INTO "InventarioSede" (id, imei, costo, "estadoActual", "sedeId", "ivaCompraId", "fechaMovimiento") VALUES
      (1,'111111111111111',1190000,'BODEGA',1,1,'2027-01-16'),
      (2,'222222222222222',500000,'BODEGA',2,2,'2027-01-15'),
      (3,'333333333333333',595000,'VENDIDO',1,3,'2027-01-14'),
      (4,'444444444444444',100000,'BODEGA',2,NULL,'2027-01-15'),
      (5,'111111111111111',1190000,'BODEGA',2,1,'2027-01-14'),
      (6,'444444444444444',100000,'BODEGA',1,NULL,'2027-01-13');
    INSERT INTO "BodegaIphoneEquipo" (id, imei, costo, archivado, "ivaCompraId") VALUES (1,'444444444444444',100000,false,NULL),
      (2,'555555555555555',100000,true,NULL), (3,'666666666666666',100000,false,NULL);
    INSERT INTO "BodegaIphoneTraslado" VALUES (1,'RECIBIDO'), (3,'DEVUELTO');
    SET default_transaction_read_only = on;
  `);
  const consultar = loadPanel({
    sede: { findMany: async () => (await db.query('SELECT * FROM "Sede"')).rows },
    async $queryRaw(partes, ...valores) {
      const sql = partes.reduce((q, fragmento, idx) => q + (idx ? "$" + idx : "") + fragmento, "");
      return (await db.query(sql, valores)).rows;
    },
  });
  const resumen = async (period, sedeId) => (await consultar(admin, { period, sedeId })).resumen;
  const bolsa = async (period, sedeId) => (await consultar(admin, { period, sedeId })).bolsa;
  assert.equal((await bolsa("2026-12")).primerDocumento, null);
  assert.equal(await bolsa("2027-01", "central"), null);
  assert.deepEqual(await bolsa("2027-01"), {
    facturas: 1, notas: 0, ivaFacturas: "271428.57", ivaNotas: "0", mes: "271428.57", acumulado: "271428.57",
    primerDocumento: "31/01/2027", ventasMes: "271428.57", ventasAcumulado: "271428.57",
    standsMes: "0", standsAcumulado: "0",
  });
  assert.deepEqual(await bolsa("2027-02"), {
    facturas: 1, notas: 1, ivaFacturas: "12345.67", ivaNotas: "271428.57", mes: "-259082.90", acumulado: "12345.67",
    primerDocumento: "31/01/2027", ventasMes: "-271428.57", ventasAcumulado: "0.00",
    standsMes: "12345.67", standsAcumulado: "12345.67",
  });
  assert.equal((await bolsa("2027-02", "1")).mes, "-271428.57");
  assert.equal((await bolsa("2027-02", "2")).mes, "12345.67");
  assert.equal((await bolsa("2027-03", "2")).standsMes, "-12345.67");
  assert.equal((await bolsa("2027-03")).acumulado, "0.00");
  const mes = await resumen("2027-01");
  assert.deepEqual(mes, {
    ventas: 2, reversiones: 0, sinDesglose: 1, total: "2200000.00", neto: "1928571.43",
    generado: "271428.57", utilidad: "150057.00", margen: null, compras: 2, descontable: "215000.00",
    saldo: "56428.57", conIva: 1, sinIva: 1, sinInformacion: 2, lotesStand: 2, ubicacionMultiple: 2,
    generadoFiscal: "271428.57", netoFiscal: "1928571.43", saldoFiscal: "56428.57",
    saldoAcumulado: "56428.57", abonosAcumulados: "0", abonosMes: "0", fechaCorte: "2027-01-31",
  });
  const norte = await resumen("2027-01", "1");
  const sur = await resumen("2027-01", "2");
  const central = await resumen("2027-01", "central");
  assert.equal(norte.descontable, "95000.00");
  assert.equal(norte.conIva, 1);
  assert.equal(norte.sinInformacion, 0);
  assert.equal(sur.conIva, 0);
  assert.equal(sur.sinInformacion, 1);
  assert.equal(norte.lotesStand, 1);
  assert.equal(sur.lotesStand, 1);
  assert.equal(central.lotesStand, 0);
  assert.equal((await resumen("2027-02", "2")).lotesStand, 1);
  assert.equal(norte.sinDesglose, 0);
  assert.equal(sur.sinIva, 1);
  assert.equal(sur.sinDesglose, 1);
  assert.equal(central.descontable, "120000.00");
  assert.equal(central.sinInformacion, 1);
  assert.equal(central.ventas, 0);
  assert.equal((await resumen("2026-12")).sinDesglose, 1);
  const devolucion = await resumen("2027-02", "1");
  assert.equal(devolucion.reversiones, 1);
  assert.equal(devolucion.saldo, "-271428.57");
  assert.equal(devolucion.utilidad, "-100000.00");
  assert.equal(devolucion.margen, null);
  assert.deepEqual(await resumen("2027-01"), mes);

  const filtrosConsultados = [];
  const render = cargarPaginaIva(() => admin, async (user, filtros) => {
    filtrosConsultados.push(filtros);
    return consultar(user, filtros);
  });

  const enero = await render({ period: "2027-01", sedeId: "" });
  assert.match(enero, /data-active="\/dashboard\/iva"/);
  assert.deepEqual(valoresDelResumen(enero), {
    [Number(mes.saldoAcumulado) < 0 ? "Saldo a favor de reserva" : "IVA POR PAGAR"]: moneda.format(Math.abs(Number(mes.saldoAcumulado))),
    "Utilidad del mes": moneda.format(150057),
    "Margen sobre ventas netas": "No aplica",
  });
  const paresEnero = valoresDeLista(enero);
  assert.equal(paresEnero["Ventas totales"], moneda.format(2200000));
  assert.equal(paresEnero["Ventas netas operativas"], moneda.format(Number(mes.neto)));
  assert.equal(paresEnero["IVA generado operativo"], moneda.format(Number(mes.generado)));
  assert.equal(paresEnero["IVA descontable en compras"], moneda.format(215000));
  assert.equal(paresEnero["Saldo neto del mes antes de pagos"], moneda.format(Number(mes.saldo)));
  assert.equal(paresEnero["IVA fiscal causado completo"], moneda.format(Number(mes.generadoFiscal)));
  assert.equal(paresEnero["Ventas netas fiscales"], moneda.format(Number(mes.netoFiscal)));
  assert.equal(paresEnero["Subtotal fiscal del mes antes de pagos"], moneda.format(Number(mes.saldoFiscal)));
  assert.equal(paresEnero["Adquiridos con IVA"], "1");
  assert.equal(paresEnero["Adquiridos sin IVA"], "1");
  assert.equal(paresEnero["Sin información de compra"], "2");
  assert.match(enero, /class="[^"]*\bfilaPendiente\b[^"]*"/);
  assert.ok(detallesCerrados(enero).includes("Cómo se calcula"));
  assert.ok(detallesCerrados(enero).some(titulo => titulo.startsWith("Bolsa IVA")));
  assert.ok(detallesCerrados(enero).includes("Reglas de IVA"));
  assert.match(enero, /ubicación actual/);
  assert.match(enero, /el costo histórico completo/);
  const formulario = enero.match(/<form\b[^>]*>/)?.[0];
  assert.match(formulario, /method="get"/);
  assert.match(formulario, /action="\/dashboard\/iva"/);
  assert.match(enero, /<input\b(?=[^>]*type="month")(?=[^>]*name="period")(?=[^>]*value="2027-01")[^>]*\brequired(?:=""|\s|>)/);
  assert.match(enero, /<select\b[^>]*name="sedeId"/);
  assert.match(enero, /<option\b(?=[^>]*value="")(?=[^>]*selected="")[^>]*>Todas las sedes y bodegas<\/option>/);
  assert.match(enero, /<option\b[^>]*value="central">Compras y stock centrales<\/option>/);
  assert.match(enero, /<option\b[^>]*value="1">Norte<\/option>/);
  assert.match(enero, /<button\b[^>]*type="submit"[^>]*>[\s\S]*?Consultar<\/button>/);

  const febrero = await render({ period: "2027-02", sedeId: "1" });
  assert.deepEqual(valoresDelResumen(febrero), {
    [Number(devolucion.saldoAcumulado) < 0 ? "Saldo a favor de reserva" : "IVA POR PAGAR"]: moneda.format(Math.abs(Number(devolucion.saldoAcumulado))),
    "Utilidad del mes": moneda.format(-100000),
    "Margen sobre ventas netas": "No aplica",
  });
  assert.match(febrero, /<input\b(?=[^>]*name="period")(?=[^>]*value="2027-02")[^>]*>/);
  assert.match(febrero, /<option\b(?=[^>]*value="1")(?=[^>]*selected="")[^>]*>Norte<\/option>/);
  assert.match(febrero, /febrero de 2027/i);
  assert.doesNotMatch(febrero, /class="[^"]*\bfilaPendiente\b[^"]*"/);
  const marzo = await render({ period: "2027-03", sedeId: "1" });
  const resumenMarzo = await resumen("2027-03", "1");
  assert.deepEqual(valoresDelResumen(marzo), {
    [Number(resumenMarzo.saldoAcumulado) < 0 ? "Saldo a favor de reserva" : "IVA POR PAGAR"]: moneda.format(Math.abs(Number(resumenMarzo.saldoAcumulado))),
    "Utilidad del mes": moneda.format(0),
    "Margen sobre ventas netas": "No aplica",
  });
  assert.match(marzo, /Sin ventas minoristas ni compras registradas/);
  for (const titulo of ["Adquiridos con IVA", "Adquiridos sin IVA", "Sin información de compra"]) {
    assert.equal(valoresDeLista(marzo)[titulo], valoresDeLista(febrero)[titulo]);
  }

  const comprasCentrales = await render({ period: "2027-01", sedeId: "central" });
  assert.match(comprasCentrales, /<option\b(?=[^>]*value="central")(?=[^>]*selected="")[^>]*>Compras y stock centrales<\/option>/);
  assert.ok(!detallesCerrados(comprasCentrales).some(titulo => titulo.startsWith("Bolsa IVA")));
  assert.equal(valoresDeLista(comprasCentrales)["IVA descontable en compras"], moneda.format(120000));
  assert.equal(valoresDeLista(comprasCentrales)["Sin información de compra"], "1");
  assert.deepEqual(filtrosConsultados, [
    { period: "2027-01", sedeId: "" },
    { period: "2027-02", sedeId: "1" },
    { period: "2027-03", sedeId: "1" },
    { period: "2027-01", sedeId: "central" },
  ]);
});

test("el principal usa la reserva acumulada y conserva separadas la utilidad total, el mes operativo y los documentos aceptados", async () => {
  let resumen = {
    ventas: 5, reversiones: 1, compras: 1, sinDesglose: 0, lotesStand: 0,
    total: "1700000", neto: "1500000", generado: "200000", descontable: "50000", saldo: "150000",
    utilidad: "300000", margen: "20", generadoFiscal: "271428.57", netoFiscal: "1428571.43", saldoFiscal: "221428.57",
    saldoAcumulado: "450000", abonosMes: "75000", abonosAcumulados: "100000", fechaCorte: "2027-01-18",
    conIva: 0, sinIva: 0, sinInformacion: 0, ubicacionMultiple: 0,
  };
  const bolsa = {
    facturas: 1, notas: 0, ivaFacturas: "159663.87", ivaNotas: "0", mes: "159663.87", acumulado: "250000",
    ventasMes: "159663.87", ventasAcumulado: "250000", standsMes: "0", standsAcumulado: "0", primerDocumento: "18/01/2027",
  };
  const render = cargarPaginaIva(() => admin, async () => ({
    resumen, bolsa, sedes: [], cobertura: "Todas las sedes y bodegas", seleccion: "",
    periodo: { key: "2027-01", label: "enero de 2027" },
  }));
  const html = await render();
  assert.deepEqual(valoresDelResumen(html), {
    "IVA POR PAGAR": moneda.format(450000),
    "Utilidad del mes": moneda.format(300000),
    "Margen sobre ventas netas": "20 %",
  });
  const listas = valoresDeLista(html);
  assert.equal(listas["Ventas totales"], moneda.format(1700000));
  assert.equal(listas["Ventas netas operativas"], moneda.format(1500000));
  assert.equal(listas["IVA generado operativo"], moneda.format(200000));
  assert.equal(listas["IVA descontable en compras"], moneda.format(50000));
  assert.equal(listas["Saldo neto del mes antes de pagos"], moneda.format(150000));
  assert.equal(listas["IVA fiscal causado completo"], moneda.format(271428.57));
  assert.equal(listas["Ventas netas fiscales"], moneda.format(1428571.43));
  assert.equal(listas["Subtotal fiscal del mes antes de pagos"], moneda.format(221428.57));
  assert.equal(listas["IVA facturado neto del mes"], moneda.format(159663.87));
  assert.equal(listas["Acumulado neto hasta este mes"], moneda.format(250000));
  assert.match(html, /acumulada al 18\/01\/2027/);
  assert.match(html, /75\.000.*en el mes.*100\.000.*acumulados/s);
  assert.match(html, /Excluye el IVA de ventas de contado y equipos iPhone/);
  assert.match(html, /todas las ventas del mes/);
  assert.ok(detallesCerrados(html).includes("Cómo se calcula"));
  assert.ok(detallesCerrados(html).some(titulo => titulo.startsWith("Bolsa IVA")));
  assert.match(html, /<dl[^>]*aria-label="Detalle fiscal completo del mes"/);

  resumen = { ...resumen, saldoAcumulado: "-50000" };
  const saldoAFavor = await render();
  assert.deepEqual(valoresDelResumen(saldoAFavor), {
    "Saldo a favor de reserva": moneda.format(50000),
    "Utilidad del mes": moneda.format(300000),
    "Margen sobre ventas netas": "20 %",
  });
  assert.equal(valoresDeLista(saldoAFavor)["Saldo neto del mes antes de pagos"], moneda.format(150000));
  assert.equal(valoresDeLista(saldoAFavor)["IVA facturado neto del mes"], moneda.format(159663.87));
});

test("un fallo del panel muestra el error sin inventar IVA acumulado, utilidad ni saldo cero", async () => {
  const render = cargarPaginaIva(() => admin, async () => ({ error: "No se pudo consultar la reserva operativa" }));
  const html = await render();
  assert.match(html, /role="alert"/);
  assert.match(html, /No se pudo consultar la reserva operativa/);
  assert.doesNotMatch(html, /IVA POR PAGAR|Saldo a favor de reserva|Utilidad del mes/);
});
