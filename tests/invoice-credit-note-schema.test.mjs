import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(new URL("../scripts/apply-cierre-schema.sql", import.meta.url), "utf8");

async function createInvoice(pg, id, paidAmount = "0.00") {
  await pg.query(`INSERT INTO "FacturaAdministrativa"
    ("id", "number", "numberNormalized", "provider", "providerNormalized", "date", "amount", "paidAmount",
     "createRequestId", "createRequestHash", "createdById", "createdBy")
    VALUES ($1, $2, $2, 'Proveedor QA', 'PROVEEDOR QA', '2026-11-01', 100, $3, $4, 'qa', 1, 'Admin QA')`,
  [id, `FAC-${id}`, paidAmount, `invoice-${id}`]);
}

async function note(pg, invoiceId, number, date, amount, requestId) {
  return pg.query(`INSERT INTO "NotaCreditoFacturaAdministrativa"
    ("invoiceId", "number", "numberNormalized", "date", "amount", "requestId", "requestHash", "createdById", "createdBy")
    VALUES ($1, $2, $2, $3, $4, $5, 'qa', 1, 'Admin QA')`, [invoiceId, number, date, amount, requestId]);
}

async function cash(pg, invoiceId, date, amount, balanceBefore) {
  return pg.query(`INSERT INTO "PagoFacturaAdministrativa"
    ("invoiceId", "requestId", "requestHash", "responseSnapshot", "date", "mode", "amount", "balanceBefore",
     "balanceAfter", "invoiceNumberSnapshot", "providerSnapshot", "invoiceAmountSnapshot", "createdById", "createdBy")
    VALUES ($1, $2, 'qa', '{}', $3, 'full', $4, $5, ($5::numeric - $4::numeric), $6, 'Proveedor QA', 100, 1, 'Admin QA')`,
  [invoiceId, `cash-${invoiceId}`, date, amount, balanceBefore, `FAC-${invoiceId}`]);
}

test("migración de notas crédito conserva abonos antiguos y registra la fecha efectiva de liquidación", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec('CREATE TABLE "Venta" (id INTEGER PRIMARY KEY); CREATE TABLE "RegistroVendedorVenta" (id INTEGER PRIMARY KEY, "ventaIdRelacionada" INTEGER);');
  await pg.exec(migration);
  await createInvoice(pg, 1, "40.00");
  await createInvoice(pg, 2);
  await createInvoice(pg, 3);
  await createInvoice(pg, 4);
  await pg.exec(`
    DROP TRIGGER invoice_settlement_date ON "FacturaAdministrativa";
    ALTER TABLE "FacturaAdministrativa"
      DROP CONSTRAINT "FacturaAdministrativa_settled_amount_check",
      DROP CONSTRAINT "FacturaAdministrativa_settlement_status_check",
      DROP COLUMN "creditAmount",
      ADD CONSTRAINT "FacturaAdministrativa_amount_check" CHECK ("amount" > 0 AND "paidAmount" >= 0 AND "paidAmount" <= "amount"),
      ADD CONSTRAINT "FacturaAdministrativa_status_check" CHECK (
        ("status" = 'PENDIENTE' AND "paidAmount" < "amount")
        OR ("status" = 'PAGADA' AND "paidAmount" = "amount")
      );
  `);
  await pg.exec(migration);

  const getInvoices = async () => (await pg.query(`SELECT id, amount::text, "paidAmount"::text, "creditAmount"::text,
    status, "paidDate"::text FROM "FacturaAdministrativa" ORDER BY id`)).rows;

  assert.deepEqual((await getInvoices())[0], {
    id: 1, amount: "100.00", paidAmount: "40.00", creditAmount: "0.00", status: "PENDIENTE", paidDate: null,
  });

  await note(pg, 1, "NC-01", "2026-12-21", "60.00", "credit-1");
  await pg.exec(`UPDATE "FacturaAdministrativa" SET "creditAmount" = 60, status = 'PAGADA' WHERE id = 1`);
  await note(pg, 2, "NC-02", "2026-12-22", "100.00", "credit-2");
  await pg.exec(`UPDATE "FacturaAdministrativa" SET "creditAmount" = 100, status = 'PAGADA' WHERE id = 2`);
  await note(pg, 3, "NC-03", "2026-12-23", "20.00", "credit-3");
  await pg.exec(`UPDATE "FacturaAdministrativa" SET "creditAmount" = 20 WHERE id = 3`);
  await assert.rejects(pg.exec(`UPDATE "FacturaAdministrativa" SET status = 'PAGADA' WHERE id = 3`), { code: "23514" });
  await assert.rejects(pg.exec(`UPDATE "FacturaAdministrativa" SET "paidAmount" = 81, status = 'PAGADA' WHERE id = 3`), { code: "23514" });

  // The final cash document may arrive after the invoice state update.
  await pg.exec(`UPDATE "FacturaAdministrativa" SET "paidAmount" = 80, status = 'PAGADA' WHERE id = 3`);
  await cash(pg, 3, "2027-01-04", "80.00", "80.00");
  await note(pg, 4, "NC-04", "2026-12-19", "30.00", "credit-4");
  await pg.exec(`UPDATE "FacturaAdministrativa" SET "creditAmount" = 30 WHERE id = 4`);
  await assert.rejects(note(pg, 4, "NC-04", "2026-12-19", "30.00", "duplicate-credit"), { code: "23505" });

  const expected = [
    { id: 1, amount: "100.00", paidAmount: "40.00", creditAmount: "60.00", status: "PAGADA", paidDate: "2026-12-21" },
    { id: 2, amount: "100.00", paidAmount: "0.00", creditAmount: "100.00", status: "PAGADA", paidDate: "2026-12-22" },
    { id: 3, amount: "100.00", paidAmount: "80.00", creditAmount: "20.00", status: "PAGADA", paidDate: "2027-01-04" },
    { id: 4, amount: "100.00", paidAmount: "0.00", creditAmount: "30.00", status: "PENDIENTE", paidDate: null },
  ];
  assert.deepEqual(await getInvoices(), expected);
  await pg.exec('UPDATE "FacturaAdministrativa" SET "paidDate" = NULL WHERE id IN (1, 2, 3)');
  await pg.exec(migration);
  assert.deepEqual(await getInvoices(), expected);
  assert.equal((await pg.query('SELECT count(*)::int AS count FROM "PagoFacturaAdministrativa"')).rows[0].count, 1);
  assert.equal((await pg.query('SELECT count(*)::int AS count FROM "NotaCreditoFacturaAdministrativa"')).rows[0].count, 4);
});
