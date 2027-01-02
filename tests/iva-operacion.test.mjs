import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "./invoice-payments-test-helpers.mjs";

const { load } = modules({});
const { liquidarLinea, fechaBogota, validarRegla, liquidarVenta, esBienIva19 } = load("lib/iva.ts");
const { prepararFacturacionVenta } = load("lib/iva-facturacion.ts");
const regla = { id: 1, categoria: "TELEFONIA", desde: "2027-01-01", tratamiento: "GRAVADO",
  porcentaje: 19, impuestoSiigoId: 2131, codigoSiigo: "001", motivo: "Prueba de vigencia" };
const venta = { precioFinal: 1700000, descripcion: "Móvil de prueba", servicio: 0,
  descuento: 0, detalleServicio: "", costoBruto: 1190000, costoContable: 1190000,
  comision: 10000, salida: 5000, pagos: [{ tipo: "EFECTIVO", valor: 1700000 }], financieras: [] };
const pruebas = ["apply-iva", "apply-iva-compras", "apply-iva-siigo"];

test("el corte usa la medianoche de Bogotá y no el día UTC ni la fecha de adquisición", () => {
  assert.equal(fechaBogota(new Date("2027-01-01T04:59:59.999Z")), "2026-12-31");
  assert.equal(fechaBogota(new Date("2027-01-01T05:00:00.000Z")), "2027-01-01");
  assert.equal(validarRegla(regla, "2026-12-31").porcentaje, 19);
  for (const cambio of [{ desde:"2026-12-31" }, { desde:"2027-02-29" }, {porcentaje: 0},
    {porcentaje: 19.015}, {porcentaje: -1}, {impuestoSiigoId: null}, {categoria:"CONTADO"},
    { tratamiento:"EXCLUIDO" }, { motivo:" " }]) {
    assert.throws(() => validarRegla({ ...regla, ...cambio }, "2026-12-30"));
  }
  assert.throws(() => validarRegla(regla, "2027-01-01"));
});

test("el código 001 solo se exige al crear reglas de bienes gravados al 19 % y el ID de impuesto sigue siendo explícito", () => {
  for (const categoria of ["TELEFONIA", "ELECTRODOMESTICO"]) {
    const nueva = { ...regla, categoria, impuestoSiigoId: 41 };
    assert.equal(esBienIva19(nueva), true);
    assert.equal(validarRegla(nueva, "2026-12-31").impuestoSiigoId, 41);
    assert.throws(() => validarRegla({ ...nueva, codigoSiigo: "002" }, "2026-12-31"), /001/);
    assert.throws(() => validarRegla({ ...nueva, impuestoSiigoId: undefined }, "2026-12-31"), /impuesto/);
  }
  for (const cambio of [
    { categoria: "SERVICIO", codigoSiigo: "SRV", impuestoSiigoId: 55 },
    { porcentaje: 5, codigoSiigo: "003", impuestoSiigoId: 2132 },
    { tratamiento: "EXCLUIDO", porcentaje: 0, codigoSiigo: "002", impuestoSiigoId: null },
    { tratamiento: "EXENTO", porcentaje: 0, codigoSiigo: "EX", impuestoSiigoId: 62 },
  ]) {
    const nueva = { ...regla, ...cambio };
    assert.equal(esBienIva19(nueva), false);
    assert.equal(validarRegla(nueva, "2026-12-31").codigoSiigo, cambio.codigoSiigo);
  }
  const anterior = Object.freeze({ ...regla, codigoSiigo: "MOV", impuestoSiigoId: 23 });
  const desglose = liquidarVenta(venta, anterior);
  assert.deepEqual(desglose.lineas[0].regla, anterior);
});

test("el precio incluye IVA. La suma de base e impuesto es exacta por centavo", () => {
  const f = liquidarVenta(venta, regla);
  assert.deepEqual([f.total,f.neto,f.iva,f.utilidad], [1700000,1428571.43,271428.57,223571.43]);
  assert.deepEqual([Math.round(f.neto),Math.round(f.iva)], [1428571,271429]);
  for (const porcentaje of [5, 7.25, 19]) {
    for (const valor of [0.01, 1, 100.5, 699999, 1150000, 2300000, 5500000, 9999999.99]) {
      const linea = liquidarLinea({ ...regla, porcentaje }, "Móvil", valor);
      assert.equal(Math.round(100 * (linea.base + linea.iva)), Math.round(100 * valor));
    }
  }
  for (const precioFinal of [NaN, -1, 0, 100.001, 1700001, Infinity])
    assert.throws(() => liquidarVenta({ ...venta, precioFinal }, regla));
});

test("los descuentos aplicados, el servicio y las comisiones se reconocen una sola vez", () => {
  const f = liquidarVenta({ ...venta, precioFinal: 1290000, descuento: 119000, servicio: 100000,
    detalleServicio: "Instalación", costoContable: 1000000,
    pagos: [{ tipo: "VOUCHER", valor: 100000 }, { tipo: "TRANSFERENCIA", valor: 190000 }],
    financieras: [{ valorBruto: 600000, valorNeto: 550000 }, { valorBruto: 400000, valorNeto: 390000 }] },
    regla, { ...regla, id: 2, categoria:"SERVICIO", tratamiento:"EXCLUIDO", porcentaje:0, impuestoSiigoId:null });
  assert.equal(f.lineas.length, 2);
  assert.equal(f.lineas[1].base, 0);
  assert.equal(f.lineas[1].neto, 100000);
  assert.equal(f.iva, 190000);
  assert.equal(f.comisionMedios, 5000);
  assert.equal(f.comisionFinanciera, 60000);
  assert.equal(f.utilidad, 20000);
});

test("PostgreSQL aislado conserva históricos, reglas sucesivas, soporte, venta y nota de otro mes", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Sede" (id int PRIMARY KEY);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY);
    CREATE TABLE "Venta" (id int PRIMARY KEY, utilidad numeric, fecha date, "sedeId" int);
    CREATE TABLE "FacturaInventarioStand" (id int PRIMARY KEY);
    CREATE TABLE "InventarioSede" (id int PRIMARY KEY, imei text, costo numeric, "sedeId" int);
    CREATE TABLE "InventarioPrincipal" (id int PRIMARY KEY, imei text, costo numeric);
    CREATE TABLE "BodegaIphoneEquipo" (id int PRIMARY KEY, imei text, costo numeric);
    INSERT INTO "Sede" VALUES (1);
    INSERT INTO "Venta" VALUES (1, 400000, '2026-12-05', 1), (2, 223571.43, '2090-01-03', 1);
    INSERT INTO "RegistroVendedorVenta" VALUES (19);
    INSERT INTO "InventarioSede" VALUES (6, '000000000000001', 1190000, 1);
  `);
  const historico = 'SELECT id, utilidad, fecha::text FROM "Venta" WHERE id = 1';
  const antes = (await db.query(historico)).rows;
  for (let i = 0; i < 2; i++) {
    for (const nombre of pruebas)
      await db.exec(readFileSync(new URL("../scripts/" + nombre + ".sql", import.meta.url), "utf8"));
  }
  const sql = partes => partes.reduce((s, p, i) => s + (i ? "$" + i : "") + p, "");
  const tx = {
    $queryRaw: async (partes, ...valores) => (await db.query(sql(partes), valores)).rows,
    $executeRaw: async (partes, ...valores) => (await db.query(sql(partes), valores)).affectedRows,
  };
  const api = modules(tx).load("app/api/iva/reglas/route.ts");
  const server = modules(tx).load("lib/iva-server.ts");
  const inventario = modules(tx).load("lib/iva-compras.ts");
  const post = (datos, endpoint = api) => endpoint.POST(new Request("http://localhost/api/iva/reglas", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(datos),
  }));
  const primera = { ...regla, desde: "2090-01-01" };
  assert.equal((await api.GET().then(r => r.json())).reglas.length, 0);
  assert.equal(await server.reglaVigente(tx, "TELEFONIA", "2090-01-02"), null);
  // Datos sintéticos de una vigencia anterior a la selección de 001.
  await db.exec(`INSERT INTO "ReglaIva" (categoria,desde,tratamiento,porcentaje,"impuestoSiigoId","codigoSiigo",autor,motivo)
    VALUES ('ELECTRODOMESTICO','2089-01-01','GRAVADO',19,23,'ELEC-ANT','QA','Regla anterior')`);
  const antigua = await server.reglaVigente(tx, "ELECTRODOMESTICO", "2089-12-31");
  assert.equal(antigua.codigoSiigo, "ELEC-ANT");
  assert.equal((await post({ ...primera, categoria: "ELECTRODOMESTICO" })).status, 201);
  assert.deepEqual(await server.reglaVigente(tx, "ELECTRODOMESTICO", "2089-12-31"), antigua);
  assert.equal((await server.reglaVigente(tx, "ELECTRODOMESTICO", "2090-01-01")).codigoSiigo, "001");
  const auditor = modules(tx, { session: { rolNombre:"AUDITOR", perfilTipo:"AUDITOR" } }).load("app/api/iva/reglas/route.ts");
  assert.equal((await post(primera, auditor)).status, 403);
  assert.equal((await post(primera)).status, 201);
  assert.equal((await post(primera)).status, 409);
  assert.equal((await post({ ...primera, desde: "2090-02-01", porcentaje: 5, codigoSiigo: "003", impuestoSiigoId: 17 })).status, 201);
  assert.equal(await server.reglaVigente(tx,"TELEFONIA","2089-12-31"), null);
  assert.equal((await server.reglaVigente(tx,"TELEFONIA","2090-02-01")).porcentaje, 5);
  const original = await server.reglaVigente(tx,"TELEFONIA","2090-01-03");
  assert.equal(original.porcentaje, 19);
  assert.equal(await inventario.costoContableInventario(tx, 6, 1190000), 1190000);
  const soporte = inventario.validarCompra({ fechaAdquisicion: "2026-12-01", tratamiento: "EXCLUIDA",
    ivaProveedor: "0", ivaDescontable: "0", soporte: "QA-1" }, 1190000);
  await inventario.registrarCompras(tx, { origen:"SEDE", sedeId:1, usuarioId:7, proveedor:"Proveedor de prueba",
    equipos:[{id:6, imei:"000000000000001"}], compra:soporte });
  const datos = prepararFacturacionVenta({ ...liquidarVenta(venta, original), pagos: venta.pagos,
    financieras: venta.financieras, descripcion: venta.descripcion,
    ventaId:2, registroId:19, fecha:"2090-01-03", serial:"000000000000001" });
  await server.guardarVentaFiscal(tx, datos, 1, "QA");
  await assert.rejects(server.guardarVentaFiscal(tx, datos, 1, "QA"), /duplicate key/);
  await assert.rejects(db.exec('UPDATE "VentaFiscal" SET iva = 0'), /inmutable/);
  await assert.rejects(db.exec('DELETE FROM "ReglaIva"'), /inmutable/);
  await assert.rejects(db.exec('UPDATE "InventarioSede" SET costo = 1'), /históricos|adquisición/);
  await server.registrarReversionFiscal(tx, 19, "QA", "NC-1", "2090-02-06");
  await server.registrarReversionFiscal(tx, 19, "QA", "NC-1", "2090-03-01");
  assert.deepEqual((await db.query('SELECT fecha::text FROM "ReversionFiscal"')).rows, [{ fecha:"2090-02-06" }]);
  assert.deepEqual(await server.obtenerVentaFiscal(tx, 19), datos);
  assert.deepEqual((await db.query(historico)).rows, antes);
});
