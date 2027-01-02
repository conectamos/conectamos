import { esRolAdministrativo } from "@/lib/access-control";
import { getMonthlyCommercialSummary } from "@/lib/dashboard-commercial-summary";
import {
  calcularTotalesFinancieros,
  getFinancialDashboardSummary,
} from "@/lib/dashboard-financial-summary";
import type { MonthlyReportsView } from "@/lib/monthly-reports-view";
import prisma from "@/lib/prisma";
import { ORDEN_CATALOGO_SEDES } from "@/lib/sedes";
import { getBogotaMonthRangeFromInput, getCurrentBogotaMonthInput } from "@/lib/ventas-utils";
import { FIRST_FROZEN_PERIOD } from "./monthly-report-period";

export class MonthlyReportsAccessError extends Error {
  constructor(message: string, public readonly code: "UNAUTHENTICATED" | "FORBIDDEN") {
    super(message);
    this.name = "MonthlyReportsAccessError";
  }
}

export class MonthlyReportPendingError extends Error {}
export class MonthlyReportUnavailableError extends Error {}

export async function getMonthlyReportsView(
  session: { nombre?: string | null; usuario?: string | null; rolNombre: string } | null,
  options?: { period?: string | null; sedeId?: string | number | null }
): Promise<MonthlyReportsView> {
  if (!session) throw new MonthlyReportsAccessError("No autenticado", "UNAUTHENTICATED");
  if (!esRolAdministrativo(session.rolNombre)) {
    throw new MonthlyReportsAccessError("No tienes acceso a los reportes", "FORBIDDEN");
  }

  const periodoSolicitado = options?.period || getCurrentBogotaMonthInput();
  const periodoCorte = getBogotaMonthRangeFromInput(periodoSolicitado)
    ?? getBogotaMonthRangeFromInput(getCurrentBogotaMonthInput());
  if (!periodoCorte) throw new Error("No se pudo resolver el periodo del reporte");
  // Ambos lectores reciben el mismo periodo aplicado, incluso si el parámetro original era inválido.
  const periodoSeleccionado = periodoCorte.key;
  if (periodoSeleccionado < FIRST_FROZEN_PERIOD) {
    const inicio = getBogotaMonthRangeFromInput(FIRST_FROZEN_PERIOD)?.label ?? FIRST_FROZEN_PERIOD;
    throw new MonthlyReportUnavailableError(`El historial de reportes comienza en ${inicio}. Elige otro mes.`);
  }
  if (Date.now() >= periodoCorte.end.getTime()) {
    const { readMonthlyFreeze } = await import("@/lib/monthly-report-freeze");
    const frozen = await readMonthlyFreeze(periodoSeleccionado, Number(options?.sedeId || 0));
    if (!frozen) throw new MonthlyReportPendingError("Aún no hay un cierre guardado para este mes y cobertura.");
    const { sede, ...datos } = frozen;
    return {
      ...datos,
      usuario: { nombre: session.nombre || session.usuario || "Admin", rolNombre: session.rolNombre },
      consulta: {
        period: periodoSeleccionado, periodLabel: periodoCorte.label,
        sedeId: sede ? String(sede.id) : "", cobertura: sede?.nombre ?? "Todas las sedes",
      },
    };
  }
  const sedes = await prisma.sede.findMany({
    select: { id: true, nombre: true },
    orderBy: ORDEN_CATALOGO_SEDES,
  });
  // ADMIN/AUDITOR ya tenían acceso total: se mantiene el fallback de cobertura original.
  const sedeIdSolicitada = Number(options?.sedeId || 0);
  const sedeSeleccionada = Number.isInteger(sedeIdSolicitada) && sedeIdSolicitada > 0
    ? sedes.find((sede) => sede.id === sedeIdSolicitada) || null
    : null;
  const sedeSeleccionadaId = sedeSeleccionada?.id ?? null;
  const coberturaLabel = sedeSeleccionada?.nombre || "Todas las sedes";
  // La vista provisional nunca escribe cierres aunque la consulta cruce la medianoche.
  const [resumen, financiero] = await Promise.all([
    getMonthlyCommercialSummary({ period: periodoSeleccionado, sedeId: sedeSeleccionadaId }),
    getFinancialDashboardSummary({
      sedeId: sedeSeleccionadaId,
      fechaCorte: periodoCorte.end,
    }),
  ]);

  return {
    usuario: { nombre: session.nombre || session.usuario || "Admin", rolNombre: session.rolNombre },
    consulta: {
      period: resumen.periodo.key,
      periodLabel: resumen.periodo.label,
      sedeId: sedeSeleccionadaId ? String(sedeSeleccionadaId) : "",
      cobertura: coberturaLabel,
    },
    sedes,
    mensual: {
      utilidad: resumen.utilidad,
      ventas: resumen.ventas,
      financieraLider: resumen.topFinancieras[0] ?? null,
    },
    financiero,
    totales: calcularTotalesFinancieros(financiero),
    cierre: {
      source: "live",
      fechaCorte: periodoCorte.end.toISOString(),
      capturedAt: null,
    },
    rankings: {
      oficina: resumen.topSedesJalador,
      sede: resumen.topVentasSede,
      jalador: resumen.topJaladores,
      cerrador: resumen.topCerradores,
      financiera: resumen.topFinancieras,
    },
  };
}
