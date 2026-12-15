import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { admin, database, invoice, modules, payment } from "./invoice-payments-test-helpers.mjs";

const day = (value) => new Date(`${value}T00:00:00.000Z`);
const edit = (overrides = {}) => ({ requestId: "edit-payment-001", version: 1, date: "2026-11-12", amount: 45.75, reference: "Pago corregido", ...overrides });
const fixture = () => ({
  facturaAdministrativa: [invoice(1, { amount: "100.29", paidAmount: "40.10" })],
  pagoFacturaAdministrativa: [payment(1, 1, { amount: "40.10", balanceBefore: "100.29", balanceAfter: "60.19", invoiceAmountSnapshot: "100.29" })],
});
function setup(seed = fixture(), session = admin, options = {}) {
  const db = database(seed, options);
  const loader = modules(db.prisma, { session });
  return { db, loader, service: loader.load("lib/invoice-payments.ts") };
}

test("edita el abono elegido, actualiza saldo y conserva autor, comprobante y los demás abonos", async () => {
  const { db, loader, service } = setup({ facturaAdministrativa: [invoice(1, { amount: "100.29" })] });
  const originalAuthor = { ...admin, id: 17, perfilId: 21, perfilNombre: "Administrador de registro" };
  const bytes = Uint8Array.from(Buffer.from("%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n"));
  const receipt = { name: "Comprobante de prueba.pdf", bytes, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  await service.recordAdministrativeInvoicePayment(1, { requestId: "original-payment-001", version: 1,
    date: "2026-11-05", amount: 40.10, mode: "partial", reference: "Pago original" }, originalAuthor, receipt);
  await service.recordAdministrativeInvoicePayment(1, { requestId: "original-payment-002", version: 2,
    date: "2026-11-07", amount: 20.01, mode: "partial" }, originalAuthor);
  const [first, second] = structuredClone(db.tables.pagoFacturaAdministrativa);
  const [originalReceipt] = structuredClone(db.tables.invoicePaymentReceipt);
  const result = await service.editAdministrativeInvoicePayment(1, first.id, edit({ version: 3 }), admin);

  assert.equal(result.invoice.paidAmount, 65.76);
  assert.equal(result.invoice.balance, 34.53);
  assert.equal(result.invoice.status, "PENDIENTE");
  assert.equal(result.invoice.version, 4);
  assert.equal(result.invoice.paymentCount, 2);
  assert.deepEqual(db.tables.pagoFacturaAdministrativa[1], second);
  assert.deepEqual(db.tables.invoicePaymentReceipt, [originalReceipt]);
  const detail = await service.readAdministrativeInvoice(1, admin);
  assert.deepEqual(detail.invoice.payments[0], {
    id: first.id, date: "2026-11-12", amount: 45.75, reference: "Pago corregido", createdBy: originalAuthor.perfilNombre,
    createdAt: first.createdAt.toISOString(), receipt: { id: originalReceipt.id, filename: receipt.name, size: bytes.length },
  });
  const downloaded = await loader.load("lib/invoice-payment-receipts.ts").readInvoicePaymentReceipt(1, first.id, admin);
  assert.deepEqual(downloaded.bytes, bytes);
  assert.equal(db.tables.pagoFacturaAdministrativa[0].requestId, first.requestId);
  assert.equal(db.tables.pagoFacturaAdministrativa[0].createdByProfileId, originalAuthor.perfilId);
  const [event] = detail.invoice.events;
  assert.equal(event.action, "EDIT_PAYMENT");
  assert.equal(event.createdBy, admin.perfilNombre);
  assert.equal(event.snapshot.before.paidAmount, 60.11);
  assert.equal(event.snapshot.after.paidAmount, 65.76);
  assert.deepEqual(event.snapshot.payment, {
    before: { id: first.id, date: "2026-11-05", amount: 40.10, reference: "Pago original", mode: "partial", balanceBefore: 100.29, balanceAfter: 60.19 },
    after: { id: first.id, date: "2026-11-12", amount: 45.75, reference: "Pago corregido", mode: "partial", balanceBefore: 80.28, balanceAfter: 34.53 },
  });
});

test("recalcula la fecha efectiva de una pagada y la regresa a pendientes al reducir el abono", async () => {
  const seed = fixture();
  seed.facturaAdministrativa[0] = invoice(1, { amount: "100.29", paidAmount: "100.29", status: "PAGADA", paidDate: day("2026-11-25") });
  seed.pagoFacturaAdministrativa.push(payment(2, 1, { date: day("2026-11-25"), amount: "60.19", balanceBefore: "60.19", balanceAfter: "0.00", mode: "full" }));
  const { db, service } = setup(seed);
  const report = (month) => service.readInvoicePayments(new URLSearchParams({ month }), admin);
  const corrected = await service.editAdministrativeInvoicePayment(1, 1, edit({ amount: 40.10, date: "2026-12-01" }), admin);
  assert.equal(corrected.invoice.paidDate, "2026-12-01");
  assert.equal(db.tables.pagoFacturaAdministrativa[0].balanceBefore, "100.29");
  assert.equal(db.tables.pagoFacturaAdministrativa[0].balanceAfter, "60.19");
  assert.equal(db.tables.pagoFacturaAdministrativa[0].mode, "partial");
  assert.equal((await report("2026-11")).paid.total, 0);
  assert.equal((await report("2026-12")).paid.total, 1);
  const reopened = await service.editAdministrativeInvoicePayment(1, 2, edit({ requestId: "edit-payment-002", version: 2, amount: 55.12, reference: null }), admin);
  assert.equal(reopened.invoice.status, "PENDIENTE");
  assert.equal(reopened.invoice.paidDate, null);
  assert.equal(reopened.invoice.balance, 5.07);
  assert.equal(db.tables.pagoFacturaAdministrativa[1].mode, "partial");
  const december = await report("2026-12");
  assert.equal(december.paid.total, 0);
  assert.equal(december.pending.total, 1);
});

test("conserva saldo abonado histórico sin asiento y evita asignarle una fecha de pago total", async () => {
  const seed = fixture();
  seed.facturaAdministrativa[0].paidAmount = "60.10";
  const { service } = setup(seed);
  const settled = await service.editAdministrativeInvoicePayment(1, 1, edit({ amount: 80.29 }), admin);
  assert.equal(settled.invoice.status, "PAGADA");
  assert.equal(settled.invoice.paidAmount, 100.29);
  assert.equal(settled.invoice.balance, 0);
  assert.equal(settled.invoice.paidDate, null);
  assert.equal((await service.readInvoicePayments(new URLSearchParams({ month: "2026-11" }), admin)).summary.undatedPaidCount, 1);
});

test("rechaza abonos de otra factura, eliminadas, cambios desactualizados y montos excedidos sin escribir", async () => {
  const seed = fixture();
  seed.facturaAdministrativa.push(invoice(2, { deletedAt: day("2026-11-08") }));
  seed.pagoFacturaAdministrativa.push(payment(2, 2));
  const { db, service } = setup(seed);
  const before = structuredClone(db.tables);
  for (const [id, paymentId, overrides, code] of [
    [1, 2, {}, "PAYMENT_NOT_FOUND"], [2, 2, {}, "INVOICE_DELETED"], [1, 1, { version: 2 }, "STALE_VERSION"],
    [1, 1, { amount: 100.30 }, "OVERPAYMENT"], [1, 1, { amount: 0 }, "INVALID_INPUT"],
    [1, 1, { date: "2026-11-31" }, "INVALID_INPUT"],
  ]) {
    await assert.rejects(service.editAdministrativeInvoicePayment(id, paymentId, edit(overrides), admin), { code });
  }
  assert.deepEqual(db.tables, before);
});

test("edición de abono soporta reintentos y comparte versión con el alta de un pago concurrente", async () => {
  const { db, service } = setup();
  const x = await service.editAdministrativeInvoicePayment(1, 1, edit(), admin);
  const replayed = await service.editAdministrativeInvoicePayment(1, 1, edit(), admin);
  assert.equal(replayed.replayed, true);
  assert.deepEqual(replayed.invoice, x.invoice);
  await assert.rejects(service.editAdministrativeInvoicePayment(1, 1, edit({ amount: 45 }), admin), { code: "IDEMPOTENCY_CONFLICT" });
  const results = await Promise.allSettled([
    service.editAdministrativeInvoicePayment(1, 1, edit({ requestId: "edit-payment-new", version: 2, amount: 50 }), admin),
    service.recordAdministrativeInvoicePayment(1, { requestId: "new-payment-001", version: 2, date: "2026-11-20", mode: "full" }, admin),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.find((result) => result.status === "rejected").reason.code, "STALE_VERSION");
  assert.equal(db.tables.facturaAdministrativa[0].version, 3);
  assert.equal(db.tables.pagoFacturaAdministrativa.length + db.tables.invoiceAdminEvent.length, 3);
});

test("si falla la auditoría, se revierten el abono y el cambio de saldo", async () => {
  const { db, service } = setup(fixture(), admin, { failEventWrite: true });
  const before = structuredClone(db.tables);
  await assert.rejects(service.editAdministrativeInvoicePayment(1, 1, edit(), admin), /storage failure/);
  assert.deepEqual(db.tables, before);
});

test("PATCH valida el perfil, el origen y la entrada antes de registrar la corrección", async () => {
  const path = "app/api/pago-facturas/[id]/payments/[paymentId]/route.ts";
  const context = { params: Promise.resolve({ id: "1", paymentId: "1" }) };
  const request = (origin = "https://conectamos.test") => new Request("https://conectamos.test/api/pago-facturas/1/payments/1", {
    method: "PATCH", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(edit()),
  });
  for (const session of [null, { ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }, { ...admin, perfilTipo: "SUPERVISOR_TIENDA" }]) {
    const { db, loader } = setup(fixture(), session);
    assert.equal((await loader.load(path).PATCH(request(), context)).status, session ? 403 : 401);
    assert.equal(db.calls.length, 0);
  }
  const { db, loader } = setup();
  const { PATCH } = loader.load(path);
  assert.equal((await PATCH(request("https://ajeno.test"), context)).status, 403);
  assert.equal((await PATCH(request(), { params: Promise.resolve({ id: "1", paymentId: "invalid" }) })).status, 400);
  assert.equal(db.calls.length, 0);
  const valid = await PATCH(request(), context);
  assert.equal(valid.status, 200);
  assert.equal(valid.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await valid.json()).invoice.paidAmount, 45.75);
  assert.equal(db.tables.invoiceAdminEvent.length, 1);
});

test("la migración admite EDIT_PAYMENT para una instalación previa y conserva sus eventos al repetirse", async () => {
  const pg = new PGlite();
  const migration = readFileSync(new URL("../scripts/apply-cierre-schema.sql", import.meta.url), "utf8");
  try {
    await pg.exec('CREATE TABLE "Venta" (id INTEGER PRIMARY KEY); CREATE TABLE "RegistroVendedorVenta" (id INTEGER PRIMARY KEY,"ventaIdRelacionada" INTEGER);');
    await pg.exec(migration);
    await pg.exec(`ALTER TABLE "InvoiceAdminEvent" DROP CONSTRAINT "InvoiceAdminEvent_action_check";
      ALTER TABLE "InvoiceAdminEvent" ADD CONSTRAINT "InvoiceAdminEvent_action_check" CHECK ("action" IN ('EDIT', 'DELETE', 'RESTORE'));
      INSERT INTO "FacturaAdministrativa" ("id", "number", "numberNormalized", "provider", "providerNormalized", "date", "amount", "createRequestId", "createRequestHash", "createdById", "createdBy")
      VALUES (1, 'QA-1', 'QA-1', 'Proveedor QA', 'PROVEEDOR QA', '2026-11-01', 100, 'test-create-001', 'test-hash', 7, 'Administrador QA');`);
    const event = (action) => pg.query(`INSERT INTO "InvoiceAdminEvent" ("invoiceId", "action", "requestId", "requestHash", "snapshot", "responseSnapshot", "createdById", "createdBy")
      VALUES (1, $1, $1, 'test-hash', '{}', '{}', 7, 'Administrador QA')`, [action]);
    await event("EDIT");
    await assert.rejects(event("EDIT_PAYMENT"), { code: "23514" });
    await pg.exec(migration);
    await event("EDIT_PAYMENT");
    await pg.exec(migration);
    assert.deepEqual((await pg.query('SELECT "action" FROM "InvoiceAdminEvent" ORDER BY "id"')).rows, [{ action: "EDIT" }, { action: "EDIT_PAYMENT" }]);
    await assert.rejects(event("UNKNOWN"), { code: "23514" });
  } finally {
    await pg.close();
  }
});
