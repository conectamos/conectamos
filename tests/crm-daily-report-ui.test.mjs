import assert from "node:assert/strict";
import test from "node:test";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "./helpers/crm-ui-harness.mjs";

const timeZone = "America/Bogota";
const admin = { central: true };
const clock = "2026-12-03T04:00:00Z";

function reportPage({ advisors = [], totals = { assigned: 0, sales: 0, unanswered: 0 }, pending = false, session = admin, failure = null } = {}) {
  const calls = [];
  class FixedDate extends Date {
    constructor(value = clock) { super(value); }
  }
  class CrmError extends Error {
    constructor(message) { super(message); this.status = 400; }
  }
  const filters = compile("app/dashboard/crm/informe-diario/report-filters.tsx", {
    "react/jsx-runtime": jsxRuntime,
    react: { useTransition: () => [pending, () => {}] },
    "next/navigation": { useRouter: () => ({}) },
  });
  const { default: Page } = compile("app/dashboard/crm/informe-diario/page.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "next/image": { __esModule: true, default: "img" },
    "next/link": { __esModule: true, default: "a" },
    "next/navigation": { redirect: destination => { throw new Error(destination); } },
    "@/lib/auth": { getSessionUser: async () => session },
    "@/lib/crm-core": { CrmError, crmActor: session => session },
    "@/lib/crm-daily-report": {
      async loadCrmReportRange(actor, from, to, _database, now) {
        calls.push({ actor, from, to, now: now.toISOString() });
        if (failure) throw failure;
        return { from, to, asOf: clock, totals, advisors };
      },
    },
    "@/lib/ventas-utils": {
      BOGOTA_TIMEZONE: timeZone,
      getBogotaDateKey: date => new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      }).format(date),
    },
    "../../_components/dashboard-icon": { __esModule: true, default: () => null },
    "./report-filters": filters,
  }, { Date: FixedDate });
  return { calls, render: async params => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) })) };
}

test("the unchanged report link opens yesterday in Bogotá and retains the daily summary labels", async () => {
  const f = reportPage();
  const html = await f.render({});
  assert.deepEqual(f.calls, [{ actor: admin, from: "2026-12-01", to: "2026-12-01", now: "2026-12-03T04:00:00.000Z" }]);
  assert.match(html, /data-report-date="2026-12-01"/);
  assert.match(html, /Fecha del informe <time dateTime="2026-12-01">2026-12-01<\/time>/);
  assert.match(html, /<img[^>]+src="\/branding\/conectamos-logo\.png"/);
  assert.match(html, /<a href="\/dashboard\/crm"[^>]*>Volver al CRM<\/a>/);
  assert.match(html, /Corte <time dateTime="2026-12-03T04:00:00Z">[^<]+<\/time> · Bogotá/);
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

test("the summary and all advisor rows render query counts and highlight only positive unanswered values", async () => {
  const advisors = Array.from({ length: 28 }, (_, index) => ({
    profileId: index + 1,
    name: `Asesor de prueba ${index + 1}`,
    assigned: 12,
    sales: 3,
    unanswered: index < 2 ? 0 : 2,
  }));
  const totals = { assigned: 336, sales: 84, unanswered: 52 };
  const full = await reportPage({ advisors, totals }).render({ desde: "2026-11-28", hasta: "2026-12-02" });
  assert.equal([...full.matchAll(/<th scope="row">Asesor de prueba \d+<\/th>/g)].length, advisors.length);
  assert.match(full, /<th scope="row">Asesor de prueba 1<\/th><td>12<\/td><td>3<\/td><td>0<\/td>/);
  assert.match(full, /<th scope="row">Asesor de prueba 28<\/th><td>12<\/td><td>3<\/td><td class="report_unanswered">2<\/td>/);
  assert.match(full, /<dt>Chats asignados<\/dt><dd>336<\/dd>/);
  assert.match(full, /<dt>Ventas concretadas<\/dt><dd>84<\/dd>/);
  assert.match(full, /<dt>Chats sin respuesta del asesor<\/dt><dd class="report_unanswered">52<\/dd>/);
  const empty = await reportPage().render({ desde: "2026-11-25", hasta: "2026-11-26" });
  assert.doesNotMatch(empty, /report_unanswered/);
  assert.match(empty, /<dt>Chats sin respuesta del asesor<\/dt><dd>0<\/dd>/);
  assert.match(empty, /No hay asignaciones ni ventas registradas para el periodo seleccionado/);
});

test("date submission retains native GET and exposes progress while requesting the selected URL", () => {
  const transitions = [];
  const queries = [];
  const window = { location: { search: "" } };
  const fields = { desde: "2026-11-30", hasta: "2026-12-02" };
  const props = { from: fields.desde, to: fields.hasta, today: "2026-12-02" };
  let pending = false;
  let prevented = false;
  const { default: Filters } = compile("app/dashboard/crm/informe-diario/report-filters.tsx", {
    "react/jsx-runtime": jsxRuntime,
    react: { useTransition: () => [pending, action => { transitions.push(action); action(); }] },
    "next/navigation": { useRouter: () => ({ push: href => queries.push(href), refresh: () => queries.push("refresh") }) },
  }, { window, FormData: class { get(key) { return fields[key]; } } });
  const submit = () => Filters(props).props.onSubmit({ preventDefault: () => { prevented = true; } });
  submit();
  assert.ok(prevented);
  assert.deepEqual(queries, ["/dashboard/crm/informe-diario?desde=2026-11-30&hasta=2026-12-02"]);
  window.location.search = "?desde=2026-11-30&hasta=2026-12-02";
  submit();
  assert.equal(queries.at(-1), "refresh");
  pending = true;
  const html = renderToStaticMarkup(react.createElement(Filters, props));
  assert.match(html, /<form(?=[^>]*method="get")(?=[^>]*action="\/dashboard\/crm\/informe-diario")[^>]*>/);
  assert.match(html, /<button type="submit" disabled="">Consultando…<\/button>/);
  assert.match(html, /role="status">Consultando el informe para el periodo seleccionado\./);
  submit();
  assert.equal(transitions.length, 2);
});

test("a report failure keeps the date inputs and advisors remain restricted", async () => {
  const params = { desde: "2026-11-28", hasta: "2026-12-02" };
  const html = await reportPage({ failure: new Error("private database detail") }).render(params);
  assert.match(html, /role="alert">No pudimos consultar el informe/);
  assert.match(html, /name="desde"[^>]*value="2026-11-28"/);
  assert.match(html, /name="hasta"[^>]*value="2026-12-02"/);
  assert.doesNotMatch(html, /private database detail/);
  const advisor = reportPage({ session: { central: false } });
  await assert.rejects(advisor.render(params), /\/dashboard\/crm/);
  assert.equal(advisor.calls.length, 0);
});
