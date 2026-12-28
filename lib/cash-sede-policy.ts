export const CONCEPTO_CAJA_IPHONE_ANGIE = "INGRESO BODEGA IPHONE";
export const NOMBRE_CAJA_IPHONE = "Bodega iPhone";
export const CUENTA_BODEGA_IPHONE = "BODEGA_IPHONE";

export function whereIngresoCajaBodegaIphone() {
  return { tipo: "INGRESO", concepto: CONCEPTO_CAJA_IPHONE_ANGIE };
}

export function esIngresoCajaBodegaIphone(movimiento: { tipo: string; concepto: string }) {
  return movimiento.tipo === "INGRESO" && movimiento.concepto === CONCEPTO_CAJA_IPHONE_ANGIE;
}

export function esConceptoCajaIphoneReservado(concepto: unknown) {
  return String(concepto ?? "").trim().toUpperCase() === CONCEPTO_CAJA_IPHONE_ANGIE;
}

export function nombreCuentaCajaMovimiento(movimiento: { tipo: string; concepto: string; sede?: { nombre: string } | null }) {
  return esIngresoCajaBodegaIphone(movimiento) ? NOMBRE_CAJA_IPHONE : movimiento.sede?.nombre;
}

/** Inventory-only branches track stock and debt, not an operational cash box.
 * Keep their payment history; exclude it from operational cash at query time. */
export function whereCajaOperativa(sedeId?: number | null) {
  return {
    ...(sedeId ? { sedeId } : {}),
    sede: { soloInventarioPorCobrar: false },
  };
}

/** iPhone income belongs to the separate cash account despite its logistical Sede. */
export function whereCajaMovimientoOperativa(sedeId?: number | null, incluirCajaIphone = true) {
  const sede = whereCajaOperativa(sedeId);
  if (sedeId || !incluirCajaIphone) {
    return { ...sede, AND: [{ NOT: whereIngresoCajaBodegaIphone() }] };
  }
  return { AND: [{ OR: [sede, whereIngresoCajaBodegaIphone()] }] };
}

export function valorCajaOperativa(valor: number, soloInventarioPorCobrar?: boolean | null) {
  return soloInventarioPorCobrar === true ? 0 : valor;
}
