// El cálculo contable se conserva en centavos. Los formularios pueden mostrar pesos.
export const CATEGORIAS_IVA = ["TELEFONIA", "ELECTRODOMESTICO", "SERVICIO"] as const;
export const INICIO_IVA_MOVILES = "2027-01-01";
export const LIMITE_FACTURACION_VENTA = 2_500_000;
export const LIMITE_FACTURACION_LOTE = 2_000_000;
export const CODIGO_BIEN_IVA19 = "001";

export function esBienIva19(regla: { categoria: string; tratamiento: string; porcentaje: number }): boolean {
  return (regla.categoria === "TELEFONIA" || regla.categoria === "ELECTRODOMESTICO") &&
    regla.tratamiento === "GRAVADO" && regla.porcentaje === 19;
}

export type ReglaIva = {
  id: number;
  categoria: string;
  desde: string;
  tratamiento: "GRAVADO" | "EXENTO" | "EXCLUIDO";
  porcentaje: number;
  impuestoSiigoId: number | null;
  codigoSiigo: string;
  motivo?: string;
  autor?: string;
};

export type TarifaVenta = Pick<ReglaIva, "categoria" | "desde" | "tratamiento" | "porcentaje">;

export type LineaFiscal = {
  regla: ReglaIva;
  descripcion: string;
  total: number;
  base: number;
  iva: number;
  descuento: number;
  neto: number;
};

export type FacturacionVenta = {
  version: 1;
  total: number;
  iva: number;
  neto: number;
  lineas: LineaFiscal[];
  pagos: ValoresVenta["pagos"];
  pendienteInicial: { total: number; iva: number; neto: number; pagos: ValoresVenta["pagos"] };
};

export type VentaFiscal = {
  // Las instantáneas anteriores no traen estos campos.
  contado?: boolean;
  esIphone?: boolean;
  pausaFacturacion?: string | null;
  pagos?: ValoresVenta["pagos"];
  financieras?: ValoresVenta["financieras"];
  facturacion?: FacturacionVenta;
  ajusteUtilidad?: {
    motivo: "CONTADO" | "IPHONE" | "CONTADO_IPHONE";
    ivaOmitido: number;
    utilidadSinExcepcion: number;
  };
  ventaId: number;
  registroId: number;
  fecha: string;
  serial: string;
  descripcion: string;
  lineas: LineaFiscal[];
  total: number;
  iva: number;
  neto: number;
  utilidad: number;
  costoContable: number;
  costoBruto: number;
  comisionFinanciera: number;
  comisionMedios: number;
  comision: number;
  salida: number;
};

export class ErrorFiscal extends Error {}

export function fechaBogota(now = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

export function validarRegla(input: Record<string, unknown>, hoy: string): Omit<ReglaIva, "id" | "autor"> & { motivo: string } {
  const { categoria, desde, tratamiento, porcentaje, impuestoSiigoId, codigoSiigo, motivo } = input;
  if (typeof categoria !== "string" || !CATEGORIAS_IVA.some(c => c === categoria))
    throw new ErrorFiscal("Selecciona una categoría válida.");
  if (typeof desde !== "string" || !/^\d{4}-\d\d-\d\d$/.test(desde) ||
    !Number.isFinite(Date.parse(desde)) || new Date(desde).toISOString().slice(0, 10) !== desde ||
    desde < INICIO_IVA_MOVILES || desde <= hoy)
    throw new ErrorFiscal("Elige una fecha futura a partir del 1 de enero de 2027.");
  if (tratamiento !== "GRAVADO" && tratamiento !== "EXENTO" && tratamiento !== "EXCLUIDO")
    throw new ErrorFiscal("El tratamiento no es válido.");
  if (typeof porcentaje !== "number" || !Number.isFinite(porcentaje) || porcentaje < 0 ||
    porcentaje > 100 || Math.round(porcentaje * 100) / 100 !== porcentaje ||
    (tratamiento === "GRAVADO") !== (porcentaje > 0))
    throw new ErrorFiscal("Revisa la tarifa y el tratamiento. Se admiten hasta dos decimales.");
  if (tratamiento === "EXCLUIDO" ? impuestoSiigoId !== null :
    typeof impuestoSiigoId !== "number" || !Number.isSafeInteger(impuestoSiigoId) || impuestoSiigoId <= 0 || impuestoSiigoId > 2147483647)
    throw new ErrorFiscal("Revisa el identificador del impuesto en Siigo.");
  if (typeof codigoSiigo !== "string" || !codigoSiigo.trim() || codigoSiigo.trim().length > 80)
    throw new ErrorFiscal("Indica el código de producto o servicio en Siigo.");
  // Solo las nuevas vigencias. Las operaciones ya registradas conservan su código original.
  if (esBienIva19({ categoria, tratamiento, porcentaje }) && codigoSiigo.trim() !== CODIGO_BIEN_IVA19)
    throw new ErrorFiscal(`El código de producto en Siigo para equipos gravados al 19 % debe ser ${CODIGO_BIEN_IVA19}.`);
  if (typeof motivo !== "string" || !motivo.trim() || motivo.length > 500)
    throw new ErrorFiscal("Registra el soporte del cambio en un máximo de 500 caracteres.");
  return { categoria, desde, tratamiento, porcentaje, impuestoSiigoId: impuestoSiigoId as number | null,
    codigoSiigo: codigoSiigo.trim(), motivo: motivo.trim() };
}

export function centavos(valor: number): number {
  if (!Number.isFinite(valor) || valor < 0 || valor > 999999999999.99)
    throw new ErrorFiscal("El importe está fuera del rango monetario.");
  const entero = Math.round(valor * 100);
  if (Math.abs(entero / 100 - valor) > 0.000001)
    throw new ErrorFiscal("Usa valores en pesos con hasta dos decimales.");
  return entero;
}

// La pausa conserva la operación, los impuestos y la utilidad.
function motivoPausaPorMonto(total: number, limite: number): string | null {
  return centavos(total) > limite * 100
    ? `Total superior a $${limite.toLocaleString("es-CO")}`
    : null;
}

export function motivoPausaFactura(total: number, contado: boolean, esIphone = false): string | null {
  const motivos = [];
  if (contado) motivos.push("Venta de contado");
  if (esIphone) motivos.push("Venta de iPhone");
  const monto = motivoPausaPorMonto(total, LIMITE_FACTURACION_VENTA);
  if (monto) motivos.push(monto);
  return motivos.join(" · ") || null;
}

// El lote independiente conserva su propio límite, incluso si el pago es inmediato.
export function motivoPausaLoteInventario(total: number): string | null {
  return motivoPausaPorMonto(total, LIMITE_FACTURACION_LOTE);
}

export function motivoPausaVenta(
  venta: Pick<VentaFiscal, "pausaFacturacion" | "total" | "contado" | "esIphone">,
  plataformaCredito: unknown,
): string | null {
  const contado = venta.contado ?? ["CONTADO", "CONTADO CLARO", "CONTADO LIBRES"]
    .includes(String(plataformaCredito ?? "").trim().toUpperCase());
  return venta.pausaFacturacion || motivoPausaFactura(venta.total, contado, venta.esIphone);
}

function comisionVoucherCentavos(bruto: number) {
  return Math.round(bruto * 5 / 100);
}

// La caja recibe el residual después de redondear la comisión.
export function netoVoucher(valor: number) {
  const bruto = centavos(valor);
  return (bruto - comisionVoucherCentavos(bruto)) / 100;
}

export function liquidarLinea<R extends TarifaVenta>(regla: R, descripcion: string, total: number, descuento = 0):
  Omit<LineaFiscal, "regla"> & { regla: R } {
  const bruto = centavos(total);
  const descuentoBruto = centavos(descuento);
  if (!bruto || !descripcion.trim() || descripcion.length > 250)
    throw new ErrorFiscal("Cada línea necesita descripción y un precio final positivo.");
  const tarifa = centavos(regla.porcentaje);
  if (tarifa > 10000 || (regla.tratamiento === "GRAVADO") !== (tarifa > 0))
    throw new ErrorFiscal("La tarifa de la línea es incompatible con su tratamiento.");
  const divisor = BigInt(10000 + tarifa);
  const neto = Number((BigInt(bruto) * BigInt(10000) + divisor / BigInt(2)) / divisor);
  return { regla, descripcion: descripcion.trim(), total: bruto / 100, neto: neto / 100,
    base: regla.tratamiento === "EXCLUIDO" ? 0 : neto / 100, iva: (bruto - neto) / 100,
    descuento: descuentoBruto / 100 };
}

export type ValoresVenta = {
  precioFinal: number;
  descripcion: string;
  descuento: number;
  servicio: number;
  detalleServicio: string;
  costoBruto: number;
  costoContable: number;
  pagos: { tipo: string; valor: number }[];
  financieras: { nombre?: string; nombreNormalizado?: string; valorBruto: number; valorNeto: number }[];
  comision: number;
  salida: number;
};

export function liquidarVenta(
  valores: ValoresVenta,
  producto: ReglaIva,
  servicio?: ReglaIva | null,
  politicaUtilidad?: { fecha: string; esIphone: boolean },
) {
  const total = centavos(valores.precioFinal);
  const adicional = centavos(valores.servicio);
  if (!total || adicional >= total) throw new ErrorFiscal("El precio del equipo debe ser positivo.");
  const lineas = [liquidarLinea(producto, valores.descripcion, (total - adicional) / 100, valores.descuento)];
  if (adicional > 0) {
    if (!servicio || servicio.categoria !== "SERVICIO") throw new ErrorFiscal("Falta la regla de IVA del servicio.");
    lineas.push(liquidarLinea(servicio, valores.detalleServicio, adicional / 100));
  }
  let cobrado = 0, comisionMedios = 0, comisionFinanciera = 0;
  for (const pago of valores.pagos) {
    const valor = centavos(pago.valor);
    cobrado += valor;
    if (pago.tipo === "VOUCHER") comisionMedios += comisionVoucherCentavos(valor);
  }
  let contado = true;
  for (const f of valores.financieras) {
    const bruto = centavos(f.valorBruto);
    if (bruto > 0) contado = false;
    const costo = bruto - centavos(f.valorNeto);
    if (costo < 0) throw new ErrorFiscal("La financiera supera el valor bruto.");
    cobrado += bruto;
    comisionFinanciera += costo;
  }
  if (cobrado !== total) throw new ErrorFiscal("El precio final debe coincidir con los pagos y créditos brutos.");
  const iva = lineas.reduce((suma, linea) => suma + centavos(linea.iva), 0);
  const neto = total - iva;
  const costo = centavos(valores.costoContable);
  if (costo > centavos(valores.costoBruto)) throw new ErrorFiscal("El costo contable supera la compra.");
  const gastos = costo + comisionFinanciera + comisionMedios + centavos(valores.comision) + centavos(valores.salida);
  // Excepción comercial sin vencimiento. La fecha es la aprobación en Bogotá.
  // La tarifa, el IVA generado y los importes de facturación se conservan.
  const vigente = politicaUtilidad !== undefined && politicaUtilidad.fecha >= INICIO_IVA_MOVILES;
  const esIphone = vigente && politicaUtilidad.esIphone;
  const ajusteUtilidad: VentaFiscal["ajusteUtilidad"] =
    vigente && (contado || esIphone)
      ? {
          motivo: contado ? (esIphone ? "CONTADO_IPHONE" : "CONTADO") : "IPHONE",
          ivaOmitido: iva / 100,
          utilidadSinExcepcion: (neto - gastos) / 100,
        }
      : undefined;
  const utilidad = (ajusteUtilidad ? total : neto) - gastos;
  return { total: total / 100, neto: neto / 100, iva: iva / 100, utilidad: utilidad / 100, lineas,
    ...(ajusteUtilidad && { ajusteUtilidad }),
    ...(vigente && { esIphone }),
    contado, pausaFacturacion: motivoPausaFactura(total / 100, contado, esIphone),
    costoContable: valores.costoContable, costoBruto: valores.costoBruto,
    comisionFinanciera: comisionFinanciera / 100, comisionMedios: comisionMedios / 100,
    comision: valores.comision, salida: valores.salida };
}
