import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { File } from "node:buffer";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";

function transpile(relative) {
  return ts.transpileModule(readFileSync(new URL(`../${relative}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
}
const code = transpile("app/pago-facturas/workspace.tsx");
const obligationsNavigation = await createJiti(import.meta.url).import("../app/dashboard/_components/obligations-navigation.ts");
const jsx = (type, props, key) => ({ type, props: props || {}, key });
function nodes(node) {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (typeof node.type === "function") return [node, ...nodes(node.type(node.props))];
  return [node, ...nodes(node.props?.children)];
}
function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return typeof node.type === "function" ? textOf(node.type(node.props)) : textOf(node.props?.children);
}
const money = (amount) => `${amount < 0 ? "-" : ""}$ ${Math.abs(amount).toLocaleString("es-CO", { maximumFractionDigits: 2 })}`;
const invoice = (id, extra = {}) => ({ id, providerId: id, number: `FAC-${id}`, provider: `Proveedor ${id}`, date: "2026-11-01", paidDate: extra.status === "PAGADA" ? "2026-11-16" : null, dueDate: null, dueStatus: "SIN_FECHA", deletedAt: null, amount: 1000, paidAmount: 0, balance: 1000, status: "PENDIENTE", paymentCount: 0, version: 1, payments: [], ...extra });
const result = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => structuredClone(body) });
const invoiceRows = (ui) => ui.nodes().filter((node) => node.type === "tr" && node.props.className?.split(" ").includes("invoice"));
const invoiceRowsText = (ui) => invoiceRows(ui).map(textOf).join(" ");
const lastReportUrl = (ui) => new URL(ui.calls.findLast((call) => call.path.startsWith("/api/pago-facturas?") && !call.path.includes("deleted=1")).path, "http://localhost");

function assertCount(ui, tab, count) {
  const label = { pending: "Pendientes", paid: "Pagadas", deleted: "Eliminadas" }[tab];
  assert.equal(textOf(ui.tab(tab)).trim().replace(/\s+/g, ""), `${label}${count}`);
}

function assertSummary(ui, total, paid, balance) {
  const summary = ui.byLabel("Resumen de facturas consultadas");
  const expected = [["Total facturas", total], ["Abonado", paid], ["Saldo pendiente", balance]];
  for (const [label, amount] of expected) {
    const metric = nodes(summary).find((node) => node.type === "article" && textOf(node).startsWith(label));
    const amountNode = nodes(metric).find((node) => node.type === "strong");
    assert.equal(textOf(amountNode), money(amount), label);
  }
}

function harness({ invoices = [invoice(1)], providers: seededProviders, postOutcomes = [], delayLists = false, listFailures = 0, providerFailures = 0, detailFailures = 0, delayDetails = false, legacyMutationResponse = false } = {}) {
  const data = structuredClone(invoices);
  const providers = structuredClone(seededProviders || [...new Map(invoices.map(item => [item.providerId, { id: item.providerId, name: item.provider, active: true, version: 1 }])).values(),
    { id: 100, name: "Comercial QA", active: true, version: 1 }, { id: 101, name: "Proveedor QA", active: true, version: 1 }, { id: 102, name: "QA", active: true, version: 1 }]);
  const calls = [];
  const refreshEvents = [];
  const pendingLists = [];
  const pendingDeletedLists = [];
  const pendingDetails = [];
  const replay = new Map();
  const slots = [];
  const effects = [];
  let cursor = 0;
  let dirty = true;
  let tree;
  let postIndex = 0;
  const dialogs = { opened: 0, closed: 0, triggerFocused: 0, titleFocused: 0, pageFocused: 0 };
  const dialogElement = { showModal() { dialogs.opened++; }, close() { dialogs.closed++; } };
  const hooks = {
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial; return [slots[index], (value) => { const next = typeof value === "function" ? value(slots[index]) : value; if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; } }]; },
    useRef(initial) { return slots[cursor++] ||= { current: initial }; },
    useEffect(callback, deps) { const index = cursor++; if (!slots[index] || !deps.every((value, i) => Object.is(value, slots[index].deps[i]))) { if (slots[index]?.cleanup) effects.push(slots[index].cleanup); const slot = { deps }; slots[index] = slot; effects.push(() => { slot.cleanup = callback(); }); } },
  };
  function list(url) {
    const month = url.searchParams.get("month");
    const search = url.searchParams.get("search").toLocaleLowerCase("es-CO");
    const deleted = url.searchParams.get("deleted") === "1";
    const providerId = Number(url.searchParams.get("providerId")) || null;
    const providerOptions = providers.map(({ id, name, active }) => ({ id, name, active }));
    const selected = data.filter((item) => (!providerId || item.providerId === providerId) && (deleted ? item.date.startsWith(month) : item.balance > 0 || item.paidDate?.startsWith(month)) && Boolean(item.deletedAt) === deleted && `${item.provider} ${item.number}`.toLocaleLowerCase("es-CO").includes(search))
      .sort((a,b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.date.localeCompare(b.date) || a.id-b.id);
    const pending = selected.filter((item) => item.balance > 0);
    const paid = selected.filter((item) => item.balance === 0);
    const sum = (key) => selected.reduce((cents, item) => cents + Math.round((item[key] ?? 0) * 100), 0) / 100;
    const pageSize = Number(url.searchParams.get("pageSize")) || 10;
    function page(items, field) {
      const pages = Math.max(1, Math.ceil(items.length / pageSize));
      const number = Math.max(1, Math.min(pages, Number(url.searchParams.get(field)) || 1));
      return { items: structuredClone(items.slice((number - 1) * pageSize, number * pageSize)), page: number, pageSize, total: items.length, pages };
    }
    if(url.searchParams.get("deleted")==="1")return { ...page(selected,"page"), providerOptions };
    return { month, pendingScope: "ALL_MONTHS", paidMonth: month, providerOptions, today: "2026-11-16", summary: { invoiceCount: selected.length, totalAmount: sum("amount"), paidAmount: sum("paidAmount"), creditAmount: sum("creditAmount"), balance: sum("balance"), pendingCount: pending.length, paidCount: paid.length,
      overdueCount:pending.filter(r=>r.dueDate&&r.dueDate<"2026-11-16").length,dueSoonCount:pending.filter(r=>r.dueDate&&r.dueDate>="2026-11-16"&&r.dueDate<="2026-11-23").length,
      undatedPaidCount:data.filter(item => !item.deletedAt && item.balance === 0 && !item.paidDate && (!providerId || item.providerId === providerId) && `${item.provider} ${item.number}`.toLocaleLowerCase("es-CO").includes(search)).length }, pending: page(pending, "pendingPage"), paid: page(paid, "paidPage") };
  }
  const mockFetch = async (path, options = {}) => {
    const url = new URL(path, "http://localhost");
    const multipart = options.body instanceof FormData;
    const body = options.body ? JSON.parse(multipart ? options.body.get("payload") : options.body) : null;
    const receipt = multipart ? options.body.get("receipt") : null;
    calls.push({ path: String(path), method: options.method || "GET", body, receipt, multipart, headers: options.headers, signal: options.signal });
    if (["POST","PATCH","DELETE"].includes(options.method)) {
      const outcome = postOutcomes[postIndex++];
      if (outcome === "503") return result({ error: "Servicio temporalmente no disponible." }, 503);
      if (outcome === "422") return result({ error: "No se pudo guardar el comprobante. Revisa el PDF.", code: "INVALID_RECEIPT" }, 422);
      if (replay.has(body.requestId)) return result(replay.get(body.requestId));
      if(url.pathname.includes("/providers")){
        const existing=providers.find(p=>p.id===Number(url.pathname.split("/")[4]));
        let provider=existing;
        if(existing&&existing.version!==body.version)return result({error:"El proveedor cambió.",code:"STALE_VERSION"},409);
        if(!existing){
          provider=providers.find(p=>p.name.toLowerCase()===body.name.toLowerCase());
          if(provider?.active)return result({error:"El proveedor ya existe."},409);
          if(provider){provider.active=true;provider.version++;}
          else{provider={id:Math.max(0,...providers.map(p=>p.id))+1,name:body.name,active:true,version:1};providers.push(provider);}
        }else if(options.method==="DELETE"){existing.active=false;existing.version++;}
        else{existing.name=body.name;existing.version++;}
        const payload={provider:structuredClone(provider)};replay.set(body.requestId,payload);
        if(outcome==="commit-network")throw Error("Connection lost after commit");
        return result(payload);
      }
      let saved;
      if (url.pathname === "/api/pago-facturas") {
        const selected=providers.find(p=>p.id===body.providerId&&p.active);
        if(!selected)return result({error:"Selecciona un proveedor activo."},400);
        if (data.some((item) => item.providerId === selected.id && item.number === body.number)) return result({ error: "La factura ya existe." }, 409);
        saved = invoice(Math.max(0,...data.map(r=>r.id))+1, { number: body.number, provider: selected.name,providerId:selected.id, date: body.date,dueDate:body.dueDate??null, amount: body.amount, balance: body.amount });
        data.push(saved);
      } else {
        saved = data.find((item) => item.id === Number(url.pathname.split("/")[3]));
        if (url.pathname.endsWith("/receipt")) {
          const payment = saved.payments.find((item) => item.id === Number(url.pathname.split("/")[5]));
          if (payment.receipt) return result({ error: "Este pago ya tiene comprobante.", code: "RECEIPT_EXISTS" }, 409);
          if (!receipt) return result({ error: "Selecciona el comprobante PDF." }, 400);
          payment.receipt = { id: `receipt-${saved.id}-${payment.id}`, filename: receipt.name, size: receipt.size };
          replay.set(body.requestId, { invoice: structuredClone(saved) });
          if (outcome === "commit-network") throw new Error("Connection lost after attachment commit");
          return result({ invoice: saved });
        }
        if (options.method === "PATCH" && url.pathname.includes("/payments/")) {
          if (saved.deletedAt) return result({ error: "La factura está eliminada.", code: "INVOICE_DELETED" }, 409);
          if (saved.version !== body.version) return result({ error: "La factura cambió. Actualiza sus datos.", code: "STALE_VERSION" }, 409);
          const payment = saved.payments.find((item) => String(item.id) === url.pathname.split("/")[5]);
          const change = Math.round(body.amount * 100) - Math.round(payment.amount * 100);
          const newBalance = Math.round(saved.balance * 100) - change;
          if (newBalance < 0) return result({ error: "Supera el saldo disponible.", code: "OVERPAYMENT" }, 409);
          Object.assign(payment, { amount: body.amount, date: body.date, reference: body.reference });
          saved.paidAmount = (Math.round(saved.paidAmount * 100) + change) / 100;
          saved.balance = newBalance / 100;
          saved.status = newBalance === 0 ? "PAGADA" : "PENDIENTE";
          saved.paidDate = newBalance === 0 ? saved.payments.map((item) => item.date).sort().at(-1) : null;
          saved.version++;
          const summary = structuredClone(saved);
          delete summary.payments;
          const payload = { invoice: summary };
          replay.set(body.requestId, payload);
          if (outcome === "commit-network") throw new Error("Connection lost after payment edit");
          return result(payload);
        }
        if (saved.version !== body.version) return result({ error: "La factura cambió. Actualiza sus datos.", code: "STALE_VERSION" }, 409);
        if(options.method==="DELETE"){saved.deletedAt="2026-11-16T18:00:00Z";saved.version++;}
        else if(options.method==="PATCH"){
          if(body.amount<saved.paidAmount)return result({error:"El valor no puede ser menor que lo pagado.",code:"AMOUNT_BELOW_PAID"},409);
          const selected=providers.find(p=>p.id===body.providerId);
          Object.assign(saved,{number:body.number,date:body.date,dueDate:body.dueDate,amount:body.amount,providerId:body.providerId??saved.providerId,provider:selected?.name??body.provider??saved.provider});
          saved.balance=(Math.round(saved.amount*100)-Math.round(saved.paidAmount*100))/100;saved.status=saved.balance===0?"PAGADA":"PENDIENTE";saved.version++;
          saved.paidDate=saved.status==="PAGADA"?saved.payments.map(payment=>payment.date).sort().at(-1)||saved.paidDate:null;
        }else if(url.pathname.endsWith("/restore")){saved.deletedAt=null;saved.version++;}
        else if (url.pathname.endsWith("/credit-notes")) {
          if (saved.deletedAt) return result({ error: "La factura está eliminada.", code: "INVOICE_DELETED" }, 409);
          const left = Math.round(saved.balance * 100) - Math.round(body.amount * 100);
          if (left < 0) return result({ error: "La nota crédito supera el saldo." }, 409);
          saved.creditNotes ??= [];
          saved.creditNotes.push({ id: saved.creditNotes.length + 1, number: body.number, date: body.date, amount: body.amount,
            reason: body.reason ?? null, createdBy: "Administración QA", createdAt: "2026-11-16T16:30:00Z" });
          saved.creditAmount = (Math.round((saved.creditAmount ?? 0) * 100) + Math.round(body.amount * 100)) / 100;
          saved.balance = left / 100;
          saved.status = left === 0 ? "PAGADA" : "PENDIENTE";
          saved.paidDate = left === 0 ? [...saved.payments, ...saved.creditNotes].map((item) => item.date).sort().at(-1) : null;
          saved.version++;
        }
        else{
        const amount = body.mode === "full" ? saved.balance : body.amount;
        saved.paidAmount = (Math.round(saved.paidAmount * 100) + Math.round(amount * 100)) / 100;
        saved.balance = (Math.round(saved.amount * 100) - Math.round(saved.paidAmount * 100)) / 100;
        saved.status = saved.balance === 0 ? "PAGADA" : "PENDIENTE";
        saved.version++;
        saved.paymentCount++;
        saved.payments.push({ id: saved.paymentCount, date: body.date, amount, reference: body.reference, receipt: receipt ? { id: `receipt-${saved.id}-${saved.paymentCount}`, filename: receipt.name, size: receipt.size } : null, createdBy: "Administración QA", createdAt: "2026-11-16T16:30:00Z" });
        saved.paidDate=saved.status==="PAGADA"?saved.payments.map(payment=>payment.date).sort().at(-1):null;
        }
      }
      const savedResponse=structuredClone(saved);if(legacyMutationResponse)delete savedResponse.paidDate;
      replay.set(body.requestId, {invoice:savedResponse});
      if (outcome === "commit-network") throw new Error("Connection lost after commit");
      return result({ invoice: savedResponse });
    }
    if(url.pathname==="/api/pago-facturas/providers"){
      if(providerFailures>0){providerFailures--;return result({error:"No fue posible cargar proveedores."},503);}
      return result({items:providers.filter(p=>p.active)});
    }
    if (url.pathname === "/api/pago-facturas") {
      const isDeleted = url.searchParams.get("deleted") === "1";
      if (listFailures > 0 && !isDeleted) { listFailures--; return result({ error: "No fue posible consultar el mes." }, 503); }
      const snapshot = list(url);
      const pendingReads = isDeleted ? pendingDeletedLists : pendingLists;
      if (delayLists) return new Promise((resolve) => pendingReads.push({ resolve: () => resolve(result(snapshot)), signal: options.signal }));
      return result(snapshot);
    }
    if (detailFailures > 0) { detailFailures--; return result({ error: "No fue posible consultar el detalle." }, 503); }
    const detail = structuredClone({ invoice: data.find((item) => item.id === Number(url.pathname.split("/")[3])) });
    if (delayDetails) return new Promise((resolve) => pendingDetails.push({ resolve: () => resolve(result(detail)), signal: options.signal }));
    return result(detail);
  };
  const imports = {
    react: hooks, "react/jsx-runtime": { jsx, jsxs: jsx }, "next/link": { __esModule: true, default: "a" },
    "@/app/dashboard/_components/dashboard-icon": { __esModule: true, default: "icon" },
    "@/app/dashboard/_components/operations-dashboard": { DashboardSidebar: "sidebar" },
    "@/app/dashboard/_components/obligations-navigation": obligationsNavigation,
    "@/lib/monthly-reports-view": { formatoPesos: money },
    "@/lib/use-live-refresh": { triggerLiveRefresh: (source) => refreshEvents.push(source) },
    "./reminder-status": { __esModule: true, default: "invoice-reminder-status" },
    "./pago-facturas.module.css": { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) },
  };
  const mod = { exports: {} };
  new Function("require", "module", "exports", "fetch", "document", code)((name) => { assert.ok(name in imports, `Unexpected import ${name}`); return imports[name]; }, mod, mod.exports, mockFetch, { body: { style: { overflow: "" } } });
  function render() { cursor = 0; dirty = false; tree = mod.exports.default({ today: "2026-11-16", userName: "Administración QA" }); for (const node of nodes(tree)) { if (node.type === "dialog") node.props.ref.current = dialogElement; if (node.type === "h1" && node.props.ref) node.props.ref.current = { focus: () => dialogs.pageFocused++ }; if (node.type === "h2" && node.props.ref) node.props.ref.current = { focus: () => dialogs.titleFocused++ }; } while (effects.length) effects.shift()(); }
  async function settle() { for (let i = 0; i < 12; i++) { if (dirty) render(); await new Promise((resolve) => setImmediate(resolve)); } }
  function find(type, text) { const node = nodes(tree).find((item) => item.type === type && (text === undefined || textOf(item).includes(text))); assert.ok(node, `Missing ${type}: ${text}`); return node; }
  function byLabel(label) { const node = nodes(tree).find((item) => item.props["aria-label"] === label); assert.ok(node, `Missing label: ${label}`); return node; }
  function field(label) {
    const scope = nodes(tree).find((node) => node.type === "dialog") || tree;
    const wrapper = nodes(scope).find((node) => node.type === "label" && [node.props.children].flat().filter((child) => !["input", "select"].includes(child?.type)).map(textOf).join("") === label);
    const input = nodes(wrapper).find((node) => ["input", "select"].includes(node.type)) || nodes(scope).find((node) => ["input", "select"].includes(node.type) && node.props["aria-label"] === label);
    assert.ok(input, `Missing field ${label}`);
    return input;
  }
  async function setControl(label, value) {const control=field(label);if(control.type==="select"&&label==="Proveedor")value=String(providers.find(p=>p.name===value)?.id??value);control.props.onChange({ target: { value,checked:Boolean(value) } }); await settle(); }
  async function selectFile(label, file) { const control = field(label); control.props.onChange({ currentTarget: { files: file ? [file] : [], value: file?.name || "" } }); await settle(); }
  async function click(button) { button.props.onClick({ currentTarget: { isConnected: true, focus() { dialogs.triggerFocused++; } } }); await settle(); }
  function tab(kind) {
    const button = nodes(tree).find((node) => node.type === "button" && node.props.id === `invoice-tab-${kind}`);
    assert.ok(button, `Missing invoice tab: ${kind}`);
    assert.equal(button.props.role, "tab");
    return button;
  }
  async function selectTab(kind) {
    await click(tab(kind));
    assert.equal(tab(kind).props["aria-selected"], true);
  }
  async function openDetail(number = "FAC-1") { await click(byLabel(`Ver detalle de factura ${number}`)); }
  async function invoiceAction(action, number = "FAC-1") { await openDetail(number); const target = nodes(find("dialog")).find((node) => node.type === "button" && (action === "pay" ? textOf(node) === "Abonar / pagar" : node.props["aria-label"]?.startsWith(`${action === "edit" ? "Editar" : "Eliminar"} factura `))); assert.ok(target, `Missing invoice action ${action}`); await click(target); }
  async function submit() { const form = nodes(find("dialog")).find((node) => node.type === "form"); assert.ok(form); await form.props.onSubmit({ preventDefault() {} }); await settle(); }
  async function apply() { await find("form").props.onSubmit({ preventDefault() {} }); await settle(); }
  return { data, providers, calls, refreshEvents, pendingLists, pendingDeletedLists, pendingDetails, dialogs, settle, find, byLabel, field, setControl, selectFile, click, tab, selectTab, openDetail, invoiceAction, openPayment: (number) => invoiceAction("pay", number), submit, apply, text: () => textOf(tree), nodes: () => nodes(tree), unmount: () => slots.forEach((slot) => slot?.cleanup?.()) };
}

test("a note reduces the balance without changing payments and moves a closed invoice to Pagadas in the settlement month", async () => {
  const payment = { id: 1, date: "2026-11-08", amount: 200, reference: "TRANSFERENCIA", createdBy: "Administración QA", createdAt: "2026-11-08T16:30:00Z" };
  const ui = harness({ invoices: [invoice(1, { paidAmount: 200, balance: 800, paymentCount: 1, payments: [payment] })] });
  await ui.settle();

  async function note(number, date, amount, reason = "") {
    await ui.openDetail();
    await ui.click(ui.find("button", "Agregar nota crédito"));
    await ui.setControl("Número de nota crédito", number);
    await ui.setControl("Fecha de la nota crédito", date);
    await ui.setControl("Valor de la nota crédito (COP)", amount);
    if (reason) await ui.setControl("Motivo (opcional)", reason);
  }

  await note("NC-001", "2026-11-15", "250,25", "Devolución");
  assert.match(textOf(ui.find("dialog")), /Saldo después de la nota crédito\$ 549,75/);
  await ui.submit();
  assertSummary(ui, 1000, 200, 549.75);
  assert.equal(ui.data[0].paymentCount, 1);
  assert.deepEqual(ui.data[0].payments, [payment]);
  assert.equal(ui.tab("pending").props["aria-selected"], true);
  assert.match(textOf(ui.byLabel("Resumen de facturas consultadas")), /Notas crédito\$ 250,25/);

  await note("NC-002", "2026-12-02", "549,75");
  await ui.submit();
  assert.equal(ui.tab("paid").props["aria-selected"], true);
  assert.equal(lastReportUrl(ui).searchParams.get("month"), "2026-12");
  assert.match(ui.text(), /quedó en Pagadas de diciembre de 2026/);
  assert.match(invoiceRowsText(ui), /FAC-1.*Notas crédito \$ 800.*Pagada/);
  assertSummary(ui, 1000, 200, 0);

  const records = ui.calls.filter(({ method, path }) => method === "POST" && path.endsWith("/credit-notes"));
  assert.equal(records.length, 2);
  assert.equal(records[0].body.amount, 250.25);
  assert.equal(records[0].body.reason, "Devolución");
  assert.equal(records[1].body.version, 2);
  assert.equal(records[1].body.reason, undefined);
  await ui.openDetail();
  assert.match(textOf(ui.find("dialog")), /Fecha de cierre: 02 de dic de 2026.*Historial de pagos \(1\).*TRANSFERENCIA.*Notas crédito \(2\).*NC-001.*NC-002/);
  assert.ok(!ui.nodes().some((node) => node.type === "button" && textOf(node) === "Agregar nota crédito"));
  ui.unmount();
});

test("retrying a credit-only settlement preserves its request and displays it without an abono", async () => {
  const ui = harness({ postOutcomes: ["commit-network"] });
  await ui.settle();
  await ui.openDetail();
  await ui.click(ui.find("button", "Agregar nota crédito"));
  await ui.setControl("Número de nota crédito", "NC-010");
  await ui.setControl("Valor de la nota crédito (COP)", "1.001");
  await ui.submit();
  assert.match(textOf(ui.find("dialog")), /no superar el saldo/);
  assert.equal(ui.calls.filter(({ method }) => method === "POST").length, 0);

  await ui.setControl("Valor de la nota crédito (COP)", "1.000");
  await ui.submit();
  assert.match(textOf(ui.find("dialog")), /Reintentar registro/);
  await ui.submit();
  const writes = ui.calls.filter(({ method }) => method === "POST");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].body, writes[1].body);
  assert.equal(ui.data[0].creditNotes.length, 1);
  assert.equal(ui.data[0].payments.length, 0);
  assert.match(invoiceRowsText(ui), /Liquidada con nota crédito/);
  assertSummary(ui, 1000, 0, 0);
  ui.unmount();
});

test("editing invoices and payments respects the existing nota crédito when validating allowed amounts", async () => {
  const stamp = { createdBy: "Administración QA", createdAt: "2026-11-16T16:30:00Z" };
  const payment = { id: 1, date: "2026-11-08", amount: 200, reference: "TRANSFERENCIA", ...stamp };
  const credit = { id: 1, number: "NC-011", date: "2026-11-10", amount: 500, reason: null, ...stamp };
  const ui = harness({ invoices: [invoice(1, { paidAmount: 200, creditAmount: 500, balance: 300, paymentCount: 1, payments: [payment], creditNotes: [credit] })] });
  await ui.settle();
  await ui.invoiceAction("edit");
  await ui.setControl("Valor de la factura (COP)", "699,99");
  await ui.submit();
  assert.match(textOf(ui.find("dialog")), /no puede ser menor que los \$ 700 aplicados entre abonos y notas crédito/);
  assert.equal(ui.calls.filter(({ method }) => method === "PATCH").length, 0);

  await ui.click(ui.find("button", "Cancelar"));
  await ui.openDetail();
  await ui.click(ui.find("button", "Editar abono"));
  await ui.setControl("Valor del abono (COP)", "500,01");
  await ui.submit();
  assert.match(textOf(ui.find("dialog")), /no superar \$ 500/);
  assert.equal(ui.calls.filter(({ method }) => method === "PATCH").length, 0);
  ui.unmount();
});

test("invoice provider is selected from the catalog and sent by stable ID with its due date", async () => {
  const ui=harness({invoices:[],providers:[{id:7,name:"Proveedor catálogo",active:true,version:1}]});await ui.settle();
  await ui.click(ui.find("button","Nueva factura"));
  assert.equal(ui.field("Proveedor").type,"select");
  assert.match(textOf(ui.field("Proveedor")),/Proveedor catálogo/);
  await ui.setControl("Proveedor","7");await ui.setControl("Número de factura","CAT-001");
  await ui.setControl("Valor de la factura (COP)","1.200.000");await ui.setControl("Vencimiento (opcional)","2026-12-01");await ui.submit();
  const write=ui.calls.find(c=>c.method==="POST");
  assert.equal(write.body.providerId,7);assert.ok(!Object.hasOwn(write.body,"provider"));assert.equal(write.body.dueDate,"2026-12-01");
  assert.equal(ui.data[0].provider,"Proveedor catálogo");ui.unmount();
});

test("catalog create rename and removal refresh the dropdown without changing historical invoices or payments",async()=>{
  const ui=harness({invoices:[invoice(1,{provider:"Nombre histórico",paidAmount:100,balance:900,paymentCount:1})],
    providers:[{id:1,name:"Nombre histórico",active:true,version:1}]});await ui.settle();
  const original=structuredClone(ui.data);
  await ui.click(ui.find("button","Gestionar proveedores"));await ui.setControl("Nombre del proveedor","Proveedor creado");await ui.submit();
  assert.match(textOf(ui.byLabel("Proveedores activos")),/Proveedor creado/);
  await ui.click(ui.byLabel("Editar proveedor Proveedor creado"));await ui.setControl("Nombre del proveedor","Proveedor corregido");await ui.submit();
  const renamed=ui.providers.find(p=>p.name==="Proveedor corregido");assert.ok(renamed);
  await ui.click(ui.byLabel("Eliminar proveedor Nombre histórico"));await ui.submit();
  assert.equal(ui.calls.filter(c=>c.method==="DELETE").length,0,"requires explicit confirmation");
  await ui.setControl("Confirmo eliminar este proveedor",true);await ui.submit();
  assert.equal(ui.providers.find(p=>p.id===1).active,false);assert.deepEqual(ui.data,original);
  await ui.click(ui.find("button","Cerrar"));await ui.click(ui.find("button","Nueva factura"));
  assert.match(textOf(ui.field("Proveedor")),/Proveedor corregido/);assert.doesNotMatch(textOf(ui.field("Proveedor")),/Nombre histórico/);
  await ui.click(ui.find("button","Cancelar"));await ui.invoiceAction("edit");
  assert.equal(ui.field("Proveedor").props.value,"1");assert.match(textOf(ui.field("Proveedor")),/Nombre histórico.*fuera del catálogo activo/);
  ui.unmount();
});

test("ambiguous provider create edit and removal replay exact intent once",async()=>{
  for(const action of ["create","edit","delete"]){
    const ui=harness({postOutcomes:["commit-network"],providers:[{id:1,name:"Proveedor inicial",active:true,version:1}]});await ui.settle();
    await ui.click(ui.find("button","Gestionar proveedores"));
    if(action==="create")await ui.setControl("Nombre del proveedor","Nuevo proveedor");
    if(action==="edit"){await ui.click(ui.byLabel("Editar proveedor Proveedor inicial"));await ui.setControl("Nombre del proveedor","Nombre corregido");}
    if(action==="delete"){await ui.click(ui.byLabel("Eliminar proveedor Proveedor inicial"));await ui.setControl("Confirmo eliminar este proveedor",true);}
    await ui.submit();const first=ui.calls.find(c=>["POST","PATCH","DELETE"].includes(c.method));
    assert.match(textOf(ui.find("dialog")),/Reintentar registro/);
    await ui.submit();const writes=ui.calls.filter(c=>["POST","PATCH","DELETE"].includes(c.method));
    assert.deepEqual(writes[1].body,first.body);assert.equal(writes[1].method,first.method);
    assert.equal(ui.providers.length,action==="create"?2:1);assert.equal(ui.providers[0].version,action==="create"?1:2);
    ui.unmount();
  }
});

test("unavailable provider catalog blocks invoice registration and allows a retry without losing fields",async()=>{
  const ui=harness({providerFailures:1});await ui.settle();await ui.click(ui.find("button","Nueva factura"));
  assert.match(textOf(ui.find("dialog")),/No fue posible cargar proveedores/);
  assert.equal(ui.field("Proveedor").props.disabled,true);await ui.submit();
  assert.equal(ui.calls.filter(c=>c.method==="POST").length,0);
  await ui.click(ui.find("button","Reintentar proveedores"));assert.equal(ui.field("Proveedor").props.disabled,false);
  assert.match(textOf(ui.field("Proveedor")),/Comercial QA/);ui.unmount();
});

test("invoices are ordered by due date before pagination with undated invoices last",async()=>{
  const ui=harness({invoices:[invoice(1,{dueDate:null}),...Array.from({length:22},(_,i)=>invoice(i+2,{dueDate:`2026-11-${String(30-i).padStart(2,"0")}`}))]});await ui.settle();
  const rows=()=>invoiceRows(ui).map(textOf);
  assert.match(rows()[0],/FAC-23/);assert.match(rows()[19],/FAC-4/);
  await ui.click(ui.byLabel("Página siguiente de pendientes"));assert.match(rows()[0],/FAC-3/);assert.match(rows().at(-1),/FAC-1(?:\D|$)/);
  ui.unmount();
});

test("invoice page restricts central administration before rendering any financial UI", async () => {
  const access = { exports: {} };
  new Function("module", "exports", transpile("lib/access-control.ts"))(access, access.exports);
  for (const [session, allowed] of [
    [{ rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", perfilId: 37 }, true],
    [{ rolNombre: "ADMIN", perfilTipo: null }, true],
    [{ rolNombre: "ADMIN", perfilTipo: "SUPERVISOR_TIENDA" }, false],
    [{ rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }, false],
    [{ rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA" }, false],
    [{ rolNombre: "BODEGA", perfilTipo: "BODEGA" }, false],
  ]) {
    const mod = { exports: {} };
    const rendered = [];
    let dateCalls = 0;
    const pageJsx = (type, props, key) => { rendered.push(type); return jsx(type, props, key); };
    const imports = { "next/navigation": { redirect: (path) => { throw new Error(`Redirect ${path}`); } }, "@/lib/access-control": access.exports, "@/lib/page-access": { requireSessionPage: async () => ({ ...session, id: 91, nombre: "QA" }) }, "@/lib/ventas-utils": { getTodayBogotaDateKey: () => { dateCalls++; return "2026-11-16"; } }, "./workspace": { __esModule: true, default: "workspace" }, "@/app/_components/invoice-due-notifications": { __esModule: true, default: "invoice-due-notifications" }, "react/jsx-runtime": { jsx: pageJsx, jsxs: pageJsx, Fragment: "fragment" } };
    new Function("require", "module", "exports", transpile("app/pago-facturas/page.tsx"))((name) => imports[name], mod, mod.exports);
    if (allowed) {
      const view = await mod.exports.default();
      const workspace = nodes(view).find((node) => node.type === "workspace");
      const notifications = nodes(view).find((node) => node.type === "invoice-due-notifications");
      assert.ok(workspace); assert.equal(workspace.props.today, "2026-11-16"); assert.equal(workspace.props.userName, "QA");
      assert.ok(notifications); assert.equal(notifications.props.userKey, `91:${session.perfilId ?? "usuario"}`); assert.equal(dateCalls, 1);
    } else {
      await assert.rejects(mod.exports.default(), /Redirect \/dashboard/);
      assert.deepEqual(rendered, [], "Denied users never receive invoice UI or notification data"); assert.equal(dateCalls, 0);
    }
  }
});

test("invoice tabs paginate independently while summaries include all filtered invoices", async () => {
  const invoices = [...Array.from({ length: 22 }, (_, i) => invoice(i + 1)), ...Array.from({ length: 21 }, (_, i) => invoice(i + 23, { paidAmount: 1000, balance: 0, status: "PAGADA", paymentCount: 1 }))];
  const ui = harness({ invoices }); await ui.settle();
  assertCount(ui, "pending", 22); assertCount(ui, "paid", 21); assertCount(ui, "deleted", 0);
  assertSummary(ui, 43000, 21000, 22000);
  assert.equal(invoiceRows(ui).length, 20);
  await ui.click(ui.byLabel("Página siguiente de pendientes"));
  assert.equal(lastReportUrl(ui).searchParams.get("pendingPage"), "2");
  assert.equal(lastReportUrl(ui).searchParams.get("paidPage"), "1");
  assert.equal(invoiceRows(ui).length, 2);
  await ui.selectTab("paid");
  assertSummary(ui, 43000, 21000, 22000);
  assert.equal(invoiceRows(ui).length, 20);
  await ui.click(ui.byLabel("Página siguiente de pagadas"));
  assert.equal(lastReportUrl(ui).searchParams.get("pendingPage"), "2");
  assert.equal(lastReportUrl(ui).searchParams.get("paidPage"), "2");
  assert.equal(invoiceRows(ui).length, 1);
  await ui.selectTab("pending");
  assert.equal(invoiceRows(ui).length, 2);
  assertSummary(ui, 43000, 21000, 22000);
  ui.unmount();
});

test("page size switches between 20 and 50, resetting all tabs and retaining the applied filters and totals", async () => {
  const provider = { providerId: 7, provider: "Proveedor de prueba" };
  const makeRows = (length, firstId, extra = {}) => Array.from({ length }, (_, index) => {
    const id = firstId + index;
    return invoice(id, { ...provider, number: `BUSCA-${id}`, ...extra });
  });
  const paid = { status: "PAGADA", balance: 0, paidAmount: 1000, paidDate: "2026-10-14" };
  const deleted = { date: "2026-10-02", deletedAt: "2026-11-16T18:00:00Z" };
  const ui = harness({ invoices: [
    ...makeRows(52, 1), ...makeRows(51, 61, paid), ...makeRows(51, 121, deleted),
    ...makeRows(1, 181, { ...paid, paidDate: "2026-09-14" }),
    ...makeRows(1, 182, { ...deleted, date: "2026-11-02" }),
    ...makeRows(1, 183, { providerId: 9, provider: "Otro proveedor" }),
    invoice(184, provider),
  ] });
  await ui.settle();

  const label = "Registros por página";
  const lastDeletedUrl = () => new URL(ui.calls.findLast((call) => call.path.includes("deleted=1")).path, "http://localhost");
  assert.equal(ui.field(label).props.value, 20);
  const options = nodes(ui.field(label)).filter((node) => node.type === "option").map((node) => Number(node.props.value));
  assert.deepEqual(options, [20, 50]);
  assert.equal(lastReportUrl(ui).searchParams.get("pageSize"), "20");
  assert.equal(lastDeletedUrl().searchParams.get("pageSize"), "20");

  await ui.selectTab("paid");
  await ui.setControl("Mes de pago", "2026-10");
  await ui.setControl("Proveedor", "7");
  await ui.setControl("Buscar factura o proveedor", "BUSCA");
  await ui.apply();
  await ui.click(ui.byLabel("Página siguiente de pagadas"));
  await ui.selectTab("pending");
  await ui.click(ui.byLabel("Página siguiente de pendientes"));
  await ui.selectTab("deleted");
  await ui.click(ui.byLabel("Página siguiente de eliminadas"));
  assert.equal(lastReportUrl(ui).searchParams.get("pendingPage"), "2");
  assert.equal(lastReportUrl(ui).searchParams.get("paidPage"), "2");
  assert.equal(lastDeletedUrl().searchParams.get("page"), "2");

  await ui.setControl(label, "50");
  assert.equal(ui.tab("deleted").props["aria-selected"], true);
  assert.equal(ui.field(label).props.value, 50);
  assert.equal(ui.field("Proveedor").props.value, "7");
  assert.equal(ui.field("Buscar factura o proveedor").props.value, "BUSCA");
  assert.equal(ui.field("Mes de factura").props.value, "2026-10");
  for (const url of [lastReportUrl(ui), lastDeletedUrl()]) {
    assert.equal(url.searchParams.get("pageSize"), "50");
    assert.equal(url.searchParams.get("providerId"), "7");
    assert.equal(url.searchParams.get("search"), "BUSCA");
    assert.equal(url.searchParams.get("month"), "2026-10");
  }
  assert.equal(lastReportUrl(ui).searchParams.get("pendingPage"), "1");
  assert.equal(lastReportUrl(ui).searchParams.get("paidPage"), "1");
  assert.equal(lastDeletedUrl().searchParams.get("page"), "1");
  assertCount(ui, "pending", 52); assertCount(ui, "paid", 51); assertCount(ui, "deleted", 51);
  assertSummary(ui, 103000, 51000, 52000);
  assert.equal(invoiceRows(ui).length, 50);
  assert.match(textOf(invoiceRows(ui)[0]), /BUSCA-121/);
  for (const tab of ["paid", "pending"]) {
    await ui.selectTab(tab);
    assert.equal(invoiceRows(ui).length, 50);
  }
  await ui.click(ui.byLabel("Página siguiente de pendientes"));
  assert.equal(invoiceRows(ui).length, 2);
  await ui.setControl(label, "20");
  assert.equal(lastReportUrl(ui).searchParams.get("pendingPage"), "1");
  assert.equal(invoiceRows(ui).length, 20);
  assertSummary(ui, 103000, 51000, 52000);
  ui.unmount();
});

test("keyboard navigation selects the invoice panel and preserves the applied query", async () => {
  const ui = harness(); await ui.settle();
  const callsBefore = ui.calls.length;
  const focused = [];
  for (const [from, key, to] of [["pending", "ArrowLeft", "deleted"], ["deleted", "ArrowRight", "pending"], ["pending", "End", "deleted"], ["deleted", "Home", "pending"]]) {
    let prevented = false;
    ui.tab(from).props.onKeyDown({
      key,
      preventDefault() { prevented = true; },
      currentTarget: { parentElement: { querySelector: (selector) => ({ focus: () => focused.push(selector) }) } },
    });
    await ui.settle();
    assert.equal(prevented, true);
    assert.equal(ui.tab(to).props["aria-selected"], true);
    assert.equal(ui.tab(to).props.tabIndex, 0);
    assert.equal(ui.tab(from).props.tabIndex, -1);
    const panel = ui.nodes().find((node) => node.props.role === "tabpanel");
    assert.equal(panel.props.id, ui.tab(to).props["aria-controls"]);
    assert.equal(panel.props["aria-labelledby"], `invoice-tab-${to}`);
    assert.equal(focused.at(-1), `#invoice-tab-${to}`);
  }
  assert.equal(ui.calls.length, callsBefore);
  ui.unmount();
});

test("compact invoice rows expose one detail action and the fresh detail retains amounts, due date, payments and actions", async () => {
  const payment = { id: 1, date: "2026-11-10", amount: 400, reference: "Referencia previa", receipt: { id: "proof-1", filename: "pago.pdf", size: 1024 }, createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { dueDate: "2026-11-20", dueStatus: "PROXIMA", paidAmount: 400, balance: 600, paymentCount: 1, payments: [payment] })] }); await ui.settle();
  const row = invoiceRows(ui)[0];
  assert.match(textOf(row), /Proveedor 1.*Factura FAC-1.*20 de nov de 2026.*\$ 600.*Próxima a vencer.*Ver detalle/);
  assert.equal(nodes(row).filter(node => node.type === "button").length, 1);
  assert.doesNotMatch(textOf(row), /Abonar|Editar|Eliminar|Referencia previa|Abonado/);
  ui.data[0].paidAmount = 500; ui.data[0].balance = 500; ui.data[0].version = 2;
  await ui.openDetail();
  const detail = textOf(ui.find("dialog"));
  assert.match(detail, /Detalle de factura/);
  assert.match(detail, /Valor factura\$ 1\.000Abonado\$ 500Saldo\$ 500/);
  assert.match(detail, /Fecha de la factura: 01 de nov de 2026/);
  assert.match(detail, /Historial de pagos \(1\).*Referencia previa/);
  assert.ok(ui.byLabel("Editar factura FAC-1")); assert.ok(ui.byLabel("Eliminar factura FAC-1"));
  assert.equal(nodes(ui.find("dialog")).find(node => node.type === "a").props.href, "/api/pago-facturas/1/payments/1/receipt");
  assert.equal(ui.dialogs.opened, 1);
  await ui.click(ui.find("button", "Abonar / pagar"));
  assert.equal(ui.dialogs.opened, 1, "Changing the detail to a payment keeps the same native dialog open");
  assert.equal(ui.dialogs.closed, 0);
  assert.match(textOf(ui.find("dialog")), /Registrar pago/);
  let prevented = false;
  ui.find("dialog").props.onCancel({ preventDefault() { prevented = true; } }); await ui.settle();
  assert.equal(prevented, true); assert.equal(ui.nodes().filter(node => node.type === "dialog").length, 0);
  assert.ok(ui.dialogs.triggerFocused > 0, "Escape returns focus to the original detail button");
  ui.unmount();
});

test("detail actions stay unavailable until the current invoice loads and a failed query can be retried", async () => {
  const loading = harness({ delayDetails: true }); await loading.settle(); await loading.openDetail();
  assert.match(textOf(loading.find("dialog")), /Consultando el estado actual/);
  assert.ok(!nodes(loading.find("dialog")).some(node => node.props["aria-label"] === "Editar factura FAC-1"));
  loading.pendingDetails[0].resolve(); await loading.settle();
  assert.ok(loading.byLabel("Editar factura FAC-1")); loading.unmount();
  const failed = harness({ detailFailures: 1 }); await failed.settle(); await failed.openDetail();
  assert.match(textOf(failed.find("dialog")), /No fue posible consultar el detalle/);
  assert.ok(!nodes(failed.find("dialog")).some(node => node.type === "button" && textOf(node) === "Abonar / pagar"));
  await failed.click(failed.find("button", "Reintentar consulta"));
  assert.ok(failed.byLabel("Editar factura FAC-1")); failed.unmount();
});

test("supplier filters apply on Consultar before pagination and keep inactive suppliers and complete totals", async () => {
  const selected = { providerId: 7, provider: "Proveedor histórico" };
  const invoices = [
    ...Array.from({ length: 22 }, (_, i) => invoice(i + 1, { ...selected, date: "2020-01-01" })),
    ...Array.from({ length: 21 }, (_, i) => invoice(i + 30, { ...selected, paidAmount: 1000, balance: 0, status: "PAGADA" })),
    ...Array.from({ length: 21 }, (_, i) => invoice(i + 60, { ...selected, deletedAt: "2026-11-16T18:00:00Z" })),
    invoice(90, { providerId: 8, provider: "Otro proveedor" }),
  ];
  const ui = harness({ invoices, providers: [{ id: 7, name: "Proveedor renombrado", active: false, version: 2 }, { id: 8, name: "Otro proveedor", active: true, version: 1 }] }); await ui.settle();
  assert.match(textOf(ui.field("Proveedor")), /Proveedor renombrado \(inactivo\)/);
  await ui.click(ui.byLabel("Página siguiente de pendientes"));
  await ui.selectTab("paid"); await ui.click(ui.byLabel("Página siguiente de pagadas"));
  await ui.selectTab("deleted"); await ui.click(ui.byLabel("Página siguiente de eliminadas"));
  const before = ui.calls.length; await ui.setControl("Proveedor", "7");
  assert.equal(ui.calls.length, before); assert.match(ui.text(), /Filtros sin aplicar/);
  await ui.apply();
  const reportUrl = lastReportUrl(ui);
  const deletedUrl = new URL(ui.calls.findLast(call => call.path.includes("deleted=1")).path, "http://localhost");
  assert.equal(reportUrl.searchParams.get("providerId"), "7"); assert.equal(deletedUrl.searchParams.get("providerId"), "7");
  assert.equal(reportUrl.searchParams.get("pendingPage"), "1"); assert.equal(reportUrl.searchParams.get("paidPage"), "1"); assert.equal(deletedUrl.searchParams.get("page"), "1");
  assertCount(ui, "pending", 22); assertCount(ui, "paid", 21); assertCount(ui, "deleted", 21);
  for (const tab of ["deleted", "paid", "pending"]) {
    await ui.selectTab(tab);
    assert.equal(invoiceRows(ui).length, 20);
    assert.doesNotMatch(invoiceRowsText(ui), /Otro proveedor/);
    assert.match(invoiceRowsText(ui), /Proveedor histórico/);
    assertSummary(ui, 43000, 21000, 22000);
  }
  assert.equal(ui.field("Proveedor").props.value, "7");
  await ui.setControl("Buscar factura o proveedor", "FAC-90"); await ui.apply();
  assert.equal(invoiceRows(ui).length, 0, "Search and stable provider ID are combined on the server");
  await ui.setControl("Proveedor", ""); await ui.apply();
  assert.match(invoiceRowsText(ui), /Otro proveedor/); assert.equal(invoiceRows(ui).length, 1);
  ui.unmount();
});

test("a delayed earlier supplier response cannot replace the newly applied supplier", async () => {
  const deletedAt = "2026-11-16T18:00:00Z";
  const ui = harness({ delayLists: true, invoices: [invoice(1), invoice(2),
    invoice(3, { providerId: 1, provider: "Proveedor 1", deletedAt }),
    invoice(4, { providerId: 2, provider: "Proveedor 2", deletedAt }),
    invoice(5, { providerId: 2, provider: "Proveedor 2", deletedAt }),
  ] }); await ui.settle();
  ui.pendingLists[0].resolve(); ui.pendingDeletedLists[0].resolve(); await ui.settle();
  assertCount(ui, "deleted", 3);
  await ui.setControl("Proveedor", "1"); await ui.apply();
  await ui.setControl("Proveedor", "2"); await ui.apply();
  assert.equal(ui.pendingLists[1].signal.aborted, true);
  assert.equal(ui.pendingDeletedLists[1].signal.aborted, true);
  ui.pendingLists[2].resolve(); ui.pendingDeletedLists[2].resolve(); await ui.settle();
  ui.pendingLists[1].resolve(); ui.pendingDeletedLists[1].resolve(); await ui.settle();
  assert.match(invoiceRowsText(ui), /Proveedor 2/); assert.doesNotMatch(invoiceRowsText(ui), /Proveedor 1/);
  assert.equal(ui.field("Proveedor").props.value, "2");
  assertSummary(ui, 1000, 0, 1000);
  assertCount(ui, "deleted", 2);
  await ui.selectTab("deleted");
  assert.match(invoiceRowsText(ui), /FAC-4.*FAC-5/);
  assert.doesNotMatch(invoiceRowsText(ui), /FAC-3/);
  ui.unmount();
});

test("historical paid months and searches only apply on Consultar; new invoices default to today", async () => {
  const ui = harness({ invoices: [invoice(1), invoice(2, { date: "2025-02-01", provider: "Proveedor histórico" })] }); await ui.settle();
  await ui.selectTab("paid");
  const before = ui.calls.length;
  await ui.setControl("Mes de pago", "2025-02"); await ui.setControl("Buscar factura o proveedor", "histórico");
  assert.equal(ui.calls.length, before); assert.match(ui.text(), /Filtros sin aplicar/);
  await ui.apply();
  const url = lastReportUrl(ui);
  assert.equal(url.searchParams.get("month"), "2025-02"); assert.equal(url.searchParams.get("search"), "histórico");
  assert.equal(url.searchParams.get("pendingPage"), "1"); assert.equal(url.searchParams.get("paidPage"), "1");
  assert.equal(invoiceRows(ui).length, 0);
  await ui.selectTab("pending");
  assert.match(invoiceRowsText(ui), /Proveedor histórico/); assert.doesNotMatch(invoiceRowsText(ui), /Proveedor 1/);
  await ui.click(ui.find("button", "Nueva factura"));
  assert.equal(ui.field("Fecha de la factura").props.value, "2026-11-16"); ui.unmount();
});

test("new invoices preserve full COP amounts and refresh the tabs and summary", async () => {
  const ui = harness({ invoices: [] }); await ui.settle();
  await ui.click(ui.find("button", "Nueva factura"));
  await ui.setControl("Proveedor", "Comercial QA"); await ui.setControl("Número de factura", "FACT-001"); await ui.setControl("Valor de la factura (COP)", "1.250.000,50");
  await ui.submit();
  const write = ui.calls.find((call) => call.method === "POST");
  assert.equal(write.path, "/api/pago-facturas"); assert.equal(write.body.amount, 1250000.5); assert.equal(write.body.date, "2026-11-16"); assert.match(write.body.requestId, /^[a-f\d-]{36}$/i);
  assert.equal(ui.data.length, 1); assert.equal(ui.nodes().filter((node) => node.type === "dialog").length, 0);
  assert.match(ui.text(), /Factura FACT-001 registrada/); assert.match(ui.text(), /Comercial QA/); assert.match(textOf(ui.byLabel("Resumen de facturas consultadas")), /1\.250\.000,5/);
  assert.match(ui.calls.at(-1).path, /\/api\/pago-facturas\?/); ui.unmount();
});

test("partial payment reduces balance and full payment uses the latest payment date, including backdated registrations", async () => {
  const ui = harness(); await ui.settle();
  await ui.openPayment();
  await ui.setControl("Abono parcial", "partial"); await ui.setControl("Valor del abono (COP)", "400,25"); await ui.setControl("Fecha del pago", "2026-12-05"); await ui.setControl("Referencia o comprobante (opcional)", "Transferencia 001");
  assert.match(textOf(ui.find("dialog")), /Saldo después del pago\$ 599,75/);
  await ui.submit();
  assert.equal(ui.data[0].balance, 599.75); assert.equal(ui.data[0].status, "PENDIENTE");
  assertCount(ui, "pending", 1);
  assert.match(invoiceRowsText(ui), /\$ 599,75/);
  assertSummary(ui, 1000, 400.25, 599.75);
  await ui.openPayment(); await ui.submit();
  const writes = ui.calls.filter((call) => call.method === "POST");
  assert.equal(writes[1].body.mode, "full"); assert.ok(!Object.hasOwn(writes[1].body, "amount")); assert.equal(writes[1].body.version, 2);
  assert.equal(ui.data[0].balance, 0); assert.equal(ui.data[0].paymentCount, 2); assert.equal(ui.data[0].status, "PAGADA"); assert.equal(ui.data[0].date, "2026-11-01");
  assertCount(ui, "pending", 0); assertCount(ui, "paid", 0);
  assert.equal(ui.data[0].paidDate, "2026-12-05"); assert.match(ui.text(), /Disponible en pagadas de diciembre de 2026/);
  await ui.selectTab("paid"); await ui.setControl("Mes de pago", "2026-12"); await ui.apply();
  assertCount(ui, "paid", 1); await ui.openDetail();
  assert.match(textOf(ui.find("dialog")), /05 de dic de 2026\$ 400,25Transferencia 001/); assert.match(textOf(ui.find("dialog")), /Administración QA/);
  ui.unmount();
});

test("ambiguous payment result locks intent and retry uses the same key and body without a duplicate", async () => {
  const ui = harness({ postOutcomes: ["commit-network"] }); await ui.settle();
  await ui.openPayment(); await ui.setControl("Abono parcial", "partial"); await ui.setControl("Valor del abono (COP)", "300"); await ui.submit();
  assert.equal(ui.data[0].paymentCount, 1); assert.match(textOf(ui.find("dialog")), /Reintentar pago/);
  assert.deepEqual(ui.refreshEvents, [], "Unconfirmed writes must not announce a successful refresh");
  assert.equal(ui.field("Valor del abono (COP)").props.disabled, true); assert.equal(ui.find("button", "Cancelar").props.disabled, true);
  const first = ui.calls.find((call) => call.method === "POST");
  await ui.submit();
  const writes = ui.calls.filter((call) => call.method === "POST"); assert.deepEqual(writes[1].body, first.body);
  assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].paidAmount, 300); assert.equal(ui.data[0].balance, 700);
  assert.deepEqual(ui.refreshEvents, ["invoice-payments"], "Confirmed payment refreshes the due notifications immediately");
  assert.equal(ui.nodes().filter((node) => node.type === "dialog").length, 0); ui.unmount();
});

test("ambiguous invoice creation retries the original request instead of adding another invoice", async () => {
  const ui = harness({ invoices: [], postOutcomes: ["commit-network"] }); await ui.settle(); await ui.click(ui.find("button", "Nueva factura"));
  await ui.setControl("Proveedor", "Proveedor QA"); await ui.setControl("Número de factura", "N-1"); await ui.setControl("Valor de la factura (COP)", "500"); await ui.submit();
  assert.equal(ui.data.length, 1); assert.equal(ui.field("Proveedor").props.disabled, true); assert.match(textOf(ui.find("dialog")), /Reintentar registro/);
  await ui.submit(); const writes = ui.calls.filter((call) => call.method === "POST"); assert.deepEqual(writes[1].body, writes[0].body); assert.equal(ui.data.length, 1); ui.unmount();
});

test("stale invoice version requires explicit refresh before a new payment intent", async () => {
  const ui = harness(); await ui.settle(); await ui.openPayment();
  ui.data[0].version = 2; ui.data[0].paidAmount = 100; ui.data[0].balance = 900;
  await ui.submit(); assert.match(textOf(ui.find("dialog")), /La factura cambió/); assert.equal(ui.data[0].paymentCount, 0);
  const first = ui.calls.find((call) => call.method === "POST");
  await ui.click(ui.find("button", "Actualizar factura y revisar")); assert.match(textOf(ui.find("dialog")), /Valor del pago\$ 900/);
  await ui.submit(); const writes = ui.calls.filter((call) => call.method === "POST"); assert.notEqual(writes[1].body.requestId, first.body.requestId); assert.equal(writes[1].body.version, 2);
  assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].balance, 0); ui.unmount();
});

test("invalid invoices and overpayments are rejected locally and retain entered values", async () => {
  const ui = harness(); await ui.settle(); await ui.click(ui.find("button", "Nueva factura")); await ui.submit(); assert.match(textOf(ui.find("dialog")), /Indica el número de factura y el proveedor/);
  await ui.setControl("Proveedor", "QA"); await ui.setControl("Número de factura", "N-2");
  for (const value of ["-10", "0", "", "1.23", "1.000,123"]) { await ui.setControl("Valor de la factura (COP)", value); await ui.submit(); assert.equal(ui.field("Valor de la factura (COP)").props.value, value); }
  assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  await ui.click(ui.find("button", "Cancelar")); await ui.openPayment(); await ui.setControl("Abono parcial", "partial"); await ui.setControl("Valor del abono (COP)", "1.000,01"); await ui.submit();
  assert.match(textOf(ui.find("dialog")), /no superar el saldo/); assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0); ui.unmount();
});

test("late list response cannot replace the newly selected historical paid month", async () => {
  const ui = harness({ delayLists: true, invoices: [invoice(1, { balance: 0, paidAmount: 1000, status: "PAGADA" }), invoice(2, { date: "2024-12-01", paidDate: "2025-02-15", provider: "Histórico QA", balance: 0, paidAmount: 1000, status: "PAGADA" })] }); await ui.settle();
  await ui.selectTab("paid"); await ui.setControl("Mes de pago", "2025-02"); await ui.apply();
  assert.equal(ui.pendingLists.length, 2); assert.equal(ui.pendingLists[0].signal.aborted, true);
  ui.pendingLists[1].resolve(); await ui.settle(); assert.match(ui.text(), /Histórico QA/);
  ui.pendingLists[0].resolve(); await ui.settle(); assert.match(invoiceRowsText(ui), /Histórico QA/); assert.doesNotMatch(invoiceRowsText(ui), /Proveedor 1/); ui.unmount();
});

test("failed initial query never presents zero invoice counts as confirmed data and retry recovers", async () => {
  const ui = harness({ listFailures: 1 }); await ui.settle();
  assert.match(ui.text(), /No fue posible consultar el mes/);
  assertCount(ui, "pending", "—"); assertCount(ui, "paid", "—");
  assert.equal(invoiceRows(ui).length, 0); assert.doesNotMatch(ui.text(), /0 facturas/);
  assert.doesNotMatch(textOf(ui.byLabel("Resumen de facturas consultadas")), /\$ 0/);
  await ui.click(ui.find("button", "Reintentar"));
  assertCount(ui, "pending", 1); assertCount(ui, "paid", 0);
  assert.match(ui.text(), /Proveedor 1/); ui.unmount();
});

test("invoice edit loads fresh fields, validates due date and paid floor, and preserves payment history", async () => {
  const payment = { id: 1, date: "2026-11-10", amount: 400, reference: "Pago previo", createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { paidAmount: 400, balance: 600, paymentCount: 1, payments: [payment] })] }); await ui.settle();
  ui.data[0].number = "FAC-ACTUAL"; ui.data[0].version = 2;
  await ui.invoiceAction("edit");
  assert.equal(ui.field("Número de factura").props.value, "FAC-ACTUAL");
  await ui.setControl("Vencimiento (opcional)", "2026-10-31"); await ui.submit();
  assert.match(textOf(ui.find("dialog")), /igual o posterior/);
  await ui.setControl("Vencimiento (opcional)", "2026-11-20"); await ui.setControl("Valor de la factura (COP)", "399,99"); await ui.submit();
  assert.match(textOf(ui.find("dialog")), /no puede ser menor/); assert.equal(ui.calls.filter((call) => call.method === "PATCH").length, 0);
  await ui.setControl("Valor de la factura (COP)", "1.500,25"); await ui.submit();
  const write = ui.calls.find((call) => call.method === "PATCH");
  assert.equal(write.path, "/api/pago-facturas/1"); assert.equal(write.body.version, 2); assert.equal(write.body.dueDate, "2026-11-20"); assert.equal(write.body.amount, 1500.25);
  assert.equal(ui.data[0].paidAmount, 400); assert.deepEqual(ui.data[0].payments, [payment]); assert.equal(ui.data[0].balance, 1100.25);
  assert.match(ui.text(), /Sus pagos se conservan/); ui.unmount();
});

test("paid invoices remain editable and raising value returns the remaining balance to pendientes", async () => {
  const ui = harness({ invoices: [invoice(1, { paidAmount: 1000, balance: 0, status: "PAGADA", paymentCount: 1 })] }); await ui.settle();
  await ui.selectTab("paid");
  await ui.invoiceAction("edit"); await ui.setControl("Valor de la factura (COP)", "1.200"); await ui.submit();
  assert.equal(ui.data[0].balance, 200); assert.equal(ui.data[0].status, "PENDIENTE"); assert.equal(ui.data[0].paidAmount, 1000);
  assertCount(ui, "pending", 1); assertCount(ui, "paid", 0); ui.unmount();
});

test("invoice deletion requires explicit confirmation, preserves payment history and can be restored", async () => {
  const payment = { id: 1, date: "2026-11-10", amount: 400, reference: "Referencia conservada", createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { paidAmount: 400, balance: 600, paymentCount: 1, payments: [payment] })] }); await ui.settle();
  await ui.invoiceAction("delete");
  assert.match(textOf(ui.find("dialog")), /Proveedor 1.*Factura FAC-1/); assert.match(textOf(ui.find("dialog")), /Referencia conservada/);
  await ui.submit(); assert.equal(ui.calls.filter((call) => call.method === "DELETE").length, 0);
  await ui.click(ui.find("button", "Cancelar")); assert.equal(ui.data[0].deletedAt ?? null, null);
  await ui.invoiceAction("delete"); await ui.setControl("Confirmo eliminar esta factura del reporte", true); await ui.submit();
  assert.ok(ui.data[0].deletedAt); assert.deepEqual(ui.data[0].payments, [payment]);
  assertCount(ui, "pending", 0); assertSummary(ui, 0, 0, 0);
  await ui.selectTab("deleted"); assert.match(invoiceRowsText(ui), /Proveedor 1/);
  const deletedQuery = ui.calls.findLast((call) => call.path.includes("deleted=1")); assert.match(deletedQuery.path, /month=2026-11/);
  await ui.click(ui.byLabel("Restaurar factura FAC-1")); assert.match(textOf(ui.find("dialog")), /Referencia conservada/); await ui.submit();
  assert.equal(ui.data[0].deletedAt, null); assert.deepEqual(ui.data[0].payments, [payment]); assert.equal(ui.data[0].balance, 600);
  assertCount(ui, "pending", 1); assertCount(ui, "deleted", 0); assert.equal(invoiceRows(ui).length, 0); ui.unmount();
});

test("ambiguous invoice edit, deletion and restore replay the original method and intent", async () => {
  for (const kind of ["edit", "delete", "restore"]) {
    const ui = harness({ invoices: [invoice(1, kind === "restore" ? { deletedAt: "2026-11-16T18:00:00Z" } : {})], postOutcomes: ["commit-network"] }); await ui.settle();
    if (kind === "restore") { await ui.selectTab("deleted"); await ui.click(ui.byLabel("Restaurar factura FAC-1")); }
    else if (kind === "delete") { await ui.invoiceAction("delete"); await ui.setControl("Confirmo eliminar esta factura del reporte", true); }
    else { await ui.invoiceAction("edit"); await ui.setControl("Número de factura", "CAMBIADA"); }
    await ui.submit(); assert.match(textOf(ui.find("dialog")), /Reintentar registro/); assert.equal(ui.find("button", "Cancelar").props.disabled, true);
    const version = ui.data[0].version;
    await ui.submit(); const writes = ui.calls.filter((call) => call.method !== "GET");
    assert.equal(writes.length, 2); assert.equal(writes[1].method, writes[0].method); assert.deepEqual(writes[1].body, writes[0].body); assert.equal(ui.data[0].version, version); assert.deepEqual(ui.refreshEvents, ["invoice-payments"]); ui.unmount();
  }
});

test("stale deletion requires another review and confirmation using the updated version", async () => {
  const ui = harness(); await ui.settle(); await ui.invoiceAction("delete"); await ui.setControl("Confirmo eliminar esta factura del reporte", true);
  ui.data[0].version = 2; ui.data[0].paidAmount = 100; ui.data[0].balance = 900;
  await ui.submit(); assert.match(textOf(ui.find("dialog")), /La factura cambió/);
  await ui.click(ui.find("button", "Actualizar factura y revisar")); assert.equal(ui.field("Confirmo eliminar esta factura del reporte").props.checked, false);
  await ui.submit(); assert.equal(ui.calls.filter((call) => call.method === "DELETE").length, 1);
  await ui.setControl("Confirmo eliminar esta factura del reporte", true); await ui.submit();
  const writes = ui.calls.filter((call) => call.method === "DELETE"); assert.notEqual(writes[1].body.requestId, writes[0].body.requestId); assert.equal(writes[1].body.version, 2); ui.unmount();
});

test("due date labels distinguish overdue, today, soon, unknown and paid without false overdue paid badges", async () => {
  const ui = harness({ invoices: [invoice(1, { dueDate: "2026-11-15", dueStatus: "VENCIDA" }), invoice(2, { dueDate: "2026-11-16", dueStatus: "HOY" }), invoice(3, { dueDate: "2026-11-23", dueStatus: "PROXIMA" }), invoice(4), invoice(5, { paidAmount: 1000, balance: 0, status: "PAGADA", dueDate: "2026-11-10", dueStatus: "VENCIDA" })] }); await ui.settle();
  const rows = invoiceRows(ui).map(textOf);
  assert.match(rows[0], /FAC-1.*Vencida/); assert.match(rows[1], /FAC-2.*Vence hoy/); assert.match(rows[2], /FAC-3.*Próxima a vencer/);
  assert.match(rows[3], /FAC-4.*Sin (?:fecha|vencimiento).*Pendiente/i);
  await ui.selectTab("paid");
  const paidRow = invoiceRows(ui)[0];
  assert.match(textOf(paidRow), /Factura FAC-5/);
  assert.doesNotMatch(textOf(paidRow), /Vencida|Vence hoy|Próxima a vencer/); ui.unmount();
});

test("pending invoices from every month remain visible while month limits paid and deleted invoices", async () => {
  const ui = harness({ invoices: [
    invoice(1, { date: "2024-01-02", amount: 2500, paidAmount: 500, balance: 2000, dueDate: "2024-02-01", dueStatus: "VENCIDA" }),
    invoice(2, { date: "2025-02-03", amount: 400, balance: 400, dueDate: "2026-11-16", dueStatus: "HOY" }),
    invoice(3, { date: "2025-01-04", paidDate: "2025-02-06", amount: 600, paidAmount: 600, balance: 0, status: "PAGADA" }),
    invoice(4, { date: "2026-11-05", amount: 800, paidAmount: 800, balance: 0, status: "PAGADA" }),
    invoice(5, { date: "2025-02-06", deletedAt: "2026-11-16T18:00:00Z" }),
    invoice(6, { date: "2026-11-06", deletedAt: "2026-11-16T18:00:00Z" }),
  ] }); await ui.settle();
  assert.equal(ui.tab("pending").props["aria-selected"], true);
  assert.equal(ui.nodes().filter((node) => node.type === "input" && node.props.type === "month").length, 0);
  assertCount(ui, "pending", 2); assertCount(ui, "paid", 1); assertCount(ui, "deleted", 1);
  assertSummary(ui, 3700, 1300, 2400);
  const dueSummary = textOf(ui.byLabel("Resumen de vencimientos"));
  assert.match(dueSummary, /1 vencida.*1 vence[n]? hoy/);
  assert.deepEqual(invoiceRows(ui).map((row) => textOf(row).match(/Factura (FAC-\d+)/)?.[1]), ["FAC-1", "FAC-2"]);

  await ui.selectTab("paid");
  assert.match(invoiceRowsText(ui), /Factura FAC-4/); assert.doesNotMatch(invoiceRowsText(ui), /Factura FAC-3/);
  assert.equal(ui.field("Mes de pago").props.value, "2026-11");
  assertSummary(ui, 3700, 1300, 2400);
  await ui.selectTab("deleted");
  assert.match(invoiceRowsText(ui), /Factura FAC-6/); assert.doesNotMatch(invoiceRowsText(ui), /Factura FAC-5/);
  assert.equal(ui.field("Mes de factura").props.value, "2026-11");
  assertSummary(ui, 3700, 1300, 2400);

  await ui.setControl("Mes de factura", "2025-02"); await ui.apply();
  assert.match(invoiceRowsText(ui), /Factura FAC-5/); assert.doesNotMatch(invoiceRowsText(ui), /Factura FAC-6/);
  assertSummary(ui, 3500, 1100, 2400);
  await ui.selectTab("paid");
  assert.match(invoiceRowsText(ui), /Factura FAC-3/); assert.doesNotMatch(invoiceRowsText(ui), /Factura FAC-4/);
  await ui.openDetail("FAC-3");
  assert.match(textOf(ui.find("dialog")), /Fecha de la factura: 04 de ene de 2025.*Fecha de pago completo: 06 de feb de 2025/);
  await ui.click(ui.find("button", "Cerrar"));
  await ui.selectTab("pending");
  assert.deepEqual(invoiceRows(ui).map((row) => textOf(row).match(/Factura (FAC-\d+)/)?.[1]), ["FAC-1", "FAC-2"]);
  assert.equal(textOf(ui.byLabel("Resumen de vencimientos")), dueSummary);
  assertSummary(ui, 3500, 1100, 2400);
  assert.ok(ui.calls.every((call) => call.method === "GET"));
  ui.unmount();
});

test("search applies to pending invoices across all months and to paid invoices in the selected month", async () => {
  const ui = harness({ invoices: [invoice(1, { provider: "BUSCADO antiguo", date: "2020-01-01" }), invoice(2, { provider: "BUSCADO pagado", paidAmount: 1000, balance: 0, status: "PAGADA" }), invoice(3, { provider: "BUSCADO fuera del mes", date: "2026-11-01", paidDate: "2025-02-01", paidAmount: 1000, balance: 0, status: "PAGADA" }), invoice(4)] }); await ui.settle();
  await ui.setControl("Buscar factura o proveedor", "BUSCADO"); await ui.apply();
  assert.match(invoiceRowsText(ui), /BUSCADO antiguo/); assert.doesNotMatch(invoiceRowsText(ui), /BUSCADO pagado|BUSCADO fuera del mes|Proveedor 4/);
  await ui.selectTab("paid");
  assert.match(invoiceRowsText(ui), /BUSCADO pagado/); assert.doesNotMatch(invoiceRowsText(ui), /BUSCADO antiguo|BUSCADO fuera del mes|Proveedor 4/);
  assertSummary(ui, 2000, 1000, 1000); ui.unmount();
});

test("paying an old pending invoice removes it globally and identifies its paid month without losing its payment", async () => {
  const ui = harness({ invoices: [invoice(1, { date: "2025-02-01", dueDate: "2025-03-01", dueStatus: "VENCIDA" })] }); await ui.settle();
  await ui.openPayment(); await ui.submit();
  assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].paidAmount, 1000); assert.equal(ui.data[0].date, "2025-02-01");
  assert.equal(ui.data[0].paidDate, "2026-11-16");
  assertCount(ui, "pending", 0); assertCount(ui, "paid", 1); assert.match(ui.text(), /Disponible en pagadas de noviembre de 2026/);
  await ui.selectTab("paid");
  assert.match(invoiceRowsText(ui), /16 de nov de 2026/);
  await ui.openDetail(); assert.match(textOf(ui.find("dialog")), /Fecha de la factura: 01 de feb de 2025/);
  assert.match(textOf(ui.find("dialog")), /Fecha de pago completo: 16 de nov de 2026/); assert.match(textOf(ui.find("dialog")), /16 de nov de 2026\$ 1\.000/);
  await ui.click(ui.find("button", "Cerrar")); await ui.setControl("Mes de pago", "2025-02"); await ui.apply();
  assertCount(ui, "paid", 0); ui.unmount();
});

test("editing an invoice date preserves its paid month and payment history", async () => {
  const payment = { id: 1, date: "2026-11-10", amount: 1000, reference: "Pago original", createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { date: "2025-02-01", paidDate: payment.date, balance: 0, paidAmount: 1000, status: "PAGADA", paymentCount: 1, payments: [payment] })] }); await ui.settle();
  await ui.selectTab("paid");
  await ui.invoiceAction("edit"); assert.match(textOf(ui.find("dialog")), /fecha de la factura se conserva por separado del mes de pago/);
  await ui.setControl("Fecha de la factura", "2024-06-01"); await ui.submit();
  assert.equal(ui.data[0].paidDate, "2026-11-10"); assert.equal(ui.data[0].date, "2024-06-01"); assert.deepEqual(ui.data[0].payments, [payment]);
  assert.match(ui.text(), /Disponible en pagadas de noviembre de 2026/); assertCount(ui, "paid", 1);
  assert.match(invoiceRowsText(ui), /10 de nov de 2026/); ui.unmount();
});

test("reducing a partially paid invoice to its paid amount uses the server paid date without creating a payment", async () => {
  const payment = { id: 1, date: "2026-10-15", amount: 400, reference: null, createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { date: "2025-02-01", paidAmount: 400, balance: 600, paymentCount: 1, payments: [payment] })] }); await ui.settle();
  await ui.invoiceAction("edit"); await ui.setControl("Valor de la factura (COP)", "400"); await ui.submit();
  assert.equal(ui.data[0].status, "PAGADA"); assert.equal(ui.data[0].paidDate, "2026-10-15"); assert.deepEqual(ui.data[0].payments, [payment]);
  assert.match(ui.text(), /Disponible en pagadas de octubre de 2026/); assertCount(ui, "paid", 0);
  await ui.selectTab("paid"); await ui.setControl("Mes de pago", "2026-10"); await ui.apply(); assertCount(ui, "paid", 1);
  ui.unmount();
});

test("restoring a paid invoice reports its payment month while deleted invoices retain their invoice-date filter", async () => {
  const ui = harness({ invoices: [invoice(1, { date: "2025-02-01", paidDate: "2026-11-12", balance: 0, paidAmount: 1000, status: "PAGADA", deletedAt: "2026-11-16T18:00:00Z" })] }); await ui.settle();
  await ui.selectTab("deleted"); assertCount(ui, "deleted", 0); assert.equal(invoiceRows(ui).length, 0);
  await ui.setControl("Mes de factura", "2025-02"); await ui.apply();
  await ui.click(ui.byLabel("Restaurar factura FAC-1")); await ui.submit();
  assert.match(ui.text(), /restaurada\. Disponible en pagadas de noviembre de 2026/); assertCount(ui, "paid", 0);
  await ui.selectTab("paid"); await ui.setControl("Mes de pago", "2026-11"); await ui.apply();
  assertCount(ui, "paid", 1); assert.equal(ui.data[0].date, "2025-02-01"); ui.unmount();
});

test("legacy payment replay without paidDate uses the latest known payment date and keeps the original intent", async () => {
  const prior = { id: 1, date: "2026-12-05", amount: 400, reference: null, createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { date: "2025-02-01", paidAmount: 400, balance: 600, paymentCount: 1, payments: [prior] })], postOutcomes: ["commit-network"], legacyMutationResponse: true }); await ui.settle();
  await ui.openPayment(); await ui.setControl("Fecha del pago", "2026-11-16"); await ui.submit(); await ui.submit();
  const writes=ui.calls.filter(call=>call.method==="POST"); assert.deepEqual(writes[0].body,writes[1].body);
  assert.equal(ui.data[0].paymentCount, 2); assert.equal(ui.data[0].paidDate, "2026-12-05");
  assert.match(ui.text(), /Disponible en pagadas de diciembre de 2026/); assert.doesNotMatch(ui.text(), /Disponible en pagadas de febrero/); ui.unmount();
});

test("paid invoices without a verified date stay out of month totals and display an explicit warning", async () => {
  const ui = harness({ invoices: [invoice(1, { balance: 0, paidAmount: 1000, status: "PAGADA", paidDate: null })] }); await ui.settle();
  await ui.selectTab("paid");
  assert.equal(invoiceRows(ui).length, 0); assert.match(ui.text(), /1 factura\(s\) pagada\(s\) sin fecha de pago confirmada/);
  assert.match(ui.text(), /Verifica su historial para incluirlas en el mes correspondiente/);
  assertSummary(ui, 0, 0, 0);
  await ui.setControl("Mes de pago", "2025-02"); await ui.apply();
  assert.match(ui.text(), /1 factura\(s\) pagada\(s\) sin fecha de pago confirmada/); ui.unmount();
});

test("global pending totals and due counts include every page and stay stable when only paid month changes", async () => {
  const invoices = Array.from({ length: 23 }, (_, i) => invoice(i + 1, { date: `202${i % 6}-01-01`, dueDate: i < 22 ? `2026-10-${String(i + 1).padStart(2, "0")}` : null }));
  const ui = harness({ invoices }); await ui.settle();
  assertCount(ui, "pending", 23); assertSummary(ui, 23000, 0, 23000); assert.match(textOf(ui.byLabel("Resumen de vencimientos")), /22 vencidas/);
  await ui.click(ui.byLabel("Página siguiente de pendientes")); assert.equal(invoiceRows(ui).length, 3);
  assertSummary(ui, 23000, 0, 23000);
  await ui.selectTab("paid"); await ui.setControl("Mes de pago", "2020-01"); await ui.apply();
  await ui.selectTab("pending");
  assertCount(ui, "pending", 23); assertSummary(ui, 23000, 0, 23000); assert.match(textOf(ui.byLabel("Resumen de vencimientos")), /22 vencidas/); ui.unmount();
});

const pdfFile = (name = "comprobante.pdf", text = "%PDF-1.4\nComprobante sintético QA\n%%EOF") => new File([text], name, { type: "application/pdf", lastModified: 1794924000000 });

test("payment and optional PDF are saved in a single multipart request and history exposes only the protected download", async () => {
  const ui = harness(); await ui.settle(); await ui.openPayment();
  assert.equal(ui.field("Comprobante PDF (opcional)").props.accept, ".pdf,application/pdf");
  await ui.setControl("Abono parcial", "partial"); await ui.setControl("Valor del abono (COP)", "400,25"); await ui.setControl("Referencia o comprobante (opcional)", "Transferencia QA");
  const file = pdfFile(); await ui.selectFile("Comprobante PDF (opcional)", file); assert.match(textOf(ui.find("dialog")), /comprobante\.pdf/); await ui.submit();
  const writes = ui.calls.filter((call) => call.method === "POST"); assert.equal(writes.length, 1); const write = writes[0];
  assert.equal(write.path, "/api/pago-facturas/1/payments"); assert.equal(write.multipart, true); assert.equal(write.headers, undefined); assert.equal(write.body.amount, 400.25); assert.equal(write.body.reference, "Transferencia QA"); assert.equal(write.receipt.name, file.name); assert.equal(await write.receipt.text(), await file.text());
  assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].balance, 599.75); assert.deepEqual(ui.data[0].payments[0].receipt, { id: "receipt-1-1", filename: file.name, size: file.size });
  await ui.openDetail(); const link = ui.byLabel("Descargar comprobante PDF del pago 1");
  assert.equal(link.props.href, "/api/pago-facturas/1/payments/1/receipt"); assert.equal(link.props.target, "_blank"); assert.match(link.props.rel, /noopener/); assert.doesNotMatch(textOf(ui.find("dialog")), /Adjuntar PDF|Reemplazar|Eliminar comprobante/);
  assert.equal(ui.calls.some((call) => call.path.endsWith("/receipt")), false, "Opening history must not fetch binary data"); ui.unmount();
});

test("payment without a receipt remains the existing JSON request", async () => {
  const ui = harness(); await ui.settle(); await ui.openPayment(); await ui.submit();
  const write = ui.calls.find((call) => call.method === "POST"); assert.equal(write.multipart, false); assert.deepEqual(write.headers, { "Content-Type": "application/json" }); assert.equal(write.receipt, null); assert.equal(write.body.mode, "full"); assert.equal(ui.data[0].payments[0].receipt, null); ui.unmount();
});

test("PDF selection validates size and type, preserves existing file and fields, and permits replacing or removing before submission", async () => {
  const ui = harness(); await ui.settle(); await ui.openPayment(); await ui.setControl("Referencia o comprobante (opcional)", "Referencia conservada");
  const first = pdfFile("primero.pdf"); await ui.selectFile("Comprobante PDF (opcional)", first);
  for (const file of [new File(["image"], "imagen.png", { type: "image/png" }), new File(["fake"], "documento.pdf", { type: "text/plain" }), new File([], "vacio.pdf", { type: "application/pdf" }), new File([new Uint8Array(5 * 1024 * 1024 + 1)], "grande.pdf", { type: "application/pdf" })]) {
    await ui.selectFile("Comprobante PDF (opcional)", file); await ui.submit(); assert.match(textOf(ui.find("dialog")), /primero\.pdf/); assert.equal(ui.field("Referencia o comprobante (opcional)").props.value, "Referencia conservada"); assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  }
  await ui.selectFile("Comprobante PDF (opcional)", pdfFile("segundo.pdf")); assert.match(textOf(ui.find("dialog")), /segundo\.pdf/); assert.doesNotMatch(textOf(ui.find("dialog")), /primero\.pdf/);
  await ui.click(ui.find("button", "Quitar archivo")); assert.doesNotMatch(textOf(ui.find("dialog")), /segundo\.pdf/); await ui.submit();
  assert.equal(ui.calls.find((call) => call.method === "POST").multipart, false); ui.unmount();
});

test("ambiguous payment with a PDF locks the selected file and replays exactly the same payment once", async () => {
  const ui = harness({ postOutcomes: ["commit-network"] }); await ui.settle(); await ui.openPayment();
  await ui.setControl("Abono parcial", "partial"); await ui.setControl("Valor del abono (COP)", "250"); await ui.selectFile("Comprobante PDF (opcional)", pdfFile()); await ui.submit();
  assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.field("Comprobante PDF (opcional)").props.disabled, true); assert.equal(ui.find("button", "Quitar archivo").props.disabled, true); assert.equal(ui.find("button", "Cancelar").props.disabled, true);
  await ui.submit(); const writes = ui.calls.filter((call) => call.method === "POST"); assert.equal(writes.length, 2); assert.deepEqual(writes[1].body, writes[0].body); assert.equal(writes[1].receipt.name, writes[0].receipt.name); assert.deepEqual(await writes[1].receipt.arrayBuffer(), await writes[0].receipt.arrayBuffer());
  assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].paidAmount, 250); assert.equal(ui.data[0].balance, 750); ui.unmount();
});

test("an earlier payment can receive a PDF without registering another payment or changing its balance", async () => {
  const oldPayment = { id: 7, date: "2026-11-10", amount: 1000, reference: "Antiguo", receipt: null, createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { paidAmount: 1000, balance: 0, status: "PAGADA", paymentCount: 1, payments: [oldPayment] })] }); await ui.settle();
  await ui.selectTab("paid");
  await ui.openDetail(); await ui.click(ui.byLabel("Adjuntar PDF al pago 7")); await ui.submit();
  assert.match(textOf(ui.find("dialog")), /Selecciona el PDF/); assert.equal(ui.calls.filter((call) => call.method === "POST").length, 0);
  await ui.selectFile("Comprobante PDF", pdfFile("anterior.pdf")); await ui.submit();
  const write = ui.calls.find((call) => call.method === "POST"); assert.equal(write.path, "/api/pago-facturas/1/payments/7/receipt"); assert.deepEqual(Object.keys(write.body), ["requestId"]); assert.equal(write.multipart, true);
  assert.equal(ui.data[0].paidAmount, 1000); assert.equal(ui.data[0].balance, 0); assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].version, 1); assert.equal(ui.data[0].payments[0].date, oldPayment.date);
  assert.match(textOf(ui.find("dialog")), /Historial de pagos.*Comprobante PDF guardado/); assert.equal(ui.byLabel("Descargar comprobante PDF del pago 7").props.href, "/api/pago-facturas/1/payments/7/receipt"); ui.unmount();
});

test("ambiguous attachment keeps its own request and file until confirmed, then refreshes history without a duplicate", async () => {
  const payment = { id: 1, date: "2026-11-10", amount: 400, reference: null, createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { paidAmount: 400, balance: 600, paymentCount: 1, payments: [payment] })], postOutcomes: ["commit-network"] }); await ui.settle(); await ui.openDetail(); await ui.click(ui.byLabel("Adjuntar PDF al pago 1")); await ui.selectFile("Comprobante PDF", pdfFile()); await ui.submit();
  assert.equal(ui.find("button", "Volver al historial").props.disabled, true); assert.equal(ui.field("Comprobante PDF").props.disabled, true); assert.match(textOf(ui.find("dialog")), /Reintentar registro/);
  await ui.submit(); const writes = ui.calls.filter((call) => call.method === "POST"); assert.equal(writes.length, 2); assert.deepEqual(writes[1].body, writes[0].body); assert.equal(await writes[1].receipt.text(), await writes[0].receipt.text());
  assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].paidAmount, 400); assert.equal(ui.data[0].balance, 600); assert.match(textOf(ui.find("dialog")), /Descargar PDF/); ui.unmount();
});

test("a rejected receipt leaves all payment fields and the PDF available for correction and retry", async () => {
  const ui = harness({ postOutcomes: ["422"] }); await ui.settle(); await ui.openPayment(); await ui.setControl("Abono parcial", "partial"); await ui.setControl("Valor del abono (COP)", "200,50"); await ui.setControl("Referencia o comprobante (opcional)", "Referencia QA"); await ui.selectFile("Comprobante PDF (opcional)", pdfFile()); await ui.submit();
  assert.equal(ui.data[0].paymentCount, 0); assert.equal(ui.field("Valor del abono (COP)").props.value, "200,50"); assert.equal(ui.field("Referencia o comprobante (opcional)").props.value, "Referencia QA"); assert.match(textOf(ui.find("dialog")), /comprobante\.pdf/); assert.equal(ui.field("Comprobante PDF (opcional)").props.disabled, false);
  await ui.submit(); const writes = ui.calls.filter((call) => call.method === "POST"); assert.deepEqual(writes[1].body, writes[0].body); assert.equal(await writes[1].receipt.text(), await writes[0].receipt.text()); assert.equal(ui.data[0].paymentCount, 1); ui.unmount();
});

test("a concurrent receipt attachment cannot be replaced and refreshed history exposes the existing proof", async () => {
  const payment = { id: 1, date: "2026-11-10", amount: 400, reference: null, receipt: null, createdBy: "QA", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { paidAmount: 400, balance: 600, paymentCount: 1, payments: [payment] })] }); await ui.settle(); await ui.openDetail(); await ui.click(ui.byLabel("Adjuntar PDF al pago 1")); await ui.selectFile("Comprobante PDF", pdfFile("seleccionado.pdf"));
  ui.data[0].payments[0].receipt = { id: "existing-receipt", filename: "guardado-por-otro-admin.pdf", size: 100 };
  await ui.submit(); assert.match(textOf(ui.find("dialog")), /ya tiene comprobante/); assert.match(textOf(ui.find("dialog")), /seleccionado\.pdf/);
  await ui.click(ui.find("button", "Actualizar factura y revisar")); assert.equal(ui.find("button", "Guardar comprobante").props.disabled, true); assert.equal(ui.field("Comprobante PDF").props.disabled, true);
  await ui.click(ui.find("button", "Volver al historial")); assert.match(textOf(ui.find("dialog")), /guardado-por-otro-admin\.pdf/); assert.doesNotMatch(textOf(ui.find("dialog")), /Adjuntar PDF/); assert.equal(ui.data[0].paymentCount, 1); assert.equal(ui.data[0].payments[0].receipt.id, "existing-receipt"); ui.unmount();
});

test("editing an existing payment refreshes its invoice and preserves the PDF and original registration", async () => {
  const payment = { id: 7, date: "2026-11-10", amount: 1000, reference: "Original", receipt: { id: "receipt-7", filename: "original.pdf", size: 240 }, createdBy: "Administración original", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { balance: 0, paidAmount: 1000, status: "PAGADA", paidDate: payment.date, paymentCount: 1, payments: [payment] })] });
  await ui.settle();
  await ui.selectTab("paid");
  await ui.openDetail();
  const initialFocusCount = ui.dialogs.titleFocused;
  await ui.click(ui.find("button", "Editar abono"));
  assert.equal(textOf(ui.find("h2", "Editar abono")), "Editar abono");
  assert.equal(ui.dialogs.titleFocused, initialFocusCount + 1);
  assert.equal(ui.field("Fecha del pago").props.value, payment.date);
  assert.equal(ui.field("Valor del abono (COP)").props.value, "1.000");
  assert.equal(ui.field("Referencia o comprobante (opcional)").props.value, payment.reference);
  assert.equal(ui.byLabel("Descargar comprobante PDF del pago 7").props.href, "/api/pago-facturas/1/payments/7/receipt");

  await ui.setControl("Valor del abono (COP)", "1.100,25");
  await ui.submit();
  assert.match(textOf(ui.find("dialog")), /no superar \$ 1\.000/);
  assert.equal(ui.calls.some((call) => call.method === "PATCH"), false);

  await ui.setControl("Fecha del pago", "2026-11-12");
  await ui.setControl("Valor del abono (COP)", "700,25");
  await ui.setControl("Referencia o comprobante (opcional)", "Ref. corregida");
  assert.match(textOf(ui.find("dialog")), /Saldo después del cambio\$ 299,75/);
  await ui.submit();

  const write = ui.calls.find((call) => call.method === "PATCH");
  assert.equal(write.path, "/api/pago-facturas/1/payments/7");
  const { requestId, ...payload } = write.body;
  assert.ok(requestId);
  assert.deepEqual(payload, { version: 1, date: "2026-11-12", amount: 700.25, reference: "Ref. corregida" });
  assert.deepEqual(ui.data[0].payments, [{ ...payment, date: payload.date, amount: payload.amount, reference: payload.reference }]);
  assert.equal(ui.data[0].status, "PENDIENTE");
  assert.match(textOf(ui.find("dialog")), /Historial de pagos \(1\).*Abono actualizado.*Ref\. corregida.*Registrado por Administración original/);
  assert.equal(ui.dialogs.titleFocused, initialFocusCount + 2);
  assertCount(ui, "pending", 1);
  assertCount(ui, "paid", 0);
  assertSummary(ui, 1000, 700.25, 299.75);
  ui.unmount();
});

test("payment edit requires the latest version and replays the identical request after an uncertain result", async () => {
  const payment = { id: 7, date: "2026-11-10", amount: 400, reference: "Original", createdBy: "Administración original", createdAt: "2026-11-10T17:00:00Z" };
  const ui = harness({ invoices: [invoice(1, { balance: 600, paidAmount: 400, paymentCount: 1, payments: [payment] })], postOutcomes: [null, "commit-network"] });
  await ui.settle();
  await ui.invoiceAction("delete");
  assert.doesNotMatch(textOf(ui.find("dialog")), /Editar abono/);
  await ui.click(ui.find("button", "Cancelar"));
  await ui.openDetail();
  await ui.click(ui.find("button", "Editar abono"));
  await ui.setControl("Valor del abono (COP)", "500");
  ui.data[0].version++;
  await ui.submit();
  assert.equal(ui.find("button", "Guardar cambios").props.disabled, true);
  assert.equal(ui.field("Valor del abono (COP)").props.disabled, true);
  await ui.click(ui.find("button", "Actualizar factura y revisar"));
  assert.equal(ui.field("Valor del abono (COP)").props.value, "500");
  await ui.submit();
  assert.equal(ui.find("button", "Volver al historial").props.disabled, true);
  assert.equal(ui.field("Fecha del pago").props.disabled, true);
  assert.match(textOf(ui.find("dialog")), /Reintentar edición/);
  await ui.submit();

  const writes = ui.calls.filter((call) => call.method === "PATCH");
  assert.equal(writes.length, 3);
  assert.equal(writes[1].body.version, 2);
  assert.notEqual(writes[0].body.requestId, writes[1].body.requestId);
  assert.deepEqual(writes[1].body, writes[2].body);
  assert.equal(ui.data[0].version, 3);
  assert.equal(ui.data[0].paymentCount, 1);
  assert.equal(ui.data[0].balance, 500);
  assert.match(textOf(ui.find("dialog")), /Saldo\$ 500.*Abono actualizado.*\$ 500/);
  ui.unmount();
});
