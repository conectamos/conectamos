import test from "node:test";
import assert from "node:assert/strict";
import { modules, database, credit, admin, branchReader } from "./cierre-test-helpers.mjs";

const effectiveAt = new Date("2026-12-15T17:00:00.000Z");
const scope = { start: new Date("2026-12-01T05:00:00Z"), end: new Date("2027-01-01T05:00:00Z") };
const query = (extra = "") => new URLSearchParams(`mode=month&month=2026-12&financier=SUMASPAY${extra}`);
function observed(id, providerCreditId, amount = 1050000, changes = {}, rawChanges = {}) {
  return credit(id, { financial: "SUMASPAY", providerCreditId, localKey: null, ventaId: null, sedeId: null,
    status: "PENDIENTE", source: "API SUMASPAY", effectiveAt, amount,
    evidence: { source: "credits-by-client", providerId: providerCreditId, principal: amount,
      effectiveDate: effectiveAt.toISOString(), providerStatus: "ACTIVE", diagnostics: { reasons: [] }, ...rawChanges }, ...changes });
}
function envelope(row, state, sourceUpdatedAt) {
  return { ...row, evidence: { ...row.evidence, providerObservation: { version: 1, financial: "SUMASPAY",
    providerId: row.providerCreditId, state, amount: Number(row.amount), effectiveAt: effectiveAt.toISOString(),
    sourceUpdatedAt, raw: { ...row.evidence } } } };
}
function setup(rows) {
  const db = database({ cierreCredito: rows });
  const loader = modules(db.prisma);
  return { db, loader, read: (detail = false, exporting = false, session = admin, params = query()) =>
    loader.load("lib/cierre-report.ts").readCierreReport(params, session, detail, exporting),
    audit: () => loader.load("lib/cierre-sumas-audit.ts").readCierreSumasAudit(db.prisma, scope) };
}

test("478 observaciones: 202 pares con ceros y 74 únicos producen 276 créditos sin reescribir evidencia", async () => {
  const rows = [];
  for (let i = 0; i < 202; i++) {
    const number = String(1910000 + i), amount = i === 201 ? 1787000 : 1050000;
    rows.push(observed(`a-${i}`, number, amount), observed(`z-${i}`, `00${number}`, amount));
  }
  for (let i = 0; i < 74; i++) rows.push(observed(`s-${i}`, String(2000000 + i), i === 73 ? 3057000 : 1000000));
  assert.equal(rows.length, 478);
  assert.equal(rows.reduce((sum, row) => sum + row.amount, 0), 501731000);
  const { db, loader, read, audit } = setup(rows);
  const before = JSON.stringify(db.tables.cierreCredito);
  const summary = await read();
  assert.deepEqual({ units: summary.totals.units, amount: summary.totals.amount }, { units: 276, amount: 288894000 });
  assert.equal(summary.financiers.find((row) => row.key === "SUMASPAY").reconciliation.aliasRowsMerged, 202);
  assert.equal(summary.financiers.find((row) => row.key === "SUMASPAY").reconciliation.identityConflicts, 0);
  const first = await read(true);
  assert.equal(first.items.length, 10); assert.equal(first.total, 276);
  const exporting = await read(false, true);
  assert.equal(exporting.items.length, 276); assert.deepEqual(exporting.totals, summary.totals);
  assert.ok(exporting.items.every((item) => rows.some((row) => row.providerCreditId === item.creditNumber)));
  const result = await audit();
  assert.deepEqual(result.totals.apiReportable, { units: 276, amount: 288894000, missingAmount: 0 });
  assert.equal(result.duplicateProviderRows, 202);
  assert.equal(JSON.stringify(db.tables.cierreCredito), before);
  assert.ok(db.calls.every((call) => !["create", "update", "upsert", "updateMany", "deleteMany"].includes(call.method)));
  assert.ok(!loader.imports.some((name) => /cierre-providers|sumasconsulta|cierre-sync/.test(name)));
});

test("identificadores grandes siguen siendo cadenas y los alfanuméricos no pierden ceros", async () => {
  const ids = ["900719925474099312345", "00900719925474099312345", "900719925474099312346", "00A123", "A123", "0", "000"];
  const { read, loader } = setup(ids.map((id, index) => observed(index, id, 1000)));
  const canonical = loader.load("lib/cierre-sumas-audit.ts").canonicalSumasCreditId;
  assert.equal(canonical(ids[1]), ids[0]); assert.equal(canonical("000"), "0");
  assert.equal(canonical("00A123"), "00A123"); assert.equal(canonical("00 123"), "00 123");
  const result = await read(true);
  assert.deepEqual({ units: result.totals.units, amount: result.totals.amount }, { units: 5, amount: 5000 });
});

test("un reverso proveedor posterior en otro alias excluye el crédito antes del filtro por mes", async () => {
  const positive = envelope(observed("a", "1910238"), "EFECTIVO", "2026-12-16T10:00:00.000Z");
  const negative = envelope(observed("b", "001910238", 1050000, { status: "REVERSADO", effectiveAt: new Date("2027-01-10T12:00:00Z") },
    { providerStatus: "REVERSED", effectiveDate: "2027-01-10T12:00:00.000Z" }), "REVERSADO", "2027-01-10T12:00:00.000Z");
  for (const rows of [[positive, negative], [negative, positive]]) {
    const { read, audit } = setup(rows);
    const result = await read(true);
    assert.equal(result.items.length, 0); assert.equal((await audit()).totals.apiReportable.units, 0);
  }
});

test("estados incomparables quedan pendientes y sincronizar después no autoriza reabrir", async () => {
  const positive = observed("a", "1910238", 1050000, { syncedAt: new Date("2027-02-01T00:00:00Z"), updatedAt: new Date("2027-02-01T00:00:00Z") });
  const negative = observed("b", "001910238", 1050000, { status: "PENDIENTE" }, { providerStatus: "REVERSED" });
  const { read, audit } = setup([positive, negative]);
  const result = await read(true);
  assert.equal(result.items.length, 0); assert.equal(result.financiers[0].reconciliation.identityConflicts, 1);
  assert.equal(result.financiers[0].coverageLabel, "Créditos por revisar");
  assert.match(result.financiers[0].limitation, /excluidos del total/);
  const a = await audit(); assert.equal(a.totals.apiReportable.units, 0);
  assert.equal(a.aliasConflictReasons.ALIAS_PROVIDER_STATE_CONFLICT, 1);
});

test("reapertura solo con revisión proveedor estrictamente posterior, CANCELADO pagado sigue sumando", async () => {
  const negative = envelope(observed("b", "001910238", 1050000, { status: "REVERSADO" }, { providerStatus: "REVERSED" }), "REVERSADO", "2026-12-16T10:00:00.000Z");
  const positive = envelope(observed("a", "1910238", 1050000, {}, { providerStatus: "CANCELADO" }), "EFECTIVO", "2026-12-17T10:00:00.000Z");
  const { read, audit } = setup([negative, positive]);
  assert.equal((await read()).totals.units, 1); assert.equal((await audit()).totals.apiReportable.units, 1);
});

test("anulación local no anula otro alias con evidencia real efectiva", async () => {
  const localNegative = observed("b", "001910238", 1050000, { status: "ANULADO" }, { localTombstone: true });
  const { read } = setup([localNegative, observed("a", "1910238")]);
  assert.equal((await read()).totals.units, 1);
});

test("conflictos de capital, fecha o documento no se consolidan silenciosamente", async () => {
  const cases = [
    observed("b", "001910238", 1000000),
    observed("b", "001910238", 1050000, {}, { effectiveDate: "2026-11-15T17:00:00.000Z" }),
    observed("b", "001910238", 1050000, { documentNumber: "7654321" }),
  ];
  for (const other of cases) {
    const { read, audit } = setup([observed("a", "1910238"), other]);
    const result = await read(true); assert.equal(result.items.length, 0);
    assert.equal(result.financiers[0].reconciliation.identityConflicts, 1);
    const a = await audit(); assert.equal(a.identityConflicts, 1); assert.equal(a.totals.apiReportable.units, 0);
  }
  const { read } = setup([observed("a", "1910238"), observed("b", "001910238", 1050000, { documentNumber: null })]);
  assert.equal((await read()).totals.units, 1, "Documento ausente no se inventa ni contradice uno conocido");
});

test("sede conserva sus filas originales y respeta reverso global no vinculado sin filtrar datos ajenos", async () => {
  const own = observed("a", "001910238", 1050000, { status: "EFECTIVO", localKey: "VENTA:1:SUMASPAY", sedeId: 1 });
  const unrelated = observed("c", "9999999", 99999999, { sedeId: 2, localKey: "VENTA:2:SUMASPAY", customerName: "PRIVATE" });
  const { read } = setup([own, observed("b", "1910238"), unrelated]);
  const result = await read(true, true, branchReader);
  assert.equal(result.items.length, 1); assert.equal(result.items[0].creditNumber, "001910238");
  assert.equal(result.items[0].sedeName, "Centro"); assert.ok(!JSON.stringify(result).includes("PRIVATE"));
  const negative = observed("b", "1910238", 1050000, { status: "REVERSADO" }, { providerStatus: "REVERSED" });
  const blocked = setup([own, negative, unrelated]);
  const blockedResult = await blocked.read(true, true, branchReader);
  assert.equal(blockedResult.items.length, 0);
  assert.ok(!JSON.stringify(blockedResult).includes("PRIVATE"));
  const lifecycleReads = blocked.db.calls.filter((call) => call.table === "cierreCredito" && call.method === "findMany" && call.args.select?.evidence);
  assert.ok(lifecycleReads.length > 0);
  assert.ok(lifecycleReads.every((call) => !call.args.select.customerName && !call.args.select.documentNumber && !call.args.select.sedeId));
});

test("API y venta local no se suman entre sí, y auditoría buffered es idempotente", async () => {
  const rows = [observed("a", "1910238", 1050000, { status: "EFECTIVO", localKey: "VENTA:1:SUMASPAY", sedeId: 1 }), observed("b", "001910238")];
  const { read, loader } = setup(rows);
  const result = await read(); assert.equal(result.totals.units, 1); assert.equal(result.totals.amount, 1050000);
  assert.equal(result.financiers.find((row) => row.key === "SUMASPAY").reconciliation.local.units, 1);
  const audit = loader.load("lib/cierre-sumas-audit.ts").createCierreSumasAudit(scope);
  rows.forEach((row) => audit.add(row));
  assert.deepEqual(audit.result(), audit.result()); assert.equal(audit.result().totals.apiReportable.units, 1);
  assert.equal(audit.result().totals.localEffective.units, 1);
  assert.equal(audit.result().totals.linkedEffective.units, 1);
});

test("un alias local VINCULADO conserva la anulación real del proveedor", async () => {
  const positive = observed("a", "1910238");
  const negative = observed("b", "001910238", 1050000, { status: "VINCULADO" }, { providerStatus: "ANULADO" });
  for (const row of [negative, envelope(negative, "ANULADO", "2026-12-17T10:00:00.000Z")]) {
    const { read, audit } = setup([positive, row]);
    assert.equal((await read(true)).items.length, 0);
    assert.equal((await audit()).totals.apiReportable.units, 0);
  }
});
