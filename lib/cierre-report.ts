import prisma from "@/lib/prisma";
import { puedeAccederCierre } from "@/lib/access-control";
import { canonicalFinancialName, resolveCierrePeriod, resolveCierreSede, canViewGlobalCierre, CierreInputError } from "@/lib/cierre-domain";
import { readCierreLocalCoverage } from "@/lib/cierre-coverage";
import { aggregateCierreProviderSync, CIERRE_API_READERS, CIERRE_SOURCE_LIMITATIONS, readCierreProviderProgress } from "@/lib/cierre-progress";
import { readCierrePayJoyReport } from "@/lib/cierre-payjoy-report";
import { readCierreSumasReport } from "@/lib/cierre-sumas-report";
import { applyCierreAccounting, canManageCierreAccounting, readCierreAccounting } from "@/lib/cierre-accounting";
import { ORDEN_CATALOGO_SEDES } from "@/lib/sedes";

type ApiReport = Awaited<ReturnType<typeof readCierrePayJoyReport>> | Awaited<ReturnType<typeof readCierreSumasReport>>;

export class CierreRequestError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

type Session = { rolNombre: string; perfilTipo: string | null; sedeId: number; sedeNombre: string };
const PROVIDERS = ["SUMASPAY", "PAYJOY", "ADDI", "SISTECREDITO", "ALO CREDIT", "FINSERPAY"];
const API_READERS = new Set<string>(CIERRE_API_READERS);

export function assertCierreAccess(session: Session | null | undefined): asserts session is Session {
  if (!session) throw new CierreRequestError("No autenticado", 401);
  if (!puedeAccederCierre(session)) throw new CierreRequestError("No tienes acceso al CIERRE financiero.", 403);
}

export function cierreScope(session: Session | null | undefined, requested: string | null) {
  try { return resolveCierreSede(session, requested === "TODAS" ? null : requested); }
  catch (error) { throw new CierreRequestError(error instanceof Error ? error.message : "Sede inválida", error instanceof CierreInputError ? error.status : 400); }
}

export function cierreFilters(params: URLSearchParams, session: Session | null | undefined) {
  assertCierreAccess(session);
  const modes = { day: "dia", week: "semana", month: "mes", range: "rango" } as const;
  const mode = params.get("mode") || "day";
  if (!(mode in modes)) throw new CierreRequestError("Periodo inválido");
  const period = resolveCierrePeriod({
    periodo: modes[mode as keyof typeof modes], fecha: params.get("date") || undefined,
    mes: params.get("month") || undefined, desde: params.get("from") || undefined,
    hasta: params.get("to") || undefined,
  });
  return { period, sedeId: cierreScope(session, params.get("sedeId")) };
}

export async function readCierreReport(params: URLSearchParams, session: Session | null | undefined, detail = false, exporting = false) {
  assertCierreAccess(session);
  let filters: ReturnType<typeof cierreFilters>;
  try { filters = cierreFilters(params, session); }
  catch (error) { if (error instanceof CierreRequestError) throw error; throw new CierreRequestError(error instanceof Error ? error.message : "Periodo inválido"); }
  const { period, sedeId } = filters;
  const financier = detail ? canonicalFinancialName(params.get("financier")) : null;
  if (detail && !financier) throw new CierreRequestError("Selecciona una financiera");
  const requestedPage = Number(params.get("page") || 1);
  if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) throw new CierreRequestError("Página inválida");
  // RepeatableRead keeps totals, page, coverage and export on the same DB snapshot.
  // This module deliberately imports no provider client or synchronization worker.
  return prisma.$transaction(async (tx) => {
    const sedes = await tx.sede.findMany({ where: canViewGlobalCierre(session) ? {} : { id: sedeId! }, select: { id: true, nombre: true }, orderBy: ORDEN_CATALOGO_SEDES });
    if (sedeId !== null && !sedes.some((s) => s.id === sedeId)) throw new CierreRequestError("Sede no encontrada", 404);
    const scopeWhere = sedeId === null ? {} : { sedeId };
    const where = { ...scopeWhere, effectiveAt: { gte: period.start, lt: period.end }, status: "EFECTIVO", amount: { gt: 0 }, ...(financier ? { financial: financier } : {}) };
    const [ledgerGroups, state, coverage, knownFinancials, sources, providerProgress, payjoy, sumas, accounting] = await Promise.all([
      tx.cierreCredito.groupBy({ by: ["financial"], where, _count: { _all: true }, _sum: { amount: true }, _max: { syncedAt: true } }),
      tx.cierreSyncEstado.findUnique({ where: { key: "LOCAL" } }),
      readCierreLocalCoverage(tx, { sedeId, start: period.start, end: period.end }),
      tx.cierreCredito.findMany({ where: scopeWhere, distinct: ["financial"], select: { financial: true } }),
      tx.cierreCredito.findMany({ where, distinct: ["financial", "source"], select: { financial: true, source: true } }),
      readCierreProviderProgress(tx, { sedeId, start: period.start, end: period.end, financial: financier }),
      !financier || financier === "PAYJOY" ? readCierrePayJoyReport(tx, {
        sedeId, start: period.start, end: period.end, from: period.desde, to: period.hasta,
      }) : null,
      !financier || financier === "SUMASPAY" ? readCierreSumasReport(tx, { sedeId, start: period.start, end: period.end }) : null,
      readCierreAccounting(tx, { sedeId, from: period.desde, to: period.hasta }),
    ]);
    const apiReports = new Map<string, ApiReport>();
    if (payjoy) apiReports.set("PAYJOY", payjoy);
    if (sumas) apiReports.set("SUMASPAY", sumas);
    const groups = ledgerGroups.filter((group) => !apiReports.has(group.financial))
      .map((group) => ({ ...group, _sum: { amount: Number(group._sum.amount || 0) } }));
    for (const [financial, api] of apiReports) groups.push({ financial, _count: { _all: api.reconciliation.api.units },
      _sum: { amount: api.reconciliation.api.amount }, _max: { syncedAt: api.lastUpdatedAt } });
    // LOCAL is inserted atomically with the historical outbox seed. Its presence
    // proves the queue was prepared; other periods need not finish before this one.
    const localComplete = Boolean(state && coverage.pending === 0 && !coverage.unresolved);
    // Reference readers and PAYJOY's daily list still lack a verified exhaustive
    // pagination contract; successful jobs do not establish complete coverage.
    const allRows = Array.from(new Set([...PROVIDERS, ...knownFinancials.map((r) => r.financial), ...accounting.keys()]))
      .filter((name) => !financier || name === financier).map((name) => {
        const group = groups.find((g) => g.financial === name);
        const complete = localComplete && !API_READERS.has(name);
        const units = group?._count._all || 0;
        const amount = Number(group?._sum.amount || 0);
        const consulted = sources.some((s) => s.financial === name && s.source.includes("API"));
        const providerSync = providerProgress.get(name) || null;
        const api = apiReports.get(name);
        const reconciliation = api?.reconciliation ?? null;
        const pendingApi = reconciliation?.basis === "SUMASPAY_API"
          ? reconciliation.referencesReviewed < reconciliation.totalReferences
          : reconciliation ? reconciliation.daysReviewed! < reconciliation.totalDays! : false;
        const syncCoverageLabel = providerSync?.status === "EN_COLA" ? "En cola"
          : providerSync?.status === "CONSULTANDO" ? "Consultando proveedor"
          : providerSync?.status === "PAUSADA" ? "Consultas en pausa"
          : providerSync?.status === "DETENIDA" ? "Sin actividad reciente"
          : providerSync?.status === "ERROR" ? "Consultas con errores"
          : providerSync?.status === "DESACTIVADA" ? "Consultas desactivadas"
          : providerSync?.status === "SIN_REFERENCIA" ? "Sin referencia para consultar" : "Cobertura parcial";
        const identityConflicts = reconciliation?.basis === "SUMASPAY_API" ? reconciliation.identityConflicts : 0;
        const coverageLabel = identityConflicts ? "Créditos por revisar" : reconciliation ? reconciliation.basis === "SUMASPAY_API" && pendingApi ? syncCoverageLabel
          : pendingApi ? `Consulta ${name} pendiente` : "Cobertura parcial"
          : !localComplete ? "Carga local pendiente" : complete ? "Completo" : syncCoverageLabel;
        return { key: name, name, units: units || (complete ? 0 : null), amount: amount || (complete ? 0 : null), complete,
          providerSync, coverageLabel, limitation: identityConflicts
            ? `${identityConflicts} créditos con datos o estados contradictorios entre referencias de SUMASPAY; pendientes de revisión y excluidos del total.`
            : CIERRE_SOURCE_LIMITATIONS[name] || "El cierre corresponde al histórico confirmado de CONECTAMOS.",
          source: reconciliation ? `API ${name} · cobertura parcial`
            : API_READERS.has(name) && consulted ? "CONECTAMOS + API (cobertura parcial)" : "CONECTAMOS · ventas confirmadas",
          reconciliation,
          lastUpdatedAt: reconciliation ? api?.lastUpdatedAt?.toISOString() || null
            : group?._max.syncedAt?.toISOString() || state?.lastSuccess?.toISOString() || null };
      }).map((row) => applyCierreAccounting(row, accounting.get(row.key)))
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
    const rows = allRows.filter((row) => !row.hidden);
    const hiddenFinanciers = allRows.filter((row) => row.hidden);
    if (financier && hiddenFinanciers.length) throw new CierreRequestError("La financiera está oculta en este periodo. Vuelve a mostrarla para consultar su detalle.", 404);
    // Visibility and a manual amount never certify external provider coverage.
    const complete = allRows.every((r) => r.complete);
    const lastDataUpdate = rows.filter((row) => (row.syncedUnits ?? 0) > 0 && row.lastUpdatedAt)
      .map((row) => row.lastUpdatedAt!).sort().at(-1) || null;
    const visibleFinancials = new Set(rows.map((row) => row.key));
    const units = rows.reduce((n, row) => n + (row.units ?? 0), 0);
    const syncedUnits = rows.reduce((n, row) => n + (row.syncedUnits ?? 0), 0);
    const sumMoney = (values: (number | null)[]) => values.reduce<number>((n, value) => n + Math.round((value ?? 0) * 100), 0) / 100;
    const amount = sumMoney(rows.map((row) => row.amount));
    const syncedAmount = sumMoney(rows.map((row) => row.syncedAmount));
    const collectedAmount = rows.some((row) => row.collectedAmount === null) ? null : sumMoney(rows.map((row) => row.collectedAmount));
    const balance = rows.some((row) => row.balance === null) ? null : sumMoney(rows.map((row) => row.balance));
    const recordedPaymentsAmount = rows.some((row) => row.collectedAmount !== null)
      ? sumMoney(rows.map((row) => row.collectedAmount)) : null;
    const recordedBalance = rows.some((row) => row.balance !== null)
      ? sumMoney(rows.map((row) => row.balance)) : null;
    const hasCorrection = rows.some((row) => row.correctedAmount !== null);
    const hasUnitsCorrection = rows.some((row) => row.correctedUnits !== null);
    const empty = rows.length === 0;
    const base = {
      period: { label: period.label, from: period.desde, to: period.hasta },
      scope: { sedeId, label: sedeId === null ? "Todas las sedes" : sedes.find((s) => s.id === sedeId)!.nombre },
      options: { sedes, canSelectSede: canViewGlobalCierre(session), canEditAccounting: canManageCierreAccounting(session) },
      totals: { units: units || (complete || empty || hasUnitsCorrection ? 0 : null), syncedUnits: syncedUnits || (complete || empty ? 0 : null), amount: amount || (complete || empty || hasCorrection ? 0 : null),
        syncedAmount: syncedAmount || (complete || empty ? 0 : null), collectedAmount, balance, recordedPaymentsAmount, recordedBalance },
      localSync: { pending: coverage.pending, complete: localComplete, lastUpdatedAt: state?.lastSuccess?.toISOString() || null },
      providerSync: aggregateCierreProviderSync(allRows.map((row) => row.providerSync)),
      coverageLabel: financier && apiReports.has(financier) ? rows[0]?.coverageLabel || "Cobertura parcial" : !localComplete ? "Carga local pendiente" : complete ? "Completo" : "Cobertura parcial",
      financiers: rows, hiddenFinanciers, complete, lastUpdatedAt: financier && apiReports.has(financier) ? apiReports.get(financier)?.lastUpdatedAt?.toISOString() || null : lastDataUpdate,
    };
    if (!detail && !exporting) return { ...base, items: [], unmatchedLocalItems: [], total: syncedUnits, page: 1, pageSize: 10 as const, units: base.totals.units, syncedUnits: base.totals.syncedUnits, amount: base.totals.amount, syncedAmount: base.totals.syncedAmount };
    // Accounting units adjust the report, never the source record count or pages.
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(syncedUnits / 10)));
    const otherRecords = financier && apiReports.has(financier) ? [] : await tx.cierreCredito.findMany({
      where: { ...where, financial: { in: ledgerGroups.filter((group) => !apiReports.has(group.financial) && visibleFinancials.has(group.financial)).map((group) => group.financial) } },
      orderBy: [{ effectiveAt: "desc" }, { id: "asc" }], ...(exporting ? {} : { skip: (page - 1) * 10, take: 10 }),
    });
    const records = [...otherRecords, ...[...apiReports.entries()].filter(([name]) => visibleFinancials.has(name)).flatMap(([, api]) => api.records)]
      .sort((a, b) => b.effectiveAt!.getTime() - a.effectiveAt!.getTime() || a.id.localeCompare(b.id));
    const mapItem = (r: (typeof records)[number]) => ({
      id: r.id, date: r.effectiveAt!.toISOString(), creditNumber: r.creditNumber || r.providerCreditId || null,
      localReference: r.localReference, customerName: r.customerName, customerDocument: r.documentNumber?.replace(/\D/g, "") || null,
      sedeName: sedes.find((s) => s.id === r.sedeId)?.nombre || "Sede sin vincular", financial: r.financial,
      amount: Number(r.amount), status: r.status, source: r.source,
    });
    const items = (exporting || !financier || !apiReports.has(financier) ? records : records.slice((page - 1) * 10, page * 10)).map(mapItem);
    const unmatchedLocalItems = exporting ? [...apiReports.entries()].filter(([name]) => visibleFinancials.has(name)).flatMap(([, api]) => api.unmatchedLocalRecords).map(mapItem) : [];
    return { ...base, items, unmatchedLocalItems, total: syncedUnits, page, pageSize: 10 as const, units: base.totals.units, syncedUnits: base.totals.syncedUnits, amount: base.totals.amount, syncedAmount: base.totals.syncedAmount };
  }, { isolationLevel: "RepeatableRead", timeout: exporting ? 60_000 : 20_000 });
}
