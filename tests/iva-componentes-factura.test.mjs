import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

const loader = modules({});
const iva = loader.load("lib/iva.ts");
const facturacion = loader.load("lib/iva-facturacion.ts");
const telefonia = {
  id: 1, categoria: "TELEFONIA", desde: "2027-01-01", tratamiento: "GRAVADO",
  porcentaje: 19, impuestoSiigoId: 13156, codigoSiigo: "001",
};
const centavos = values => values.reduce((sum, value) => sum + iva.centavos(value), 0);
const clone = value => structuredClone(value);

function venta({ fecha = "2027-01-18", inicial = 100000, credito = 1000000,
  intermediacion = 0, nombre = "SUMASPAY", pagos, financieras, servicio = 0,
  reglaServicio, comision = 0, salida = 0 } = {}) {
  pagos ??= inicial ? [{ tipo: "EFECTIVO", valor: inicial }] : [];
  financieras ??= credito ? [{ nombre, nombreNormalizado: nombre, valorBruto: credito, valorNeto: credito - intermediacion }] : [];
  const precioFinal = (centavos(pagos.map(pago => pago.valor)) + centavos(financieras.map(f => f.valorBruto))) / 100;
  return {
    ...iva.liquidarVenta({ precioFinal, descripcion: "NOTE 17 256GB", descuento: 0, servicio,
      detalleServicio: servicio ? "Servicio adicional" : "", costoBruto: 785000, costoContable: 785000,
      pagos, financieras, comision, salida }, telefonia, reglaServicio),
    ventaId: 41, registroId: 91, fecha, serial: "350000000000041", descripcion: "NOTE 17 256GB",
    pagos, financieras,
  };
}

function preparar(original) {
  const antes = clone(original);
  const nueva = facturacion.prepararFacturacionVenta(original);
  assert.deepEqual(original, antes, "preparar la factura no cambia la operación de CONECTAMOS");
  return nueva;
}

test("enero factura el millón de SUMASPAY y conserva inicial, IVA comercial y utilidad sobre 1.100.000", () => {
  const original = venta();
  const preparada = preparar(original);
  const documento = facturacion.documentoFacturableVenta(preparada);
  assert.equal(documento.total, 1000000);
  assert.equal(documento.lineas.length, 1);
  assert.deepEqual(
    [documento.lineas[0].total, documento.lineas[0].base, documento.lineas[0].iva, documento.lineas[0].regla.codigoSiigo],
    [1000000, 840336.13, 159663.87, "001"],
  );
  assert.deepEqual(documento.pagos, []);
  assert.deepEqual(documento.financieras, original.financieras);
  assert.equal(documento.contado, false);
  assert.equal(preparada.facturacion.version, 1);
  assert.equal(preparada.facturacion.pendienteInicial.total, 100000);
  assert.deepEqual([preparada.facturacion.pendienteInicial.neto, preparada.facturacion.pendienteInicial.iva],
    [84033.62, 15966.38]);
  assert.deepEqual(preparada.facturacion.pendienteInicial.pagos, original.pagos);
  assert.equal(centavos([preparada.facturacion.iva, preparada.facturacion.pendienteInicial.iva]), iva.centavos(preparada.iva));
  assert.equal(centavos([preparada.facturacion.neto, preparada.facturacion.pendienteInicial.neto]), iva.centavos(preparada.neto));
  assert.deepEqual(preparada.pagos, [{ tipo: "EFECTIVO", valor: 100000 }]);
  assert.deepEqual([preparada.total, preparada.iva, preparada.neto, preparada.utilidad, preparada.costoContable],
    [1100000, 175630.25, 924369.75, 139369.75, 785000]);
  assert.equal(iva.motivoPausaVenta(preparada, "SUMASPAY"), null);
});

test("todas las financieras conservan la misma regla del componente financiado", () => {
  for (const nombre of ["ADDI", "CELYA", "KAIOWA", "SISTECREDITO", "SUMAS+", "SUMASPAY", "ESMIO",
    "ESMIOPCION", "PAYJOY", "FINSER", "FINSER PAY", "FINSERPAY", "ALCANOS", "BANCO BOGOTA", "ALO CREDIT", "GORA"]) {
    const original = venta({ nombre });
    const documento = facturacion.documentoFacturableVenta(preparar(original));
    assert.equal(documento.total, 1000000, nombre);
    assert.equal(documento.lineas[0].iva, 159663.87, nombre);
    assert.equal(documento.financieras[0].nombre, nombre);
    assert.equal(original.utilidad, 139369.75, nombre);
  }
});

test("varios créditos suman sus importes brutos en una factura, aunque tengan intermediación", () => {
  const original = venta({ financieras: [
    { nombre: "SUMASPAY", valorBruto: 400000, valorNeto: 400000 },
    { nombre: "ADDI", valorBruto: 600000, valorNeto: 570000 },
  ] });
  const documento = facturacion.documentoFacturableVenta(preparar(original));
  assert.equal(documento.total, 1000000);
  assert.equal(documento.lineas[0].iva, 159663.87);
  assert.equal(documento.financieras.length, 2);
  assert.equal(original.comisionFinanciera, 30000);
  assert.equal(original.utilidad, 109369.75);
});

test("las comisiones se descuentan de la utilidad y mantienen el crédito bruto de la factura", () => {
  const original = venta({ intermediacion: 50000, comision: 10000, salida: 5000 });
  const documento = facturacion.documentoFacturableVenta(preparar(original));
  assert.equal(documento.total, 1000000);
  assert.equal(documento.financieras[0].valorBruto, 1000000);
  assert.equal(documento.financieras[0].valorNeto, 950000);
  assert.equal(original.utilidad, 74369.75);
});

test("la inicial conserva sus medios originales en CONECTAMOS y queda pendiente en enero", () => {
  const original = venta({ pagos: [{ tipo: "TRANSFERENCIA", valor: 60000 }, { tipo: "VOUCHER", valor: 40000 }] });
  const preparada = preparar(original);
  const documento = facturacion.documentoFacturableVenta(preparada);
  assert.deepEqual(preparada.pagos, original.pagos);
  assert.equal(preparada.comisionMedios, 2000);
  assert.equal(preparada.utilidad, 137369.75);
  assert.equal(preparada.facturacion.pendienteInicial.total, 100000);
  assert.deepEqual(documento.pagos, []);
  assert.equal(documento.total, 1000000);
});

test("desde febrero la factura incluye la inicial y el crédito y conserva sus medios de pago", () => {
  for (const fecha of ["2027-02-01", "2027-02-28", "2028-01-18"]) {
    const original = venta({ fecha });
    const preparada = preparar(original);
    const documento = facturacion.documentoFacturableVenta(preparada);
    assert.equal(documento.total, 1100000, fecha);
    assert.deepEqual(documento.pagos, original.pagos);
    assert.equal(documento.lineas[0].iva, 175630.25);
    assert.equal(preparada.facturacion.pendienteInicial.total, 0);
    assert.equal(preparada.utilidad, 139369.75);
  }
});

test("la fecha guardada de Bogotá define enero y febrero aunque la emisión se reintente después", () => {
  for (const [instante, fecha, total] of [
    ["2027-01-01T04:59:59.999Z", "2026-12-31", 1100000],
    ["2027-01-01T05:00:00Z", "2027-01-01", 1000000],
    ["2027-02-01T04:59:59.999Z", "2027-01-31", 1000000],
    ["2027-02-01T05:00:00Z", "2027-02-01", 1100000],
  ]) {
    assert.equal(iva.fechaBogota(new Date(instante)), fecha);
    const preparada = preparar(venta({ fecha }));
    assert.equal(facturacion.documentoFacturableVenta(preparada).total, total);
  }
});

test("los registros históricos sin instantánea conservan su documento completo y sus valores", () => {
  const historica = venta();
  const antes = clone(historica);
  const documento = facturacion.documentoFacturableVenta(historica);
  assert.equal(documento.total, 1100000);
  assert.deepEqual(documento.lineas, historica.lineas);
  assert.deepEqual(documento.pagos, historica.pagos);
  assert.deepEqual(historica, antes);
  assert.equal(historica.facturacion, undefined);
});

test("repreparar una instantánea ya guardada conserva el documento original del reintento", () => {
  const original = preparar(venta());
  const antes = clone(original);
  const repetida = facturacion.prepararFacturacionVenta(original);
  assert.deepEqual(repetida, antes);
  assert.equal(facturacion.documentoFacturableVenta(repetida).total, 1000000);
});

test("sin inicial el crédito cubre la venta completa y no queda componente pendiente", () => {
  const preparada = preparar(venta({ inicial: 0 }));
  const documento = facturacion.documentoFacturableVenta(preparada);
  assert.equal(documento.total, 1000000);
  assert.equal(documento.lineas[0].iva, preparada.iva);
  assert.equal(preparada.facturacion.pendienteInicial.total, 0);
  assert.equal(preparada.utilidad, 55336.13);
});

test("equipo gravado y servicio excluido conservan tratamiento propio en la parte financiada", () => {
  const reglaServicio = { ...telefonia, id: 2, categoria: "SERVICIO", tratamiento: "EXCLUIDO",
    porcentaje: 0, impuestoSiigoId: null, codigoSiigo: "SERVICIO" };
  const preparada = preparar(venta({ inicial: 595, credito: 595, servicio: 190, reglaServicio }));
  const documento = facturacion.documentoFacturableVenta(preparada);
  assert.equal(documento.total, 595);
  assert.equal(documento.lineas.length, 2);
  assert.equal(centavos(documento.lineas.map(linea => linea.total)), 59500);
  assert.deepEqual(documento.lineas.map(linea => [linea.total, linea.regla.tratamiento, linea.regla.codigoSiigo]),
    [[500, "GRAVADO", "001"], [95, "EXCLUIDO", "SERVICIO"]]);
  assert.deepEqual(documento.lineas.map(linea => [linea.base, linea.iva]), [[420.17, 79.83], [0, 0]]);
});

test("un reparto con centavos conserva el importe exacto y el IVA incluido de cada línea", () => {
  const reglaServicio = { ...telefonia, id: 2, categoria: "SERVICIO", porcentaje: 5,
    impuestoSiigoId: 5, codigoSiigo: "SERVICIO" };
  const preparada = preparar(venta({ servicio: 49000.03, reglaServicio }));
  const documento = facturacion.documentoFacturableVenta(preparada);
  assert.equal(centavos(documento.lineas.map(linea => linea.total)), 100000000);
  for (const linea of documento.lineas) {
    assert.equal(iva.centavos(linea.neto) + iva.centavos(linea.iva), iva.centavos(linea.total));
    assert.equal(iva.centavos(linea.base), iva.centavos(linea.neto));
    assert.equal(linea.regla.porcentaje, linea.regla.categoria === "SERVICIO" ? 5 : 19);
  }
});

test("contado y el tope se deciden sobre la venta completa de CONECTAMOS", () => {
  const contado = preparar(venta({ inicial: 1100000, credito: 0 }));
  assert.match(iva.motivoPausaVenta(contado, "CONTADO"), /contado/i);
  const limite = preparar(venta({ inicial: 1500000, credito: 1000000 }));
  assert.equal(iva.motivoPausaVenta(limite, "SUMASPAY"), null);
  const superior = preparar(venta({ inicial: 1500000.01, credito: 1000000 }));
  assert.match(iva.motivoPausaVenta(superior, "SUMASPAY"), /2\.500\.000/);
  assert.equal(facturacion.documentoFacturableVenta(superior).total, 1000000);
  assert.equal(superior.total, 2500000.01);
});
