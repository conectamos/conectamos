import test from "node:test";
import assert from "node:assert/strict";
import { admin, database, invoice, modules } from "./invoice-payments-test-helpers.mjs";

const noteRoute = "app/api/pago-facturas/[id]/credit-notes/route.ts";
const note = (value = {}) => ({
  requestId: "qa-credit-001", version: 1, number: "NC-01", date: "2026-12-01",
  amount: 35.04, reason: "Ajuste del proveedor", ...value,
});
const payment = (value = {}) => ({
  requestId: "qa-payment-001", version: 1, date: "2026-12-03", mode: "partial", amount: 25.05, ...value,
});

function setup(changes = {}) {
  const row = invoice(1, { amount: "100.10", dueDate: new Date("2026-11-05T00:00:00Z"), ...changes });
  const db = database({ facturaAdministrativa: [row] });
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

test("el registro por HTTP exige administrador central y un origen válido", async () => {
  const { db } = setup();
  const url = "https://conectamos.test/api/pago-facturas/1/credit-notes";
  const context = { params: Promise.resolve({ id: "1" }) };
  function post(session, origin = "https://conectamos.test") {
    const api = modules(db.prisma, { session }).load(noteRoute);
    return api.POST(new Request(url, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(note()),
    }), context);
  }
  assert.equal((await post(null)).status, 401);
  assert.equal((await post({ ...admin, perfilTipo: "SUPERVISOR_TIENDA" })).status, 403);
  assert.equal((await post(admin, "https://externo.test")).status, 403);
  assert.equal(db.tables.notaCreditoFacturaAdministrativa.length, 0);
  assert.equal((await post(admin)).status, 201);
});
