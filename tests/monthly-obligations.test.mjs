import assert from "node:assert/strict";
import test from "node:test";
import { admin } from "./invoice-payments-test-helpers.mjs";
import { monthlyObligationFixture, monthlyObligationRoutes } from "./helpers/monthly-obligations-db.mjs";

const base = "https://conectamos.test/api/obligaciones";
const origin = new URL(base).origin;
const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const filename = "Nómina QA.pdf";
const createInput = {
  requestId: "obligacion-qa-001",
  month: "2026-11",
  category: null,
  concept: "Servicio de prueba",
  amount: 247_800.29,
  dueDate: "2026-11-28",
};
const supportInput = { requestId: "soporte-qa-001", paidOn: "2026-12-01" };

async function setup(t) {
  const fixture = await monthlyObligationFixture({ today: "2026-12-02" });
  t.after(() => fixture.pg.close());
  return fixture;
}

const context = (id) => ({ params: Promise.resolve({ id }) });
const json = (payload, requestOrigin = origin) => new Request(base, {
  method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
const patchName = (payload, requestOrigin = origin) => new Request(`${base}/conceptos`, {
  method: "PATCH", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
function multipart(id, payload, bytes = pdf, requestOrigin = origin, name = filename) {
  const form = new FormData();
  form.set("payload", JSON.stringify(payload));
  if (bytes) form.set("receipt", new Blob([bytes], { type: "application/pdf" }), name);
  return new Request(`${base}/${id}/support`, { method: "POST", headers: { Origin: requestOrigin }, body: form });
}
const getMonth = (month = createInput.month) => new Request(`${base}?month=${encodeURIComponent(month)}`);
const download = id => new Request(`${base}/${id}/support`);

async function created(x, input = createInput) {
  const result = await x.month.POST(json(input));
  assert.equal(result.status, 201, await result.clone().text());
  return (await result.json()).item;
}

async function monthView(x, month) {
  const response = await x.month.GET(getMonth(month));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return response.json();
}

async function monthItems(x, month) {
  return (await monthView(x, month)).items;
}

test("un soporte actualiza el mes de la obligación, se conserva byte a byte y no se filtra en el listado", async (t) => {
  const x = await setup(t);
  const selected = x.categories[0];
  const categories = x.categories.map(category => ({ ...category, version: 0 }));
  assert.deepEqual(await monthView(x), { items: [], categories });
  const november = await created(x, { ...createInput, category: selected.id, concept: "" });
  assert.equal(november.concept, selected.label);
  assert.equal(november.amount, createInput.amount);
  assert.equal(november.dueDate, createInput.dueDate);
  assert.equal(november.paidOn, null);
  assert.equal(november.receipt, null);
  assert.equal((await x.support.GET(download(november.id), context(november.id))).status, 404);
  const december = await created(x, {
    ...createInput, requestId: "obligacion-qa-002", month: "2026-12", category: selected.id, concept: "", dueDate: null,
  });
  assert.notEqual(december.id, november.id);
  const saved = await x.support.POST(multipart(november.id, supportInput), context(november.id));
  assert.equal(saved.status, 201, await saved.clone().text());
  const { item: paid } = await saved.json();
  assert.deepEqual(paid, { ...november, paidOn: supportInput.paidOn, receipt: { filename, size: pdf.byteLength } });
  assert.deepEqual(Object.keys(paid).sort(), ["amount", "category", "concept", "dueDate", "id", "month", "paidOn", "receipt"]);
  assert.deepEqual(await monthItems(x), [paid]);
  assert.deepEqual(await monthItems(x, "2026-12"), [december]);
  const current = await x.month.GET(new Request(base));
  assert.deepEqual(await current.json(), { items: [december], categories });
  const { rows: audit } = await x.pg.query(
    'SELECT "createdById", "paidById", "paidByProfileId" FROM "MonthlyObligation" WHERE "id" = $1::uuid', [paid.id],
  );
  assert.deepEqual(audit, [{ createdById: admin.id, paidById: admin.id, paidByProfileId: admin.perfilId }]);
  await x.applySchemaAgain();
  assert.deepEqual(await monthItems(x), [paid]);

  const receipt = await x.support.GET(download(november.id), context(november.id));
  assert.equal(receipt.status, 200);
  assert.deepEqual(Buffer.from(await receipt.arrayBuffer()), pdf);
  assert.equal(receipt.headers.get("content-type"), "application/pdf");
  assert.equal(receipt.headers.get("cache-control"), "private, no-store");
  assert.equal(receipt.headers.get("x-content-type-options"), "nosniff");
  assert.match(receipt.headers.get("content-security-policy"), /sandbox/);
  assert.match(receipt.headers.get("content-disposition"), /^attachment;.*filename\*=UTF-8''N%C3%B3mina%20QA\.pdf$/);
});

test("los reintentos simultáneos conservan un solo registro y un único soporte", async (t) => {
  const x = await setup(t);
  const attempts = await Promise.all([x.month.POST(json(createInput)), x.month.POST(json(createInput))]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 201]);
  const createdItems = await Promise.all(attempts.map(async response => (await response.json()).item));
  const item = createdItems[0];
  assert.deepEqual(createdItems[1], item);
  assert.equal(item.concept, createInput.concept);
  assert.equal((await x.month.POST(json({ ...createInput, amount: createInput.amount + 1 }))).status, 409);
  assert.deepEqual(await monthItems(x), [item]);

  const attach = (payload, name = filename) => x.support.POST(multipart(item.id, payload, pdf, origin, name), context(item.id));
  const supports = await Promise.all([attach(supportInput), attach(supportInput)]);
  assert.deepEqual(supports.map(response => response.status).sort(), [200, 201]);
  const paidItems = await Promise.all(supports.map(async response => (await response.json()).item));
  assert.deepEqual(paidItems[0], paidItems[1]);
  assert.equal(paidItems[0].paidOn, supportInput.paidOn);
  assert.equal((await attach(supportInput, "Nombre distinto.pdf")).status, 409);
  assert.equal((await attach({ ...supportInput, requestId: "soporte-qa-002" })).status, 409);
  assert.deepEqual(await monthItems(x), [paidItems[0]]);
});

test("fechas, montos y PDF inválidos no modifican las obligaciones", async (t) => {
  const x = await setup(t);
  assert.equal((await x.month.GET(getMonth("2026-13"))).status, 400);
  for (const invalid of [
    { month: "2026-13" }, { amount: 0 }, { amount: 123.456 }, { dueDate: "2026-02-30" },
    { category: "categoría-inexistente" }, { concept: "  " },
    { paidOn: supportInput.paidOn },
  ]) {
    assert.equal((await x.month.POST(json({ ...createInput, ...invalid }))).status, 400);
  }
  const item = await created(x);
  for (const [payload, bytes] of [
    [supportInput, Buffer.from("no es un comprobante PDF")],
    [supportInput, null],
    [{ ...supportInput, paidOn: "2026-12-03" }, pdf],
    [{ ...supportInput, paidOn: "2026-11-31" }, pdf],
  ]) {
    assert.equal((await x.support.POST(multipart(item.id, payload, bytes), context(item.id))).status, 400);
  }
  assert.deepEqual(await monthItems(x), [item]);
  assert.equal((await x.support.GET(download(item.id), context(item.id))).status, 404);
});

test("API y soporte exigen administrador central, y las escrituras verifican el origen", async () => {
  const unexpectedQuery = { $queryRaw: async () => assert.fail("No debe consultar almacenamiento antes de autorizar") };
  const id = "c0363524-d6e4-425e-a529-43c3d787bd69";
  const change = { id: "rete-fuente", label: "Retención en la fuente", version: 0 };
  for (const [session, expected] of [
    [null, 401], [{ ...admin, perfilTipo: "AUDITOR" }, 403], [{ ...admin, perfilTipo: "SUPERVISOR_TIENDA" }, 403],
  ]) {
    const x = monthlyObligationRoutes(unexpectedQuery, { session });
    assert.equal((await x.month.GET(getMonth())).status, expected);
    assert.equal((await x.month.POST(json(createInput))).status, expected);
    assert.equal((await x.catalogue.PATCH(patchName(change))).status, expected);
    assert.equal((await x.support.GET(download(id), context(id))).status, expected);
    assert.equal((await x.support.POST(multipart(id, supportInput), context(id))).status, expected);
  }
  const x = monthlyObligationRoutes(unexpectedQuery);
  assert.equal((await x.month.POST(json(createInput, "https://otro.test"))).status, 403);
  assert.equal((await x.catalogue.PATCH(patchName(change, "https://otro.test"))).status, 403);
  assert.equal((await x.support.POST(multipart(id, supportInput, pdf, "https://otro.test"), context(id))).status, 403);
});

test("la edición persiste entre meses y conserva el nombre y el soporte del registro anterior", async (t) => {
  const x = await setup(t);
  const selected = x.categories.find(category => category.id === "nomina-1");
  const originalInput = { ...createInput, category: selected.id, concept: "" };
  const original = await created(x, originalInput);
  const support = await x.support.POST(multipart(original.id, supportInput), context(original.id));
  assert.equal(support.status, 201, await support.clone().text());
  const paid = (await support.json()).item;
  const change = { id: selected.id, label: "Primera quincena de nómina", version: 0 };
  const expected = { ...change, version: 1 };

  const saved = await x.catalogue.PATCH(patchName(change));
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(await saved.json(), { category: expected });
  await x.applySchemaAgain();

  const november = await monthView(x);
  assert.deepEqual(november.items, [paid]);
  assert.equal(november.items[0].concept, selected.label);
  assert.deepEqual(november.categories, x.categories.map(
    category => category.id === selected.id ? expected : { ...category, version: 0 },
  ));
  const newer = await created(x, { ...originalInput, requestId: "obligacion-qa-renombre", month: "2026-12" });
  assert.equal(newer.category, original.category);
  assert.equal(newer.concept, change.label);
  assert.deepEqual(await monthView(x, "2026-12"), { items: [newer], categories: november.categories });

  const replay = await x.month.POST(json(originalInput));
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: paid });
  const conflict = await x.month.POST(json({ ...originalInput, amount: originalInput.amount + 10 }));
  assert.equal(conflict.status, 409);
  const receipt = await x.support.GET(download(original.id), context(original.id));
  assert.equal(receipt.status, 200);
  assert.deepEqual(Buffer.from(await receipt.arrayBuffer()), pdf);
});

test("la edición valida el concepto y protege contra cambios simultáneos y reintentos", async (t) => {
  const x = await setup(t);
  const selected = x.categories[0];
  const change = { id: selected.id, label: "Retención en la fuente", version: 0 };
  for (const invalid of [
    { id: "desconocido" }, { label: "  " }, { label: "X".repeat(161) }, { version: -1 }, { version: "0" },
    { unrelated: true },
  ]) {
    const response = await x.catalogue.PATCH(patchName({ ...change, ...invalid }));
    assert.equal(response.status, 400, await response.clone().text());
  }
  assert.deepEqual((await monthView(x)).categories[0], { ...selected, version: 0 });

  const edits = [change, { ...change, label: "Retención mensual" }];
  const simultaneous = await Promise.all(edits.map(edit => x.catalogue.PATCH(patchName(edit))));
  assert.deepEqual(simultaneous.map(response => response.status).sort(), [200, 409]);
  const winningIndex = simultaneous.findIndex(response => response.status === 200);
  const winner = edits[winningIndex];
  const expected = { ...winner, version: 1 };
  assert.deepEqual(await simultaneous[winningIndex].json(), { category: expected });
  assert.equal((await simultaneous[1 - winningIndex].json()).code, "STALE_VERSION");

  const replay = await x.catalogue.PATCH(patchName(winner));
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { category: expected });
  assert.deepEqual((await monthView(x)).categories[0], expected);

  const next = await x.catalogue.PATCH(patchName({ ...change, label: "Retención ajustada", version: 1 }));
  assert.equal(next.status, 200, await next.clone().text());
  assert.deepEqual(await next.json(), { category: { id: selected.id, label: "Retención ajustada", version: 2 } });
  assert.equal((await x.catalogue.PATCH(patchName(winner))).status, 409);
});
