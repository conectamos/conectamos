export const TIPO_ABONO_FINANCIERA_TRANSFERENCIA = "FINANCIERA_TRANSFERENCIA";

export type MedioPagoAbono = "EFECTIVO" | "TRANSFERENCIA";
type TipoAbonoAlmacenado = "FINANCIERA" | "TRANSFERENCIA" | typeof TIPO_ABONO_FINANCIERA_TRANSFERENCIA;

function normalizar(value: unknown) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

export function esAbonoFinancieraTransferencia(tipo: unknown) {
  return normalizar(tipo) === TIPO_ABONO_FINANCIERA_TRANSFERENCIA;
}

export function esAbonoFinanciera(tipo: unknown) {
  return normalizar(tipo) === "FINANCIERA" || esAbonoFinancieraTransferencia(tipo);
}

/** Decode the stored type for API consumers. Legacy financial receipts are cash. */
export function desglosarTipoAbono(tipo: string): { tipo: string; medioPago: MedioPagoAbono } {
  return esAbonoFinancieraTransferencia(tipo)
    ? { tipo: "FINANCIERA", medioPago: "TRANSFERENCIA" }
    : { tipo, medioPago: "EFECTIVO" };
}

/** Keep the existing TRANSFERENCIA type for transferring collected balances to cash. */
export function resolverTipoAbono(
  tipo: unknown,
  medioPago: unknown,
  tipoExistente?: string
): { tipoAlmacenado: TipoAbonoAlmacenado } | { error: string } {
  const tipoPublico = normalizar(tipo);
  if (tipoPublico !== "FINANCIERA" && tipoPublico !== "TRANSFERENCIA") {
    return { error: "Tipo inválido" };
  }

  const medioPorDefecto = tipoPublico === "FINANCIERA" && esAbonoFinancieraTransferencia(tipoExistente)
    ? "TRANSFERENCIA"
    : "EFECTIVO";
  const medio = medioPago === undefined ? medioPorDefecto : normalizar(medioPago);

  if (medio !== "EFECTIVO" && medio !== "TRANSFERENCIA") {
    return { error: "Selecciona una forma de pago válida" };
  }
  if (tipoPublico === "TRANSFERENCIA" && medio !== "EFECTIVO") {
    return { error: "El abono de transferencias se registra en efectivo" };
  }

  return {
    tipoAlmacenado: tipoPublico === "FINANCIERA" && medio === "TRANSFERENCIA"
      ? TIPO_ABONO_FINANCIERA_TRANSFERENCIA
      : tipoPublico,
  };
}
