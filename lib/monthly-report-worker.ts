import { captureMonthlyReports } from "./monthly-report-freeze";
import { getBogotaDateKey, getBogotaMonthRangeFromInput } from "./ventas-utils";

const FIRST_PERIOD = "2026-11";
const RETRY_MS = 60_000;
// A whole month can exceed Node's 32-bit timeout. Recheck just the clock
// between deadlines, without polling the database.
const CLOCK_CHECK_MS = 60 * 60_000;

export function startMonthlyReportWorker() {
  const state = globalThis as typeof globalThis & { monthlyReportWorkerStarted?: boolean };
  if (state.monthlyReportWorkerStarted) return;
  state.monthlyReportWorkerStarted = true;

  const pending = new Map<string, number>();
  let next = getBogotaMonthRangeFromInput(FIRST_PERIOD)!;

  async function run() {
    const now = Date.now();
    // The half-open period includes the entire final second in Bogotá.
    // On a restart, verify all missed periods, most recent first.
    while (next.end.getTime() <= now) {
      pending.set(next.key, next.end.getTime());
      next = getBogotaMonthRangeFromInput(getBogotaDateKey(next.end).slice(0, 7))!;
    }
    const due = Array.from(pending).reverse().find(([, time]) => time <= now);
    if (due) {
      const [periodKey] = due;
      try {
        // The capture transaction owns the per-period PostgreSQL lock and
        // checks completion. A busy replica may still roll back, so recheck.
        const result = await captureMonthlyReports(periodKey);
        if (result.busy) {
          pending.set(periodKey, Date.now() + RETRY_MS);
        } else {
          pending.delete(periodKey);
          console.info("MONTHLY_REPORT_WORKER", JSON.stringify({ periodKey, status: "complete" }));
        }
      } catch (error) {
        pending.set(periodKey, Date.now() + RETRY_MS);
        const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        console.error("MONTHLY_REPORT_WORKER", JSON.stringify({
          periodKey, status: "retry", code: /^[A-Z0-9]{5}$/.test(code) ? code : undefined,
        }));
      }
    }

    const deadline = Math.min(next.end.getTime(), ...pending.values());
    const delay = Math.max(1, Math.min(CLOCK_CHECK_MS, deadline - Date.now()));
    setTimeout(() => { void run(); }, delay).unref();
  }

  // Do not block server readiness on the historical catch-up.
  void run();
}
