import { captureMonthlyReports } from "./monthly-report-freeze";
import { FIRST_FROZEN_PERIOD } from "./monthly-report-period";
import { getBogotaDateKey, getBogotaMonthRangeFromInput } from "./ventas-utils";

const FIRST_REGULAR_PERIOD = "2026-11";
const BACKFILL_PAUSE_MS = 2_000;
const CUTOFF_GUARD_MS = 5 * 60_000;
const RETRY_MS = 60_000;
// A whole month can exceed Node's 32-bit timeout. Recheck just the clock
// between deadlines, without polling the database.
const CLOCK_CHECK_MS = 60 * 60_000;

export function startMonthlyReportWorker() {
  const state = globalThis as typeof globalThis & { monthlyReportWorkerStarted?: boolean };
  if (state.monthlyReportWorkerStarted) return;
  state.monthlyReportWorkerStarted = true;

  const pending = new Map<string, number>();
  let next = getBogotaMonthRangeFromInput(FIRST_FROZEN_PERIOD)!;
  let backfillAfter = 0;

  // Reserve the last five minutes for the regular cutoff. Apply the same
  // rule to dispatch and wake-up so deferred months cannot spin the timer.
  function readyAt(key: string, time: number, now: number) {
    if (key >= FIRST_REGULAR_PERIOD) return time;
    const cutoff = next.end.getTime();
    const ready = Math.max(time, backfillAfter);
    return Math.max(ready, now) >= cutoff - CUTOFF_GUARD_MS ? Math.max(ready, cutoff) : ready;
  }

  async function run() {
    const now = Date.now();
    // The half-open period includes the entire final second in Bogotá.
    // On a restart, verify all missed periods, most recent first.
    while (next.end.getTime() <= now) {
      pending.set(next.key, next.end.getTime());
      next = getBogotaMonthRangeFromInput(getBogotaDateKey(next.end).slice(0, 7))!;
    }
    const due = Array.from(pending).reverse().find(([key, time]) => readyAt(key, time, now) <= now);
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
      if (periodKey < FIRST_REGULAR_PERIOD) backfillAfter = Date.now() + BACKFILL_PAUSE_MS;
    }

    const finished = Date.now();
    const deadline = Math.min(next.end.getTime(), ...Array.from(pending, ([key, time]) => readyAt(key, time, finished)));
    const delay = Math.max(1, Math.min(CLOCK_CHECK_MS, deadline - finished));
    setTimeout(() => { void run(); }, delay).unref();
  }

  // Do not block server readiness on the historical catch-up.
  void run();
}
