import assert from "node:assert/strict";
import test from "node:test";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "./helpers/crm-ui-harness.mjs";

const timeZone = "America/Bogota";
const admin = { central: true };
const clock = "2026-12-03T04:00:00Z";

function reportPage() {
  const calls = [];
  class FixedDate extends Date {
    constructor(value = clock) { super(value); }
  }
  class CrmError extends Error {
    constructor(message) { super(message); this.status = 400; }
  }
  const { default: Page } = compile("app/dashboard/crm/informe-diario/page.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "next/link": { __esModule: true, default: "a" },
    "next/navigation": { redirect: destination => { throw new Error(destination); } },
    "@/lib/auth": { getSessionUser: async () => admin },
    "@/lib/crm-core": { CrmError, crmActor: session => session },
    "@/lib/crm-daily-report": {
      async loadCrmReportRange(actor, from, to, _database, now) {
        calls.push({ actor, from, to, now: now.toISOString() });
        return { from, to, asOf: clock, totals: { assigned: 2, sales: 1, unanswered: 1 }, advisors: [] };
      },
    },
    "@/lib/ventas-utils": {
      BOGOTA_TIMEZONE: timeZone,
      getBogotaDateKey: date => new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      }).format(date),
    },
    "../../_components/dashboard-icon": { __esModule: true, default: () => null },
  }, { Date: FixedDate });
  return { calls, render: async params => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) })) };
}

test("the unchanged report link opens yesterday in Bogotá and retains the daily summary labels", async () => {
  const f = reportPage();
  const html = await f.render({});
  assert.deepEqual(f.calls, [{ actor: admin, from: "2026-12-01", to: "2026-12-01", now: "2026-12-03T04:00:00.000Z" }]);
  assert.match(html, /data-report-date="2026-12-01"/);
  assert.match(html, /Fecha del informe <time dateTime="2026-12-01">2026-12-01<\/time>/);
  for (const label of ["Chats asignados", "Ventas concretadas", "Chats sin respuesta del asesor"]) {
    assert.ok(html.includes(`<dt>${label}</dt>`));
  }
});

test("the form keeps both selected dates, accepts legacy links and blocks incomplete or repeated ranges", async () => {
  const f = reportPage();
  const html = await f.render({ desde: "2026-11-30", hasta: "2026-12-02" });
  assert.match(html, /<label for="report-from">Desde<\/label><input[^>]*name="desde"[^>]*value="2026-11-30"/);
  assert.match(html, /<label for="report-to">Hasta<\/label><input[^>]*name="hasta"[^>]*value="2026-12-02"/);
  assert.match(html, /Periodo del informe del .*2026-11-30.* al .*2026-12-02/);
  assert.equal(f.calls[0].from, "2026-11-30");
  assert.equal(f.calls[0].to, "2026-12-02");
  const legacy = await f.render({ fecha: "2026-11-20" });
  assert.match(legacy, /data-report-date="2026-11-20"/);
  for (const params of [{ desde: "2026-11-30" }, { desde: ["2026-11-30", "2026-12-01"], hasta: "2026-12-02" }]) {
    const invalid = await f.render(params);
    assert.match(invalid, /role="alert">Selecciona una fecha en Desde y otra en Hasta/);
  }
  assert.equal(f.calls.length, 2);
});
