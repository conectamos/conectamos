import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { modules, admin, database, invoice } from "./invoice-payments-test-helpers.mjs";

const migration = readFileSync(new URL("../scripts/apply-cierre-schema.sql", import.meta.url), "utf8");
const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const receipt = (name = "Comprobante QA.pdf", bytes = pdf) => ({ name, bytes: Uint8Array.from(bytes), size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
const fields = new Set(["id", "paymentId", "receiptId", "invoiceId", "requestId", "requestHash", "filename", "size", "sha256", "bytes", "createdById", "createdByProfileId", "createdBy", "createdAt", "deletedAt"]);
function identifier(name) { assert.ok(fields.has(name), `Unexpected field: ${name}`); return `"${name}"`; }
function adapter(pg, calls) {
  const query = async (sql, values = []) => { calls.push(sql); try { return await pg.query(sql, values); } catch (error) {
    if (error.code === "23505") throw Object.assign(new Error("Unique constraint"), { code: "P2002", cause: error });
    throw error;
  } };
  const table = (name) => ({
    async findUnique({ where, select }) {
      const entries = Object.entries(where);
      const result = await query(`SELECT ${select ? Object.keys(select).filter(key => select[key]).map(identifier).join(",") : "*"} FROM "${name}" WHERE ${entries.map(([key], i) => `${identifier(key)}=$${i + 1}`).join(" AND ")}`, entries.map(([, value]) => value));
      return result.rows[0] ?? null;
    },
    async findFirst(args) { return this.findUnique(args); },
    async findUniqueOrThrow(args) { const row = await this.findUnique(args); if (!row) throw Object.assign(new Error("Missing record"), { code: "P2025" }); return row; },
    async create({ data, select }) {
      const entries = Object.entries(data);
      const result = await query(`INSERT INTO "${name}" (${entries.map(([key]) => identifier(key)).join(",")}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(",")}) RETURNING ${Object.keys(select).filter(key => select[key]).map(identifier).join(",")}`, entries.map(([, value]) => value));
      return result.rows[0];
    },
  });
  return {
    invoicePaymentReceipt: table("InvoicePaymentReceipt"),
    invoicePaymentReceiptLink: {
      async findUnique(args) {
        if (!args.select?.receipt) return table("InvoicePaymentReceiptLink").findUnique(args);
        const joinFields = Object.keys(args.select.receipt.select).map((key) => `receipt.${identifier(key)}`).join(",");
        const result = await query(`SELECT ${joinFields} FROM "InvoicePaymentReceiptLink" AS link
          JOIN "InvoicePaymentReceipt" AS receipt ON receipt."id"=link."receiptId" WHERE link."paymentId"=$1`, [args.where.paymentId]);
        return result.rows[0] ? { receipt: result.rows[0] } : null;
      },
    },
    pagoFacturaAdministrativa: table("PagoFacturaAdministrativa"),
    facturaAdministrativa: table("FacturaAdministrativa"),
    $queryRaw: async (parts, ...values) => (await query(parts.reduce((text, part, i) => text + (i ? `$${i}` : "") + part, ""), values)).rows,
    $transaction: (callback) => pg.transaction(tx => callback(adapter(tx, calls))),
  };
}
async function setup() {
  const pg = new PGlite();
  await pg.exec('CREATE TABLE "Venta" (id INTEGER PRIMARY KEY); CREATE TABLE "RegistroVendedorVenta" (id INTEGER PRIMARY KEY, "ventaIdRelacionada" INTEGER);');
  await pg.exec(migration);
  const calls = []; const db = adapter(pg, calls);
  return { pg, db, calls, service: modules(db).load("lib/invoice-payment-receipts.ts") };
}
async function seed(pg, id = 1, paymentId = id) {
  await pg.query(`INSERT INTO "FacturaAdministrativa" ("id","number","numberNormalized","provider","providerNormalized","date","dueDate","amount","paidAmount","status","createRequestId","createRequestHash","createdById","createdBy")
    VALUES ($1,$2,$2,'Proveedor QA','PROVEEDOR QA','2026-11-01','2026-11-20',100.29,40.10,'PENDIENTE',$3,'qa',7,'Administrador QA')`, [id, `QA-${id}`, `invoice-${id}`]);
  await pg.query(`INSERT INTO "PagoFacturaAdministrativa" ("id","invoiceId","requestId","requestHash","responseSnapshot","date","mode","amount","balanceBefore","balanceAfter","invoiceNumberSnapshot","providerSnapshot","invoiceAmountSnapshot","createdById","createdBy")
    VALUES ($1,$2,$3,'qa','{}','2026-11-17','partial',40.10,100.29,60.19,$4,'Proveedor QA',100.29,7,'Administrador QA')`, [paymentId, id, `payment-${paymentId}`, `QA-${id}`]);
}
const stored = async (pg) => (await pg.query('SELECT * FROM "InvoicePaymentReceipt" ORDER BY "paymentId"')).rows;
const rejects = (promise, status, code) => assert.rejects(promise, error => error.status === status && (!code || error.code === code));
const attach = (x, requestId = "attach-qa-0001", file = receipt(), invoiceId = 1, paymentId = invoiceId, session = admin) => x.service.attachStoredInvoicePaymentReceipt(invoiceId, paymentId, { requestId, receipt: file }, session);

test("PDF se conserva byte por byte con autor y metadata; no cambia importes ni saldos", async () => {
  const x = await setup();
  try {
    await seed(x.pg);
    const before = (await x.pg.query('SELECT * FROM "FacturaAdministrativa";')).rows[0];
    const paymentBefore = (await x.pg.query('SELECT * FROM "PagoFacturaAdministrativa";')).rows[0];
    const result = await attach(x);
    assert.equal(result.replayed, false); assert.deepEqual(Object.keys(result.receipt).sort(), ["filename", "id", "size"]);
    const [row] = await stored(x.pg); assert.equal(row.createdById, admin.id); assert.equal(row.createdByProfileId, admin.perfilId);
    assert.equal(row.createdBy, admin.perfilNombre); assert.equal(row.sha256, receipt().sha256);
    assert.deepEqual([...row.bytes], [...pdf]);
    const downloaded = await x.service.readInvoicePaymentReceipt(1, 1, admin);
    assert.deepEqual([...downloaded.bytes], [...pdf]); assert.equal(downloaded.filename, receipt().name);
    assert.deepEqual((await x.pg.query('SELECT * FROM "FacturaAdministrativa"')).rows[0], before);
    assert.deepEqual((await x.pg.query('SELECT * FROM "PagoFacturaAdministrativa"')).rows[0], paymentBefore);
    await x.pg.exec(migration); assert.deepEqual([...((await stored(x.pg))[0].bytes)], [...pdf]);
    assert.ok(x.calls.some(sql => /FacturaAdministrativa.*FOR UPDATE/.test(sql)));
    assert.ok(x.calls.some(sql => /PagoFacturaAdministrativa.*FOR UPDATE/.test(sql)));
  } finally { await x.pg.close(); }
});

test("reintento exacto devuelve mismo archivo; ninguna nueva intención reemplaza un comprobante", async () => {
  const x = await setup();
  try {
    await seed(x.pg); await seed(x.pg, 2);
    const first = await attach(x); const replay = await attach(x);
    assert.equal(replay.replayed, true); assert.deepEqual(replay.receipt, first.receipt);
    await rejects(attach(x, "attach-qa-0001", receipt("Nombre distinto.pdf")), 409, "IDEMPOTENCY_CONFLICT");
    await rejects(attach(x, "attach-qa-0001", receipt(), 2), 409, "IDEMPOTENCY_CONFLICT");
    await rejects(attach(x, "attach-qa-0002"), 409, "RECEIPT_EXISTS");
    assert.equal((await stored(x.pg)).length, 1);
  } finally { await x.pg.close(); }
});

test("intentos simultáneos producen un único comprobante y reintentos consistentes", async () => {
  const x = await setup();
  try {
    await seed(x.pg); await seed(x.pg, 2);
    const same = await Promise.all([attach(x), attach(x)]);
    assert.deepEqual(same.map(item => item.replayed).sort(), [false, true]);
    const different = await Promise.allSettled([attach(x, "second-file-0001", receipt(), 2), attach(x, "second-file-0002", receipt("Otro.pdf"), 2)]);
    assert.equal(different.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(different.find(item => item.status === "rejected").reason.code, "RECEIPT_EXISTS");
    assert.equal((await stored(x.pg)).length, 2);
  } finally { await x.pg.close(); }
});

test("autorización central se exige antes de consultar metadatos o bytes", async () => {
  const x = await setup();
  try {
    for (const session of [null, { ...admin, perfilTipo: "SUPERVISOR", rolNombre: "SUPERVISOR" }, { ...admin, perfilTipo: "AUDITOR", rolNombre: "AUDITOR" }]) {
      const status = session ? 403 : 401;
      await rejects(attach(x, "attach-qa-0001", receipt(), 1, 1, session), status);
      await rejects(x.service.readInvoicePaymentReceipt(1, 1, session), status);
    }
    assert.equal(x.calls.length, 0);
  } finally { await x.pg.close(); }
});

test("identificadores factura y pago deben corresponder antes de leer el blob", async () => {
  const x = await setup();
  try {
    await seed(x.pg); await seed(x.pg, 2); await attach(x);
    const before = x.calls.length;
    await rejects(x.service.readInvoicePaymentReceipt(2, 1, admin), 404, "PAYMENT_NOT_FOUND");
    assert.equal(x.calls.slice(before).some(sql => sql.includes('"InvoicePaymentReceipt"')), false);
    await rejects(attach(x, "wrong-pair-0001", receipt(), 2, 1), 404, "PAYMENT_NOT_FOUND");
    await rejects(attach(x, "missing-invoice-0001", receipt(), 99, 1), 404, "NOT_FOUND");
    await rejects(x.service.readInvoicePaymentReceipt(2, 2, admin), 404, "RECEIPT_NOT_FOUND");
  } finally { await x.pg.close(); }
});

test("eliminar factura impide nuevos adjuntos y preserva descarga y replay histórico", async () => {
  const x = await setup();
  try {
    await seed(x.pg); await seed(x.pg, 2); const first = await attach(x);
    await x.pg.exec('UPDATE "FacturaAdministrativa" SET "deletedAt"=CURRENT_TIMESTAMP;');
    assert.equal((await attach(x)).receipt.id, first.receipt.id);
    assert.deepEqual([...(await x.service.readInvoicePaymentReceipt(1, 1, admin)).bytes], [...pdf]);
    await rejects(attach(x, "deleted-new-0001", receipt(), 2), 409, "INVOICE_DELETED");
    assert.equal((await stored(x.pg)).length, 1);
  } finally { await x.pg.close(); }
});

test("fallo posterior en la transacción revierte el PDF completo sin afectar el pago", async () => {
  const x = await setup();
  try {
    await seed(x.pg);
    await assert.rejects(x.db.$transaction(async tx => {
      await x.service.persistInvoicePaymentReceipt(tx, { invoiceId: 1, paymentId: 1, requestId: "rollback-qa-0001", receipt: receipt(),
        actor: { createdById: admin.id, createdByProfileId: admin.perfilId, createdBy: admin.perfilNombre } });
      throw new Error("forced transaction rollback");
    }), /forced transaction rollback/);
    assert.equal((await stored(x.pg)).length, 0);
    assert.equal((await x.pg.query('SELECT "amount" FROM "PagoFacturaAdministrativa"')).rows[0].amount, "40.10");
    assert.equal((await attach(x, "rollback-qa-0001")).replayed, false);
  } finally { await x.pg.close(); }
});

test("la migración conserva enlaces de un PDF compartido y protege los identificadores vinculados", async () => {
  const x = await setup();
  try {
    await seed(x.pg);
    await seed(x.pg, 2);
    const first = await attach(x);
    await x.pg.query('INSERT INTO "InvoicePaymentReceiptLink" ("paymentId","receiptId") VALUES ($1,$2)', [2, first.receipt.id]);
    await x.pg.exec(migration);
    const downloaded = await x.service.readInvoicePaymentReceipt(2, 2, admin);
    assert.deepEqual(Buffer.from(downloaded.bytes), pdf);
    assert.equal(downloaded.filename, receipt().name);
    assert.equal((await stored(x.pg)).length, 1);
    await rejects(x.service.readInvoicePaymentReceipt(1, 2, admin), 404, "PAYMENT_NOT_FOUND");
    await rejects(attach(x, "second-file-0002", receipt("Otro.pdf"), 2), 409, "RECEIPT_EXISTS");
    await assert.rejects(x.pg.query('DELETE FROM "InvoicePaymentReceipt" WHERE "id"=$1', [first.receipt.id]), { code: "23503" });
  } finally { await x.pg.close(); }
});

test("bytes o hash alterados se rechazan al adjuntar y nunca se descargan como verificados", async () => {
  const x = await setup();
  try {
    await seed(x.pg);
    await rejects(attach(x, "invalid-file-0001", { ...receipt(), sha256: "0".repeat(64) }), 400, "RECEIPT_MISMATCH");
    assert.equal(x.calls.length, 0); await attach(x);
    await x.pg.query('UPDATE "InvoicePaymentReceipt" SET "sha256"=$1', ["0".repeat(64)]);
    await rejects(x.service.readInvoicePaymentReceipt(1, 1, admin), 400, "RECEIPT_MISMATCH");
  } finally { await x.pg.close(); }
});

const groupInput = {
  requestId: "group-payment-qa-0001", version: 1, date: "2026-11-18", mode: "partial",
  amount: 18.36, reference: "Transferencia QA",
  allocations: [{ invoiceId: 9, version: 1, amount: 7.11 }, { invoiceId: 2, version: 1, amount: 48.25 }],
};

function paymentGroup(options) {
  const db = database({ facturaAdministrativa: [
    invoice(5, { amount: "100.10" }),
    invoice(9, { amount: "30.00" }),
    invoice(2, { amount: "48.25" }),
  ] }, options);
  const loader = modules(db.prisma);
  return {
    db,
    service: loader.load("lib/invoice-payments.ts"),
    receiptApi: loader.load("app/api/pago-facturas/[id]/payments/[paymentId]/receipt/route.ts"),
  };
}

function downloadPaymentReceipt(api, invoiceId, paymentId) {
  const url = `https://conectamos.test/api/pago-facturas/${invoiceId}/payments/${paymentId}/receipt`;
  return api.GET(new Request(url), { params: Promise.resolve({ id: String(invoiceId), paymentId: String(paymentId) }) });
}

test("un pago con varias facturas guarda un PDF y aplica un abono independiente a cada factura", async () => {
  const x = paymentGroup();
  const submit = (input = groupInput, file = receipt()) => x.service.recordAdministrativeInvoicePayment(5, input, admin, file);
  const attempts = await Promise.all([submit(), submit()]);
  const saved = attempts.find(({ replayed }) => !replayed);
  const replay = attempts.find(({ replayed }) => replayed);
  assert.ok(saved && replay);
  assert.deepEqual(replay.invoice, saved.invoice);
  assert.equal(saved.invoice.id, 5);
  assert.equal(saved.invoice.balance, 81.74);
  assert.deepEqual(x.db.tables.facturaAdministrativa.map(({ id, paidAmount, status, version }) => [id, paidAmount, status, version]), [
    [5, "18.36", "PENDIENTE", 2], [9, "7.11", "PENDIENTE", 2], [2, "48.25", "PAGADA", 2],
  ]);

  const payments = x.db.tables.pagoFacturaAdministrativa;
  assert.equal(payments.length, 3);
  const byInvoice = new Map(payments.map((payment) => [payment.invoiceId, payment]));
  for (const [invoiceId, amount, mode, balanceAfter] of [[5, "18.36", "partial", "81.74"], [9, "7.11", "partial", "22.89"], [2, "48.25", "full", "0.00"]]) {
    const payment = byInvoice.get(invoiceId);
    assert.deepEqual([payment.amount, payment.mode, payment.balanceAfter], [amount, mode, balanceAfter]);
    assert.equal(payment.date.toISOString().slice(0, 10), groupInput.date);
    assert.equal(payment.reference, groupInput.reference);
    assert.equal(payment.invoiceNumberSnapshot, `FACT-${invoiceId}`);
  }

  assert.equal(x.db.tables.invoicePaymentReceipt.length, 1);
  const [file] = x.db.tables.invoicePaymentReceipt;
  assert.equal(file.paymentId, byInvoice.get(5).id);
  assert.deepEqual(Buffer.from(file.bytes), pdf);
  assert.equal(file.sha256, receipt().sha256);
  assert.deepEqual([...x.db.tables.invoicePaymentReceiptLink].sort((left, right) => left.paymentId - right.paymentId),
    [byInvoice.get(9).id, byInvoice.get(2).id].sort((left, right) => left - right).map((paymentId) => ({ paymentId, receiptId: file.id })));

  const locks = x.db.calls.filter(({ table }) => table === "$queryRaw");
  for (const tx of new Set(locks.map((lock) => lock.tx))) {
    assert.deepEqual(locks.filter((lock) => lock.tx === tx).map(({ id }) => id), [2, 5, 9]);
  }
  assert.equal(new Set(locks.map(({ tx }) => tx)).size, 2);

  const metadata = { id: file.id, filename: receipt().name, size: pdf.length };
  for (const [invoiceId, payment] of byInvoice) {
    const { invoice: detail } = await x.service.readAdministrativeInvoice(invoiceId, admin);
    assert.equal(detail.payments.length, 1);
    assert.deepEqual(detail.payments[0].receipt, metadata);
    const downloaded = await downloadPaymentReceipt(x.receiptApi, invoiceId, payment.id);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), pdf);
  }

  const denied = await downloadPaymentReceipt(x.receiptApi, 5, byInvoice.get(9).id);
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).code, "PAYMENT_NOT_FOUND");
  await rejects(submit({ ...groupInput, allocations: [{ ...groupInput.allocations[0], amount: 7.12 }, groupInput.allocations[1]] }), 409, "IDEMPOTENCY_CONFLICT");
  await rejects(submit(groupInput, receipt("Otro comprobante.pdf")), 409, "IDEMPOTENCY_CONFLICT");
  const otherPdf = Buffer.concat([pdf, Buffer.from("\n")]);
  await rejects(submit(groupInput, receipt(metadata.filename, otherPdf)), 409, "IDEMPOTENCY_CONFLICT");
  const reordered = await submit({ ...groupInput, allocations: [...groupInput.allocations].reverse() });
  assert.equal(reordered.replayed, true);
  assert.deepEqual(reordered.invoice, saved.invoice);
  assert.equal(x.db.tables.pagoFacturaAdministrativa.length, 3);
  assert.equal(x.db.tables.invoicePaymentReceipt.length, 1);
});

test("dos grupos simultáneos con facturas compartidas no pueden consumir las mismas versiones", async () => {
  const x = paymentGroup();
  const competing = {
    ...groupInput, requestId: "group-payment-qa-0002", amount: 6.11,
    allocations: [{ invoiceId: 5, version: 1, amount: 17.36 }, groupInput.allocations[1]],
  };
  const attempts = await Promise.allSettled([
    x.service.recordAdministrativeInvoicePayment(5, groupInput, admin, receipt()),
    x.service.recordAdministrativeInvoicePayment(9, competing, admin, receipt()),
  ]);
  const winner = attempts.find(({ status }) => status === "fulfilled");
  const loser = attempts.find(({ status }) => status === "rejected");
  assert.ok(winner && loser);
  assert.equal(loser.reason.code, "STALE_VERSION");
  const expected = winner.value.invoice.id === 5 ? ["18.36", "7.11", "48.25"] : ["17.36", "6.11", "48.25"];
  assert.deepEqual(x.db.tables.facturaAdministrativa.map(({ paidAmount }) => paidAmount), expected);
  assert.ok(x.db.tables.facturaAdministrativa.every(({ version }) => version === 2));
  assert.equal(x.db.tables.pagoFacturaAdministrativa.length, 3);
  assert.equal(x.db.tables.invoicePaymentReceipt.length, 1);
  assert.equal(x.db.tables.invoicePaymentReceiptLink.length, 2);
});

test("un grupo inválido conserva los saldos y no crea pagos ni enlaces", async () => {
  const x = paymentGroup();
  const invoices = structuredClone(x.db.tables.facturaAdministrativa);
  for (const [allocations, file, status, code] of [
    [groupInput.allocations, undefined, 400, "RECEIPT_REQUIRED"],
    [groupInput.allocations, { ...receipt(), sha256: "0".repeat(64) }, 400, "RECEIPT_MISMATCH"],
    [[{ invoiceId: 9, version: 1, amount: 7.11 }, { invoiceId: 9, version: 1, amount: 1 }], receipt(), 400, "DUPLICATE_INVOICE_ALLOCATION"],
    [[{ invoiceId: 5, version: 1, amount: 1 }], receipt(), 400, "DUPLICATE_INVOICE_ALLOCATION"],
    [[{ invoiceId: 9, version: 2, amount: 7.11 }], receipt(), 409, "STALE_VERSION"],
    [[{ invoiceId: 9, version: 1, amount: 30.01 }], receipt(), 409, "OVERPAYMENT"],
  ]) {
    await rejects(x.service.recordAdministrativeInvoicePayment(5, { ...groupInput, allocations }, admin, file), status, code);
    assert.deepEqual(x.db.tables.facturaAdministrativa, invoices);
    assert.deepEqual(x.db.tables.pagoFacturaAdministrativa, []);
    assert.deepEqual(x.db.tables.invoicePaymentReceipt, []);
    assert.deepEqual(x.db.tables.invoicePaymentReceiptLink, []);
  }
});

test("si falla el enlace del comprobante se revierten los pagos, los saldos y el único PDF", async () => {
  const x = paymentGroup({ failReceiptLinkWrite: true });
  const invoices = structuredClone(x.db.tables.facturaAdministrativa);
  await assert.rejects(x.service.recordAdministrativeInvoicePayment(5, groupInput, admin, receipt()), /Synthetic receipt link storage failure/);
  assert.deepEqual(x.db.tables.facturaAdministrativa, invoices);
  assert.deepEqual(x.db.tables.pagoFacturaAdministrativa, []);
  assert.deepEqual(x.db.tables.invoicePaymentReceipt, []);
  assert.deepEqual(x.db.tables.invoicePaymentReceiptLink, []);
  const receiptWrite = x.db.calls.find(({ table, method }) => table === "invoicePaymentReceipt" && method === "create");
  const linkWrite = x.db.calls.find(({ table, method }) => table === "invoicePaymentReceiptLink" && ["create", "createMany"].includes(method));
  assert.ok(receiptWrite?.tx && linkWrite?.tx);
  assert.equal(receiptWrite.tx, linkWrite.tx);
});
