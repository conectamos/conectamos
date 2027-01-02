import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

const { load } = modules({});
const { liquidarVenta, fechaBogota, motivoPausaVenta } = load("lib/iva.ts");
const { prepararFacturacionVenta, documentoFacturableVenta } = load("lib/iva-facturacion.ts");
const producto = {
  id: 1, categoria: "TELEFONIA", desde: "2027-01-01", tratamiento: "GRAVADO",
  porcentaje: 19, impuestoSiigoId: 2131, codigoSiigo: "001",
};
const venta = {
  precioFinal: 1700000, descripcion: "Equipo", descuento: 0, servicio: 0, detalleServicio: "",
  costoBruto: 1190000, costoContable: 1000000, comision: 20000, salida: 10000,
  pagos: [{ tipo: "EFECTIVO", valor: 200000 }],
  financieras: [{ nombre: "PAYJOY", valorBruto: 1500000, valorNeto: 1440000 }],
};
const contado = {
  ...venta, pagos: [{ tipo: "VOUCHER", valor: 200000 }, { tipo: "TRANSFERENCIA", valor: 1500000 }],
  financieras: [{ nombre: "ADDI", valorBruto: 0, valorNeto: 0 }],
};

function comparar(datos, fecha, esIphone, servicio) {
  const base = liquidarVenta(datos, producto, servicio);
  const nueva = liquidarVenta(datos, producto, servicio, { fecha, esIphone });
  const preparar = fiscal => prepararFacturacionVenta({
    ...fiscal, ventaId: 1, registroId: 1, fecha, serial: "001", descripcion: datos.descripcion,
    pagos: datos.pagos, financieras: datos.financieras,
  });
  // La pausa del iPhone cambia la autorización de emitir, sin alterar el documento proyectado.
  const { ajusteUtilidad, utilidad, esIphone: marca, pausaFacturacion, ...resto } = nueva;
  const pausaIphone = esIphone && fecha >= "2027-01-01";
  assert.equal(marca, fecha >= "2027-01-01" ? esIphone : undefined);
  assert.ok(!("esIphone" in base));
  const razones = pausaFacturacion?.split(" · ") ?? [];
  assert.equal(razones.filter(r => r === "Venta de iPhone").length, pausaIphone ? 1 : 0);
  assert.deepEqual(razones.filter(r => r !== "Venta de iPhone"), base.pausaFacturacion?.split(" · ") ?? []);
  assert.deepEqual({ ...resto, utilidad: base.utilidad, pausaFacturacion: base.pausaFacturacion }, base);
  if (ajusteUtilidad) assert.equal(ajusteUtilidad.utilidadSinExcepcion, base.utilidad);
  else assert.equal(utilidad, base.utilidad);
  const preparada = preparar(nueva);
  assert.deepEqual(preparada.facturacion, preparar(base).facturacion);
  assert.deepEqual(documentoFacturableVenta(preparada), documentoFacturableVenta(preparar(base)));
  assert.deepEqual(preparada.ajusteUtilidad, ajusteUtilidad);
  return preparada;
}

test("el contado y el iPhone de contado omiten el IVA de utilidad una sola vez, con voucher y costo descontable", () => {
  for (const esIphone of [false, true]) {
    for (const fecha of ["2027-01-01", "2027-02-01", "2028-07-31"]) {
      const v = comparar(contado, fecha, esIphone);
      assert.equal(v.contado, true);
      assert.equal(v.pausaFacturacion, esIphone ? "Venta de contado · Venta de iPhone" : "Venta de contado");
      assert.equal(v.iva, 271428.57);
      assert.equal(v.comisionMedios, 10000);
      assert.equal(v.utilidad, 660000);
      assert.deepEqual(v.ajusteUtilidad, {
        motivo: esIphone ? "CONTADO_IPHONE" : "CONTADO",
        ivaOmitido: 271428.57, utilidadSinExcepcion: 388571.43,
      });
    }
  }
});

test("el iPhone financiado mantiene la emisión en pausa en enero y meses posteriores sin modificar la proyección", () => {
  for (const [fecha, facturado] of [["2027-01-31", 1500000], ["2027-02-01", 1700000], ["2028-01-01", 1700000]]) {
    const v = comparar(venta, fecha, true);
    assert.equal(v.facturacion.total, facturado);
    assert.equal(v.pausaFacturacion, "Venta de iPhone");
    assert.equal(motivoPausaVenta(v, "PAYJOY"), "Venta de iPhone");
    assert.equal(motivoPausaVenta({ ...v, pausaFacturacion: null, ajusteUtilidad: undefined }, "PAYJOY"), "Venta de iPhone");
    assert.equal(v.utilidad, 610000);
    assert.deepEqual(v.ajusteUtilidad, { motivo: "IPHONE", ivaOmitido: 271428.57, utilidadSinExcepcion: 338571.43 });
  }
});

test("el motivo de iPhone no se infiere de textos ni altera pausas históricas o el tope", () => {
  const previa = { total: 2500000, contado: false, descripcion: "iPhone" };
  assert.equal(motivoPausaVenta(previa, "ADDI"), null);
  assert.equal(motivoPausaVenta({ ...previa, esIphone: true }, "ADDI"), "Venta de iPhone");
  assert.equal(motivoPausaVenta({ ...previa, pausaFacturacion: "Pausa original" }, "ADDI"), "Pausa original");
  assert.equal(motivoPausaVenta({ total: 2500000 }, "CONTADO CLARO"), "Venta de contado");
  assert.match(motivoPausaVenta({ total: 2500000.01, esIphone: true }, "CONTADO"), /^Venta de contado · Venta de iPhone · Total superior/);
  assert.equal(comparar(venta, "2026-12-31", true).pausaFacturacion, null);
});

test("toda financiera usa el IVA del precio completo con inicial y antes de intermediación", () => {
  for (const nombre of ["ADDI", "CELYA", "KAIOWA", "SISTECREDITO", "SUMAS+", "SUMASPAY", "ESMIO",
    "ESMIOPCION", "PAYJOY", "FINSER", "FINSER PAY", "FINSERPAY", "ALCANOS", "BANCO BOGOTA",
    "ALO CREDIT", "GORA", "NUEVA FINANCIERA"]) {
    const v = comparar({ ...venta, financieras: [{ ...venta.financieras[0], nombre }] }, "2027-01-05", false);
    assert.equal(v.facturacion.total, 1500000);
    assert.equal(v.iva, 271428.57, nombre);
    assert.equal(v.utilidad, 338571.43, nombre);
    assert.ok(!("ajusteUtilidad" in v));
  }
});

test("una venta mixta con dos financieras superior a $2.500.000 mantiene el IVA total aunque se pause la factura", () => {
  const mixta = {
    ...venta, precioFinal: 2975000, pagos: [{ tipo: "VOUCHER", valor: 200000 }],
    financieras: [...venta.financieras, { nombre: "FINSER PAY", valorBruto: 1275000, valorNeto: 1235000 }],
  };
  for (const esIphone of [false, true]) {
    const v = comparar(mixta, "2027-01-15", esIphone);
    assert.equal(v.contado, false);
    assert.match(v.pausaFacturacion, /superior/);
    assert.deepEqual([v.total, v.iva, v.neto, v.comisionFinanciera], [2975000, 475000, 2500000, 100000]);
    assert.equal(v.utilidad, esIphone ? 1835000 : 1360000);
  }
});

test("la excepción de iPhone conserva el IVA de la línea de servicio y el descuento únicamente en su desglose", () => {
  const datos = {
    ...venta, precioFinal: 1295000, servicio: 105000, detalleServicio: "Instalación", descuento: 60000,
    pagos: [{ tipo: "EFECTIVO", valor: 105000 }],
    financieras: [{ nombre: "ADDI", valorBruto: 1190000, valorNeto: 1150000 }],
  };
  const v = comparar(datos, "2027-02-02", true, { ...producto, id: 2, categoria: "SERVICIO", porcentaje: 5 });
  assert.deepEqual(v.lineas.map(l => [l.iva, l.descuento]), [[190000, 60000], [5000, 0]]);
  assert.equal(v.utilidad, 225000);
  assert.deepEqual(v.ajusteUtilidad, { motivo: "IPHONE", ivaOmitido: 195000, utilidadSinExcepcion: 30000 });
});

test("la política solo se aplica en nuevas liquidaciones a partir de medianoche de Bogotá", () => {
  const anterior = fechaBogota(new Date("2027-01-01T04:59:59.999Z"));
  const inicio = fechaBogota(new Date("2027-01-01T05:00:00Z"));
  assert.ok(!("ajusteUtilidad" in comparar(contado, anterior, true)));
  assert.equal(comparar(contado, inicio, true).ajusteUtilidad.motivo, "CONTADO_IPHONE");
  assert.ok(!("ajusteUtilidad" in liquidarVenta(contado, producto)));
});
