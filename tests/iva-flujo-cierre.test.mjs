import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { comprobarCierreIva } from "./iva-flujo-cierre.mjs";

test("arqueo y cierres de enero en Bogotá excluyen el crédito y la transferencia del efectivo físico", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const venta = {
    id:41, idVenta:"QA-41", fecha:new Date("2027-02-01T04:59:59.999Z"), sedeId:1,
    serial:"000000000000041", servicio:"TELEFONIA",
    ingreso:300000, ingreso1:"EFECTIVO", primerValor:100000, ingreso2:"TRANSFERENCIA", segundoValor:200000,
    financierasDetalle:[
      {nombre:"FINSER",valorBruto:700000,valorNeto:650000},
      {nombre:"ADDI",valorBruto:700000,valorNeto:700000},
    ],
    utilidad:363571.43, comision:10000, salida:5000, cajaOficina:85000,
  };
  const resultado = await comprobarCierreIva({
    pg, venta, registro:{ventaIdRelacionada:41,documentoNumero:"000001",serialImei:venta.serial,sedeId:1},
    fecha:"2027-01-31", sede:{id:1,nombre:"SEDE 1"}, cajaEsperada:85000, utilidadEsperada:363571.43,
    movimientos:[{id:1,tipo:"INGRESO",concepto:"OTRA SEDE",valor:800000,createdAt:venta.fecha,sedeId:2}],
  });
  assert.deepEqual(resultado.arqueo,{ cajaSistema:85000, totalContado:85000, diferencia:0, estado:"CUADRADO" });
  assert.deepEqual(resultado.diario,{
    ventas:1, caja:85000, utilidad:363571.43, financieras:1400000,
    cobrosDirectos:300000, transferencia:200000, voucher:0,
  });
  assert.deepEqual(resultado.mensual,resultado.diario);
});
