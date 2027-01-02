import { centavos, ErrorFiscal, liquidarLinea, type VentaFiscal, type FacturacionVenta } from "@/lib/iva";

// Se guarda al crear la venta. La fecha corresponde a la aprobación en Bogotá.
export function prepararFacturacionVenta(venta: VentaFiscal): VentaFiscal {
  if (venta.facturacion) return venta;
  const totalVenta = centavos(venta.total);
  const credito = (venta.financieras ?? []).reduce((s, f) => s + centavos(f.valorBruto), 0);
  const inicial = (venta.pagos ?? []).reduce((s, p) => s + centavos(p.valor), 0);
  if (inicial + credito !== totalVenta)
    throw new ErrorFiscal("Los componentes no coinciden con el total de la venta.");
  const soloCredito = venta.fecha >= "2027-01-01" && venta.fecha < "2027-02-01" && credito > 0;
  const total = soloCredito ? credito : totalVenta;
  let restante = total;
  let brutoRestante = totalVenta;
  const lineas = venta.lineas.map((linea) => {
    const bruto = centavos(linea.total);
    const importe = brutoRestante === 0 ? 0 : Number(
      (BigInt(restante) * BigInt(bruto) + BigInt(brutoRestante) / BigInt(2)) / BigInt(brutoRestante)
    );
    restante -= importe;
    brutoRestante -= bruto;
    if (importe === 0) return null;
    if (!soloCredito) return linea;
    const descuento = Number((BigInt(centavos(linea.descuento)) * BigInt(importe) + BigInt(bruto) / BigInt(2)) / BigInt(bruto));
    return liquidarLinea(linea.regla, linea.descripcion, importe / 100, descuento / 100);
  }).filter((linea): linea is NonNullable<typeof linea> => linea !== null);
  if (restante !== 0 || brutoRestante !== 0)
    throw new ErrorFiscal("Las líneas no coinciden con el valor de la venta.");
  const iva = lineas.reduce((s, l) => s + centavos(l.iva), 0);
  const facturacion: FacturacionVenta = {
    version: 1, total: total / 100, iva: iva / 100, neto: (total - iva) / 100,
    lineas, pagos: soloCredito ? [] : (venta.pagos ?? []),
    pendienteInicial: {
      total: (totalVenta - total) / 100,
      iva: (centavos(venta.iva) - iva) / 100,
      neto: (centavos(venta.neto) - total + iva) / 100,
      pagos: soloCredito ? (venta.pagos ?? []) : [],
    },
  };
  return { ...venta, facturacion };
}

// Un histórico sin instantánea mantiene exactamente su documento anterior.
export function documentoFacturableVenta(venta: VentaFiscal) {
  const documento = venta.facturacion ?? venta;
  return {
    total: documento.total, lineas: documento.lineas, pagos: documento.pagos,
    financieras: venta.financieras, contado: venta.contado,
  };
}
