// Comparativo local y exclusivamente numérico. No construye ni envía documentos.
import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

const { fechaBogota, liquidarLinea, liquidarVenta, centavos } = modules({}).load("lib/iva.ts");
const regla = { id: 1, categoria: "TELEFONIA", desde: "2027-01-01", tratamiento: "GRAVADO", porcentaje: 19 };

function comparar(instante, inicial = 200000, credito = 1000000, comisionFinanciera = 0) {
  const fecha = fechaBogota(new Date(instante));
  if (fecha < regla.desde) return null;
  const importes = {
    precioFinal: (centavos(credito) + centavos(inicial)) / 100, descripcion: "Equipo de ensayo",
    pagos: [{tipo:"EFECTIVO", valor:inicial}],
    financieras: credito ? [{valorBruto:credito, valorNeto:credito-comisionFinanciera}] : [],
    costoBruto:650000, costoContable:650000, servicio:0, detalleServicio:"", descuento:0, comision:0, salida:0,
  };
  const venta = liquidarVenta(importes, regla);
  if (venta.pausaFacturacion) return { fecha, venta, comparativo:null };
  const comparativo = fecha.startsWith("2027-01-")
    ? liquidarLinea(regla,"Solo crédito · referencia de enero",credito)
    : venta.lineas[0];
  return { fecha, venta, comparativo, diferenciaIva:(centavos(venta.iva)-centavos(comparativo.iva))/100 };
}

test("solo enero de 2027 en Bogotá compara la parte financiada, sin recalcular históricos", () => {
  assert.equal(comparar("2027-01-01T04:59:59.999Z"),null);
  for (const [instante,fecha,total] of [
    ["2027-01-01T05:00:00Z","2027-01-01",1000000],
    ["2027-02-01T04:59:59.999Z","2027-01-31",1000000],
    ["2027-02-01T05:00:00Z","2027-02-01",1200000],
    ["2028-01-15T17:00:00Z","2028-01-15",1200000],
  ]) {
    const r = comparar(instante);
    assert.equal(r.fecha, fecha);
    assert.equal(r.comparativo.total,total);
    assert.equal(r.venta.total,1200000);
  }
});

test("el cambio de mes no modifica ingreso neto, IVA generado ni utilidad para la misma venta", t => {
  const ene = comparar("2027-01-31T23:59:59-05:00");
  const feb = comparar("2027-02-01T00:00:00-05:00");
  assert.deepEqual(ene.venta,feb.venta);
  assert.equal(ene.venta.utilidad,358403.36);
  for (const r of [ene,feb]) {
    const {base,iva,total} = r.comparativo;
    assert.deepEqual([base,iva,total,r.diferenciaIva],r===ene
      ? [840336.13,159663.87,1000000,31932.77] : [1008403.36,191596.64,1200000,0]);
    t.diagnostic(JSON.stringify({fecha:r.fecha,base,iva,total,ivaVenta:r.venta.iva,diferenciaIva:r.diferenciaIva}));
  }
});

test("el crédito bruto conserva el IVA incluido aunque la financiera descuente su comisión", () => {
  const enero = comparar("2027-01-15T12:00:00-05:00",200000,1000000,50000);
  assert.equal(enero.comparativo.total,1000000);
  assert.equal(enero.comparativo.iva,159663.87);
  assert.equal(enero.venta.utilidad,308403.36);
  assert.equal(comparar("2027-01-15T12:00:00-05:00",0).diferenciaIva,0);
});

test("el comparativo no elude las pausas por contado ni por el importe total de la venta", () => {
  for (const fecha of ["2027-01-15T12:00:00-05:00","2027-02-15T12:00:00-05:00"]) {
    assert.match(comparar(fecha,1000000,0).venta.pausaFacturacion,/contado/);
    assert.equal(comparar(fecha,200000,1800000).venta.pausaFacturacion,null);
    assert.equal(comparar(fecha,200000.01,1800000).venta.pausaFacturacion,null);
    assert.equal(comparar(fecha,200000,2300000).venta.pausaFacturacion,null);
    assert.equal(comparar(fecha,200000.01,2300000).comparativo,null);
  }
});
