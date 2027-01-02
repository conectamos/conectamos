import type { CommercialRankingItem } from "@/lib/dashboard-commercial-summary";
import type { FinancialDashboardSummary } from "@/lib/dashboard-financial-summary";

export type MonthlyReportsView = {
  usuario: { nombre: string; rolNombre: string };
  consulta: { period: string; periodLabel: string; sedeId: string; cobertura: string };
  sedes: Array<{ id: number; nombre: string }>;
  mensual: {
    utilidad: number;
    ventas: number;
    financieraLider: CommercialRankingItem | null;
  };
  financiero: FinancialDashboardSummary;
  totales: { totalFinancieras: number; activos: number; pasivos: number; resultadoNeto: number };
  cierre: {
    source: "live" | "snapshot";
    fechaCorte: string | null;
    capturedAt: string | null;
    commercialFrozen?: boolean;
    reconstructed?: boolean;
    preservedBalance?: boolean;
    historicalChecks?: {
      cashPolicy: boolean;
      sales: number;
      uncertainBalance: boolean;
      difference?: boolean;
    };
    needsReview?: boolean;
    revisionAt?: string | null;
  };
  rankings: {
    oficina: CommercialRankingItem[];
    sede: CommercialRankingItem[];
    jalador: CommercialRankingItem[];
    cerrador: CommercialRankingItem[];
    financiera: CommercialRankingItem[];
  };
};

export function formatoPesos(valor: number) {
  const numero = Number(valor || 0);
  const absoluto = Math.abs(numero);
  const centavos = Number(absoluto.toFixed(2));
  return `${numero < 0 ? "-" : ""}$ ${absoluto.toLocaleString("es-CO", {
    minimumFractionDigits: Number.isInteger(centavos) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatoNumero(valor: number) {
  return Number(valor || 0).toLocaleString("es-CO");
}

const fechaHoraBogota = new Intl.DateTimeFormat("es-CO", {
  timeZone: "America/Bogota",
  day: "2-digit", month: "2-digit", year: "numeric",
  hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true,
});

export function formatoFechaHora(value: string | null | undefined, offsetMs = 0) {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? fechaHoraBogota.format(timestamp + offsetMs) : "";
}

export function estadoCierreMensual(cierre: MonthlyReportsView["cierre"]) {
  const guardado = cierre.source === "snapshot";
  const soloBalance = guardado && !cierre.commercialFrozen;
  const conservado = guardado && cierre.commercialFrozen && cierre.preservedBalance;
  let estado = "Reporte provisional";
  let aviso = "";
  if (guardado) {
    estado = "Cierre mensual congelado";
    if (soloBalance) {
      estado = cierre.reconstructed ? "Balance reconstruido" : "Balance congelado";
      aviso = "Las ventas, la utilidad y las clasificaciones se recalculan en cada consulta.";
    } else if (conservado) {
      aviso = "Se conservó el balance original y se reconstruyó el resumen comercial.";
    } else if (cierre.reconstructed) {
      estado = "Cierre reconstruido y congelado";
    }
  }
  if (cierre.needsReview) {
    estado = guardado ? `${estado} · Pendiente de revisión` : "Cierre pendiente de revisión";
  }
  const checks = cierre.historicalChecks;
  if (checks) {
    aviso = [
      checks.cashPolicy ? "Se conservó el balance mostrado con la política de caja vigente y se reconstruyó el resumen comercial." : aviso,
      checks.difference && "El consolidado difiere de la suma de las sedes.",
      checks.uncertainBalance && "Hay movimientos de inventario o préstamos por verificar.",
      checks.sales > 0 && (checks.sales === 1 ? "Una venta tiene cambios posteriores al corte."
        : `${checks.sales} ventas tienen cambios posteriores al corte.`),
    ].filter(Boolean).join(" ");
  }

  // La consulta usa como límite exclusivo la medianoche del mes siguiente.
  const corte = formatoFechaHora(cierre.fechaCorte, -1);
  const captura = guardado ? formatoFechaHora(cierre.capturedAt) : "";
  const revision = guardado ? formatoFechaHora(cierre.revisionAt) : "";
  return {
    estado,
    corte: corte ? `${guardado || cierre.needsReview ? "Corte" : "Corte previsto"} ${corte} (Bogotá)` : "",
    guardado: captura ? `${conservado ? "Balance guardado" : "Guardado"} el ${captura}` : "",
    revision: revision && revision !== captura ? `${conservado ? "Resumen congelado" : "Actualizado"} el ${revision}` : "",
    aviso,
  };
}
