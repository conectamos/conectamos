/** Inventory-only branches track stock and debt, not an operational cash box.
 * Keep their payment history; exclude it from operational cash at query time. */
export function whereCajaOperativa(sedeId?: number | null) {
  return {
    ...(sedeId ? { sedeId } : {}),
    sede: { soloInventarioPorCobrar: false },
  };
}

export function valorCajaOperativa(valor: number, soloInventarioPorCobrar?: boolean | null) {
  return soloInventarioPorCobrar === true ? 0 : valor;
}
