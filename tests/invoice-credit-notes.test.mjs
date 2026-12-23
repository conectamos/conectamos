import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { admin, database, invoice, modules } from "./invoice-payments-test-helpers.mjs";

const noteRoute = "app/api/pago-facturas/[id]/credit-notes/route.ts";
const receiptRoute = "app/api/pago-facturas/[id]/credit-notes/[noteId]/receipt/route.ts";
const detailRoute = "app/api/pago-facturas/[id]/route.ts";
const origin = "https://conectamos.test";
const invoiceUrl = (id) => `${origin}/api/pago-facturas/${id}`;
const context = (id = 1, noteId) => ({ params: Promise.resolve({ id: String(id), noteId: noteId?.toString() }) });
const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const filename = "Crédito proveedor (QA).pdf";
const maxBytes = 5 * 1024 * 1024;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function noteRequest(data, receipt, requestOrigin = origin) {
  if (!receipt) return new Request(`${invoiceUrl(1)}/credit-notes`, {
    method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const form = new FormData();
  form.append("payload", JSON.stringify(data));
  form.append("receipt", new Blob([receipt.bytes], { type: "application/pdf" }), receipt.name);
  return new Request(`${invoiceUrl(1)}/credit-notes`, { method: "POST", headers: { Origin: requestOrigin }, body: form });
}

function readReceipt(api, id, noteId) {
  return api.GET(new Request(`${invoiceUrl(id)}/credit-notes/${noteId}/receipt`), context(id, noteId));
}

async function readDetail(api, id = 1) {
  const response = await api.GET(new Request(invoiceUrl(id)), context(id));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return (await response.json()).invoice;
}
const note = (value = {}) => ({
  requestId: "qa-credit-001", version: 1, number: "NC-01", date: "2026-12-01",
  amount: 35.04, reason: "Ajuste del proveedor", ...value,
});
const payment = (value = {}) => ({
  requestId: "qa-payment-001", version: 1, date: "2026-12-03", mode: "partial", amount: 25.05, ...value,
});

function setup(changes = {}, { additionalInvoices = [], ...databaseOptions } = {}) {
  const row = invoice(1, { amount: "100.10", dueDate: new Date("2026-11-05T00:00:00Z"), ...changes });
  const db = database({ facturaAdministrativa: [row, ...additionalInvoices] }, databaseOptions);
  return { db, service: modules(db.prisma).load("lib/invoice-payments.ts") };
}

test("la nota descuenta el saldo, conserva el dinero abonado y al liquidar aparece en Pagadas con su historial", async () => {
  const { db, service } = setup();
  await service.recordAdministrativeInvoicePayment(1, payment(), admin);

  const partial = await service.recordAdministrativeInvoiceCreditNote(1, note({ version: 2 }), admin);
  assert.equal(partial.invoice.amount, 100.1);
  assert.equal(partial.invoice.paidAmount, 25.05);
  assert.equal(partial.invoice.creditAmount, 35.04);
  assert.equal(partial.invoice.balance, 40.01);
  assert.equal(partial.invoice.status, "PENDIENTE");
  assert.equal((await service.readInvoiceAlerts(admin)).items[0].balance, 40.01);
  assert.equal((await service.readInvoicePayments(new URLSearchParams({ month: "2026-11" }), admin)).summary.balance, 40.01);

  const final = await service.recordAdministrativeInvoiceCreditNote(1, note({
    requestId: "qa-credit-002", version: 3, number: "NC-02", date: "2026-11-30", amount: 40.01,
  }), admin);
  assert.equal(final.invoice.status, "PAGADA");
  assert.equal(final.invoice.paidDate, "2026-12-03");
  assert.equal(final.invoice.balance, 0);
  assert.equal(final.invoice.paidAmount, 25.05);
  assert.equal(final.invoice.creditAmount, 75.05);
  assert.equal(db.tables.pagoFacturaAdministrativa.length, 1);
  assert.equal(db.tables.notaCreditoFacturaAdministrativa.length, 2);
  assert.equal((await service.readInvoiceAlerts(admin)).total, 0);
  assert.equal((await service.readInvoicePayments(new URLSearchParams({ month: "2026-11" }), admin)).paid.total, 0);
  const december = await service.readInvoicePayments(new URLSearchParams({ month: "2026-12" }), admin);
  assert.equal(december.pending.total, 0);
  assert.deepEqual(december.paid.items.map(({ number }) => number), ["FACT-1"]);
  assert.equal(december.summary.paidAmount, 25.05);
  assert.equal(december.summary.creditAmount, 75.05);
  assert.equal(december.summary.balance, 0);
  const { invoice: detail } = await service.readAdministrativeInvoice(1, admin);
  assert.deepEqual(detail.creditNotes.map(({ number, amount, reason }) => [number, amount, reason]), [
    ["NC-01", 35.04, "Ajuste del proveedor"], ["NC-02", 40.01, "Ajuste del proveedor"],
  ]);
  assert.deepEqual(detail.payments.map(({ amount }) => amount), [25.05]);
});

test("una nota por toda la factura cierra en su mes aun si no hubo desembolso y se registra una sola vez", async () => {
  const { db, service } = setup();
  const payload = note({ date: "2026-11-22", amount: 100.1, reason: undefined });
  const [a, b] = await Promise.all([
    service.recordAdministrativeInvoiceCreditNote(1, payload, admin),
    service.recordAdministrativeInvoiceCreditNote(1, payload, admin),
  ]);
  assert.equal([a, b].filter((result) => result.replayed).length, 1);
  assert.equal(a.invoice.paidDate, "2026-11-22");
  assert.equal(a.invoice.status, "PAGADA");
  assert.equal(a.invoice.paidAmount, 0);
  assert.equal(a.invoice.creditAmount, 100.1);
  assert.equal(db.tables.notaCreditoFacturaAdministrativa.length, 1);
  assert.equal(db.tables.pagoFacturaAdministrativa.length, 0);
  await assert.rejects(service.recordAdministrativeInvoiceCreditNote(1, { ...payload, amount: 90 }, admin), { code: "IDEMPOTENCY_CONFLICT" });
});

test("los créditos limitan cambios posteriores, impiden duplicados y permiten pagar el saldo neto", async () => {
  const { db, service } = setup();
  await service.recordAdministrativeInvoiceCreditNote(1, note(), admin);
  await assert.rejects(service.recordAdministrativeInvoiceCreditNote(1, note({
    requestId: "qa-credit-duplicate", version: 2, number: "nc - 01", amount: 10,
  }), admin), { code: "DUPLICATE_CREDIT_NOTE" });
  await assert.rejects(service.recordAdministrativeInvoiceCreditNote(1, note({
    requestId: "qa-credit-excess", version: 2, number: "NC-02", amount: 65.07,
  }), admin), { code: "OVERPAYMENT" });
  const paid = await service.recordAdministrativeInvoicePayment(1, {
    requestId: "qa-payment-net", version: 2, date: "2026-11-30", mode: "full",
  }, admin);
  assert.equal(paid.invoice.paidAmount, 65.06);
  assert.equal(paid.invoice.balance, 0);
  assert.equal(paid.invoice.paidDate, "2026-12-01");
  assert.equal(db.tables.pagoFacturaAdministrativa[0].amount, "65.06");

  const change = { requestId: "qa-payment-edit", version: 3, date: "2026-11-30", amount: 65.07 };
  await assert.rejects(service.editAdministrativeInvoicePayment(1, 1, change, admin), { code: "OVERPAYMENT" });
  const corrected = await service.editAdministrativeInvoicePayment(1, 1, { ...change, amount: 50 }, admin);
  assert.equal(corrected.invoice.status, "PENDIENTE");
  assert.equal(corrected.invoice.balance, 15.06);
  assert.equal(corrected.invoice.creditAmount, 35.04);
  assert.equal(corrected.invoice.paidDate, null);
  await assert.rejects(service.editAdministrativeInvoice(1, {
    requestId: "qa-invoice-edit", version: 4, number: "FACT-1", provider: "Proveedor QA", date: "2026-10-15", amount: 85.03,
  }, admin), { code: "AMOUNT_BELOW_PAID" });
  assert.equal(db.tables.notaCreditoFacturaAdministrativa.length, 1);
});

test("una nota crédito y un pago simultáneos no consumen la misma versión del saldo", async () => {
  const { db, service } = setup();
  const writes = await Promise.allSettled([
    service.recordAdministrativeInvoiceCreditNote(1, note({ amount: 60 }), admin),
    service.recordAdministrativeInvoicePayment(1, {
      requestId: "qa-payment-race", version: 1, date: "2026-12-03", mode: "full",
    }, admin),
  ]);
  assert.equal(writes.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(writes.find(({ status }) => status === "rejected").reason.code, "STALE_VERSION");
  assert.equal(db.tables.pagoFacturaAdministrativa.length + db.tables.notaCreditoFacturaAdministrativa.length, 1);
  assert.equal(db.tables.facturaAdministrativa[0].version, 2);
  const { invoice: current } = await service.readAdministrativeInvoice(1, admin);
  assert.equal(Math.round(current.paidAmount * 100) + Math.round(current.creditAmount * 100) + Math.round(current.balance * 100), 10010);
});

test("el PDF de una nota se guarda una vez, descuenta el saldo y se descarga únicamente en su factura", async () => {
  const { db } = setup({}, { additionalInvoices: [invoice(2)] });
  const loader = modules(db.prisma);
  const api = loader.load(noteRoute);
  const detail = loader.load(detailRoute);
  const download = loader.load(receiptRoute);
  const input = note();
  const receipt = { name: filename, bytes: pdf };
  const send = (data = input, file = receipt) => api.POST(noteRequest(data, file), context());

  const responses = await Promise.all([send(), send()]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 201]);
  const [first, second] = await Promise.all(responses.map((response) => response.json()));
  assert.deepEqual(first, second);
  assert.equal(first.invoice.creditAmount, 35.04);
  assert.equal(first.invoice.paidAmount, 0);
  assert.equal(first.invoice.balance, 65.06);
  assert.equal(first.invoice.status, "PENDIENTE");
  assert.equal(db.tables.notaCreditoFacturaAdministrativa.length, 1);
  assert.equal(db.tables.invoiceCreditNoteReceipt.length, 1);
  const [saved] = db.tables.invoiceCreditNoteReceipt;
  const [recorded] = db.tables.notaCreditoFacturaAdministrativa;
  assert.equal(saved.creditNoteId, recorded.id);
  assert.equal(saved.sha256, sha256(pdf));
  assert.deepEqual(Buffer.from(saved.bytes), pdf);
  assert.deepEqual([saved.createdById, saved.createdByProfileId, saved.createdBy], [admin.id, admin.perfilId, admin.perfilNombre]);
  assert.equal(db.tables.invoicePaymentReceipt.length, 0);
  const creation = db.calls.find(({ table, method }) => table === "notaCreditoFacturaAdministrativa" && method === "create");
  const attachment = db.calls.find(({ table, method }) => table === "invoiceCreditNoteReceipt" && method === "create");
  const balanceUpdate = db.calls.find(({ table, method }) => table === "facturaAdministrativa" && method === "update");
  assert.ok(creation?.tx && attachment?.tx && balanceUpdate?.tx);
  assert.equal(attachment.tx, creation.tx);
  assert.equal(balanceUpdate.tx, creation.tx);

  const otherPdf = Buffer.concat([Buffer.from("%PDF-1.7\n% Otra versión\n"), pdf.subarray(pdf.indexOf(0x0a) + 1)]);
  for (const conflictingFile of [{ name: "Otro nombre.pdf", bytes: pdf }, { name: filename, bytes: otherPdf }, null]) {
    const conflict = await send(input, conflictingFile);
    assert.equal(conflict.status, 409, await conflict.clone().text());
    assert.equal((await conflict.json()).code, "IDEMPOTENCY_CONFLICT");
  }

  const expectedReceipt = { id: saved.id, filename, size: pdf.length };
  const view = await readDetail(detail);
  assert.deepEqual(view.creditNotes.map(({ number, receipt }) => ({ number, receipt })), [
    { number: input.number, receipt: expectedReceipt },
  ]);
  assert.equal(view.balance, 65.06);

  const downloaded = await readReceipt(download, 1, recorded.id);
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get("content-type"), "application/pdf");
  assert.equal(downloaded.headers.get("content-length"), String(pdf.length));
  assert.equal(downloaded.headers.get("cache-control"), "private, no-store");
  assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
  assert.match(downloaded.headers.get("content-disposition"), /attachment;.*filename\*=UTF-8''Cr%C3%A9dito%20proveedor%20%28QA%29\.pdf$/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), pdf);

  const outside = await readReceipt(download, 2, recorded.id);
  assert.equal(outside.status, 404);
  assert.equal((await outside.json()).code, "CREDIT_NOTE_NOT_FOUND");
  assert.equal((await readReceipt(download, 1, "no-es-id")).status, 400);
  saved.sha256 = "0".repeat(64);
  const damaged = await readReceipt(download, 1, recorded.id);
  assert.equal(damaged.status, 400);
  assert.equal((await damaged.json()).code, "RECEIPT_MISMATCH");
});

test("las notas sin PDF conservan el reintento de JSON y devuelven comprobante nulo", async () => {
  const { db } = setup();
  const loader = modules(db.prisma);
  const api = loader.load(noteRoute);
  const payload = note();
  const created = await api.POST(noteRequest(payload), context());
  assert.equal(created.status, 201);
  const [recorded] = db.tables.notaCreditoFacturaAdministrativa;
  const legacyHash = sha256(JSON.stringify({
    id: 1, version: payload.version, date: payload.date, number: payload.number, cents: 3504, reason: payload.reason,
  }));
  assert.equal(recorded.requestHash, legacyHash);
  const replay = await api.POST(noteRequest(payload), context());
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), await created.json());
  assert.equal(db.tables.notaCreditoFacturaAdministrativa.length, 1);
  assert.deepEqual(db.tables.invoiceCreditNoteReceipt, []);

  const detail = await readDetail(loader.load(detailRoute));
  assert.equal(detail.creditNotes[0].receipt, null);
  const missing = await readReceipt(loader.load(receiptRoute), 1, recorded.id);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, "RECEIPT_NOT_FOUND");
});

test("la nota valida el PDF y el límite de 5 MiB antes de tocar el saldo", async () => {
  const { db } = setup();
  const api = modules(db.prisma).load(noteRoute);
  const makePdf = (size) => Buffer.concat([pdf.subarray(0, 9), Buffer.alloc(size - pdf.length, 0x20), pdf.subarray(9)]);
  const input = note({ amount: 100.1 });
  for (const [bytes, status, code] of [
    [pdf.subarray(0, -7), 400, "INVALID_PDF"],
    [makePdf(maxBytes + 1), 413, "RECEIPT_TOO_LARGE"],
  ]) {
    const rejected = await api.POST(noteRequest(input, { name: filename, bytes }), context());
    assert.equal(rejected.status, status, await rejected.clone().text());
    assert.equal((await rejected.json()).code, code);
    assert.equal(db.calls.length, 0);
  }

  const accepted = await api.POST(noteRequest(input, { name: filename, bytes: makePdf(maxBytes) }), context());
  assert.equal(accepted.status, 201, await accepted.clone().text());
  const result = (await accepted.json()).invoice;
  assert.deepEqual([result.balance, result.status, result.creditAmount, result.paidAmount], [0, "PAGADA", 100.1, 0]);
  assert.equal(db.tables.invoiceCreditNoteReceipt[0].size, maxBytes);
});

test("si falla el guardado del PDF, la nota y el saldo se revierten juntos", async () => {
  const { db } = setup({}, { failCreditNoteReceiptWrite: true });
  const api = modules(db.prisma).load(noteRoute);
  const original = structuredClone(db.tables.facturaAdministrativa[0]);
  const response = await api.POST(noteRequest(note({ amount: 100.1 }), { name: filename, bytes: pdf }), context());
  assert.equal(response.status, 503, await response.clone().text());
  assert.equal((await response.json()).code, "UNAVAILABLE");
  assert.equal(db.tables.notaCreditoFacturaAdministrativa.length, 0);
  assert.equal(db.tables.invoiceCreditNoteReceipt.length, 0);
  assert.deepEqual(db.tables.facturaAdministrativa[0], original);
  const creation = db.calls.find(({ table, method }) => table === "notaCreditoFacturaAdministrativa" && method === "create");
  const storage = db.calls.find(({ table, method }) => table === "invoiceCreditNoteReceipt" && method === "create");
  assert.ok(creation?.tx && storage?.tx);
  assert.equal(creation.tx, storage.tx);
});

test("el registro por HTTP exige administrador central y un origen válido", async () => {
  const { db } = setup();
  for (const [session, status] of [[null, 401], [{ ...admin, perfilTipo: "SUPERVISOR_TIENDA" }, 403]]) {
    const loader = modules(db.prisma, { session });
    const request = noteRequest(note(), { name: filename, bytes: pdf });
    Object.defineProperty(request, "body", { get() { assert.fail("No debe leer el PDF sin autorización"); } });
    assert.equal((await loader.load(noteRoute).POST(request, context())).status, status);
    assert.equal((await readReceipt(loader.load(receiptRoute), 1, 1)).status, status);
  }

  const request = noteRequest(note(), { name: filename, bytes: pdf }, "https://externo.test");
  Object.defineProperty(request, "body", { get() { assert.fail("No debe leer el PDF de otro origen"); } });
  const api = modules(db.prisma).load(noteRoute);
  assert.equal((await api.POST(request, context())).status, 403);
  assert.equal(db.calls.length, 0);
  assert.equal((await api.POST(noteRequest(note()), context())).status, 201);
});
