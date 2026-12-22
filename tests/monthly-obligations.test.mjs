import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import JSZip from "jszip";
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
const amountInput = { requestId: "editar-obligacion-qa-001", amount: 345_678.09, expectedAmount: createInput.amount };
const dueDateInput = { requestId: "vencimiento-obligacion-qa-001", dueDate: "2026-12-11", expectedDueDate: createInput.dueDate };
const paymentDateInput = { requestId: "fecha-pago-obligacion-qa-001", paidOn: "2026-11-30", expectedPaidOn: supportInput.paidOn };

async function setup(t, beforeMigration) {
  const fixture = await monthlyObligationFixture({ today: "2026-12-02" }, beforeMigration);
  t.after(() => fixture.pg.close());
  return fixture;
}

const context = (id) => ({ params: Promise.resolve({ id }) });
const json = (payload, requestOrigin = origin) => new Request(base, {
  method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
const postCategory = (payload, requestOrigin = origin) => new Request(`${base}/conceptos`, {
  method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
const patchName = (payload, requestOrigin = origin) => new Request(`${base}/conceptos`, {
  method: "PATCH", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
const patchAmount = (id, payload, requestOrigin = origin) => new Request(`${base}/${id}`, {
  method: "PATCH", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
const patchDueDate = (id, payload, requestOrigin = origin) => new Request(`${base}/${id}/due-date`, {
  method: "PATCH", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
const patchPaymentDate = (id, payload, requestOrigin = origin) => new Request(`${base}/${id}/payment-date`, {
  method: "PATCH", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
});
function uploadSupports(id, payload, files, requestOrigin = origin) {
  const form = new FormData();
  form.set("payload", JSON.stringify(payload));
  for (const { name, bytes } of files) {
    form.append("receipt", new Blob([bytes], { type: "application/pdf" }), name);
  }
  return new Request(`${base}/${id}/support`, { method: "POST", headers: { Origin: requestOrigin }, body: form });
}
function multipart(id, payload, bytes = pdf, requestOrigin = origin, name = filename) {
  return uploadSupports(id, payload, bytes ? [{ name, bytes }] : [], requestOrigin);
}
const getMonth = (month = createInput.month) => new Request(`${base}?month=${encodeURIComponent(month)}`);
function download(id, receiptId) {
  const url = new URL(`${base}/${id}/support`);
  if (receiptId !== undefined) url.searchParams.set("receiptId", receiptId);
  return new Request(url);
}

function downloadSupports(month = createInput.month, category) {
  const url = new URL(`${base}/supports`);
  url.searchParams.set("month", month);
  if (category !== undefined) url.searchParams.set("category", category);
  return new Request(url);
}

async function assertSupportArchive(response, month, expected) {
  if (response.status !== 200) assert.fail(`ZIP HTTP ${response.status} · ${await response.text()}`);
  assert.equal(response.headers.get("content-type"), "application/zip");
  assert.equal(response.headers.get("content-disposition"), `attachment; filename="soportes-pago-${month}.zip"`);
  assert.equal(response.headers.get("cache-control"), "private, no-store");

  const zip = await JSZip.loadAsync(await response.arrayBuffer(), { checkCRC32: true });
  const directory = `soportes-pago-${month}/`;
  const entries = Object.values(zip.files);
  assert.ok(entries.every(({ name, dir }) => dir ? name === directory : name.startsWith(directory)));
  const files = entries.filter(({ dir }) => !dir);
  assert.equal(files.length, expected.length);
  assert.equal(new Set(files.map(({ name }) => name.toLowerCase())).size, expected.length);

  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const remaining = new Map(expected.map((entry) => [sha256(entry.bytes), entry]));
  const indexes = [];
  for (const file of files) {
    const basename = file.name.slice(directory.length);
    assert.doesNotMatch(basename, /[<>:"/\\|?*]/u);
    const parts = /^(\d{3,}) - (.+) - (.+\.pdf)$/iu.exec(basename);
    assert.ok(parts, `Nombre de entrada inesperado · ${basename}`);
    const [, index, concept, filename] = parts;
    indexes.push(Number(index));

    const bytes = await file.async("nodebuffer");
    const key = sha256(bytes);
    const document = remaining.get(key);
    assert.ok(document, `PDF desconocido o repetido · ${basename}`);
    assert.equal(concept, document.concept);
    assert.equal(filename, document.archiveName ?? document.name);
    assert.deepEqual(bytes, document.bytes);
    remaining.delete(key);
  }
  assert.equal(remaining.size, 0);
  assert.deepEqual(indexes.sort((left, right) => left - right), expected.map((_, index) => index + 1));
}

function supportFile(part, paddingBytes = 0) {
  const header = Buffer.from(`%PDF-1.7\n% Parte ${part}\n`);
  const body = pdf.subarray(pdf.indexOf(0x0a) + 1);
  return { name: `Nómina QA parte ${part}.pdf`, bytes: Buffer.concat([header, Buffer.alloc(paddingBytes, 0x20), body]) };
}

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

async function amountEdits(x, id) {
  const { rows } = await x.pg.query(`
    SELECT "requestId", "previousAmountCents"::text, "amountCents"::text,
      "createdById", "createdByProfileId", "createdBy"
    FROM "MonthlyObligationAmountEdit"
    WHERE "obligationId" = $1::uuid
    ORDER BY "requestId"
  `, [id]);
  return rows;
}

function amountEditAudit(requestId, previousAmountCents, amountCents) {
  return {
    requestId, previousAmountCents, amountCents,
    createdById: admin.id, createdByProfileId: admin.perfilId, createdBy: admin.perfilNombre,
  };
}

async function dueDateEdits(x, id) {
  const { rows } = await x.pg.query(`
    SELECT "requestId", "previousDueDate"::text, "dueDate"::text,
      "createdById", "createdByProfileId", "createdBy"
    FROM "MonthlyObligationDueDateEdit"
    WHERE "obligationId" = $1::uuid
    ORDER BY "requestId"
  `, [id]);
  return rows;
}

function dueDateEditAudit(requestId, previousDueDate, dueDate) {
  return {
    requestId, previousDueDate, dueDate,
    createdById: admin.id, createdByProfileId: admin.perfilId, createdBy: admin.perfilNombre,
  };
}

async function paymentDateEdits(x, id) {
  const { rows } = await x.pg.query(`
    SELECT "requestId", "previousPaidOn"::text, "paidOn"::text,
      "createdById", "createdByProfileId", "createdBy"
    FROM "MonthlyObligationPaymentDateEdit"
    WHERE "obligationId" = $1::uuid
    ORDER BY "requestId"
  `, [id]);
  return rows;
}

function paymentDateEditAudit(requestId, previousPaidOn, paidOn) {
  return {
    requestId, previousPaidOn, paidOn,
    createdById: admin.id, createdByProfileId: admin.perfilId, createdBy: admin.perfilNombre,
  };
}

async function assertDuplicateObligation(response) {
  assert.equal(response.status, 409, await response.clone().text());
  assert.equal((await response.json()).code, "DUPLICATE_OBLIGATION");
}

test("un soporte actualiza el mes de la obligación, se conserva byte a byte y no se filtra en el listado", async (t) => {
  const x = await setup(t);
  const selected = x.categories[0];
  const categories = x.categories.map(category => ({ ...category, version: 0, active: true }));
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

test("una obligación manual equivalente queda ocupada por mes aunque cambien mayúsculas, tildes y espacios", async (t) => {
  const x = await setup(t);
  const original = await created(x, { ...createInput, concept: "Revisión nómina" });
  const normalized = {
    ...createInput, requestId: "obligacion-qa-manual-equivalente", concept: "  REVISION   NOMINA  ",
  };
  await assertDuplicateObligation(await x.month.POST(json(normalized)));
  assert.deepEqual(await monthItems(x), [original]);

  const later = await created(x, { ...normalized, month: "2026-12" });
  assert.notEqual(later.id, original.id);
  assert.deepEqual(await monthItems(x, "2026-12"), [later]);

  const november = await monthView(x);
  const registered = x.registeredObligationConcepts(november.items, november.categories);
  assert.equal(registered(null, normalized.concept), true);
  assert.equal(registered(null, "Revisión nómina extraordinaria"), false);
});

test("el texto manual y el concepto de catálogo coinciden por su nombre normalizado", async (t) => {
  const x = await setup(t);
  const category = x.categories.find(category => category.id === "nomina-1");
  const manual = { ...createInput, concept: "NOMINA 1   DE 2" };
  const catalogued = { ...createInput, requestId: "obligacion-qa-catalogada", category: category.id, concept: "" };

  const november = await created(x, manual);
  await assertDuplicateObligation(await x.month.POST(json(catalogued)));
  const novemberView = await monthView(x);
  assert.deepEqual(novemberView.items, [november]);
  assert.equal(x.registeredObligationConcepts(novemberView.items, novemberView.categories)(category.id, category.label), true);

  const december = await created(x, { ...catalogued, month: "2026-12" });
  await assertDuplicateObligation(await x.month.POST(json({ ...manual, month: "2026-12", requestId: "obligacion-qa-manual-diciembre" })));
  assert.deepEqual(await monthItems(x, "2026-12"), [december]);
});

test("dos altas simultáneas con identificadores distintos registran una sola obligación", async (t) => {
  const x = await setup(t);
  const category = x.categories[0];
  const attempts = [
    { ...createInput, category: category.id, concept: "" },
    { ...createInput, requestId: "obligacion-qa-carrera", concept: "RETE   FUENTE" },
  ];
  const responses = await Promise.all(attempts.map(input => x.month.POST(json(input))));
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const winner = responses.findIndex(response => response.status === 201);
  const { item } = await responses[winner].json();
  await assertDuplicateObligation(responses[1 - winner]);
  assert.deepEqual(await monthItems(x), [item]);

  const replay = await x.month.POST(json(attempts[winner]));
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { item });
});

test("un lote de varios PDF registra un solo pago y permite descargar cada comprobante", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const other = await created(x, { ...createInput, requestId: "obligacion-qa-002", concept: "Otro servicio QA" });
  const files = [supportFile(1), supportFile(2), supportFile(3)];
  const send = () => x.support.POST(uploadSupports(item.id, supportInput, files), context(item.id));
  const results = await Promise.all([send(), send()]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 201]);
  const [first, second] = await Promise.all(results.map(response => response.json()));
  assert.deepEqual(second, first);
  const paid = first.item;
  assert.equal(paid.paidOn, supportInput.paidOn);
  assert.equal(paid.amount, item.amount);
  assert.deepEqual(paid.receipt, { filename: files[0].name, size: files[0].bytes.length });
  const extras = paid.additionalReceipts.map(({ filename, size }) => ({ filename, size }));
  extras.sort((left, right) => left.filename.localeCompare(right.filename));
  assert.deepEqual(extras, files.slice(1).map(file => ({
    filename: file.name, size: file.bytes.length,
  })));
  assert.equal(new Set(paid.additionalReceipts.map(receipt => receipt.id)).size, files.length - 1);
  assert.deepEqual(await monthItems(x), [other, paid]);

  const targets = [paid.receipt, ...paid.additionalReceipts];
  for (const target of targets) {
    const response = await x.support.GET(download(item.id, target.id), context(item.id));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), files.find(file => file.name === target.filename).bytes);
  }
  const borrowedReceipt = paid.additionalReceipts[0].id;
  assert.equal((await x.support.GET(download(other.id, borrowedReceipt), context(other.id))).status, 404);
  assert.equal((await x.support.POST(uploadSupports(other.id, supportInput, files), context(other.id))).status, 409);
  await x.applySchemaAgain();
  assert.deepEqual(await monthItems(x), [other, paid]);
});

test("un soporte adicional conserva el importe, la fecha y el PDF original de una obligación pagada", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const original = await x.support.POST(multipart(item.id, supportInput), context(item.id));
  assert.equal(original.status, 201);
  const { item: paid } = await original.json();
  const files = [supportFile(2), supportFile(3)];
  const input = { requestId: "soporte-adicional-qa-001", paidOn: null };
  const send = (payload = input, selected = files) => x.support.POST(uploadSupports(item.id, payload, selected), context(item.id));

  const first = await send();
  assert.equal(first.status, 201, await first.clone().text());
  const { item: updated } = await first.json();
  const { additionalReceipts, ...fields } = updated;
  assert.deepEqual(fields, paid);
  assert.deepEqual(additionalReceipts.map(receipt => receipt.filename).sort(), files.map(file => file.name));
  const replay = await send();
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { item: updated });
  assert.equal((await send(input, [files[0], supportFile(4)])).status, 409);
  const previous = await x.support.GET(download(item.id), context(item.id));
  assert.deepEqual(Buffer.from(await previous.arrayBuffer()), pdf);
  assert.deepEqual(await monthItems(x), [updated]);
});

test("el ZIP reúne los PDF originales y adicionales del mes y respeta el filtro de concepto", async (t) => {
  const x = await setup(t);
  const month = createInput.month;
  const category = x.categories.find(({ id }) => id === "rete-fuente");
  const otherMonth = "2026-12";
  const catalogued = await created(x, { ...createInput, category: category.id, concept: "" });
  const manual = await created(x, { ...createInput, requestId: "obligacion-zip-manual", concept: "Servicio oficina / compras" });
  const outside = await created(x, {
    ...createInput, requestId: "obligacion-zip-otro-mes", month: otherMonth, dueDate: null, category: category.id, concept: "",
  });
  const unpaidCategory = x.categories.find(({ id }) => id === "seguridad-social");
  await created(x, { ...createInput, requestId: "obligacion-zip-sin-soporte", category: unpaidCategory.id, concept: "" });

  // Three distinct files share one filename across the initial payment and a later attachment.
  const name = "Comprobante QA.pdf";
  const store = async (item, payment, files) => {
    const response = await x.support.POST(uploadSupports(item.id, payment, files), context(item.id));
    assert.equal(response.status, 201, await response.clone().text());
  };
  const originalsAndExtras = [1, 2, 3].map((part) => ({ ...supportFile(part), name, concept: category.label }));
  const manualFile = {
    ...supportFile(4), name: "Comprobante manual?.pdf", concept: "Servicio oficina _ compras",
    archiveName: "Comprobante manual_.pdf",
  };
  const outsideFile = { ...supportFile(5), name, concept: category.label };
  // The November obligation was paid in December and must still download with its November obligation.
  await store(catalogued, supportInput, originalsAndExtras.slice(0, 2));
  await store(catalogued, { requestId: "soporte-zip-adicional", paidOn: null }, originalsAndExtras.slice(2));
  await store(manual, { ...supportInput, requestId: "soporte-zip-manual" }, [manualFile]);
  await store(outside, { ...supportInput, requestId: "soporte-zip-otro-mes" }, [outsideFile]);

  await assertSupportArchive(await x.supports.GET(downloadSupports(month)), month, [...originalsAndExtras, manualFile]);
  await assertSupportArchive(await x.supports.GET(downloadSupports(month, category.id)), month, originalsAndExtras);
  await assertSupportArchive(await x.supports.GET(downloadSupports(month, "otro")), month, [manualFile]);
  await assertSupportArchive(await x.supports.GET(downloadSupports(otherMonth)), otherMonth, [outsideFile]);
  assert.equal((await x.supports.GET(downloadSupports(month, unpaidCategory.id))).status, 404);
});

test("el ZIP exige mes y filtros válidos y responde 404 cuando el mes no tiene PDF", async (t) => {
  const x = await setup(t);
  await created(x);
  assert.equal((await x.supports.GET(downloadSupports())).status, 404);
  assert.equal((await x.supports.GET(downloadSupports("2026-10"))).status, 404);
  assert.equal((await x.supports.GET(downloadSupports(createInput.month, "desconocido"))).status, 404);
  for (const query of [
    "", "?month=2026-13", "?month=2026-11&month=2026-12",
    "?month=2026-11&category=", "?month=2026-11&category=tipo%2Finvalido",
    "?month=2026-11&filtro=desconocido",
    "?month=2026-11&category=otro&category=rete-fuente",
  ]) {
    const response = await x.supports.GET(new Request(`${base}/supports${query}`));
    assert.equal(response.status, 400, `${query} · ${await response.clone().text()}`);
  }
});

test("la descarga ZIP falla si se altera un soporte después de registrarlo", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const upload = await x.support.POST(
    uploadSupports(item.id, supportInput, [supportFile(1), supportFile(2)]), context(item.id),
  );
  assert.equal(upload.status, 201, await upload.clone().text());
  const { item: paid } = await upload.json();

  await x.pg.query(
    'UPDATE "MonthlyObligationAdditionalReceipt" SET "bytes" = $1 WHERE "id" = $2',
    [supportFile(3).bytes, paid.additionalReceipts[0].id],
  );
  const response = await x.supports.GET(downloadSupports());
  assert.equal(response.status, 200);
  await assert.rejects(response.arrayBuffer(), { code: "RECEIPT_MISMATCH" });
});

test("el lote se rechaza completo ante un archivo inválido, exceso de tamaño o más de cinco PDF", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const send = (payload, files) => x.support.POST(uploadSupports(item.id, payload, files), context(item.id));
  const valid = supportFile(1);
  const invalid = { ...supportFile(2), bytes: Buffer.from("PDF incompleto") };
  const maxFileBytes = 5 * 1024 * 1024;
  const combinedLimitHalf = 4 * 1024 * 1024;
  const tooMany = Array.from({ length: 6 }, (_, index) => supportFile(index + 1));
  for (const [payload, files] of [
    [supportInput, [valid, invalid]],
    [supportInput, [valid, supportFile(2, maxFileBytes)]],
    [supportInput, [supportFile(1, combinedLimitHalf), supportFile(2, combinedLimitHalf)]],
    [supportInput, tooMany],
    [{ ...supportInput, paidOn: null }, [valid]],
  ]) {
    const response = await send(payload, files);
    assert.ok(response.status >= 400 && response.status < 500, await response.clone().text());
    assert.deepEqual(await monthItems(x), [item]);
  }
  assert.equal((await x.support.GET(download(item.id), context(item.id))).status, 404);

  const accepted = await send(supportInput, tooMany.slice(0, 5));
  assert.equal(accepted.status, 201, await accepted.clone().text());
  assert.equal((await accepted.json()).item.additionalReceipts.length, 4);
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

test("editar el valor de una obligación pagada conserva la fecha y todos sus PDF", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const files = [supportFile(1), supportFile(2), supportFile(3)];
  const uploaded = await x.support.POST(uploadSupports(item.id, supportInput, files), context(item.id));
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const { item: paid } = await uploaded.json();
  assert.equal(paid.paidOn, supportInput.paidOn);
  assert.equal(paid.additionalReceipts.length, 2);

  const response = await x.item.PATCH(patchAmount(item.id, amountInput), context(item.id));
  assert.equal(response.status, 200, await response.clone().text());
  const corrected = { ...paid, amount: amountInput.amount };
  assert.deepEqual(await response.json(), { item: corrected });
  assert.deepEqual(await monthItems(x), [corrected]);
  assert.deepEqual(await amountEdits(x, item.id), [
    amountEditAudit(amountInput.requestId, "24780029", "34567809"),
  ]);

  const receiptIds = [undefined, ...paid.additionalReceipts.map(({ id }) => id)];
  for (const [index, receiptId] of receiptIds.entries()) {
    const downloaded = await x.support.GET(download(item.id, receiptId), context(item.id));
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), files[index].bytes);
  }

  const replay = await x.support.POST(uploadSupports(item.id, supportInput, files), context(item.id));
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: corrected });
});

test("editar el valor valida los centavos y mantiene pendiente la obligación sin pago", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const edit = (data, id = item.id) => x.item.PATCH(patchAmount(id, data), context(id));

  for (const fields of [
    { amount: 0 }, { amount: -1 }, { amount: 1.001 }, { amount: 1_000_000_000_000 },
    { amount: "1.01" }, { amount: null }, { expectedAmount: undefined },
    { expectedAmount: 1.001 }, { expectedAmount: String(item.amount) }, { requestId: "" },
    { paidOn: supportInput.paidOn }, { concept: "Cambio ajeno al valor" },
  ]) {
    const response = await edit({ ...amountInput, ...fields });
    assert.equal(response.status, 400, await response.clone().text());
  }
  assert.equal((await edit(amountInput, "id-invalido")).status, 400);
  const missing = await edit(amountInput, "c0363524-d6e4-425e-a529-43c3d787bd69");
  assert.equal(missing.status, 404, await missing.clone().text());
  assert.equal((await missing.json()).code, "NOT_FOUND");
  assert.deepEqual(await monthItems(x), [item]);
  assert.deepEqual(await amountEdits(x, item.id), []);

  const lowestAmount = 0.01;
  const response = await edit({ ...amountInput, amount: lowestAmount });
  assert.equal(response.status, 200, await response.clone().text());
  const corrected = { ...item, amount: lowestAmount, paidOn: null, receipt: null };
  assert.deepEqual(await response.json(), { item: corrected });
  assert.deepEqual(await monthItems(x), [corrected]);
  assert.deepEqual(await amountEdits(x, item.id), [
    amountEditAudit(amountInput.requestId, "24780029", "1"),
  ]);
});

test("editar el valor evita sobreescrituras simultáneas y registra una vez cada solicitud", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const edit = (data) => x.item.PATCH(patchAmount(item.id, data), context(item.id));
  const attempts = [
    { ...amountInput, requestId: "editar-obligacion-qa-a", amount: 100.01 },
    { ...amountInput, requestId: "editar-obligacion-qa-b", amount: 100.02 },
  ];
  const responses = await Promise.all(attempts.map(edit));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const winnerIndex = responses.findIndex(({ status }) => status === 200);
  const winner = attempts[winnerIndex];
  const winnerCents = winnerIndex === 0 ? "10001" : "10002";
  const corrected = { ...item, amount: winner.amount };
  assert.deepEqual(await responses[winnerIndex].json(), { item: corrected });
  assert.equal((await responses[1 - winnerIndex].json()).code, "STALE_AMOUNT");
  assert.deepEqual(await monthItems(x), [corrected]);

  const replay = await edit(winner);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: corrected });
  const conflict = await edit({ ...winner, amount: 100.03 });
  assert.equal(conflict.status, 409, await conflict.clone().text());
  assert.equal((await conflict.json()).code, "IDEMPOTENCY_CONFLICT");
  const firstAudit = amountEditAudit(winner.requestId, "24780029", winnerCents);
  assert.deepEqual(await amountEdits(x, item.id), [firstAudit]);

  const next = { requestId: "editar-obligacion-qa-c", amount: item.amount, expectedAmount: corrected.amount };
  const restored = await edit(next);
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.deepEqual(await restored.json(), { item });
  const earlyReplay = await edit(winner);
  assert.equal(earlyReplay.status, 200, await earlyReplay.clone().text());
  assert.deepEqual(await earlyReplay.json(), { item });
  assert.deepEqual(await monthItems(x), [item]);
  assert.deepEqual(await amountEdits(x, item.id), [
    firstAudit, amountEditAudit(next.requestId, winnerCents, "24780029"),
  ]);
});

test("editar el vencimiento de una obligación pagada conserva el importe, el pago y los PDF", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const files = [supportFile(1), supportFile(2), supportFile(3)];
  const uploaded = await x.support.POST(uploadSupports(item.id, supportInput, files.slice(0, 2)), context(item.id));
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const { item: paid } = await uploaded.json();
  assert.equal(paid.paidOn, supportInput.paidOn);
  assert.equal(paid.additionalReceipts.length, 1);

  const edit = (data) => x.dueDate.PATCH(patchDueDate(item.id, data), context(item.id));
  const response = await edit(dueDateInput);
  assert.equal(response.status, 200, await response.clone().text());
  const corrected = { ...paid, dueDate: dueDateInput.dueDate };
  assert.deepEqual(await response.json(), { item: corrected });
  assert.deepEqual(await monthItems(x), [corrected]);

  const amountResponse = await x.item.PATCH(patchAmount(item.id, amountInput), context(item.id));
  assert.equal(amountResponse.status, 200, await amountResponse.clone().text());
  const editedAmount = { ...corrected, amount: amountInput.amount };
  assert.deepEqual(await amountResponse.json(), { item: editedAmount });

  const added = await x.support.POST(
    uploadSupports(item.id, { requestId: "soporte-tras-editar-vencimiento-qa", paidOn: null }, files.slice(2)), context(item.id),
  );
  assert.equal(added.status, 201, await added.clone().text());
  const { item: updated } = await added.json();
  assert.equal(updated.additionalReceipts.length, 2);
  assert.deepEqual(updated, { ...editedAmount, additionalReceipts: [paid.additionalReceipts[0], updated.additionalReceipts[1]] });

  const replay = await edit(dueDateInput);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: updated });
  assert.deepEqual(await monthItems(x), [updated]);
  assert.deepEqual(await dueDateEdits(x, item.id), [
    dueDateEditAudit(dueDateInput.requestId, createInput.dueDate, dueDateInput.dueDate),
  ]);
  assert.deepEqual(await amountEdits(x, item.id), [
    amountEditAudit(amountInput.requestId, "24780029", "34567809"),
  ]);

  const receiptIds = [undefined, ...updated.additionalReceipts.map(({ id }) => id)];
  for (const [index, receiptId] of receiptIds.entries()) {
    const downloaded = await x.support.GET(download(item.id, receiptId), context(item.id));
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), files[index].bytes);
  }
});

test("editar el vencimiento valida ambas fechas y permite quitar y volver a asignar una fecha", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const edit = (data, id = item.id) => x.dueDate.PATCH(patchDueDate(id, data), context(id));
  for (const fields of [
    { dueDate: undefined }, { expectedDueDate: undefined }, { dueDate: "" }, { expectedDueDate: "" },
    { dueDate: "2026-02-29" }, { expectedDueDate: "2026-04-31" }, { dueDate: "2026-1-01" },
    { dueDate: "2026-11-28T00:00:00Z" }, { expectedDueDate: 20261128 },
    { requestId: "" }, { paidOn: supportInput.paidOn }, { amount: amountInput.amount },
  ]) {
    const response = await edit({ ...dueDateInput, ...fields });
    assert.equal(response.status, 400, await response.clone().text());
  }
  assert.equal((await edit(dueDateInput, "id-invalido")).status, 400);
  const missing = await edit(dueDateInput, "c0363524-d6e4-425e-a529-43c3d787bd69");
  assert.equal(missing.status, 404, await missing.clone().text());
  assert.equal((await missing.json()).code, "NOT_FOUND");
  assert.deepEqual(await monthItems(x), [item]);
  assert.deepEqual(await dueDateEdits(x, item.id), []);

  const transitions = [
    { requestId: "vencimiento-obligacion-qa-a", dueDate: null, expectedDueDate: item.dueDate },
    { requestId: "vencimiento-obligacion-qa-b", dueDate: "2028-02-29", expectedDueDate: null },
    { requestId: "vencimiento-obligacion-qa-c", dueDate: item.dueDate, expectedDueDate: "2028-02-29" },
  ];
  for (const change of transitions) {
    const response = await edit(change);
    assert.equal(response.status, 200, await response.clone().text());
    const corrected = { ...item, dueDate: change.dueDate };
    assert.deepEqual(await response.json(), { item: corrected });
    assert.deepEqual(await monthItems(x), [corrected]);
  }
  assert.deepEqual(await dueDateEdits(x, item.id), transitions.map(({ requestId, expectedDueDate, dueDate }) =>
    dueDateEditAudit(requestId, expectedDueDate, dueDate),
  ));
});

test("editar el vencimiento evita sobreescrituras simultáneas y conserva el historial al reintentar", async (t) => {
  const x = await setup(t);
  const item = await created(x, { ...createInput, dueDate: null });
  const edit = (data) => x.dueDate.PATCH(patchDueDate(item.id, data), context(item.id));
  const attempts = [
    { requestId: "vencimiento-obligacion-qa-a", dueDate: "2026-12-10", expectedDueDate: null },
    { requestId: "vencimiento-obligacion-qa-b", dueDate: "2026-12-11", expectedDueDate: null },
  ];
  const responses = await Promise.all(attempts.map(edit));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const winnerIndex = responses.findIndex(({ status }) => status === 200);
  const winner = attempts[winnerIndex];
  const corrected = { ...item, dueDate: winner.dueDate };
  assert.deepEqual(await responses[winnerIndex].json(), { item: corrected });
  assert.equal((await responses[1 - winnerIndex].json()).code, "STALE_DUE_DATE");

  const replay = await edit(winner);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: corrected });
  const conflict = await edit({ ...winner, dueDate: "2026-12-12" });
  assert.equal(conflict.status, 409, await conflict.clone().text());
  assert.equal((await conflict.json()).code, "IDEMPOTENCY_CONFLICT");

  const next = { requestId: "vencimiento-obligacion-qa-c", dueDate: null, expectedDueDate: winner.dueDate };
  const restored = await edit(next);
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.deepEqual(await restored.json(), { item });
  const olderReplay = await edit(winner);
  assert.equal(olderReplay.status, 200, await olderReplay.clone().text());
  assert.deepEqual(await olderReplay.json(), { item });
  assert.deepEqual(await monthItems(x), [item]);
  assert.deepEqual(await dueDateEdits(x, item.id), [
    dueDateEditAudit(winner.requestId, null, winner.dueDate),
    dueDateEditAudit(next.requestId, winner.dueDate, null),
  ]);
});

test("corregir la fecha de pago conserva el monto, el vencimiento y todos los PDF", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const files = [supportFile(1), supportFile(2), supportFile(3)];
  const attach = (data) => x.support.POST(uploadSupports(item.id, data, files), context(item.id));
  const uploaded = await attach(supportInput);
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const { item: paid } = await uploaded.json();
  assert.equal(paid.paidOn, supportInput.paidOn);
  assert.equal(paid.additionalReceipts.length, 2);

  const paymentRecord = () => x.pg.query(`
    SELECT "paidById", "paidByProfileId", "paidBy", "paidRecordedAt"::text, "supportRequestHash"
    FROM "MonthlyObligation" WHERE "id" = $1::uuid
  `, [item.id]);
  const { rows: originalPayment } = await paymentRecord();
  const response = await x.paymentDate.PATCH(patchPaymentDate(item.id, paymentDateInput), context(item.id));
  assert.equal(response.status, 200, await response.clone().text());
  const corrected = { ...paid, paidOn: paymentDateInput.paidOn };
  assert.deepEqual(await response.json(), { item: corrected });
  assert.deepEqual(await monthItems(x), [corrected]);
  assert.deepEqual(await monthItems(x, "2026-12"), []);
  assert.deepEqual((await paymentRecord()).rows, originalPayment);
  assert.deepEqual(await paymentDateEdits(x, item.id), [
    paymentDateEditAudit(paymentDateInput.requestId, supportInput.paidOn, paymentDateInput.paidOn),
  ]);

  const replay = await attach(supportInput);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: corrected });
  const changedReplay = await attach({ ...supportInput, paidOn: paymentDateInput.paidOn });
  assert.equal(changedReplay.status, 409, await changedReplay.clone().text());
  assert.equal((await changedReplay.json()).code, "IDEMPOTENCY_CONFLICT");
  assert.deepEqual(await monthItems(x), [corrected]);

  const receiptIds = [undefined, ...paid.additionalReceipts.map(({ id }) => id)];
  for (const [index, receiptId] of receiptIds.entries()) {
    const downloaded = await x.support.GET(download(item.id, receiptId), context(item.id));
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), files[index].bytes);
  }
});

test("corregir la fecha de pago exige una obligación pagada y una fecha válida hasta hoy", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const edit = (data, id = item.id) => x.paymentDate.PATCH(patchPaymentDate(id, data), context(id));

  const unpaid = await edit(paymentDateInput);
  assert.equal(unpaid.status, 409, await unpaid.clone().text());
  assert.equal((await unpaid.json()).code, "PAYMENT_REQUIRED");
  assert.deepEqual(await monthItems(x), [item]);
  assert.deepEqual(await paymentDateEdits(x, item.id), []);

  const uploaded = await x.support.POST(multipart(item.id, supportInput), context(item.id));
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const { item: paid } = await uploaded.json();
  for (const fields of [
    { paidOn: undefined }, { expectedPaidOn: undefined }, { paidOn: null }, { expectedPaidOn: null },
    { paidOn: "" }, { expectedPaidOn: "2026-11-31" }, { paidOn: "2026-02-29" }, { paidOn: "2026-11-3" },
    { paidOn: "2026-12-03" }, { paidOn: "2026-12-01T00:00:00Z" }, { expectedPaidOn: 20261201 },
    { requestId: "" }, { dueDate: item.dueDate }, { amount: item.amount },
  ]) {
    const response = await edit({ ...paymentDateInput, ...fields });
    assert.equal(response.status, 400, await response.clone().text());
  }
  assert.equal((await edit(paymentDateInput, "id-invalido")).status, 400);
  const missing = await edit(paymentDateInput, "c0363524-d6e4-425e-a529-43c3d787bd69");
  assert.equal(missing.status, 404, await missing.clone().text());
  assert.equal((await missing.json()).code, "NOT_FOUND");
  assert.deepEqual(await monthItems(x), [paid]);
  assert.deepEqual(await paymentDateEdits(x, item.id), []);

  const today = "2026-12-02";
  const response = await edit({ ...paymentDateInput, paidOn: today });
  assert.equal(response.status, 200, await response.clone().text());
  const corrected = { ...paid, paidOn: today };
  assert.deepEqual(await response.json(), { item: corrected });
  assert.deepEqual(await monthItems(x), [corrected]);
  assert.deepEqual(await paymentDateEdits(x, item.id), [
    paymentDateEditAudit(paymentDateInput.requestId, supportInput.paidOn, today),
  ]);
});

test("corregir la fecha de pago evita cambios simultáneos y registra una vez cada solicitud", async (t) => {
  const x = await setup(t);
  const item = await created(x);
  const uploaded = await x.support.POST(multipart(item.id, supportInput), context(item.id));
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const { item: paid } = await uploaded.json();
  const edit = (data) => x.paymentDate.PATCH(patchPaymentDate(item.id, data), context(item.id));
  const attempts = [
    { ...paymentDateInput, requestId: "fecha-pago-obligacion-qa-a", paidOn: "2026-11-29" },
    { ...paymentDateInput, requestId: "fecha-pago-obligacion-qa-b", paidOn: "2026-11-30" },
  ];
  const responses = await Promise.all(attempts.map(edit));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const winnerIndex = responses.findIndex(({ status }) => status === 200);
  const winner = attempts[winnerIndex];
  const corrected = { ...paid, paidOn: winner.paidOn };
  assert.deepEqual(await responses[winnerIndex].json(), { item: corrected });
  assert.equal((await responses[1 - winnerIndex].json()).code, "STALE_PAYMENT_DATE");

  const replay = await edit(winner);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: corrected });
  const conflict = await edit({ ...winner, paidOn: "2026-12-02" });
  assert.equal(conflict.status, 409, await conflict.clone().text());
  assert.equal((await conflict.json()).code, "IDEMPOTENCY_CONFLICT");

  const next = { requestId: "fecha-pago-obligacion-qa-c", paidOn: paid.paidOn, expectedPaidOn: winner.paidOn };
  const restored = await edit(next);
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.deepEqual(await restored.json(), { item: paid });
  const olderReplay = await edit(winner);
  assert.equal(olderReplay.status, 200, await olderReplay.clone().text());
  assert.deepEqual(await olderReplay.json(), { item: paid });
  assert.deepEqual(await monthItems(x), [paid]);
  assert.deepEqual(await paymentDateEdits(x, item.id), [
    paymentDateEditAudit(winner.requestId, paid.paidOn, winner.paidOn),
    paymentDateEditAudit(next.requestId, winner.paidOn, paid.paidOn),
  ]);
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
    assert.equal((await x.item.PATCH(patchAmount(id, amountInput), context(id))).status, expected);
    assert.equal((await x.dueDate.PATCH(patchDueDate(id, dueDateInput), context(id))).status, expected);
    assert.equal((await x.paymentDate.PATCH(patchPaymentDate(id, paymentDateInput), context(id))).status, expected);
    assert.equal((await x.catalogue.POST(postCategory({ requestId: "concepto-qa-001", label: "Servicio QA" }))).status, expected);
    assert.equal((await x.catalogue.PATCH(patchName(change))).status, expected);
    assert.equal((await x.catalogue.PATCH(patchName({ id: change.id, version: 0, active: false }))).status, expected);
    assert.equal((await x.supports.GET(downloadSupports())).status, expected);
    assert.equal((await x.support.GET(download(id), context(id))).status, expected);
    assert.equal((await x.support.GET(download(id, "1ae4c19d-9ce3-4be0-8afe-c2437eb6eec1"), context(id))).status, expected);
    assert.equal((await x.support.POST(multipart(id, supportInput), context(id))).status, expected);
  }
  const x = monthlyObligationRoutes(unexpectedQuery);
  assert.equal((await x.month.POST(json(createInput, "https://otro.test"))).status, 403);
  const amountOrigin = await x.item.PATCH(patchAmount(id, amountInput, "https://otro.test"), context(id));
  assert.equal(amountOrigin.status, 403);
  assert.equal((await amountOrigin.json()).code, "FORBIDDEN_ORIGIN");
  const dueDateOrigin = await x.dueDate.PATCH(patchDueDate(id, dueDateInput, "https://otro.test"), context(id));
  assert.equal(dueDateOrigin.status, 403);
  assert.equal((await dueDateOrigin.json()).code, "FORBIDDEN_ORIGIN");
  const paymentDateOrigin = await x.paymentDate.PATCH(patchPaymentDate(id, paymentDateInput, "https://otro.test"), context(id));
  assert.equal(paymentDateOrigin.status, 403);
  assert.equal((await paymentDateOrigin.json()).code, "FORBIDDEN_ORIGIN");
  assert.equal((await x.catalogue.POST(postCategory({ requestId: "concepto-qa-001", label: "Servicio QA" }, "https://otro.test"))).status, 403);
  assert.equal((await x.catalogue.PATCH(patchName(change, "https://otro.test"))).status, 403);
  assert.equal((await x.support.POST(multipart(id, supportInput, pdf, "https://otro.test"), context(id))).status, 403);
});

test("la edición persiste entre meses y conserva el nombre y el soporte del registro anterior", async (t) => {
  const x = await setup(t);
  const selected = x.categories.find(category => category.id === "nomina-1");
  const originalInput = { ...createInput, category: selected.id, concept: "" };
  const original = await created(x, originalInput);
  const duplicateInput = { ...originalInput, requestId: "obligacion-qa-catalogo-duplicada" };
  await assertDuplicateObligation(await x.month.POST(json(duplicateInput)));
  const support = await x.support.POST(multipart(original.id, supportInput), context(original.id));
  assert.equal(support.status, 201, await support.clone().text());
  const paid = (await support.json()).item;
  const change = { id: selected.id, label: "Primera quincena de nómina", version: 0 };
  const expected = { ...change, version: 1, active: true };

  const saved = await x.catalogue.PATCH(patchName(change));
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(await saved.json(), { category: expected });
  await x.applySchemaAgain();

  const november = await monthView(x);
  assert.deepEqual(november.items, [paid]);
  assert.equal(november.items[0].concept, selected.label);
  assert.equal(x.obligationConceptLabel(november.items[0], november.categories), change.label);
  assert.deepEqual(november.categories, x.categories.map(
    category => category.id === selected.id ? expected : { ...category, version: 0, active: true },
  ));
  const registered = x.registeredObligationConcepts(november.items, november.categories);
  assert.equal(registered(selected.id, change.label), true);
  assert.equal(registered(null, "PRIMERA QUINCENA DE NOMINA"), true);
  const available = november.categories.find(category => category.id === "nomina-2");
  assert.equal(registered(available.id, available.label), false);
  await assertDuplicateObligation(await x.month.POST(json(duplicateInput)));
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
    { active: false }, { unrelated: true },
  ]) {
    const response = await x.catalogue.PATCH(patchName({ ...change, ...invalid }));
    assert.equal(response.status, 400, await response.clone().text());
  }
  assert.deepEqual((await monthView(x)).categories[0], { ...selected, version: 0, active: true });

  const edits = [change, { ...change, label: "Retención mensual" }];
  const simultaneous = await Promise.all(edits.map(edit => x.catalogue.PATCH(patchName(edit))));
  assert.deepEqual(simultaneous.map(response => response.status).sort(), [200, 409]);
  const winningIndex = simultaneous.findIndex(response => response.status === 200);
  const winner = edits[winningIndex];
  const expected = { ...winner, version: 1, active: true };
  assert.deepEqual(await simultaneous[winningIndex].json(), { category: expected });
  assert.equal((await simultaneous[1 - winningIndex].json()).code, "STALE_VERSION");

  const replay = await x.catalogue.PATCH(patchName(winner));
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { category: expected });
  assert.deepEqual((await monthView(x)).categories[0], expected);

  const next = await x.catalogue.PATCH(patchName({ ...change, label: "Retención ajustada", version: 1 }));
  assert.equal(next.status, 200, await next.clone().text());
  assert.deepEqual(await next.json(), { category: { id: selected.id, label: "Retención ajustada", version: 2, active: true } });
  assert.equal((await x.catalogue.PATCH(patchName(winner))).status, 409);
});

test("un concepto agregado se puede renombrar, retirar y restaurar sin perder el pago ni su soporte", async (t) => {
  const x = await setup(t);
  const input = { requestId: "concepto-qa-001", label: "Servicios compartidos" };
  for (const invalid of [{ requestId: "" }, { label: "  " }, { label: "X".repeat(161) }, { active: false }]) {
    const response = await x.catalogue.POST(postCategory({ ...input, ...invalid }));
    assert.equal(response.status, 400, await response.clone().text());
  }
  const writes = await Promise.all([x.catalogue.POST(postCategory(input)), x.catalogue.POST(postCategory(input))]);
  assert.deepEqual(writes.map(response => response.status).sort(), [200, 201]);
  const [first, replayed] = await Promise.all(writes.map(async response => (await response.json()).category));
  assert.deepEqual(first, replayed);
  assert.ok(first.id);
  assert.ok(!x.categories.some(category => category.id === first.id));
  assert.equal(first.label, input.label);
  assert.equal(first.active, true);
  assert.equal((await monthView(x)).categories.filter(category => category.id === first.id).length, 1);
  assert.equal((await x.catalogue.POST(postCategory({ ...input, label: "Otra etiqueta" }))).status, 409);

  const originalInput = { ...createInput, category: first.id, concept: "" };
  const original = await created(x, originalInput);
  const support = await x.support.POST(multipart(original.id, supportInput), context(original.id));
  assert.equal(support.status, 201, await support.clone().text());
  const paid = (await support.json()).item;
  const label = "Servicios administrativos";
  const renamed = await x.catalogue.PATCH(patchName({ id: first.id, version: first.version, label }));
  assert.equal(renamed.status, 200, await renamed.clone().text());
  const current = (await renamed.json()).category;
  assert.equal(current.label, label);
  assert.equal(current.id, first.id);

  const retirement = { id: first.id, version: current.version, active: false };
  const archived = await x.catalogue.PATCH(patchName(retirement));
  assert.equal(archived.status, 200, await archived.clone().text());
  const retired = (await archived.json()).category;
  assert.deepEqual(retired, { ...current, active: false, version: current.version + 1 });
  assert.deepEqual(await (await x.catalogue.PATCH(patchName(retirement))).json(), { category: retired });
  assert.deepEqual(await (await x.catalogue.POST(postCategory(input))).json(), { category: retired });
  await x.applySchemaAgain();
  const { items, categories } = await monthView(x);
  assert.deepEqual(items, [paid]);
  assert.deepEqual(categories.find(category => category.id === first.id), retired);
  assert.equal(x.obligationConceptLabel(items[0], categories), label);
  assert.equal(items[0].concept, input.label);
  const receipt = await x.support.GET(download(original.id), context(original.id));
  assert.equal(receipt.status, 200);
  assert.deepEqual(Buffer.from(await receipt.arrayBuffer()), pdf);

  const newerInput = { ...originalInput, requestId: "obligacion-qa-activacion", month: "2026-12" };
  const blocked = await x.month.POST(json(newerInput));
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "CATEGORY_INACTIVE");
  assert.deepEqual(await monthItems(x, "2026-12"), []);
  const replay = await x.month.POST(json(originalInput));
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: paid });
  assert.equal((await x.month.POST(json({ ...originalInput, amount: originalInput.amount + 1 }))).status, 409);

  assert.equal((await x.catalogue.PATCH(patchName({ ...retirement, active: true }))).status, 409);
  const restored = await x.catalogue.PATCH(patchName({ id: retired.id, version: retired.version, active: true }));
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.deepEqual(await restored.json(), { category: { ...retired, active: true, version: retired.version + 1 } });
  const newer = await created(x, newerInput);
  assert.equal(newer.concept, label);
  assert.equal(newer.category, first.id);
});

test("una etiqueta de Canon sede 1 editada antes de la migración aparece en su obligación registrada", async (t) => {
  const id = "734c1542-d6f1-4f2b-93c3-ffbe95e6933b";
  const category = "canon-sede-1";
  const label = "Arriendo sede 1";
  const snapshot = "Canon sede 1";
  const previousInput = { ...createInput, category, concept: "" };
  const amountCents = Math.round(previousInput.amount * 100);
  const hash = value => createHash("sha256").update(value).digest("hex");
  const receiptHash = hash(pdf);
  const requestHash = hash(JSON.stringify({
    month: previousInput.month, category, concept: snapshot, amountCents, dueDate: previousInput.dueDate,
  }));
  const supportHash = hash(JSON.stringify({ id, paidOn: supportInput.paidOn, filename, sha256: receiptHash }));

  const x = await setup(t, async (pg, migration) => {
    // The legacy schema stored the PDF on the obligation and only supported catalogue overrides.
    const legacySchemaEnd = migration.indexOf('CREATE TABLE IF NOT EXISTS "MonthlyObligationAdditionalReceipt"');
    assert.ok(legacySchemaEnd > 0);
    await pg.exec(migration.slice(0, legacySchemaEnd) + `
      CREATE TABLE "MonthlyObligationCategoryName" (
        "id" TEXT PRIMARY KEY,
        "label" VARCHAR(160) NOT NULL CHECK (length(btrim("label")) > 0),
        "version" INTEGER NOT NULL CHECK ("version" > 0),
        "updatedById" INTEGER NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      COMMIT;
    `);
    await pg.query(`
      INSERT INTO "MonthlyObligation" (
        "id", "month", "category", "concept", "amountCents", "dueDate", "createRequestId", "createRequestHash",
        "createdById", "createdByProfileId", "createdBy", "paidOn", "supportRequestId", "supportRequestHash",
        "receiptFilename", "receiptSize", "receiptSha256", "receiptBytes",
        "paidById", "paidByProfileId", "paidBy", "paidRecordedAt"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Administración QA',
        $11, $12, $13, $14, $15, $16, $17, $9, $10, 'Administración QA', NOW())
    `, [id, previousInput.month, category, snapshot, amountCents, previousInput.dueDate,
      previousInput.requestId, requestHash, admin.id, admin.perfilId, supportInput.paidOn, supportInput.requestId,
      supportHash, filename, pdf.byteLength, receiptHash, pdf]);
    await pg.query(`
      INSERT INTO "MonthlyObligationCategoryName" ("id", "label", "version", "updatedById") VALUES ($1, $2, 3, $3)
    `, [category, label, admin.id]);
  });

  const { items, categories } = await monthView(x);
  assert.deepEqual(categories.find(item => item.id === category), { id: category, label, version: 3, active: true });
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], {
    id, category, month: previousInput.month, concept: snapshot, amount: previousInput.amount, dueDate: previousInput.dueDate,
    paidOn: supportInput.paidOn, receipt: { filename, size: pdf.byteLength },
  });
  assert.equal(x.obligationConceptLabel(items[0], categories), label);
  const replay = await x.month.POST(json(previousInput));
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { item: items[0] });
  await x.applySchemaAgain();
  assert.deepEqual(await monthView(x), { items, categories });
  const support = await x.support.GET(download(id), context(id));
  assert.equal(support.status, 200);
  assert.deepEqual(Buffer.from(await support.arrayBuffer()), pdf);

  const untouched = categories.find(item => item.id === "canon-sede-2");
  assert.equal(untouched.version, 0);
  const retireDefault = await x.catalogue.PATCH(patchName({ id: untouched.id, version: 0, active: false }));
  assert.equal(retireDefault.status, 200, await retireDefault.clone().text());
  assert.deepEqual(await retireDefault.json(), { category: { ...untouched, active: false, version: 1 } });
  assert.deepEqual(await monthItems(x), items);

  const extra = supportFile(2);
  const added = await x.support.POST(uploadSupports(id, { requestId: "soporte-legado-qa-002", paidOn: null }, [extra]), context(id));
  assert.equal(added.status, 201, await added.clone().text());
  const { item: withExtra } = await added.json();
  assert.equal(withExtra.paidOn, supportInput.paidOn);
  assert.deepEqual(withExtra.receipt, items[0].receipt);
  assert.equal(withExtra.additionalReceipts.length, 1);
  const originalAfterAppend = await x.support.GET(download(id), context(id));
  assert.deepEqual(Buffer.from(await originalAfterAppend.arrayBuffer()), pdf);
});
