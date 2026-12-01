import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const code = ts.transpileModule(readFileSync(new URL("../app/cierre/workspace.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const financier = { key: "PAYJOY", name: "PAYJOY", units: 12, amount: 12_345_678, complete: true, source: "API PayJoy", lastUpdatedAt: "2026-10-13T05:15:00Z" };
const report = {
  period: { from: "2026-09-01", to: "2026-09-30", label: "Septiembre de 2026" },
  scope: { sedeId: null, label: "Todas las sedes" }, totals: { units: 12, amount: 12_345_678 },
  financiers: [financier, { ...financier, key: "ADDI", name: "ADDI", units: null, amount: null, complete: false, source: "CONECTAMOS" }, { ...financier, key: "OTRA", name: "Otra financiera", units: 0, amount: 0 }],
  complete: false, lastUpdatedAt: "2026-10-13T05:15:00Z",
  localSync: { complete: true, pending: 0, lastUpdatedAt: "2026-10-13T05:15:00Z" },
  options: { canSelectSede: true, sedes: [{ id: 2, nombre: "SEDE 2" }, { id: 3, nombre: "SEDE 3" }] },
};

function descendants(node) {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (typeof node.type === "function") return [node, ...descendants(node.type(node.props))];
  return [node, ...descendants(node.props?.children)];
}
function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node.type === "function") return textOf(node.type(node.props));
  return textOf(node.props?.children);
}

function metricValues(ui) {
  return ui.nodes().filter((node) => node.props?.className?.split(" ").includes("metricValue")).map(textOf);
}

function sourceCard(ui, financial) {
  const card = descendants(ui.find("details", "Fuentes y cobertura"))
    .find((node) => node.type === "article" && textOf(node).startsWith(financial));
  assert.ok(card, `Source details missing for ${financial}`);
  return textOf(card);
}

function harness({ admin = true, delayed = false, reports = [report], detailOverrides = {}, saveOutcomes = [] } = {}) {
  const slots = [];
  const effects = [];
  const calls = [];
  const pending = [];
  const downloads = [];
  const accountingRecords = new Map();
  const timers = new Map();
  const dialogCalls = { opened: 0, closed: 0 };
  const dialogElement = { showModal() { dialogCalls.opened++; }, close() { dialogCalls.closed++; } };
  let timerId = 0;
  let now = 0;
  let reportIndex = 0;
  let saveIndex = 0;
  let index = 0;
  let dirty = true;
  let tree;
  const hooks = {
    useState(initial) {
      const position = index++;
      if (!(position in slots)) slots[position] = typeof initial === "function" ? initial() : initial;
      return [slots[position], (value) => { const next = typeof value === "function" ? value(slots[position]) : value; if (!Object.is(next, slots[position])) { slots[position] = next; dirty = true; } }];
    },
    useRef(initial) { return slots[index++] ||= { current: initial }; },
    useEffect(callback, deps) {
      const position = index++;
      if (!slots[position] || !deps.every((value, i) => Object.is(value, slots[position].deps[i]))) {
        if (slots[position]?.cleanup) effects.push(slots[position].cleanup);
        const slot = { deps };
        slots[position] = slot;
        effects.push(() => { slot.cleanup = callback(); });
      }
    },
  };
  const jsx = (type, props, key) => ({ type, props: props || {}, key });
  const imports = {
    react: hooks,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next/link": { __esModule: true, default: "a" },
    "@/app/dashboard/_components/dashboard-icon": { __esModule: true, default: "icon" },
    "@/app/dashboard/_components/operations-dashboard": { DashboardSidebar: "sidebar" },
    "./cierre.module.css": { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) },
  };
  const testModule = { exports: {} };
  const mockFetch = async (url, options) => {
    calls.push({ url: String(url), signal: options.signal, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    if (String(url).startsWith("/api/cierre/ajustes?")) {
      const outcome = saveOutcomes[saveIndex++];
      if (outcome instanceof Error) return { ok: false, json: async () => ({ error: outcome.message }) };
      const { financial, version, ...patch } = JSON.parse(options.body);
      const key = `${String(url).split("?")[1]}:${financial}`;
      const previous = accountingRecords.get(key) || reports.flatMap((item) => item.financiers || []).find((item) => item.key === financial)?.accounting || { correctedUnits: null, correctedAmount: null, collectedAmount: null, payments: [], hidden: false, note: null, version: 0 };
      if (version !== previous.version) return { ok: false, json: async () => ({ error: "El cierre cambió. Actualiza el informe antes de guardar." }) };
      const adjustment = { ...previous, ...patch, ...(Object.hasOwn(patch, "payments") ? { collectedAmount: patch.payments.reduce((sum, payment) => sum + Math.round(payment.amount * 100), 0) / 100 } : {}), version: version + 1, updatedAt: "2026-11-05T16:00:00Z", updatedBy: "Administración" };
      accountingRecords.set(key, adjustment);
      return { ok: true, json: async () => ({ adjustment }) };
    }
    if (String(url).startsWith("/api/cierre/export?")) return { ok: true, blob: async () => new Blob(["Excel"]) };
    if (String(url).startsWith("/api/cierre/detalle?")) {
      const page = Number(new URL(url, "http://localhost").searchParams.get("page"));
      return { ok: true, json: async () => ({ page, pageSize: 10, total: 12, units: 12, amount: 12_345_678, complete: true, items: Array.from({ length: page === 1 ? 10 : 2 }, (_, i) => ({ id: `${page}-${i}`, date: "2026-09-01T04:59:00Z", creditNumber: `C-${page}-${i}`, customerName: "Cliente", customerDocument: "1.234.567", sedeName: "SEDE 2", amount: 1_000_000, status: "Efectivo", source: "API PayJoy" })), ...detailOverrides }) };
    }
    const next = reports[Math.min(reportIndex++, reports.length - 1)];
    if (next instanceof Error) return { ok: false, json: async () => ({ error: next.message }) };
    let result = { ...next, options: { ...next.options, canSelectSede: admin, canEditAccounting: admin && Boolean(next.options.canEditAccounting) } };
    if (next.options.canEditAccounting) {
      const financiers = [...next.financiers, ...(next.hiddenFinanciers || [])].map((row) => {
        const accounting = accountingRecords.get(`${String(url).split("?")[1]}:${row.key}`) || row.accounting || { correctedUnits: null, correctedAmount: null, collectedAmount: null, payments: [], hidden: false, note: null, version: 0, updatedAt: null, updatedBy: null };
        const syncedAmount = row.syncedAmount ?? row.amount;
        const syncedUnits = "syncedUnits" in row ? row.syncedUnits : row.units;
        const amount = accounting.correctedAmount ?? syncedAmount;
        return { ...row, units: accounting.correctedUnits ?? syncedUnits, syncedUnits, correctedUnits: accounting.correctedUnits ?? null, syncedAmount, amount, collectedAmount: accounting.collectedAmount, balance: amount === null ? null : amount - (accounting.collectedAmount ?? 0), hidden: accounting.hidden, accounting };
      });
      const visible = financiers.filter((row) => !row.hidden);
      const total = (key) => visible.some((row) => row[key] === null) ? null : visible.reduce((sum, row) => sum + row[key], 0);
      const recordedTotal = (key) => visible.some((row) => row[key] !== null) ? visible.reduce((sum, row) => sum + (row[key] ?? 0), 0) : null;
      result = { ...result, financiers: visible, hiddenFinanciers: financiers.filter((row) => row.hidden), totals: { units: total("units"), amount: total("amount"), collectedAmount: total("collectedAmount"), balance: total("balance"), recordedPaymentsAmount: recordedTotal("collectedAmount"), recordedBalance: recordedTotal("balance") } };
    }
    if (delayed) return new Promise((resolve) => pending.push({ signal: options.signal, resolve: (value = result) => resolve({ ok: true, json: async () => value }) }));
    return { ok: true, json: async () => result };
  };
  const documentMock = {
    body: { style: { overflow: "" }, appendChild() {} },
    createElement: () => { const link = { click() { downloads.push(this.download); }, remove() {} }; return link; },
  };
  const urlMock = { createObjectURL: () => "blob:excel", revokeObjectURL() {} };
  new Function("require", "module", "exports", "fetch", "document", "URL", "setTimeout", "clearTimeout", code)((name) => {
    assert.ok(name in imports, `Unexpected UI dependency: ${name}`);
    return imports[name];
  }, testModule, testModule.exports, mockFetch, documentMock, urlMock, (callback, delay) => {
    const id = ++timerId;
    timers.set(id, { callback, at: now + delay });
    return id;
  }, (id) => timers.delete(id));
  function render() {
    index = 0;
    dirty = false;
    tree = testModule.exports.default({ today: "2026-10-13", user: { name: "Ana", sedeId: 2, sedeName: "SEDE 2", isAdmin: admin, operational: true } });
    for (const node of descendants(tree)) {
      if (node.type === "dialog" && node.props.ref) node.props.ref.current = dialogElement;
    }
    while (effects.length) effects.shift()();
  }
  async function settle() {
    for (let i = 0; i < 12; i++) { if (dirty) render(); await new Promise((resolve) => setImmediate(resolve)); }
  }
  function find(type, text) {
    const found = descendants(tree).find((node) => node.type === type && (text === undefined || textOf(node).includes(text)));
    assert.ok(found, `${type} containing ${text} not found`);
    return found;
  }
  async function setControl(label, value) {
    const field = descendants(tree).find((node) => node.type === "label" && [node.props.children].flat().filter((child) => typeof child === "string" || typeof child === "number").join("") === label);
    const control = descendants(field).find((node) => node.type === "input" || node.type === "select" || node.type === "textarea");
    assert.ok(control, `No control for ${label}`);
    control.props.onChange({ target: { value } });
    await settle();
  }
  async function advance(milliseconds) {
    const end = now + milliseconds;
    while (true) {
      const next = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
      await settle();
    }
    now = end;
    await settle();
  }
  function unmount() { for (const slot of slots) slot?.cleanup?.(); }
  return { calls, downloads, pending, settle, advance, unmount, timers, dialogCalls, find, setControl, nodes: () => descendants(tree), text: () => textOf(tree), submit: async () => { find("form").props.onSubmit({ preventDefault() {} }); await settle(); } };
}

test("cierre distinguishes pending from confirmed zero, keeps full COP totals and pages the detail", async () => {
  const ui = harness();
  await ui.settle();
  const rows = ui.nodes().filter((node) => node.type === "tr");
  const addi = textOf(rows.find((row) => textOf(row).includes("ADDI")));
  assert.match(addi, /Sin confirmar/);
  assert.doesNotMatch(addi, /\$\s*0/);
  assert.match(textOf(rows.find((row) => textOf(row).includes("Otra financiera"))), /\$\s*0/);
  assert.match(ui.text(), /12\.345\.678/);
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  assert.equal(ui.nodes().filter((node) => node.type === "tr" && textOf(node).includes("Cliente")).length, 11); // Header + 10 records.
  assert.match(ui.text(), /1234567/);
  assert.match(ui.text(), /31 de ago de 2026/); // Effective instant in Bogotá, before midnight.
  assert.match(ui.text(), /12 registros/);
  ui.find("button", "Siguiente").props.onClick();
  await ui.settle();
  assert.match(ui.text(), /Página 2 de 2/);
  assert.match(ui.calls.at(-1).url, /page=2/);
  assert.match(ui.text(), /12\.345\.678/); // Whole-period total, not page subtotal.
});

test("historical day, week, month and custom range only query the local report when applied", async () => {
  const ui = harness();
  await ui.settle();
  for (const [mode, label, value, expected] of [
    ["day", "Día", "2025-02-28", "date=2025-02-28"],
    ["week", "Un día de la semana", "2025-12-31", "date=2025-12-31"],
    ["month", "Mes", "2024-02", "month=2024-02"],
  ]) {
    const before = ui.calls.length;
    await ui.setControl("Periodo", mode);
    await ui.setControl(label, value);
    assert.equal(ui.calls.length, before);
    await ui.submit();
    assert.equal(ui.calls.length, before + 1);
    assert.ok(ui.calls.at(-1).url.includes(`mode=${mode}`));
    assert.ok(ui.calls.at(-1).url.includes(expected));
  }
  await ui.setControl("Periodo", "range");
  await ui.setControl("Desde", "2023-01-01");
  await ui.setControl("Hasta", "2023-12-31");
  await ui.setControl("Sede", "3");
  await ui.submit();
  const applied = ui.calls.at(-1).url.split("?")[1];
  assert.match(applied, /from=2023-01-01&to=2023-12-31/);
  assert.match(applied, /sedeId=3/);
  await ui.setControl("Desde", "2023-06-01");
  await ui.find("button", "Exportar Excel").props.onClick();
  assert.equal(ui.calls.at(-1).url, `/api/cierre/export?${applied}`);
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  assert.equal(ui.calls.at(-1).url, `/api/cierre/detalle?${applied}&financier=PAYJOY&page=1`);
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre")));
});

test("sede users keep their scope through summary, detail and Excel", async () => {
  const ui = harness({ admin: false });
  await ui.settle();
  assert.equal(ui.nodes().filter((node) => node.type === "select").length, 1);
  await ui.find("button", "Exportar Excel").props.onClick();
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  assert.ok(ui.calls.every((call) => call.url.includes("sedeId=2")));
  assert.ok(!ui.calls.some((call) => call.url.includes("TODAS")));
});

test("invalid custom range preserves the applied result and disables querying", async () => {
  const ui = harness();
  await ui.settle();
  await ui.setControl("Periodo", "range");
  await ui.setControl("Desde", "2026-10-14");
  await ui.setControl("Hasta", "2026-10-13");
  assert.equal(ui.find("button", "Consultar").props.disabled, true);
  assert.match(ui.text(), /La fecha inicial debe ser anterior/);
  const before = ui.calls.length;
  await ui.submit();
  assert.equal(ui.calls.length, before);
  assert.match(ui.text(), /12\.345\.678/);
});

test("pending local sales show progress and poll only the applied period every ten seconds until complete", async () => {
  const awaiting = { ...report, totals: { units: null, amount: null }, financiers: report.financiers.map((row) => ({ ...row, units: null, amount: null, complete: false })), localSync: { complete: false, pending: 23, lastUpdatedAt: null } };
  const partial = { ...report, localSync: { complete: false, pending: 4, lastUpdatedAt: "2026-10-13T05:15:00Z" } };
  const ui = harness({ reports: [awaiting, partial, report] });
  await ui.settle();
  assert.match(ui.text(), /Consulta finalizada/);
  assert.match(ui.text(), /Cargando ventas del periodo: 23 pendientes/);
  assert.match(ui.text(), /Todavía no hay créditos cargados/);
  assert.doesNotMatch(ui.text(), /\$\s*0/);
  const appliedUrl = ui.calls[0].url;
  await ui.setControl("Mes", "2025-09");
  await ui.advance(9999);
  assert.equal(ui.calls.length, 1);
  await ui.advance(1);
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.calls[1].url, appliedUrl);
  assert.match(ui.text(), /Cargando ventas del periodo: 4 pendientes/);
  assert.match(ui.text(), /12\.345\.678/);
  await ui.advance(10_000);
  assert.equal(ui.calls.length, 3);
  assert.doesNotMatch(ui.text(), /Cargando ventas del periodo/);
  assert.match(ui.text(), /Cobertura parcial/); // Provider coverage remains partial.
  await ui.advance(60_000);
  assert.equal(ui.calls.length, 3);
  assert.equal(ui.timers.size, 0);
  assert.ok(ui.calls.every((call) => call.url === appliedUrl));
});

test("Consultar acknowledges a fresh request even when its filter and result do not change", async () => {
  const ui = harness({ delayed: true });
  await ui.settle();
  ui.pending[0].resolve();
  await ui.settle();
  assert.match(ui.text(), /Consulta finalizada/);
  await ui.submit();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.calls[0].url, ui.calls[1].url);
  assert.match(ui.text(), /Consultando el periodo seleccionado/);
  assert.doesNotMatch(ui.text(), /Consulta finalizada/);
  ui.pending[1].resolve();
  await ui.settle();
  assert.match(ui.text(), /Consulta finalizada/);
  assert.match(ui.text(), /Cobertura sujeta a las fuentes disponibles/);
});

test("automatic updates refresh the open detail with its applied scope and page without reopening the dialog", async () => {
  const partial = { ...report, localSync: { ...report.localSync, complete: false, pending: 4 } };
  const ui = harness({ admin: false, reports: [partial, report] });
  await ui.settle();
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  ui.find("button", "Siguiente").props.onClick();
  await ui.settle();
  const appliedDetail = ui.calls.at(-1).url;
  await ui.setControl("Mes", "2025-08");
  await ui.advance(10_000);
  assert.equal(ui.calls.at(-1).url, appliedDetail);
  assert.match(appliedDetail, /sedeId=2/);
  assert.match(appliedDetail, /page=2/);
  assert.match(ui.text(), /Página 2 de 2/);
  assert.equal(ui.dialogCalls.opened, 1);
  assert.equal(ui.dialogCalls.closed, 0);
  assert.equal(ui.timers.size, 0);
});

test("failed automatic updates preserve displayed data and retry without calling providers", async () => {
  const partial = { ...report, localSync: { ...report.localSync, complete: false, pending: 4 } };
  const ui = harness({ reports: [partial, new Error("Conexión temporalmente no disponible"), report] });
  await ui.settle();
  await ui.advance(10_000);
  assert.match(ui.text(), /Se conservan los últimos datos/);
  assert.match(ui.text(), /12\.345\.678/);
  assert.equal(ui.find("button", "Consultar").props.disabled, false);
  await ui.advance(10_000);
  assert.doesNotMatch(ui.text(), /Se conservan los últimos datos/);
  assert.match(ui.text(), /Consulta finalizada/);
  assert.equal(ui.timers.size, 0);
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre?")));
});

test("changing the applied filter cancels an in-flight poll and ignores its stale result", async () => {
  const partial = { ...report, localSync: { ...report.localSync, complete: false, pending: 4 } };
  const ui = harness({ delayed: true, reports: [partial, partial, report] });
  await ui.settle();
  ui.pending[0].resolve();
  await ui.settle();
  await ui.advance(10_000);
  assert.match(ui.text(), /Actualizando los datos/);
  await ui.setControl("Mes", "2025-02");
  await ui.submit();
  assert.equal(ui.pending[1].signal.aborted, true);
  ui.pending[2].resolve({ ...report, period: { from: "2025-02-01", to: "2025-02-28", label: "Febrero de 2025" } });
  await ui.settle();
  ui.pending[1].resolve({ ...partial, period: { ...report.period, label: "Respuesta anterior" } });
  await ui.settle();
  assert.match(ui.text(), /01–28 de febrero de 2025/);
  assert.doesNotMatch(ui.text(), /Respuesta anterior/);
  await ui.advance(30_000);
  assert.equal(ui.calls.length, 3);
  ui.unmount();
  assert.equal(ui.timers.size, 0);
});

test("unmount cancels the next automatic update", async () => {
  const ui = harness({ reports: [{ ...report, localSync: { ...report.localSync, complete: false, pending: 1 } }] });
  await ui.settle();
  assert.equal(ui.timers.size, 1);
  ui.unmount();
  await ui.advance(30_000);
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.timers.size, 0);
});

const providerSync = {
  enabled: false, status: "DESACTIVADA", total: 5, queued: 5, reviewed: 0,
  errors: 0, withoutReference: 0, lastSuccessAt: null,
  limitation: "La integración revisa referencias conocidas; no ofrece cobertura exhaustiva del periodo.",
};

test("disabled external reconciliation is explicit and does not promise or poll for progress", async () => {
  const source = { ...report, providerSync, coverageLabel: "Cobertura parcial", financiers: report.financiers.map((row) => row.key === "ADDI" ? { ...row, providerSync, coverageLabel: "Conciliación desactivada", limitation: providerSync.limitation } : row) };
  const ui = harness({ reports: [source] });
  await ui.settle();
  assert.match(ui.text(), /Consulta a financieras desactivada/);
  assert.match(ui.text(), /Consulta desactivada/);
  assert.match(ui.text(), /no ofrece cobertura exhaustiva/);
  assert.doesNotMatch(ui.text(), /se actualiza automáticamente|Se actualiza automáticamente/);
  assert.equal(ui.timers.size, 0);
  await ui.advance(60_000);
  assert.equal(ui.calls.length, 1);
  const unknown = ui.nodes().find((node) => node.type === "tr" && textOf(node).includes("ADDI"));
  assert.match(textOf(unknown), /Sin confirmar/);
  assert.doesNotMatch(textOf(unknown), /\$\s*0/);
});

test("enabled queued references refresh only the local report and stop at reviewed limited coverage", async () => {
  const queued = { ...providerSync, enabled: true, status: "EN_COLA", reviewed: 2, queued: 3 };
  const reviewed = { ...queued, status: "REVISADA_LIMITADA", reviewed: 5, queued: 0 };
  const ui = harness({ reports: [{ ...report, providerSync: queued }, { ...report, providerSync: reviewed }] });
  await ui.settle();
  assert.match(ui.text(), /En cola: 3 referencias pendientes/);
  assert.match(ui.text(), /2 de 5 consultadas/);
  assert.match(ui.text(), /Se actualiza automáticamente/);
  await ui.advance(10_000);
  assert.match(ui.text(), /Consulta de referencias finalizada. La cobertura externa es parcial/);
  assert.match(ui.text(), /5 de 5 consultadas/);
  assert.equal(ui.timers.size, 0);
  assert.doesNotMatch(ui.text(), /Periodo completo/);
  await ui.advance(60_000);
  assert.equal(ui.calls.length, 2);
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre?")));
});

const activeProvider = {
  ...providerSync, enabled: true, workerEnabled: true, status: "EN_COLA", total: 89,
  consulted: 3, reviewed: 3, linked: 0, unconfirmed: 89, queued: 86,
  lastActivityAt: "2026-10-13T13:15:00Z", resumeAt: null, active: null,
  priority: { from: "2026-09-01", to: "2026-09-30", applies: true }, reasons: [],
};

test("progress shows actual consultations and errors without local linking counters or complete coverage", async () => {
  const source = { ...report, providerSync: activeProvider };
  const ui = harness({ reports: [source] });
  await ui.settle();
  assert.match(ui.text(), /3 de 89 consultadas/);
  const progress = ui.find("progress");
  assert.equal(progress.props.value, 3);
  assert.equal(progress.props.max, 89);
  assert.match(progress.props["aria-valuetext"], /3 de 89 referencias conocidas consultadas/);
  assert.match(textOf(ui.find("dl")), /Consultas en cola86Consultas con errores0/);
  assert.doesNotMatch(ui.text(), /vinculad|Sin confirmación de la financiera/);
  assert.match(ui.text(), /En cola: 86 referencias pendientes/);
  assert.doesNotMatch(ui.text(), /Consulta en curso|En conciliación|Periodo completo/);
  assert.match(ui.text(), /Prioridad: 01 de sept de 2026 – 30 de sept de 2026 · incluye este periodo/);
  assert.match(ui.text(), /Última actividad/);
  assert.match(ui.text(), /El avance de consultas no garantiza una cobertura completa/);
  ui.unmount();
});

test("scheduled waiting keeps its next query, real errors and local refresh without implying stopped work", async () => {
  const running = { ...activeProvider, status: "CONSULTANDO", active: { financial: "ADDI", day: "2026-09-15" }, queued: 0 };
  const paused = { ...activeProvider, status: "PAUSADA", queued: 0, errors: 2, resumeAt: "2026-10-13T13:20:00Z" };
  const finished = { ...activeProvider, status: "REVISADA_LIMITADA", queued: 0, consulted: 89, linked: 0 };
  const ui = harness({ reports: [running, paused, finished].map((sync) => ({
    ...report, providerSync: sync, financiers: report.financiers.map((row) => row.key === "ADDI" && sync.status === "PAUSADA"
      ? { ...row, providerSync: sync, coverageLabel: "Consultas en pausa" } : row),
  })) });
  await ui.settle();
  const appliedUrl = ui.calls[0].url;
  assert.match(ui.text(), /Consulta en curso · ADDI · 15 de sept de 2026/);
  await ui.setControl("Mes", "2025-02");
  await ui.advance(10_000);
  assert.match(ui.text(), /Esperando la próxima consulta programada/);
  assert.match(sourceCard(ui, "ADDI"), /En espera/);
  assert.match(textOf(ui.find("dl")), /Consultas en cola0Consultas con errores2/);
  assert.match(ui.text(), /Próxima reanudación/);
  assert.ok(ui.nodes().some((node) => node.type === "time" && node.props.dateTime === paused.resumeAt));
  assert.doesNotMatch(ui.text(), /Consulta en curso|Consultas en pausa|En pausa|Sin actividad reciente/);
  await ui.advance(10_000);
  assert.match(ui.text(), /89 de 89 consultadas/);
  assert.match(textOf(ui.find("dl")), /Consultas en cola0Consultas con errores0/);
  assert.doesNotMatch(ui.text(), /Periodo completo|Próxima reanudación/);
  assert.equal(ui.find("progress").props.value, 89);
  assert.equal(ui.timers.size, 0);
  assert.ok(ui.calls.every((call) => call.url === appliedUrl));
});

test("stale activity is explicit and a disabled background worker does not promise automatic progress", async () => {
  const source = { ...report, providerSync: { ...activeProvider, status: "DETENIDA" } };
  const ui = harness({ reports: [source, { ...source, providerSync: { ...source.providerSync, workerEnabled: false } }] });
  await ui.settle();
  assert.match(ui.text(), /Sin actividad reciente de consultas/);
  assert.doesNotMatch(ui.text(), /Consulta en curso/);
  await ui.advance(10_000);
  assert.match(ui.text(), /Sincronización en segundo plano desactivada/);
  assert.doesNotMatch(ui.text(), /Se actualiza automáticamente/);
  assert.equal(ui.timers.size, 0);
  await ui.advance(60_000);
  assert.equal(ui.calls.length, 2);
});

test("an active external scheduler keeps local progress refreshing even when the local scheduler is off", async () => {
  const sync = { ...activeProvider, workerEnabled: false, workerActive: true };
  const ui = harness({ reports: [{ ...report, providerSync: sync }] });
  await ui.settle();
  assert.match(ui.text(), /En cola: 86 referencias pendientes/);
  assert.doesNotMatch(ui.text(), /Sincronización en segundo plano desactivada/);
  await ui.advance(10_000);
  assert.equal(ui.calls.length, 2);
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre?")));
  ui.unmount();
});

test("ADDI explains only provider response gaps and suppresses local linking observations", async () => {
  const addiSync = { ...activeProvider, reasons: ["MISSING_PRINCIPAL", "MISSING_EFFECTIVE_DATE", "MISSING_PRINCIPAL", "PRIVATE_RAW_RESPONSE", "NO_LOCAL_MATCH", "AMBIGUOUS_LOCAL_MATCH", "IDENTITY_CONFLICT"] };
  const source = { ...report, providerSync: activeProvider, financiers: report.financiers.map((row) => row.key === "ADDI" ? { ...row, providerSync: addiSync, coverageLabel: "En conciliación" } : row) };
  const ui = harness({ reports: [source] });
  await ui.settle();
  assert.match(sourceCard(ui, "ADDI"), /En cola.*3 de 89 referencias consultadas/);
  assert.doesNotMatch(ui.text(), /En conciliación|PRIVATE_RAW_RESPONSE/);
  assert.match(textOf(ui.find("details")), /Observaciones de la respuesta.*Falta el importe real del crédito.*Falta la fecha efectiva del crédito/);
  ui.find("button", "ADDI").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const dialog = textOf(ui.find("dialog"));
  assert.match(dialog, /3 de 89 consultadas/);
  assert.doesNotMatch(dialog, /vinculad|venta local|ventas locales|Sin confirmación de la financiera/);
  assert.match(dialog, /Falta el importe real del crédito/);
  assert.match(dialog, /Falta la fecha efectiva del crédito/);
  assert.equal((dialog.match(/Falta el importe real del crédito/g) || []).length, 1);
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre")));
  ui.unmount();
});

test("provider errors and missing credit references do not become indefinite loading states", async () => {
  for (const [status, patch, message] of [
    ["ERROR", { errors: 2 }, /2 referencias requieren revisión/],
    ["SIN_REFERENCIA", { withoutReference: 5 }, /Sin referencias de crédito para consultar/],
  ]) {
    const ui = harness({ reports: [{ ...report, providerSync: { ...providerSync, enabled: true, queued: 0, status, ...patch } }] });
    await ui.settle();
    assert.match(ui.text(), message);
    assert.doesNotMatch(ui.text(), /Se actualiza automáticamente/);
    await ui.advance(60_000);
    assert.equal(ui.calls.length, 1);
    assert.equal(ui.timers.size, 0);
  }
});

const payjoyReconciliation = {
  basis: "PAYJOY_API", api: { units: 12, amount: 12_345_678 }, local: { units: 10, amount: 9_000_000 },
  unlinkedApi: { units: 4, amount: 5_345_678 }, unmatchedLocal: { units: 2, amount: 2_000_000 },
  daysReviewed: 30, totalDays: 30, delta: { units: 2, amount: 3_345_678 },
};

function withPayjoyReconciliation(reconciliation, extra = {}) {
  return { ...report, ...extra, financiers: report.financiers.map((row) => row.key === "PAYJOY" ? {
    ...row, complete: false, coverageLabel: "Cobertura parcial", reconciliation,
    ...(reconciliation.basis === "PAYJOY_API" ? { units: reconciliation.api.units || null, amount: reconciliation.api.units ? reconciliation.api.amount : null } : {}),
  } : row) };
}

function reconciliationText(ui, financial = "PAYJOY") {
  const section = ui.nodes().find((node) => node.type === "section" && node.props["aria-label"] === `Fuente y cobertura de ${financial}`);
  assert.ok(section, `${financial} source and coverage must be visible in the open detail`);
  return textOf(section);
}

test("PAYJOY shows the financial report and source without local comparisons or link counts", async () => {
  const ui = harness({ reports: [withPayjoyReconciliation(payjoyReconciliation)] });
  await ui.settle();
  assert.match(sourceCard(ui, "PAYJOY"), /Fuente del total: PAYJOY/);
  assert.equal(metricValues(ui)[0], "12");
  assert.equal(ui.nodes().filter((node) => node.props?.["aria-label"] === "Fuente y cobertura de PAYJOY").length, 0);
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const comparison = reconciliationText(ui);
  assert.match(comparison, /Fuente del total: PAYJOY/);
  assert.match(textOf(ui.find("dialog")), /12 créditos\$\s*12\.345\.678/);
  assert.match(comparison, /30 de 30 días consultados · cobertura parcial/);
  assert.doesNotMatch(textOf(ui.find("dialog")), /CONECTAMOS|Diferencia|vínculo|vinculad|Locales sin confirmación|9\.000\.000|5\.345\.678|Periodo completo/);
  assert.doesNotMatch(ui.text(), /vínculo|vinculad|Diferencia|Locales sin confirmación/);
  assert.match(textOf(ui.find("dialog")), /12 registros · máximo 10 por página/);
  await ui.find("button", "Exportar Excel").props.onClick();
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre")));
  assert.equal(ui.calls.at(-1).url, `/api/cierre/export?${ui.calls[0].url.split("?")[1]}`);
});

test("PAYJOY pending consultation remains API-only and never uses local totals or confirms unknown API zero", async () => {
  const value = { ...payjoyReconciliation, api: { units: 0, amount: 0 }, local: { units: 12, amount: 12_345_678 },
    unlinkedApi: { units: 0, amount: 0 }, unmatchedLocal: { units: 12, amount: 12_345_678 }, daysReviewed: 0,
    delta: { units: -12, amount: -12_345_678 } };
  const ui = harness({ admin: false, reports: [withPayjoyReconciliation(value, { totals: { units: null, amount: null } })], detailOverrides: { units: null, amount: null, total: 0, items: [], complete: false } });
  await ui.settle();
  assert.match(sourceCard(ui, "PAYJOY"), /Fuente del total: PAYJOY · consulta pendiente/);
  assert.deepEqual(metricValues(ui), ["Sin confirmar", "Sin confirmar", "Sin registrar", "Pendiente"]);
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const comparison = reconciliationText(ui);
  assert.match(comparison, /Fuente del total: PAYJOY/);
  assert.match(textOf(ui.find("dialog")), /Sin confirmar créditosSin confirmar/);
  assert.doesNotMatch(comparison, /\$\s*0|sin sede/);
  assert.match(comparison, /0 de 30 días consultados · cobertura parcial/);
  assert.doesNotMatch(textOf(ui.find("dialog")), /12 créditos|CONECTAMOS|Diferencia|vínculo|vinculad/);
  assert.ok(ui.calls.every((call) => call.url.includes("sedeId=2")));
});

test("open PAYJOY reconciliation follows its applied report while API days remain pending", async () => {
  const pendingValue = { ...payjoyReconciliation, daysReviewed: 29, delta: { units: -2, amount: -1_000_000 } };
  const queued = { ...activeProvider, queued: 1 };
  const ui = harness({ reports: [withPayjoyReconciliation(pendingValue, { providerSync: queued }), withPayjoyReconciliation(payjoyReconciliation)] });
  await ui.settle();
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  assert.match(reconciliationText(ui), /Fuente del total: PAYJOY/);
  assert.match(reconciliationText(ui), /consulta pendiente/);
  assert.doesNotMatch(reconciliationText(ui), /Diferencia|provisional|-1\.000\.000/);
  await ui.setControl("Mes", "2025-08");
  const applied = ui.calls[0].url.split("?")[1];
  await ui.advance(10_000);
  assert.match(reconciliationText(ui), /Fuente del total: PAYJOY/);
  assert.match(reconciliationText(ui), /30 de 30 días consultados · cobertura parcial/);
  assert.equal(ui.dialogCalls.opened, 1);
  assert.equal(ui.dialogCalls.closed, 0);
  assert.ok(ui.calls.every((call) => call.url.includes(applied)));
  assert.equal(ui.timers.size, 0);
});

test("reviewing every PAYJOY day does not turn an unconfirmed empty API result into a confirmed zero", async () => {
  const value = { ...payjoyReconciliation, api: { units: 0, amount: 0 }, unlinkedApi: { units: 0, amount: 0 }, delta: { units: -10, amount: -9_000_000 } };
  const ui = harness({ reports: [withPayjoyReconciliation(value)], detailOverrides: { units: null, amount: null, total: 0, items: [], complete: false } });
  await ui.settle();
  ui.find("button", "PAYJOY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const comparison = reconciliationText(ui);
  assert.match(comparison, /30 de 30 días consultados · cobertura parcial/);
  assert.match(textOf(ui.find("dialog")), /Sin confirmar créditosSin confirmar/);
  assert.doesNotMatch(comparison, /\$\s*0|Periodo completo/);
});

const sumaspayReconciliation = {
  basis: "SUMASPAY_API", financial: "SUMASPAY", api: { units: 180, amount: 164_441_714 }, local: { units: 176, amount: 160_000_000 },
  unlinkedApi: { units: 8, amount: 8_000_000 }, unmatchedLocal: { units: 4, amount: 3_558_286 },
  daysReviewed: null, totalDays: null, referencesReviewed: 172, totalReferences: 176,
  delta: { units: 4, amount: 4_441_714 },
};

function withSumaspayReconciliation(reconciliation, extra = {}) {
  const totals = { units: reconciliation.api.units || null, amount: reconciliation.api.units ? reconciliation.api.amount : null };
  return { ...report, ...extra, totals, financiers: [{ ...financier, key: "SUMASPAY", name: "SUMASPAY", ...totals,
    complete: false, coverageLabel: "Cobertura parcial", source: "API SUMASPAY · cobertura parcial", reconciliation }] };
}

test("SUMASPAY shows only API totals and reference progress, without local figures or PAYJOY days", async () => {
  const source = withSumaspayReconciliation(sumaspayReconciliation);
  const ui = harness({ reports: [source], detailOverrides: { ...source.totals, total: 180, complete: false } });
  await ui.settle();
  assert.match(sourceCard(ui, "SUMASPAY"), /Fuente del total: SUMASPAY · consulta pendiente/);
  assert.deepEqual(metricValues(ui), ["180", "$ 164.441.714", "Sin registrar", "Pendiente"]);
  ui.find("button", "SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const comparison = reconciliationText(ui, "SUMASPAY");
  assert.match(comparison, /Fuente del total: SUMASPAY/);
  assert.match(textOf(ui.find("dialog")), /180 créditos\$\s*164\.441\.714/);
  assert.match(comparison, /172 de 176 referencias consultadas · cobertura parcial/);
  assert.doesNotMatch(comparison, /PAYJOY|días consultados|Periodo completo|CONECTAMOS|Diferencia|vínculo|vinculad/);
  assert.doesNotMatch(textOf(ui.find("dialog")), /\$\s*(?:160\.000\.000|4\.441\.714|3\.558\.286)|Locales sin confirmación/);
  assert.match(textOf(ui.find("dialog")), /180 registros · máximo 10 por página/);
  assert.equal(ui.nodes().filter((node) => node.type === "tr" && textOf(node).includes("Cliente")).length, 11);
  await ui.find("button", "Exportar Excel").props.onClick();
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre")));
  assert.equal(ui.calls.at(-1).url, `/api/cierre/export?${ui.calls[0].url.split("?")[1]}`);
});

test("SUMASPAY pending or failed references never replace unknown API figures with local sales", async () => {
  const value = { ...sumaspayReconciliation, api: { units: 0, amount: 0 }, unlinkedApi: { units: 0, amount: 0 }, referencesReviewed: 0,
    unmatchedLocal: sumaspayReconciliation.local, delta: { units: -176, amount: -160_000_000 } };
  const provider = { ...activeProvider, status: "ERROR", errors: 4, queued: 0 };
  const source = withSumaspayReconciliation(value, { providerSync: provider });
  source.financiers[0].providerSync = provider;
  source.financiers[0].coverageLabel = "Conciliación con errores";
  const ui = harness({ admin: false, reports: [source], detailOverrides: { units: null, amount: null, total: 0, items: [], complete: false } });
  await ui.settle();
  assert.deepEqual(metricValues(ui), ["Sin confirmar", "Sin confirmar", "Sin registrar", "Pendiente"]);
  ui.find("button", "SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const comparison = reconciliationText(ui, "SUMASPAY");
  assert.match(textOf(ui.find("dialog")), /Sin confirmar créditosSin confirmar/);
  assert.match(comparison, /0 de 176 referencias consultadas · cobertura parcial/);
  assert.doesNotMatch(comparison, /\$\s*0|CONECTAMOS|días consultados|Diferencia|vínculo|vinculad/);
  assert.match(textOf(ui.find("dialog")), /Consulta con errores/);
  assert.equal(ui.timers.size, 0);
  assert.ok(ui.calls.every((call) => call.url.includes("sedeId=2")));
});

test("SUMASPAY reconciliation refreshes within the applied scope and remains partial after every known reference is reviewed", async () => {
  const queued = { ...activeProvider, total: 176, consulted: 172, queued: 4 };
  const initial = withSumaspayReconciliation(sumaspayReconciliation, { providerSync: queued });
  const reviewed = withSumaspayReconciliation({ ...sumaspayReconciliation, referencesReviewed: 176 });
  const ui = harness({ reports: [initial, reviewed] });
  await ui.settle();
  ui.find("button", "SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  await ui.setControl("Mes", "2025-08");
  await ui.advance(10_000);
  const comparison = reconciliationText(ui, "SUMASPAY");
  assert.match(comparison, /176 de 176 referencias consultadas · cobertura parcial/);
  assert.doesNotMatch(comparison, /Periodo completo|días consultados|consulta pendiente/);
  assert.equal(ui.dialogCalls.opened, 1);
  assert.equal(ui.dialogCalls.closed, 0);
  assert.ok(ui.calls.every((call) => call.url.includes(ui.calls[0].url.split("?")[1])));
  assert.equal(ui.timers.size, 0);
});

test("pending local ingestion and linking metadata do not turn SUMASPAY API credits into missing financial information", async () => {
  const source = withSumaspayReconciliation(sumaspayReconciliation, { localSync: { pending: 9999, complete: false, lastUpdatedAt: null } });
  source.financiers[0].providerSync = { ...activeProvider, total: 176, consulted: 172, queued: 4, linked: 0, unconfirmed: 176,
    reasons: ["NO_LOCAL_MATCH", "AMBIGUOUS_LOCAL_MATCH", "LOCAL_TERMINAL_PRESERVED"] };
  source.financiers[0].limitation = "La cuenta no acredita un listado exhaustivo del periodo.";
  const ui = harness({ reports: [source], detailOverrides: { units: 180, amount: 164_441_714, total: 180, complete: false } });
  await ui.settle();
  ui.find("button", "SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const dialog = textOf(ui.find("dialog"));
  assert.match(dialog, /180 créditos\$\s*164\.441\.714/);
  assert.match(dialog, /172 de 176 referencias consultadas/);
  assert.match(dialog, /La cuenta no acredita un listado exhaustivo del periodo/);
  assert.doesNotMatch(dialog, /vinculad|vínculo|venta local|ventas locales|Cargando ventas|9\.999|sin confirmación|Diferencia|160\.000\.000/i);
  assert.doesNotMatch(textOf(ui.find("button", "SUMASPAY")), /vinculad|sin confirmación/i);
  ui.unmount();
});

const accountingSource = {
  ...report,
  period: { from: "2026-10-01", to: "2026-10-31", label: "Octubre de 2026" },
  financiers: [{ ...financier, key: "SUMASPAY", name: "SUMASPAY", units: 4, amount: 168_787_733, syncedAmount: 168_787_733, complete: false }],
  options: { ...report.options, canEditAccounting: true },
};
function accountingButton(ui, label) {
  const button = ui.nodes().find((node) => node.type === "button" && node.props["aria-label"] === label);
  assert.ok(button, `Missing accounting button: ${label}`);
  return button;
}
async function editAccounting(ui) {
  accountingButton(ui, "Editar valores de SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
}
async function saveAccounting(ui) {
  await ui.find("form", "Guardar ajuste").props.onSubmit({ preventDefault() {} });
  await ui.settle();
}
function inputValue(ui, id) {
  return ui.nodes().find((node) => node.props.id === id)?.props.value;
}
function paymentValue(ui, kind, index = 0) {
  return ui.nodes().filter((node) => node.type === "input" && node.props.id?.startsWith(`payment-${kind}-`))[index]?.props.value;
}
async function addPaymentInput(ui, amount, date = "2026-10-13", reference = "") {
  ui.find("button", "+ Agregar pago").props.onClick();
  await ui.settle();
  const number = ui.nodes().filter((node) => node.type === "fieldset").length;
  await ui.setControl(`Importe del pago ${number} (COP)`, amount);
  await ui.setControl(`Fecha del pago ${number}`, date);
  if (reference) await ui.setControl(`Referencia del pago ${number}`, reference);
}
async function confirmNoPayments(ui) {
  ui.find("button", "Confirmar sin pagos").props.onClick();
  await ui.settle();
}

test("accounting correction and collected amount persist after reloading and preserve synchronized evidence", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  await editAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Octubre de 2026 · Todas las sedes/);
  assert.match(textOf(ui.find("dialog")), /Valor sincronizado\$\s*168\.787\.733/);
  await ui.setControl("Valor corregido (COP)", "$ 178.027.733");
  await addPaymentInput(ui, "150.000.000", "2026-11-05", "Comprobante 01");
  await ui.setControl("Motivo o referencia del ajuste", "Total del reporte oficial de octubre");
  assert.match(textOf(ui.find("dialog")), /Saldo\$\s*28\.027\.733/);
  await saveAccounting(ui);
  const writes = ui.calls.filter((call) => call.method === "POST");
  assert.equal(writes.length, 1);
  assert.match(writes[0].url, /mode=month&sedeId=TODAS&month=2026-10/);
  assert.deepEqual({ ...writes[0].body, payments: writes[0].body.payments.map(({ id, ...payment }) => { assert.match(id, /^payment_/); return payment; }) }, { financial: "SUMASPAY", version: 0, correctedAmount: 178_027_733, correctedUnits: null, payments: [{ date: "2026-11-05", amount: 150_000_000, reference: "Comprobante 01" }], note: "Total del reporte oficial de octubre" });
  assert.equal(ui.nodes().filter((node) => node.type === "dialog").length, 0);
  assert.match(ui.text(), /ajuste guardado/);
  const row = ui.nodes().find((node) => node.type === "tr" && textOf(node).includes("SUMASPAY"));
  assert.match(textOf(row), /178\.027\.733/);
  assert.doesNotMatch(textOf(row), /Corregido|Sincronizado:|168\.787\.733/);
  assert.match(textOf(row), /150\.000\.000.*28\.027\.733/);
  assert.match(ui.text(), /Incluye valores corregidos manualmente/);
  await editAccounting(ui);
  assert.equal(inputValue(ui, "corrected-amount"), "178.027.733");
  assert.equal(paymentValue(ui, "amount"), "150.000.000");
  assert.equal(paymentValue(ui, "date"), "2026-11-05");
  assert.equal(paymentValue(ui, "reference"), "Comprobante 01");
  assert.match(textOf(ui.find("dialog")), /Último ajuste.*Administración/);
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre")));
  ui.unmount();
});

test("zero collection is recorded, negative balances are visible and clearing a correction restores the synchronized amount", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  assert.match(ui.text(), /RecaudadoSin registrar/);
  await editAccounting(ui);
  await ui.setControl("Valor corregido (COP)", "178.027.733");
  await confirmNoPayments(ui);
  await ui.setControl("Motivo o referencia del ajuste", "Reporte oficial");
  await saveAccounting(ui);
  assert.deepEqual(ui.calls.find((call) => call.method === "POST").body.payments, []);
  assert.match(ui.text(), /Recaudado\$\s*0/);
  await editAccounting(ui);
  await addPaymentInput(ui, "180.000.000");
  assert.match(textOf(ui.find("dialog")), /Saldo-\$\s*1\.972\.267/);
  await saveAccounting(ui);
  await editAccounting(ui);
  ui.find("button", "Usar valor sincronizado").props.onClick();
  await ui.settle();
  assert.equal(inputValue(ui, "corrected-amount"), "");
  assert.match(textOf(ui.find("dialog")), /Saldo-\$\s*11\.212\.267/);
  await saveAccounting(ui);
  const writes = ui.calls.filter((call) => call.method === "POST");
  assert.equal(writes.at(-1).body.correctedAmount, null);
  assert.equal(writes.at(-1).body.version, 2);
  assert.doesNotMatch(ui.text(), /Corregido|Incluye valores corregidos/);
  assert.match(ui.text(), /-\$\s*11\.212\.267/);
  ui.unmount();
});

test("hiding and restoring a financial preserves its saved adjustment and excludes it from the visible report", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  await editAccounting(ui);
  await addPaymentInput(ui, "80.000.000");
  await saveAccounting(ui);
  accountingButton(ui, "Excluir SUMASPAY del cierre consultado").props.onClick();
  await ui.settle();
  const hide = ui.calls.filter((call) => call.method === "POST").at(-1);
  assert.deepEqual(hide.body, { financial: "SUMASPAY", version: 1, hidden: true });
  assert.match(ui.text(), /Todas las financieras están excluidas/);
  assert.match(ui.text(), /Financieras excluidas \(1\)/);
  assert.equal(ui.nodes().filter((node) => node.type === "tr" && textOf(node).includes("SUMASPAY")).length, 0);
  assert.deepEqual(metricValues(ui), ["0", "$ 0", "$ 0", "$ 0"]);
  await ui.find("button", "Exportar Excel").props.onClick();
  assert.equal(ui.calls.at(-1).url, `/api/cierre/export?${hide.url.split("?")[1]}`);
  accountingButton(ui, "Mostrar SUMASPAY en este informe").props.onClick();
  await ui.settle();
  const restore = ui.calls.filter((call) => call.method === "POST").at(-1);
  assert.deepEqual(restore.body, { financial: "SUMASPAY", version: 2, hidden: false });
  assert.doesNotMatch(ui.text(), /Financieras excluidas/);
  await editAccounting(ui);
  assert.equal(paymentValue(ui, "amount"), "80.000.000");
  ui.unmount();
});

test("save failures and conflicts preserve the entered values and require an explicit retry", async () => {
  for (const message of ["No fue posible guardar el ajuste.", "El cierre cambió. Actualiza el informe antes de guardar."]) {
    const ui = harness({ reports: [accountingSource], saveOutcomes: [new Error(message)] });
    await ui.settle();
    await editAccounting(ui);
    await ui.setControl("Valor corregido (COP)", "178.027.733,50");
    await confirmNoPayments(ui);
    await ui.setControl("Motivo o referencia del ajuste", "Reporte oficial");
    await saveAccounting(ui);
    assert.match(textOf(ui.find("dialog")), new RegExp(message.replace(/\./g, "\\.")));
    assert.equal(inputValue(ui, "corrected-amount"), "178.027.733,50");
    assert.match(textOf(ui.find("dialog")), /Recaudado \(COP\)\$\s*0/);
    assert.equal(ui.calls.filter((call) => call.method === "POST").length, 1);
    assert.equal(ui.calls.filter((call) => call.url.startsWith("/api/cierre?")).length, 1);
    await saveAccounting(ui);
    assert.equal(ui.calls.filter((call) => call.method === "POST").length, 2);
    assert.equal(ui.nodes().filter((node) => node.type === "dialog").length, 0);
    assert.match(ui.text(), /178\.027\.733,5/);
    ui.unmount();
  }
});

test("invalid amounts and missing correction references are not sent and inputs remain intact", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  await editAccounting(ui);
  for (const amount of ["-10", "1.23", "1000000000000", "1.000,123", "NaN"]) {
    await ui.setControl("Valor corregido (COP)", amount);
    await saveAccounting(ui);
    assert.equal(inputValue(ui, "corrected-amount"), amount);
    assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  }
  await ui.setControl("Valor corregido (COP)", "178.027.733");
  await saveAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Indica el motivo o la referencia/);
  assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  ui.unmount();
});

test("accounting edits are admin-only and apply to the currently queried period and scope", async () => {
  const restricted = harness({ admin: false, reports: [accountingSource] });
  await restricted.settle();
  assert.ok(!restricted.nodes().some((node) => node.type === "button" && /Editar valores|Excluir|Pagos recibidos/.test(node.props["aria-label"] || "")));
  assert.equal(restricted.calls.filter((call) => call.method === "POST").length, 0);
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  await editAccounting(ui);
  await confirmNoPayments(ui);
  await saveAccounting(ui);
  await ui.setControl("Mes", "2026-09");
  assert.equal(accountingButton(ui, "Editar valores de SUMASPAY").props.disabled, true);
  assert.equal(accountingButton(ui, "Excluir SUMASPAY del cierre consultado").props.disabled, true);
  await ui.submit();
  await editAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Todavía no se ha registrado el recaudo/);
  ui.find("button", "Cancelar").props.onClick();
  await ui.settle();
  await ui.setControl("Mes", "2026-10");
  await ui.submit();
  await editAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Recaudado \(COP\)\$\s*0/);
  ui.find("button", "Cancelar").props.onClick();
  await ui.settle();
  await ui.setControl("Sede", "2");
  await ui.submit();
  await editAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Todavía no se ha registrado el recaudo/);
  ui.unmount();
  restricted.unmount();
});

test("manual correction in the report never presents fabricated credit details or confirms provider coverage", async () => {
  const ui = harness({ reports: [accountingSource], detailOverrides: { total: 4, units: 4, amount: 178_027_733, syncedAmount: 168_787_733, complete: false } });
  await ui.settle();
  await editAccounting(ui);
  await ui.setControl("Valor corregido (COP)", "178.027.733");
  await ui.setControl("Motivo o referencia del ajuste", "Reporte oficial");
  await saveAccounting(ui);
  ui.find("button", "SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const dialog = textOf(ui.find("dialog"));
  assert.match(dialog, /4 créditos\$\s*168\.787\.733Subtotal sincronizado del detalle/);
  assert.match(dialog, /Valor del cierre corregido: \$\s*178\.027\.733/);
  assert.match(dialog, /no modifica los créditos del listado ni confirma la cobertura/);
  assert.doesNotMatch(dialog, /Periodo completo/);
  assert.ok(ui.calls.every((call) => call.url.startsWith("/api/cierre")));
  ui.unmount();
});

test("received payments opens directly, sums cents exactly and persists independent dates and references", async () => {
  const source = { ...accountingSource, financiers: [{ ...accountingSource.financiers[0], amount: 100, syncedAmount: 100 }] };
  const ui = harness({ reports: [source] });
  await ui.settle();
  accountingButton(ui, "Pagos recibidos de SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const sections = descendants(ui.find("dialog")).filter((node) => node.type === "section");
  assert.equal(sections[0].props["aria-labelledby"], "payments-title");
  assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  await addPaymentInput(ui, "25,10", "2026-11-01", "Transferencia 001");
  await addPaymentInput(ui, "24,20", "2026-11-05", "Transferencia 002");
  assert.match(textOf(ui.find("dialog")), /Recaudado \(COP\)\$\s*49,3/);
  assert.match(textOf(ui.find("dialog")), /Saldo\$\s*50,7/);
  await saveAccounting(ui);
  const write = ui.calls.find((call) => call.method === "POST");
  assert.equal(write.body.payments.length, 2);
  assert.notEqual(write.body.payments[0].id, write.body.payments[1].id);
  assert.deepEqual(write.body.payments.map(({ date, amount, reference }) => ({ date, amount, reference })), [
    { date: "2026-11-01", amount: 25.1, reference: "Transferencia 001" },
    { date: "2026-11-05", amount: 24.2, reference: "Transferencia 002" },
  ]);
  assert.ok(!Object.hasOwn(write.body, "collectedAmount"));
  assert.match(ui.text(), /Pagos recibidos \(2\)/);
  await editAccounting(ui);
  assert.equal(paymentValue(ui, "amount", 0), "25,1");
  assert.equal(paymentValue(ui, "amount", 1), "24,2");
  assert.equal(paymentValue(ui, "date", 1), "2026-11-05");
  assert.equal(paymentValue(ui, "reference", 1), "Transferencia 002");
  ui.unmount();
});

test("editing and deleting received payments keeps stable remaining IDs and deleting the last payment records zero", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  await editAccounting(ui);
  await addPaymentInput(ui, "10.000", "2026-11-01", "Primero");
  await addPaymentInput(ui, "20.000", "2026-11-02", "Segundo");
  await saveAccounting(ui);
  const original = ui.calls.find((call) => call.method === "POST").body.payments;
  await editAccounting(ui);
  accountingButton(ui, "Quitar pago 1").props.onClick();
  await ui.settle();
  await ui.setControl("Importe del pago 1 (COP)", "24.000,25");
  await ui.setControl("Referencia del pago 1", "Segundo corregido");
  await saveAccounting(ui);
  let write = ui.calls.filter((call) => call.method === "POST").at(-1);
  assert.deepEqual(write.body.payments, [{ id: original[1].id, date: "2026-11-02", amount: 24000.25, reference: "Segundo corregido" }]);
  await editAccounting(ui);
  accountingButton(ui, "Quitar pago 1").props.onClick();
  await ui.settle();
  assert.match(textOf(ui.find("dialog")), /Recaudado \(COP\)\$\s*0/);
  await saveAccounting(ui);
  write = ui.calls.filter((call) => call.method === "POST").at(-1);
  assert.deepEqual(write.body.payments, []);
  assert.match(ui.text(), /Recaudado\$\s*0/);
  ui.unmount();
});

test("an untouched unknown collection stays unknown when saving a correction and canceling new payments makes no write", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  await editAccounting(ui);
  await ui.setControl("Valor corregido (COP)", "178.027.733");
  await ui.setControl("Motivo o referencia del ajuste", "Reporte oficial");
  await saveAccounting(ui);
  const write = ui.calls.find((call) => call.method === "POST");
  assert.ok(!Object.hasOwn(write.body, "payments"));
  assert.ok(!Object.hasOwn(write.body, "collectedAmount"));
  assert.match(ui.text(), /RecaudadoSin registrar/);
  await editAccounting(ui);
  await addPaymentInput(ui, "1.500", "2026-11-05", "Sin guardar");
  ui.find("button", "Cancelar").props.onClick();
  await ui.settle();
  assert.equal(ui.calls.filter((call) => call.method === "POST").length, 1);
  await editAccounting(ui);
  assert.equal(paymentValue(ui, "amount"), undefined);
  assert.match(textOf(ui.find("dialog")), /Todavía no se ha registrado el recaudo/);
  ui.unmount();
});

test("legacy aggregate payment remains dateless and keeps its stable identity when adding new payments", async () => {
  const legacy = { correctedAmount: null, collectedAmount: 80000, payments: [{ id: "legacy-collected", date: null, amount: 80000, reference: null }], hidden: false, note: null, version: 2, updatedAt: null, updatedBy: null };
  const source = { ...accountingSource, financiers: [{ ...accountingSource.financiers[0], accounting: legacy }] };
  const ui = harness({ reports: [source] });
  await ui.settle();
  await editAccounting(ui);
  assert.equal(paymentValue(ui, "date"), "");
  assert.match(textOf(ui.find("dialog")), /Importe anterior: fecha sin registrar/);
  await addPaymentInput(ui, "20.000", "2026-11-05", "Pago posterior");
  await saveAccounting(ui);
  const write = ui.calls.find((call) => call.method === "POST");
  assert.equal(write.body.version, 2);
  assert.deepEqual(write.body.payments[0], { id: "legacy-collected", date: null, amount: 80000, reference: null });
  assert.equal(write.body.payments[1].date, "2026-11-05");
  assert.match(ui.text(), /Recaudado\$\s*100\.000/);
  const restricted = harness({ admin: false, reports: [source] });
  await restricted.settle();
  restricted.find("button", "SUMASPAY").props.onClick({ currentTarget: { focus() {} } });
  await restricted.settle();
  assert.match(textOf(restricted.find("dialog")), /Pagos recibidos \(1\).*Fecha sin registrar.*80\.000/);
  assert.ok(!restricted.nodes().some((node) => node.type === "button" && /Quitar pago|Agregar pago/.test(node.props["aria-label"] || textOf(node))));
  ui.unmount();
  restricted.unmount();
});

test("invalid payment amount or date blocks saving without dropping the entries", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  await editAccounting(ui);
  await addPaymentInput(ui, "0");
  for (const amount of ["0", "-10", "", "1.23", "1,234"]) {
    await ui.setControl("Importe del pago 1 (COP)", amount);
    await saveAccounting(ui);
    assert.equal(paymentValue(ui, "amount"), amount);
    assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  }
  await ui.setControl("Importe del pago 1 (COP)", "1.000");
  for (const date of ["", "2026-02-30", "2026-13-01"]) {
    await ui.setControl("Fecha del pago 1", date);
    await saveAccounting(ui);
    assert.equal(paymentValue(ui, "date"), date);
    assert.equal(paymentValue(ui, "amount"), "1.000");
    assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  }
  assert.match(textOf(ui.find("dialog")), /Revisa la fecha del pago 1/);
  ui.unmount();
});

test("failed payment save keeps all payment values and IDs for an explicit retry", async () => {
  const ui = harness({ reports: [accountingSource], saveOutcomes: [new Error("Otro usuario cambió este cierre.")] });
  await ui.settle();
  await editAccounting(ui);
  await addPaymentInput(ui, "12.000,10", "2026-11-01", "Abono 1");
  await addPaymentInput(ui, "34.000,20", "2026-11-05", "Abono 2");
  await saveAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Otro usuario cambió este cierre/);
  assert.equal(paymentValue(ui, "amount", 0), "12.000,10");
  assert.equal(paymentValue(ui, "amount", 1), "34.000,20");
  assert.equal(paymentValue(ui, "reference", 1), "Abono 2");
  await saveAccounting(ui);
  const writes = ui.calls.filter((call) => call.method === "POST");
  assert.deepEqual(writes[1].body.payments, writes[0].body.payments);
  assert.match(ui.text(), /Recaudado\$\s*46\.000,3/);
  ui.unmount();
});

test("recorded payments reduce the summary balance while unpaid financiers keep their full value", async () => {
  const source = { ...accountingSource, financiers: [
    { ...accountingSource.financiers[0], amount: 100, syncedAmount: 100, accounting: { correctedAmount: null, collectedAmount: 20, payments: [{ id: "known", date: "2026-11-05", amount: 20, reference: "Pago" }], hidden: false, version: 1 } },
    { ...financier, amount: 30, syncedAmount: 30 },
  ] };
  const ui = harness({ reports: [source] });
  await ui.settle();
  const summary = ui.nodes().find((node) => node.props["aria-label"] === "Totales del periodo");
  assert.match(textOf(summary), /Recaudado\$\s*20Total de pagos registrados · hay financieras sin registrar/);
  assert.match(textOf(summary), /Saldo\$\s*110Cobertura parcial/);
  const payjoy = ui.nodes().find((node) => node.type === "tr" && textOf(node).includes("PAYJOY"));
  assert.match(textOf(payjoy), /Sin registrar.*\$\s*30/);
  assert.doesNotMatch(textOf(payjoy), /\$\s*0/);
  ui.unmount();
});

test("no registered payments leaves the full balance in the row and correction preview", async () => {
  const ui = harness({ reports: [accountingSource] });
  await ui.settle();
  const row = ui.nodes().find((node) => node.type === "tr" && textOf(node).includes("SUMASPAY"));
  assert.match(textOf(row), /Sin registrar.*168\.787\.733/);
  await editAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Saldo\$\s*168\.787\.733/);
  await ui.setControl("Valor corregido (COP)", "178.027.733");
  assert.match(textOf(ui.find("dialog")), /Saldo\$\s*178\.027\.733/);
  await addPaymentInput(ui, "1.000.000");
  assert.match(textOf(ui.find("dialog")), /Saldo\$\s*177\.027\.733/);
  ui.unmount();
});

const unitsAccountingSource = {
  ...accountingSource,
  period: { from: "2026-11-01", to: "2026-11-30", label: "Noviembre de 2026" },
  financiers: [{ ...accountingSource.financiers[0], key: "ADDI", name: "ADDI", units: 104, syncedUnits: 104, amount: 182625000, syncedAmount: 182625000 }],
};
async function editAddiAccounting(ui) {
  accountingButton(ui, "Editar valores de ADDI").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
}

test("corrected units persist in the report and summary while credit detail keeps its synchronized count", async () => {
  const ui = harness({ reports: [unitsAccountingSource], detailOverrides: { total: 104, units: 101, syncedUnits: 104, amount: 182625000, complete: false } });
  await ui.settle();
  await ui.setControl("Mes", "2026-11");
  await ui.submit();
  await editAddiAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Unidades sincronizadas: 104/);
  await ui.setControl("Unidades corregidas", "101");
  await ui.setControl("Motivo o referencia del ajuste", "Reporte oficial ADDI noviembre: 101 créditos");
  await saveAccounting(ui);
  const write = ui.calls.find((call) => call.method === "POST");
  assert.equal(write.body.correctedUnits, 101);
  assert.equal(write.body.correctedAmount, null);
  assert.ok(!Object.hasOwn(write.body, "payments"));
  assert.match(write.url, /mode=month&sedeId=TODAS&month=2026-11/);
  assert.equal(metricValues(ui)[0], "101");
  assert.match(ui.text(), /Incluye unidades corregidas manualmente/);
  assert.doesNotMatch(ui.text(), /Incluye valores corregidos manualmente/);
  const row = ui.nodes().find((node) => node.type === "tr" && textOf(node).includes("ADDI"));
  assert.match(textOf(row), /101.*182\.625\.000/);
  assert.doesNotMatch(textOf(row), /Corregid/);
  await editAddiAccounting(ui);
  assert.equal(inputValue(ui, "corrected-units"), "101");
  ui.find("button", "Cancelar").props.onClick();
  await ui.settle();
  ui.find("button", "ADDI").props.onClick({ currentTarget: { focus() {} } });
  await ui.settle();
  const detail = textOf(ui.find("dialog"));
  assert.match(detail, /104 créditosUnidades sincronizadas del detalle/);
  assert.match(detail, /Unidades del cierre corregidas: 101/);
  assert.match(detail, /104 registros · máximo 10 por página/);
  assert.match(detail, /no modifica los créditos del listado ni confirma la cobertura/);
  assert.equal(ui.find("button", "Siguiente").props.disabled, false);
  assert.ok(!detail.includes("Periodo completo"));
  ui.unmount();
});

test("units require an integer and correction reference; zero and restoring source are explicit", async () => {
  const ui = harness({ reports: [unitsAccountingSource] });
  await ui.settle();
  await editAddiAccounting(ui);
  for (const value of ["-1", "1.5", "1,5", "1e2", "1.000", "2147483648", "NaN"]) {
    await ui.setControl("Unidades corregidas", value);
    await saveAccounting(ui);
    assert.equal(inputValue(ui, "corrected-units"), value);
    assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  }
  await ui.setControl("Unidades corregidas", "101");
  await saveAccounting(ui);
  assert.match(textOf(ui.find("dialog")), /Indica el motivo o la referencia/);
  assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  await ui.setControl("Unidades corregidas", "0");
  await ui.setControl("Motivo o referencia del ajuste", "Cero confirmado por la financiera");
  await saveAccounting(ui);
  assert.equal(ui.calls.filter((call) => call.method === "POST").at(-1).body.correctedUnits, 0);
  assert.equal(metricValues(ui)[0], "0");
  assert.doesNotMatch(ui.text(), /No hay créditos confirmados en las fuentes|Todavía no hay créditos cargados/);
  await editAddiAccounting(ui);
  assert.equal(inputValue(ui, "corrected-units"), "0");
  ui.find("button", "Usar unidades sincronizadas").props.onClick();
  await ui.settle();
  assert.equal(inputValue(ui, "corrected-units"), "");
  await saveAccounting(ui);
  assert.equal(ui.calls.filter((call) => call.method === "POST").at(-1).body.correctedUnits, null);
  assert.equal(metricValues(ui)[0], "104");
  ui.unmount();
});

test("unit corrections retain the existing amount and payments and remain isolated by period and sede", async () => {
  const payments = [{ id: "saved-payment", date: "2026-11-30", amount: 30000000, reference: "Abono conservado" }];
  const source = { ...unitsAccountingSource, financiers: [{ ...unitsAccountingSource.financiers[0], accounting: { correctedUnits: null, correctedAmount: 182625000, collectedAmount: 30000000, payments, hidden: false, note: "Cruce oficial", version: 3 } }] };
  const ui = harness({ reports: [source] });
  await ui.settle();
  await ui.setControl("Mes", "2026-11");
  await ui.submit();
  await editAddiAccounting(ui);
  await ui.setControl("Unidades corregidas", "101");
  await saveAccounting(ui);
  const write = ui.calls.find((call) => call.method === "POST");
  assert.equal(write.body.version, 3);
  assert.equal(write.body.correctedAmount, 182625000);
  assert.ok(!Object.hasOwn(write.body, "payments"));
  await editAddiAccounting(ui);
  assert.equal(paymentValue(ui, "amount"), "30.000.000");
  assert.equal(inputValue(ui, "corrected-units"), "101");
  ui.find("button", "Cancelar").props.onClick();
  await ui.settle();
  accountingButton(ui, "Excluir ADDI del cierre consultado").props.onClick();
  await ui.settle();
  assert.equal(metricValues(ui)[0], "0");
  accountingButton(ui, "Mostrar ADDI en este informe").props.onClick();
  await ui.settle();
  assert.equal(metricValues(ui)[0], "101");
  await ui.setControl("Mes", "2026-10");
  assert.equal(accountingButton(ui, "Editar valores de ADDI").props.disabled, true);
  await ui.submit();
  await editAddiAccounting(ui);
  assert.equal(inputValue(ui, "corrected-units"), "");
  ui.find("button", "Cancelar").props.onClick();
  await ui.settle();
  await ui.setControl("Mes", "2026-11");
  await ui.submit();
  await editAddiAccounting(ui);
  assert.equal(inputValue(ui, "corrected-units"), "101");
  ui.find("button", "Cancelar").props.onClick();
  await ui.settle();
  await ui.setControl("Sede", "2");
  await ui.submit();
  await editAddiAccounting(ui);
  assert.equal(inputValue(ui, "corrected-units"), "");
  ui.unmount();
});
