import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";
import { laboratorio, caso, facturaId, notaId } from "./iva-homologacion-local.mjs";

test("un millón de la financiera se imputa como Efectivo sin plazo ni cartera del cliente, incluso con comisión", async t => {
  const salidas = [];
  for (const comisionFinanciera of [0,50000]) {
    const r = caso({total:1000000, soloFinanciera:true, comisionFinanciera});
    const original = structuredClone(r.fiscal);
    const l = laboratorio({mapa:""});
    const fv = await l.emitir(r);
    assert.equal(l.envios.length,1);
    assert.equal(fv.items[0].code,"001");
    assert.equal(fv.items[0].price,840336.13);
    assert.equal(fv.items[0].taxes[0].value,159663.87);
    assert.equal(fv.items[0].taxes[0].id,2131);
    assert.equal(fv.total,1000000);
    assert.deepEqual(l.envios[0].solicitud.payments,[{id:910,value:1000000}]);
    assert.deepEqual(structuredClone(fv.payments),l.envios[0].solicitud.payments);
    assert.deepEqual(structuredClone(r.fiscal),original);
    assert.equal(r.fiscal.financieras[0].valorNeto,1000000-comisionFinanciera);
    assert.equal(r.fiscal.contado,false);
    assert.equal(r.fiscal.comisionFinanciera,comisionFinanciera);
    assert.deepEqual((await l.anular(r)).payments,fv.payments);
    salidas.push(r.fiscal.utilidad);
    t.diagnostic(JSON.stringify({comisionFinanciera,base:fv.items[0].price,iva:r.fiscal.iva,pagos:fv.payments}));
  }
  assert.equal(Math.round((salidas[0]-salidas[1])*100),5000000);
});

test("sin correspondencia válida del producto, los cobros o la financiera se detiene antes de consultar al comprador", async () => {
  for (const opciones of [
    {producto:{code:"002"}}, {producto:{active:false}}, {producto:{taxes:[{id:22360}]}},
    {producto:{taxes:[{id:2131},{id:2133}]}}, {producto:{taxes:[null,{id:2131}]}},
    {efectivo:{active:false}}, {efectivo:{due_date:true}}, {efectivo:{name:"Otra cuenta"}},
    {mapa:""}, {mapa:"invalido"}, {mapa:'{"2":{"TRANSFERENCIA":915}}'},
    {mapa:'{"1":{"TRANSFERENCIA":910}}'}, {mapa:'{"1":{"TRANSFERENCIA":911}}'},
    {transferencia:{FV:{active:false}}}, {fv:{automatic_number:null}},
  ]) {
    const l = laboratorio(opciones);
    await assert.rejects(l.emitir(caso()), /producto 001|medio|numeración/);
    assert.equal(l.historial.includes("GET /v1/customers"),false);
    assert.deepEqual(l.envios,[]);
  }
  for (const alterar of [
    f => f.financieras[1].valorBruto--, f => f.pagos[0].tipo = "OTRO",
    f => { delete f.financieras; delete f.pagos; },
    f => f.lineas[0].regla = {...f.lineas[0].regla,codigoSiigo:"002"},
  ]) {
    const l = laboratorio(), r = caso();
    alterar(r.fiscal);
    await assert.rejects(l.emitir(r),/pago|crédito|incompatible/);
    assert.deepEqual(l.envios,[]);
  }
});

test("la nota no sustituye un medio original inactivo por el de la sede", async () => {
  const l = laboratorio({transferencia:{NC:{active:false}}}), r = caso();
  await l.emitir(r);
  await assert.rejects(l.anular(r), /medio de pago/);
  assert.equal(l.envios.length,1);
});

test("el simulador aplica el precio con IVA y valida el centavo residual en lugar de reaplicar el impuesto", async () => {
  for (const [total, base, impuesto] of [
    [1190000, 1000000, 190000], [1300000, 1092436.97, 207563.03],
    [1700000, 1428571.43, 271428.57], [2000000, 1680672.27, 319327.73],
    [2500000, 2100840.34, 399159.66],
  ]) {
    const l = laboratorio(), r = caso({total});
    const fv = await l.emitir(r);
    const [item] = l.envios[0].solicitud.items;
    assert.equal(item.taxed_price, total);
    assert.equal(item.code, "001");
    assert.equal(item.taxes[0].id, 2131);
    assert.equal(fv.items[0].price, base);
    assert.equal(l.api.certificarIvaSiigo(fv, r.fiscal).iva, impuesto);
    assert.equal(fv.total, total);
    assert.equal(l.envios.length, 1);
    assert.equal(l.envios[0].clave, "CONECTAMOSFVV51");
    if (total === 1700000) assert.equal(r.fiscal.utilidad, 363571.43);
  }
});

test("una línea gravada y un servicio excluido forman un solo documento, las comisiones quedan fuera del precio", async () => {
  const l = laboratorio(), r = caso({total:1290000, servicio:100000});
  const fv = await l.emitir(r);
  assert.equal(l.envios.length, 1);
  assert.equal(fv.items.length, 2);
  assert.equal(fv.items[1].total, 100000);
  assert.equal(fv.items[1].taxes.length, 0);
  assert.equal(l.envios[0].solicitud.items[1].vat_excluded, true);
  assert.equal(l.api.certificarIvaSiigo(fv, r.fiscal).iva, 190000);
  assert.equal(fv.total, 1290000);
  assert.equal(r.fiscal.comisionFinanciera, 50000);
  assert.equal(r.fiscal.utilidad, 35000);
});

test("contado, exceso de un centavo y timbrado deshabilitado se detienen antes de la autenticación simulada", async () => {
  for (const [r, motivo] of [
    [caso({contado:true}), /contado/],
    [caso({total:2500000.01}), /superior a \$2\.500\.000/],
    [caso({total:2500001, contado:true}), /contado.*superior/],
    [caso(), null],
  ]) {
    const l = laboratorio();
    if (!motivo) r.sede.siigoStampSend = false;
    await assert.rejects(l.emitir(r), motivo ?? /borradores/);
    assert.deepEqual(l.historial, []);
  }
});

test("sin impuesto activo o sin consecutivo manual no se llega a terceros ni se intenta el documento", async () => {
  for (const cambios of [{impuesto:{active:false}}, {impuesto:{percentage:5}}, {impuesto:{type:"Retefuente"}},
    {fv:{automatic_number:false, consecutive:null}}, {fv:{active:false}}, {fv:{decimals:false}}]) {
    const l = laboratorio(cambios);
    await assert.rejects(l.emitir(caso()), /IVA activo|consecutivo|document.id|decimales/);
    assert.ok(!l.historial.includes("GET /v1/customers"));
    assert.equal(l.envios.length, 0);
  }
});

test("comprobante de control por valor separa el descuento incluido sin duplicarlo en FV o NC", async () => {
  const l = laboratorio({fv:{discount_type:"Value"},nc:{discount_type:"Value"}});
  const r = caso({total:1190000, descuento:119000});
  const fv = await l.emitir(r);
  const nc = await l.anular(r);
  for (const doc of [fv,nc]) {
    assert.equal(doc.items[0].price, 1100000);
    assert.equal(doc.items[0].discount.value, 100000);
    assert.equal(doc.total,1190000);
    assert.equal(l.api.certificarIvaSiigo(doc,r.fiscal).iva,190000);
  }
  assert.equal(nc.invoice.id, fv.id);
  assert.equal(nc.reason, 2);
});

test("no se certifica IVA ante diferencias en los datos fiscales, borradores o rechazos simulados", async () => {
  const r = caso(), l = laboratorio();
  const original = await l.emitir(r);
  for (const alterar of [
    d => d.total--, d => d.items[0].taxes[0].id++, d => d.items[0].taxes[0].value += 0.01,
    d => d.items[0].taxes[0].base_value--, d => d.items[0].taxes[0].percentage = 5,
    d => d.items[0].discount.value++, d => d.payments[0].value--, d => d.items.push(d.items[0]),
    d => d.items[0].code = "002", d => d.date = "2027-02-30", d => d.annulled = true,
    d => d.stamp.status = "Draft", d => d.stamp.status = "Rejected", d => d.stamp.status = "Pending",
  ]) {
    const doc = structuredClone(original);
    alterar(doc);
    assert.throws(() => l.api.certificarIvaSiigo(doc,r.fiscal), /DIAN|conciliación/);
  }
});

test("la revisión posterior de un documento con impuesto descuadrado detiene la certificación", async () => {
  const l = laboratorio({alResponder(d){ d.items[0].taxes[0].value += 0.01; }});
  const r = caso();
  await assert.rejects(l.emitir(r), /conciliación/);
  await assert.rejects(l.api.consultarFacturaOriginal(r, facturaId), /conciliación/);
  assert.equal(l.envios.length, 1);
});

test("venta, consulta y anulación en otro mes pasan por el adaptador y el SQL de la Bolsa IVA sin duplicados", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Sede" (id int PRIMARY KEY);
    CREATE TABLE "InventarioSede" (id int PRIMARY KEY, referencia text, "tipoProducto" text, origen text);
    CREATE TABLE "Venta" (id int PRIMARY KEY, "inventarioSedeId" int REFERENCES "InventarioSede"(id));
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY, datos jsonb);
    CREATE TABLE "FacturaInventarioStand" (id int PRIMARY KEY, "sedeId" int, total numeric);
    INSERT INTO "Sede" VALUES (1),(2);
    INSERT INTO "InventarioSede" VALUES (17, 'TECNO QA', 'TELEFONIA', 'BODEGA');
    INSERT INTO "Venta" VALUES (51, 17);
    INSERT INTO "RegistroVendedorVenta" VALUES
      (6,'{"ventaIdRelacionada":51,"estadoFacturacion":"PENDIENTE","siigoInvoiceAttempt":0}');
  `);
  for (const script of ["apply-iva.sql", "apply-iva-siigo.sql"]) {
    await pg.exec(readFileSync(new URL("../scripts/" + script, import.meta.url), "utf8"));
  }

  // Solo se emulan los tres métodos Prisma usados para la fila de estado.
  // Las sentencias de la aplicación y sus transacciones se ejecutan en PGlite.
  function prisma(c) {
    const ejecutar = (partes,...args) => c.query(partes.reduce((a,b,i) => a + (i ? "$"+i : "") + b, ""), args);
    const actual = async () => (await c.query('SELECT datos FROM "RegistroVendedorVenta" WHERE id=6')).rows[0].datos;
    async function escribir({where,data}) {
      const fila = await actual();
      assert.equal(where.id, 6);
      for (const [k,v] of Object.entries(where)) {
        if (k !== "id" && (fila[k] ?? null) !== v) return null;
      }
      const siguiente = { ...fila, ...data };
      if (data.siigoInvoiceAttempt?.increment) siguiente.siigoInvoiceAttempt = fila.siigoInvoiceAttempt + data.siigoInvoiceAttempt.increment;
      await c.query('UPDATE "RegistroVendedorVenta" SET datos = $1::jsonb WHERE id=6', [JSON.stringify(siguiente)]);
      return siguiente;
    }
    return {
      $queryRaw: async (...args) => (await ejecutar(...args)).rows,
      $executeRaw: async (...args) => (await ejecutar(...args)).affectedRows,
      $transaction: fn => c.transaction(tx => fn(prisma(tx))),
      registroVendedorVenta: {findFirst: actual, update: escribir, updateMany: async args => ({count: Number(Boolean(await escribir(args)))})},
    };
  }
  const db = prisma(pg), l = laboratorio({estado:"Pending"}), r = caso();
  const {load} = modules(db, { mocks: { "@/lib/siigo":l.api } });
  const {guardarVentaFiscal} = load("lib/iva-server.ts");
  const ruta = load("lib/siigo-fiscal.ts");
  const {consultarBolsaIva} = load("lib/iva-dashboard.ts");
  const estado = db.registroVendedorVenta.findFirst;
  const bolsa = (mes,sede=null) => consultarBolsaIva(admin,{
    key:"2027-0"+mes, end:new Date(Date.UTC(2027,mes,1,5)),
  }, sede);
  await guardarVentaFiscal(db,r.fiscal,1,"QA");
  await assert.rejects(ruta.emitirFacturaFiscal(r,"AUTO","QA"), /pendiente/);
  assert.equal((await estado()).estadoFacturacion,"PENDIENTE_DIAN");
  assert.equal((await bolsa(1)).facturas,0);
  await assert.rejects(ruta.emitirFacturaFiscal(r,"LOTE","QA"),/ya tiene factura/);
  assert.equal(l.envios.length,1);
  l.original.stamp.status = "Accepted";
  l.fecha("2027-02-01");
  await ruta.consultarEstadoFiscal({...r, ...await estado()}, "QA");
  const enero = await bolsa(1,1);
  assert.equal(enero.facturas,1);
  assert.equal(Number(enero.mes),223529.41);
  assert.equal(Number((await bolsa(1,2)).mes),0);
  assert.equal(Number((await bolsa(2)).acumulado),223529.41);
  await assert.rejects(ruta.consultarEstadoFiscal({...r, ...await estado()}, "QA"),/pendiente/);
  await ruta.emitirNotaFiscal({...r, ...await estado()}, "QA");
  const febrero = await bolsa(2);
  assert.equal(febrero.notas,1);
  assert.equal(Number(febrero.mes),-223529.41);
  assert.equal(Number(febrero.acumulado),0);
  assert.deepEqual(await bolsa(1,1),enero);
  assert.equal((await estado()).siigoCreditNoteId,notaId);
  await assert.rejects(ruta.emitirNotaFiscal({...r, ...await estado()}, "QA"),/ya tiene nota/);
  assert.deepEqual(l.envios.map(e=>e.clave), ["CONECTAMOSFVV51","CONECTAMOSNCV51"]);
  const docs = (await pg.query('SELECT tipo,fecha::text,iva::text FROM "IvaFacturado" ORDER BY fecha')).rows;
  assert.deepEqual(docs, [
    { tipo:"FV", fecha:"2027-01-31", iva:"223529.41" },
    { tipo:"NC", fecha:"2027-02-01", iva:"223529.41" },
  ]);
  assert.deepEqual((await pg.query('SELECT fecha::text FROM "ReversionFiscal"')).rows, []);
  const [conservada] = (await pg.query('SELECT total::float8, iva::float8, utilidad::float8 FROM "VentaFiscal"')).rows;
  assert.deepEqual(conservada, { total: r.fiscal.total, iva: r.fiscal.iva, utilidad: r.fiscal.utilidad });
  t.diagnostic("En memoria · " + JSON.stringify(docs));
});
