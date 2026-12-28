export const CONCEPTO_CAJA_IPHONE_ANGIE = "INGRESO BODEGA IPHONE";
export const CONCEPTO_EGRESO_CAJA_IPHONE = "EGRESO BODEGA IPHONE";
export const NOMBRE_CAJA_IPHONE = "Bodega iPhone";
export const CUENTA_BODEGA_IPHONE = "BODEGA_IPHONE";

export function whereMovimientoCajaBodegaIphone() {
  return {
    OR: [
      { tipo: "INGRESO", concepto: CONCEPTO_CAJA_IPHONE_ANGIE },
      { tipo: "EGRESO", concepto: CONCEPTO_EGRESO_CAJA_IPHONE },
    ],
  };
}

export function esMovimientoCajaBodegaIphone(movimiento: { tipo: string; concepto: string }) {
  return whereMovimientoCajaBodegaIphone().OR.some(({ tipo, concepto }) =>
    movimiento.tipo === tipo && movimiento.concepto === concepto
  );
}

export function esConceptoCajaIphoneReservado(concepto: unknown) {
  const normalizado = String(concepto ?? "").trim().toUpperCase();
  return normalizado === CONCEPTO_CAJA_IPHONE_ANGIE || normalizado === CONCEPTO_EGRESO_CAJA_IPHONE;
}

export function nombreCuentaCajaMovimiento(movimiento: { tipo: string; concepto: string; sede?: { nombre: string } | null }) {
  return esMovimientoCajaBodegaIphone(movimiento) ? NOMBRE_CAJA_IPHONE : movimiento.sede?.nombre;
}

/** Inventory-only branches track stock and debt, not an operational cash box.
 * Keep their payment history; exclude it from operational cash at query time. */
export function whereCajaOperativa(sedeId?: number | null) {
  return {
    ...(sedeId ? { sedeId } : {}),
    sede: { soloInventarioPorCobrar: false },
  };
}

/** Both iPhone income and expenses belong to the separate cash account despite its logistical Sede. */
export function whereCajaMovimientoOperativa(sedeId?: number | null, incluirCajaIphone = true) {
  const sede = whereCajaOperativa(sedeId);
  if (sedeId || !incluirCajaIphone) {
    return { ...sede, AND: [{ NOT: whereMovimientoCajaBodegaIphone() }] };
  }
  return { AND: [{ OR: [sede, whereMovimientoCajaBodegaIphone()] }] };
}

export function valorCajaOperativa(valor: number, soloInventarioPorCobrar?: boolean | null) {
  return soloInventarioPorCobrar === true ? 0 : valor;
}
