import { esAbonoFinanciera, esAbonoFinancieraTransferencia } from "@/lib/abonos-financieros";

type AbonoSaldo = {
  tipo: string;
  entidad: string | null;
  valor: unknown;
};

function valorNumerico(valor: unknown) {
  if (typeof valor === "object" && valor !== null && "toNumber" in valor) {
    return (valor as { toNumber: () => number }).toNumber();
  }
  return Number(valor || 0);
}

export function aplicarAbonosFinancieros(
  financierasVentas: Readonly<Record<string, number>>,
  transferenciasVentas: number,
  abonos: readonly AbonoSaldo[]
) {
  let abonosTransferencia = 0;
  let transferenciasDeFinancieras = 0;
  const abonosPorFinanciera = new Map<string, number>();

  for (const abono of abonos) {
    const tipo = String(abono.tipo || "").trim().toUpperCase();
    const valor = valorNumerico(abono.valor);

    if (tipo === "TRANSFERENCIA") {
      // La liquidación tradicional traslada fondos de transferencias a caja.
      abonosTransferencia += valor;
    } else if (esAbonoFinanciera(tipo)) {
      const entidad = String(abono.entidad || "").trim().toUpperCase();
      abonosPorFinanciera.set(entidad, (abonosPorFinanciera.get(entidad) ?? 0) + valor);

      if (esAbonoFinancieraTransferencia(tipo)) {
        // La financiera paga a transferencias; no hay movimiento de efectivo.
        transferenciasDeFinancieras += valor;
      }
    }
  }

  const saldosPorFinanciera = new Map(Object.entries(financierasVentas));
  for (const [nombre, abonado] of abonosPorFinanciera) {
    if (!nombre && !saldosPorFinanciera.has(nombre)) continue;
    // Si aún no hay una venta de la financiera en el corte, el abono
    // igualmente se descuenta de cero para conservar su contrapartida.
    saldosPorFinanciera.set(nombre, (saldosPorFinanciera.get(nombre) ?? 0) - abonado);
  }

  return {
    financieras: Object.fromEntries(saldosPorFinanciera),
    abonosTransferencia,
    saldoTransferencias: transferenciasVentas + transferenciasDeFinancieras - abonosTransferencia,
  };
}
