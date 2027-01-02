import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "./prisma";
import { getMonthlyCommercialSummary } from "./dashboard-commercial-summary";
import {
  calcularTotalesFinancieros, displayedHistoricalBalance, getFinancialDashboardSummary, normalizeFinancialSummary,
  type FinancialDashboardSummary,
} from "./dashboard-financial-summary";
import { inventoryAtClose } from "./monthly-inventory-history";
import { commercialChanges, loanHistory } from "./monthly-legacy-history";
import { FIRST_FROZEN_PERIOD } from "./monthly-report-period";
import { NOMBRE_SEDE_BODEGA } from "@/lib/prestamos";
import type { MonthlyReportsView } from "./monthly-reports-view";
import { ORDEN_CATALOGO_SEDES } from "./sedes";
import { getBogotaMonthRangeFromInput } from "./ventas-utils";

type Tx = Prisma.TransactionClient;
type StoredReport = Pick<MonthlyReportsView, "mensual" | "rankings" | "financiero" | "totales"> & {
  needsReview: boolean;
  priorAt: string | null;
  historicalChecks?: MonthlyReportsView["cierre"]["historicalChecks"];
};
type OldBalance = { scope: number; saved: Date; summary: FinancialDashboardSummary; cashAdjustment?: number };
type PreviousFreeze = {
  version: string;
  saved: Date;
  sedes: MonthlyReportsView["sedes"];
  reports: Record<string, StoredReport>;
};
const inventoryFields = ["valorBodega", "valorGarantia", "valorPendiente", "deudaEquipos"] as const;

async function storageReady(db: Tx) {
  const [table] = await db.$queryRaw<{available: boolean}[]>`
    SELECT to_regclass('dashboard_monthly_report_freezes') IS NOT NULL AS available
  `;
  return table.available;
}

// One immutable document per month. Readers never see a partially saved list
// of branches. The existing financial snapshots remain the audit originals.
async function ensureStorage(tx: Tx) {
  await tx.$executeRaw`
    CREATE TABLE IF NOT EXISTS dashboard_monthly_report_freezes (
      period_key text PRIMARY KEY,
      cutoff timestamptz NOT NULL,
      captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      reconstructed boolean NOT NULL,
      sedes jsonb NOT NULL,
      reports jsonb NOT NULL,
      audit jsonb NOT NULL,
      CHECK (reports ? '0' AND jsonb_typeof(sedes)='array' AND jsonb_typeof(reports)='object')
    )
  `;
}

async function originalBalances(tx: Tx, key: string, end: Date) {
  const balances = new Map<number, OldBalance>();
  if (key > "2026-12") return balances;
  const [table] = await tx.$queryRaw<{exists: boolean}[]>`
    SELECT to_regclass('dashboard_financial_monthly_snapshots') IS NOT NULL AS "exists"
  `;
  if (!table.exists) return balances;
  const rows = await tx.$queryRaw<OldBalance[]>`
    SELECT sede_scope AS scope, captured_at AS saved, summary_json AS summary
    FROM dashboard_financial_monthly_snapshots WHERE period_key = ${key} AND fecha_corte = ${end}
  `;
  for (const row of rows) {
    const original = normalizeFinancialSummary(row.summary);
    const summary = key < "2026-11" ? await displayedHistoricalBalance(tx, {
      periodKey: key, sedeId: row.scope || null, fechaCorte: end, capturedAt: row.saved, summary: row.summary,
    }) : original;
    balances.set(row.scope, { ...row, summary, cashAdjustment: summary.cajaDisponible - original.cajaDisponible });
  }
  return balances;
}

function historicalBalance(
  original: FinancialDashboardSummary | undefined, calculated: FinancialDashboardSummary,
) {
  if (!original) return calculated;
  // Old balances already preserve the cash, receivables and expenses as
  // observed at their original capture. Only reconstruct affected inventory.
  const result = { ...original };
  for (const field of inventoryFields) result[field] = calculated[field];
  return result;
}

async function commercialAtClose(tx: Tx, period: string, sedeId: number | null) {
  const data = await getMonthlyCommercialSummary({ period, sedeId, capture: tx });
  return {
    mensual: { utilidad: data.utilidad, ventas: data.ventas, financieraLider: data.topFinancieras[0] ?? null },
    rankings: {
      oficina: data.topSedesJalador, sede: data.topVentasSede,
      jalador: data.topJaladores, cerrador: data.topCerradores, financiera: data.topFinancieras,
    },
  };
}

// The November consolidated receivable was saved before December's returns.
// Principal was captured later, when those loans were already cancelled or
// repriced. Reconcile the original shipment and the first subsequent event.
async function reconcileNovemberLoans(tx: Tx, end: Date, reports: Record<string, StoredReport>) {
  const total = reports[0].financiero.prestamosPorCobrar;
  const branches = Object.entries(reports).reduce((sum, [scope, report]) =>
    scope === "0" ? sum : sum + report.financiero.prestamosPorCobrar, 0);
  if (Math.abs(total - branches) < 0.005) return;
  const rows = await tx.$queryRaw<{
    origin: number; returns: number; edits: number; reinstated: number; repriced: number;
  }[]>`
    WITH boundary AS (SELECT ${end.toISOString()}::timestamptz AT TIME ZONE 'UTC' AS cut),
    prior AS (
      SELECT DISTINCT ON (m.imei) m.* FROM "MovimientoInventario" m, boundary
      WHERE m."createdAt" < cut ORDER BY m.imei, m."createdAt" DESC, m.id DESC
    ), following AS (
      SELECT DISTINCT ON (m.imei) m.* FROM "MovimientoInventario" m, boundary
      WHERE m."createdAt" >= cut ORDER BY m.imei, m."createdAt", m.id
    ), loans AS (
      SELECT p."sedeOrigenId" AS origin, p.estado='CANCELADO' AS returned,
        h.costo AS original, p.costo AS current_cost
      FROM "PrestamoSede" p JOIN "Sede" s ON s.id=p."sedeOrigenId"
      JOIN prior h ON h.imei=p.imei AND h."sedeId"=p."sedeDestinoId" AND h."createdAt">=p."createdAt"
      JOIN following a ON a.imei=p.imei CROSS JOIN boundary
      WHERE upper(trim(s.nombre))=${NOMBRE_SEDE_BODEGA}
        AND p."createdAt"<cut AND p."updatedAt">=cut
        AND (p."fechaAprobacionPago" IS NULL OR p."fechaAprobacionPago">=cut)
        AND h."estadoFinanciero"='DEUDA' AND h.costo IS NOT NULL
        AND ((p.estado='CANCELADO' AND a."tipoMovimiento"='CORRECCION_RETORNO_PRINCIPAL'
              AND a."sedeId"=p."sedeOrigenId")
          OR (p.estado IN ('APROBADO','PAGO_PENDIENTE_APROBACION','PAGADO')
              AND a."tipoMovimiento"='EDICION_PRINCIPAL' AND p.costo<>h.costo))
    )
    SELECT origin, count(*) FILTER (WHERE returned)::int AS returns,
      count(*) FILTER (WHERE NOT returned)::int AS edits,
      sum(CASE WHEN returned THEN original ELSE 0 END)::float8 AS reinstated,
      sum(CASE WHEN returned THEN 0 ELSE original-current_cost END)::float8 AS repriced
    FROM loans GROUP BY origin
  `;
  const [row] = rows;
  if (rows.length !== 1 || !reports[row.origin]
    || Math.abs(branches + row.reinstated + row.repriced - total) >= 0.005) {
    reports[0].needsReview = true;
    return { unresolved: total - branches };
  }
  const warehouse = reports[row.origin];
  warehouse.financiero.prestamosPorCobrar += row.reinstated + row.repriced;
  warehouse.totales = calcularTotalesFinancieros(warehouse.financiero);
  return row;
}

export async function captureMonthlyReports(key: string, options?: { repairNovember2026?: boolean }) {
  const period = getBogotaMonthRangeFromInput(key);
  if (!period || key < FIRST_FROZEN_PERIOD || period.end.getTime() > Date.now()) {
    throw new Error("Periodo de cierre inválido o todavía abierto");
  }
  const legacy = key < "2026-11";
  if (!(await storageReady(prisma))) await ensureStorage(prisma);
  const result = await prisma.$transaction(async tx => {
    // Take the read snapshot and the lock together. A second process must
    // retry on a fresh database snapshot if the first one rolls back.
    const [lock] = await tx.$queryRaw<{locked: boolean; closed: boolean; started: Date}[]>`
      SELECT pg_try_advisory_xact_lock(hashtextextended('monthly-freeze:' || ${key}::text, 0)) AS locked,
             transaction_timestamp() >= ${period.end}::timestamptz AS closed,
             transaction_timestamp() AS started
    `;
    if (!lock.locked || !lock.closed) return { busy: true };
    // The worker never revises a saved period. Only an explicit maintenance
    // call may repair the first two editions of November 2026.
    const repair = key === "2026-11" && options?.repairNovember2026 === true;
    const [existing] = await tx.$queryRaw<PreviousFreeze[]>`
      SELECT audit->>'version' AS version, captured_at AS saved,
        CASE WHEN ${repair}::boolean AND audit->>'version' IN ('1','2') THEN sedes END AS sedes,
        CASE WHEN ${repair}::boolean AND audit->>'version' IN ('1','2') THEN reports END AS reports
      FROM dashboard_monthly_report_freezes WHERE period_key=${key}
    `;
    if (existing && (!repair || !["1","2"].includes(existing.version))) return { busy: false };
    const onlyLoans = existing?.version === "2";
    if (legacy) {
      const [backfill] = await tx.$queryRaw<{locked: boolean}[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended('monthly-freeze:backfill',0)) AS locked
      `;
      if (!backfill.locked) return { busy: true };
    }

    const sedes = existing?.sedes ?? await tx.sede.findMany({
      where: { createdAt: { lt: period.end } },
      select: { id: true, nombre: true }, orderBy: ORDEN_CATALOGO_SEDES,
    });
    if (!sedes.length) throw new Error("No hay sedes para el cierre");
    const originals = await originalBalances(tx, key, period.end);
    const missing = [0, ...sedes.map(s => s.id)].filter(scope => !originals.has(scope));
    const history = onlyLoans || (legacy && !missing.length) ? undefined : await inventoryAtClose(tx, period.end);
    const changes = legacy ? await commercialChanges(tx, period.start, period.end) : [];
    const loans = legacy && missing.length ? await loanHistory(tx, period.end) : [];
    const reconstructed = key <= "2026-12" || lock.started.getTime() - period.end.getTime() > 60_000;
    const reports: Record<string, StoredReport> = {};
    const uncertain = new Set(history?.uncertainSedes.filter(id => !legacy || !originals.has(id)));
    for (const loan of loans) if (loan.uncertain && !originals.has(loan.origin)) uncertain.add(loan.origin);
    for (const sedeId of [...sedes.map(sede => sede.id), null]) {
      const scope = sedeId ?? 0;
      const saved = existing?.reports[scope];
      if (existing && !saved) throw new Error("Falta una sede en el cierre anterior");
      if (onlyLoans && saved) {
        reports[scope] = saved;
        continue;
      }
      const { mensual, rankings } = saved ?? await commercialAtClose(tx, key, sedeId);
      const original = originals.get(scope);
      let financiero: FinancialDashboardSummary;
      if (legacy && original) {
        // A contemporaneous balance takes precedence over any later replay.
        financiero = original.summary;
      } else {
        const calculated = await getFinancialDashboardSummary({ sedeId, fechaCorte: period.end, capture: tx, history });
        financiero = historicalBalance(saved?.financiero ?? original?.summary, calculated);
        if (legacy) {
          for (const loan of loans) {
            if (!sedeId || loan.origin === sedeId) financiero.prestamosPorCobrar += loan.delta;
          }
        }
      }
      const totales = calcularTotalesFinancieros(financiero);
      if (!Object.values(totales).every(Number.isFinite) || !Number.isFinite(mensual.utilidad)) {
        throw new Error("Importe de cierre inválido");
      }
      const sales = changes.reduce((n, item) => n + (!scope || item.sede === scope ? item.edited + item.late : 0), 0);
      const uncertainBalance = sedeId ? uncertain.has(sedeId) : uncertain.size > 0;
      reports[scope] = {
        mensual, rankings,
        financiero, totales, needsReview: uncertainBalance || sales > 0,
        historicalChecks: legacy ? { cashPolicy: Boolean(original?.cashAdjustment), sales, uncertainBalance } : undefined,
        priorAt: saved?.priorAt ?? existing?.saved.toISOString() ?? original?.saved.toISOString() ?? null,
      };
    }

    const warehouseLoans = key === "2026-11" ? await reconcileNovemberLoans(tx, period.end, reports) : undefined;
    const branches = sedes.map(s => reports[s.id]);
    const all = reports[0];
    if (branches.reduce((sum, b) => sum + b.mensual.ventas, 0) !== all.mensual.ventas ||
        Math.abs(branches.reduce((sum, b) => sum + b.mensual.utilidad, 0) - all.mensual.utilidad) >= 0.005) {
      throw new Error("Cobertura comercial incompleta");
    }
    const inventoryDelta = Object.fromEntries(inventoryFields.map(field => [
      field, branches.reduce((sum, b) => sum + b.financiero[field], 0) - all.financiero[field],
    ]));
    // Bodega iPhone has its own internal settlements at consolidated level.
    if (inventoryFields.some(field => (key <= "2026-11" || field !== "deudaEquipos") &&
        Math.abs(inventoryDelta[field]) >= 0.005)) all.needsReview = true;
    const financialDelta = legacy ? {
      ...Object.fromEntries((["cajaDisponible","saldoTransferencias","prestamosPorCobrar","totalGastosCartera"] as const)
        .map(field => [field, branches.reduce((sum, b) => sum + b.financiero[field], 0) - all.financiero[field]])),
      ...Object.fromEntries((["totalFinancieras","activos","pasivos","resultadoNeto"] as const)
        .map(field => [field, branches.reduce((sum, b) => sum + b.totales[field], 0) - all.totales[field]])),
    } : undefined;
    if (financialDelta && [...Object.values(inventoryDelta), ...Object.values(financialDelta)]
      .some(value => Math.abs(value) >= 0.005)) {
      all.needsReview = true;
      if (all.historicalChecks) all.historicalChecks.difference = true;
    }
    const baseline = originals.get(0)?.summary ?? existing?.reports[0].financiero;
    const audit = {
      version: 3, started: lock.started.toISOString(), previous: originals.size,
      changed: history?.changes.size, restored: history?.removed.length,
      uncertainSedes: history ? [...uncertain] : undefined, inventoryDelta, warehouseLoans,
      legacy: legacy ? {
        missing, changes, loans, financialDelta,
        cashPolicy: Object.fromEntries([...originals].map(([scope, source]) => [scope, source.cashAdjustment])),
      } : undefined,
      originalDelta: baseline && Object.fromEntries(inventoryFields.map(field => [
        field, all.financiero[field] - baseline[field],
      ])),
    };
    // Preserve the entire prior edition in the same atomic write. A crash
    // before commit leaves both the old data and the retry condition intact.
    const inserted = existing ? await tx.$executeRaw`
      UPDATE dashboard_monthly_report_freezes
      SET reports=${JSON.stringify(reports)}::jsonb,
          audit=(audit - 'previousFreeze') || ${JSON.stringify(audit)}::jsonb || jsonb_build_object('previousFreeze',
            jsonb_build_object('reports',reports,'audit',audit,'capturedAt',captured_at)),
          captured_at=clock_timestamp()
      WHERE period_key='2026-11' AND audit->>'version'=${existing.version} AND cutoff=${period.end}::timestamptz
    ` : await tx.$executeRaw`
      INSERT INTO dashboard_monthly_report_freezes (period_key,cutoff,reconstructed,sedes,reports,audit)
      VALUES (${key}, ${period.end}, ${reconstructed}, ${JSON.stringify(sedes)}::jsonb,
              ${JSON.stringify(reports)}::jsonb, ${JSON.stringify(audit)}::jsonb)
      ON CONFLICT (period_key) DO NOTHING
    `;
    if (inserted !== 1) return { busy: true };
    return { busy: false, scopes: branches.length + 1, review: Object.values(reports).filter(r => r.needsReview).length };
  }, { isolationLevel: "RepeatableRead", timeout: 240_000, maxWait: 10_000 });
  if (result.scopes) console.info("MONTHLY_REPORT_CAPTURE", JSON.stringify({ key, scopes: result.scopes, review: result.review }));
  return { busy: result.busy };
}

// Use the frozen catalog too. A later rename or deletion must not turn a
// historical branch selection into a consolidated report.
export async function readMonthlyFreeze(key: string, requested: number) {
  if (!(await storageReady(prisma))) return null;
  const scope = Number.isSafeInteger(requested) && requested > 0 ? String(requested) : "0";
  const [row] = await prisma.$queryRaw<{
    sedes: MonthlyReportsView["sedes"]; report: StoredReport | null;
    cutoff: Date; saved: Date; reconstructed: boolean;
  }[]>`
    SELECT sedes, reports -> ${scope}::text AS report, cutoff, captured_at AS saved, reconstructed
    FROM dashboard_monthly_report_freezes WHERE period_key=${key}
  `;
  if (!row?.report) return null;
  const { mensual, rankings, financiero, totales, needsReview, priorAt } = row.report;
  return {
    sedes: row.sedes, mensual, rankings, financiero, totales,
    sede: row.sedes.find(s => String(s.id) === scope),
    cierre: {
      source: "snapshot" as const, commercialFrozen: true, needsReview, reconstructed: row.reconstructed,
      ...(key < "2026-11" && priorAt ? { preservedBalance: true } : {}),
      ...(row.report.historicalChecks ? { historicalChecks: row.report.historicalChecks } : {}),
      fechaCorte: row.cutoff.toISOString(), capturedAt: priorAt ?? row.saved.toISOString(),
      revisionAt: priorAt ? row.saved.toISOString() : null,
    },
  };
}
