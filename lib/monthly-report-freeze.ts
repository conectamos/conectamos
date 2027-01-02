import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "./prisma";
import { getMonthlyCommercialSummary } from "./dashboard-commercial-summary";
import {
  calcularTotalesFinancieros, getFinancialDashboardSummary, normalizeFinancialSummary,
  type FinancialDashboardSummary,
} from "./dashboard-financial-summary";
import { inventoryAtClose } from "./monthly-inventory-history";
import type { MonthlyReportsView } from "./monthly-reports-view";
import { ORDEN_CATALOGO_SEDES } from "./sedes";
import { getBogotaMonthRangeFromInput } from "./ventas-utils";

type Tx = Prisma.TransactionClient;
type StoredReport = Pick<MonthlyReportsView, "mensual" | "rankings" | "financiero" | "totales"> & {
  needsReview: boolean;
  priorAt: string | null;
};
type OldBalance = { scope: number; saved: Date; summary: FinancialDashboardSummary };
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
  if (key !== "2026-11" && key !== "2026-12") return balances;
  const [table] = await tx.$queryRaw<{exists: boolean}[]>`
    SELECT to_regclass('dashboard_financial_monthly_snapshots') IS NOT NULL AS "exists"
  `;
  if (!table.exists) return balances;
  const rows = await tx.$queryRaw<OldBalance[]>`
    SELECT sede_scope AS scope, captured_at AS saved, summary_json AS summary
    FROM dashboard_financial_monthly_snapshots WHERE period_key = ${key} AND fecha_corte = ${end}
  `;
  for (const row of rows) {
    balances.set(row.scope, { ...row, summary: normalizeFinancialSummary(row.summary) });
  }
  return balances;
}

function historicalBalance(
  original: OldBalance | undefined, calculated: FinancialDashboardSummary, key: string,
) {
  if (!original) return calculated;
  // Keep the earliest consolidated baseline captured before the December
  // transfers and payments. Compare it with the independent reconstruction.
  if (key === "2026-11" && original.scope === 0 && original.saved < new Date("2026-12-02T05:00:00Z")) {
    return original.summary;
  }
  // Old balances already preserve the cash, receivables and expenses as
  // observed at their original capture. Only reconstruct affected inventory.
  const result = { ...original.summary };
  for (const field of inventoryFields) result[field] = calculated[field];
  return result;
}

export async function captureMonthlyReports(key: string) {
  const period = getBogotaMonthRangeFromInput(key);
  if (!period || key < "2026-11" || period.end.getTime() > Date.now()) {
    throw new Error("Periodo de cierre inválido o todavía abierto");
  }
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
    const existing = await tx.$queryRaw<unknown[]>`SELECT 1 FROM dashboard_monthly_report_freezes WHERE period_key=${key}`;
    if (existing.length) return { busy: false };

    const sedes = await tx.sede.findMany({
      where: { createdAt: { lt: period.end } },
      select: { id: true, nombre: true }, orderBy: ORDEN_CATALOGO_SEDES,
    });
    if (!sedes.length) throw new Error("No hay sedes para el cierre");
    const originals = await originalBalances(tx, key, period.end);
    const history = await inventoryAtClose(tx, period.end);
    const reconstructed = key <= "2026-12" || lock.started.getTime() - period.end.getTime() > 60_000;
    const reports: Record<string, StoredReport> = {};
    const uncertain = new Set(history.uncertainSedes);
    for (const sedeId of [...sedes.map(sede => sede.id), null]) {
      const scope = sedeId ?? 0;
      const commercial = await getMonthlyCommercialSummary({ period: key, sedeId, capture: tx });
      const calculated = await getFinancialDashboardSummary({ sedeId, fechaCorte: period.end, capture: tx, history });
      const original = originals.get(scope);
      const financiero = historicalBalance(original, calculated, key);
      const totales = calcularTotalesFinancieros(financiero);
      if (!Object.values(totales).every(Number.isFinite) || !Number.isFinite(commercial.utilidad)) {
        throw new Error("Importe de cierre inválido");
      }
      reports[scope] = {
        mensual: { utilidad: commercial.utilidad, ventas: commercial.ventas, financieraLider: commercial.topFinancieras[0] ?? null },
        rankings: {
          oficina: commercial.topSedesJalador, sede: commercial.topVentasSede,
          jalador: commercial.topJaladores, cerrador: commercial.topCerradores, financiera: commercial.topFinancieras,
        },
        financiero, totales, needsReview: sedeId ? uncertain.has(sedeId) : uncertain.size > 0,
        priorAt: original?.saved.toISOString() ?? null,
      };
    }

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
    if (inventoryFields.some(field => (key === "2026-11" || field !== "deudaEquipos") &&
        Math.abs(inventoryDelta[field]) >= 0.005)) all.needsReview = true;
    const audit = {
      version: 1, started: lock.started.toISOString(), previous: originals.size,
      changed: history.changes.size, restored: history.removed.length,
      uncertainSedes: [...uncertain], inventoryDelta,
    };
    const inserted = await tx.$executeRaw`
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
      fechaCorte: row.cutoff.toISOString(), capturedAt: priorAt ?? row.saved.toISOString(),
      revisionAt: priorAt ? row.saved.toISOString() : null,
    },
  };
}
