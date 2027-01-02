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

test("la página separa configuración central y lectura de auditoría, y advierte si faltan importes históricos", async () => {
  let session = auditor;
  let bolsa = {
    facturas: 1, notas: 1, ivaFacturas: "19000", ivaNotas: "38000", mes: "-19000", acumulado: "57000",
    ventasMes: "19000", ventasAcumulado: "19000", standsMes: "-38000", standsAcumulado: "38000",
    primerDocumento: "02/08/2026",
  };
  const render = cargarPaginaIva(() => session, async () => ({
    bolsa,
    resumen: { ventas: 0, reversiones: 0, compras: 0, sinDesglose: 2, descontable: "0",
      conIva: 1, sinIva: 2, sinInformacion: 3, margen: null, lotesStand: 2, ubicacionMultiple: 1 },
    sedes: [], cobertura: "Norte", seleccion: "", periodo: { key: "2026-10", label: "octubre de 2026" },
  }));
  const lectura = await render();
  assert.match(lectura, /Cobertura parcial/);
  assert.match(lectura, /IVA parcial/);
  assert.match(lectura, /validar el NIT/);
  assert.match(lectura, /ubicaciones simultáneas/);
  assert.match(lectura, /Sin desglose/);
  assert.deepEqual(valoresDelResumen(lectura), {
    "IVA del mes antes de pagos": "Sin desglose",
    "Utilidad del mes": "Sin desglose",
    "Margen sobre ventas netas": "No aplica",
  });
  assert.ok(detallesCerrados(lectura).some(titulo => titulo.startsWith("Bolsa IVA")));
  assert.ok(detallesCerrados(lectura).includes("Cómo se calcula"));
  assert.ok(!detallesCerrados(lectura).includes("Reglas de IVA"));

  assert.match(lectura, /Bolsa IVA/);
  assert.match(lectura, /IVA facturado neto del mes/);
  assert.match(lectura, /-\$\s?19\.000/);
  assert.match(lectura, /57\.000/);
  assert.match(lectura, /Facturas de stands/);
  assert.match(lectura, /02\/08\/2026/);
  assert.doesNotMatch(lectura, /Configuración central|NaN/);
  bolsa = { primerDocumento: null };
  assert.match(await render(), /Sin documentos aceptados/);
  bolsa = null;
  assert.match(await render(), /IVA facturado no disponible/);
  session = admin;
  const administracion = await render();
  assert.match(administracion, /Configuración central/);
  assert.ok(detallesCerrados(administracion).includes("Reglas de IVA"));
  session = { ...admin, perfilTipo: "SUPERVISOR_TIENDA" };
  await assert.rejects(render(), /dashboard/);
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
  assert.match((await consultar(admin, { period: "2027-13" })).error, /mes válido/);
  assert.match((await consultar(auditor, { sedeId: "404" })).error, /sede/);
});

test("las consultas fiscales por mes y sede solo leen datos documentados y no duplican equipos trasladados", async t => {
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
    INSERT INTO "Sede" VALUES (1,'Norte'), (2,'Sur');
    INSERT INTO "RegistroVendedorVenta" VALUES (1), (2);
    INSERT INTO "Venta" VALUES
      (1, '2027-01-12', 1, 0, 100), (2, '2027-01-25', 2, 10, 500),
      (3, '2027-01-01 04:59:59', 1, 300, 55), (4, '2027-01-01 05:00:00', 2, 410, 57);
  `);
  for (const sql of ["apply-iva", "apply-iva-compras", "apply-iva-siigo"]) {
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
  const resumen = async (period, sedeId) => (await consultar(auditor, { period, sedeId })).resumen;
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
    generado: "271428.57", utilidad: "150000.00", margen: "7.78", compras: 2, descontable: "215000.00",
    saldo: "56428.57", conIva: 1, sinIva: 1, sinInformacion: 2, lotesStand: 2, ubicacionMultiple: 2,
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
    "IVA del mes antes de pagos": moneda.format(56428.57),
    "Utilidad del mes": moneda.format(150000),
    "Margen sobre ventas netas": "7,78 %",
  });
  const paresEnero = valoresDeLista(enero);
  assert.equal(paresEnero["Ventas con IVA"], moneda.format(2200000));
  assert.equal(paresEnero["Ventas netas sin IVA"], moneda.format(1928571.43));
  assert.equal(paresEnero["IVA generado"], moneda.format(271428.57));
  assert.equal(paresEnero["IVA descontable en compras"], moneda.format(215000));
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
    "Saldo estimado a favor del mes": moneda.format(271428.57),
    "Utilidad del mes": moneda.format(-100000),
    "Margen sobre ventas netas": "No aplica",
  });
  assert.match(febrero, /<input\b(?=[^>]*name="period")(?=[^>]*value="2027-02")[^>]*>/);
  assert.match(febrero, /<option\b(?=[^>]*value="1")(?=[^>]*selected="")[^>]*>Norte<\/option>/);
  assert.match(febrero, /febrero de 2027/i);
  assert.doesNotMatch(febrero, /class="[^"]*\bfilaPendiente\b[^"]*"/);
  const marzo = await render({ period: "2027-03", sedeId: "1" });
  assert.deepEqual(valoresDelResumen(marzo), {
    "IVA del mes antes de pagos": moneda.format(0),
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
