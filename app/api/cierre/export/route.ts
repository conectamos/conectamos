import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { puedeAccederCierre } from "@/lib/access-control";
import { CierreRequestError, readCierreReport } from "@/lib/cierre-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const session = await getSessionUser();
    if (!session) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    if (!puedeAccederCierre(session)) return NextResponse.json({ error: "No tienes acceso al CIERRE financiero." }, { status: 403 });
    const report = await readCierreReport(new URL(request.url).searchParams, session, false, true);
    const book = new ExcelJS.Workbook();
    book.creator = "CONECTAMOS";
    const summary = book.addWorksheet("Cierre");
    summary.addRows([
      ["CIERRE", report.period.label, report.scope.label],
      ["Estado", report.coverageLabel],
      ["Última actualización", report.lastUpdatedAt || "Pendiente"],
      [], ["Financiera", "Unidades de créditos", "Valor del cierre", "Estado", "Fuente", "Pagos recibidos", "Saldo", "Valor sincronizado", "Corrección manual de valor", "Nota del ajuste", "Ajuste actualizado (Colombia)", "Actualizado por", "Unidades sincronizadas", "Unidades corregidas"],
      ...report.financiers.map((r) => [r.name, r.units ?? "Sin confirmar", r.amount ?? "Sin confirmar", r.coverageLabel, r.source,
        r.collectedAmount ?? "Sin registrar", r.balance ?? "Sin calcular", r.syncedAmount ?? "Sin confirmar",
        r.correctedAmount === null ? "No" : "Sí", r.accounting.note || "",
        r.accounting.updatedAt ? new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" }).format(new Date(r.accounting.updatedAt)) : "",
        r.accounting.updatedBy || "", r.syncedUnits ?? "Sin confirmar", r.correctedUnits ?? "Sin ajuste"]),
      ["TOTAL", report.totals.units ?? "Sin confirmar", report.totals.amount ?? "Sin confirmar", "", "",
        report.totals.collectedAmount ?? "Por completar", report.totals.balance ?? "Por completar", report.totals.syncedAmount ?? "Sin confirmar", "", "", "", "", report.totals.syncedUnits ?? "Sin confirmar"],
      ...((report.totals.collectedAmount === null && report.totals.recordedPaymentsAmount !== null)
        || (report.totals.balance === null && report.totals.recordedBalance !== null)
        ? [["TOTAL REGISTRADO", "", "", "", "", report.totals.recordedPaymentsAmount, report.totals.recordedBalance ?? "Sin calcular"],
          ["El saldo se calcula con los valores disponibles del cierre, descontando los pagos registrados."]] : []),
      [], ["Los ajustes de valor y unidades corresponden únicamente al periodo y la sede indicados. El detalle conserva todos los créditos sincronizados; una corrección manual no acredita cobertura completa."],
      [`Financieras ocultas en este periodo: ${report.hiddenFinanciers.length}. No se incluyen en los totales ni en las hojas de este archivo.`],
    ]);
    summary.columns = [{ width: 28 }, { width: 30 }, { width: 30 }, { width: 24 }, { width: 52 },
      { width: 26 }, { width: 26 }, { width: 30 }, { width: 22 }, { width: 54 }, { width: 32 }, { width: 28 }, { width: 24 }, { width: 24 }];
    for (const column of [3, 6, 7, 8]) summary.getColumn(column).numFmt = '"$" #,##0.00';
    summary.getColumn(10).alignment = { wrapText: true, vertical: "top" };
    summary.views = [{ state: "frozen", ySplit: 5 }];
    summary.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + report.financiers.length, column: 14 } };
    const sheet = book.addWorksheet("Créditos", { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = [
      { header: "Financiera", key: "financial", width: 22 }, { header: "Fecha (America/Bogota)", key: "date", width: 25 },
      { header: "Número del crédito", key: "creditNumber", width: 26 }, { header: "Cliente", key: "customerName", width: 32 },
      { header: "Cédula", key: "customerDocument", width: 20 }, { header: "Sede", key: "sedeName", width: 28 },
      { header: "Valor del crédito", key: "amount", width: 24, style: { numFmt: '"$" #,##0.00' } },
      { header: "Estado", key: "status", width: 20 }, { header: "Fuente", key: "source", width: 34 },
    ];
    const formatter = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" });
    for (const row of report.items) sheet.addRow({ ...row, date: formatter.format(new Date(row.date)), creditNumber: row.creditNumber || "No informado", customerName: row.customerName || "No informado" });
    const payments = book.addWorksheet("Pagos recibidos", { views: [{ state: "frozen", ySplit: 1 }] });
    payments.columns = [
      { header: "Financiera", key: "financial", width: 24 },
      { header: "Fecha del pago", key: "date", width: 24 },
      { header: "Importe (COP)", key: "amount", width: 24, style: { numFmt: '"$" #,##0.00' } },
      { header: "Referencia o nota", key: "reference", width: 50 },
    ];
    for (const row of report.financiers) {
      for (const payment of row.accounting.payments) payments.addRow({
        financial: row.name,
        date: payment.date ? payment.date.split("-").reverse().join("/") : "Sin fecha registrada",
        amount: payment.amount, reference: payment.reference || "",
      });
    }
    payments.getColumn("reference").alignment = { wrapText: true, vertical: "top" };
    const sources = book.addWorksheet("Fuentes", { views: [{ state: "frozen", ySplit: 1 }] });
    sources.columns = [
      { header: "Financiera", key: "name", width: 22 }, { header: "Fuente utilizada", key: "source", width: 44 },
      { header: "Estado del cierre", key: "coverage", width: 28 }, { header: "Consulta API", key: "sync", width: 28 },
      { header: "Periodo", key: "period", width: 26 }, { header: "Sede", key: "scope", width: 28 },
      { header: "Referencias", key: "total", width: 16 }, { header: "Consultadas vigentes", key: "consulted", width: 22 },
      { header: "En cola", key: "queued", width: 16 }, { header: "Errores", key: "errors", width: 16 },
      { header: "Sin referencia", key: "withoutReference", width: 20 }, { header: "Última consulta exitosa", key: "lastSuccess", width: 30 },
      { header: "Última actividad", key: "lastActivity", width: 30 }, { header: "Disponible para reintento", key: "resumeAt", width: 30 },
      { header: "Periodo prioritario", key: "priority", width: 30 }, { header: "Observaciones de la respuesta", key: "reasons", width: 48 },
      { header: "Limitación de la fuente", key: "limitation", width: 90 },
      { header: "Avance de consultas", key: "progress", width: 44 },
    ];
    const syncLabels = { DESACTIVADA: "Desactivada", EN_COLA: "En cola", REVISADA_LIMITADA: "Revisada · cobertura parcial", ERROR: "Error de sincronización", SIN_REFERENCIA: "Sin referencia para consultar",
      CONSULTANDO: "Consulta en curso", PAUSADA: "Consultas en pausa", DETENIDA: "Sin actividad reciente" };
    const reasonLabels: Record<string, string> = {
      MISSING_PRINCIPAL: "Falta el importe real del crédito",
      MISSING_EFFECTIVE_DATE: "Falta la fecha efectiva del crédito",
      UNCONFIRMED_STATUS: "El estado recibido no confirma un crédito efectivo",
      MISSING_IDENTITY: "Faltan datos para identificar el crédito",
      STALE_OBSERVATION: "La respuesta es anterior a la información guardada",
    };
    for (const row of report.financiers) sources.addRow({
      name: row.name, source: row.source, coverage: row.coverageLabel,
      progress: row.reconciliation?.basis === "PAYJOY_API"
        ? `${row.reconciliation.daysReviewed} de ${row.reconciliation.totalDays} días consultados`
        : row.reconciliation?.basis === "SUMASPAY_API"
          ? `${row.reconciliation.referencesReviewed} de ${row.reconciliation.totalReferences} referencias conocidas consultadas`
          : row.providerSync ? `${row.providerSync.consulted} de ${row.providerSync.total} referencias conocidas consultadas` : "Fuente local",
      sync: row.providerSync ? syncLabels[row.providerSync.status] : "Fuente local",
      period: report.period.label, scope: report.scope.label,
      total: row.providerSync?.total ?? "No aplica", consulted: row.providerSync?.consulted ?? "No aplica",
      queued: row.providerSync?.queued ?? "No aplica", errors: row.providerSync?.errors ?? "No aplica",
      withoutReference: row.providerSync?.withoutReference ?? "No aplica",
      lastSuccess: row.providerSync?.lastSuccessAt || "Sin consulta registrada", limitation: row.limitation,
      lastActivity: row.providerSync?.lastActivityAt || "Sin actividad registrada", resumeAt: row.providerSync?.resumeAt || "No aplica",
      priority: row.providerSync?.priority?.applies ? `${row.providerSync.priority.from} — ${row.providerSync.priority.to}` : "No aplica al filtro",
      reasons: row.providerSync?.reasons.map((reason) => reasonLabels[reason]).filter(Boolean).join("; ") || "Sin observaciones registradas",
    });
    sources.getColumn("reasons").alignment = { wrapText: true, vertical: "top" };
    sources.getColumn("limitation").alignment = { wrapText: true, vertical: "top" };
    for (const [ws, index] of [[summary, 5], [sheet, 1], [payments, 1], [sources, 1]] as const) {
      ws.getRow(index).eachCell((cell) => { cell.font = { bold: true, color: { argb: "FFFFFFFF" } }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF11161D" } }; });
    }
    const buffer = await book.xlsx.writeBuffer();
    return new Response(new Uint8Array(buffer), { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="cierre-${report.period.from}-${report.period.to}.xlsx"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof CierreRequestError ? error.message : "No fue posible exportar el cierre" }, { status: error instanceof CierreRequestError ? error.status : 503 });
  }
}
