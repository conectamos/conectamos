import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("la regla fiscal fija producto y tarifa en cada línea", async () => {
  const siigoSource = await readFile(
    new URL("../lib/siigo.ts", import.meta.url),
    "utf8",
  );
  const sedesSource = await readFile(
    new URL("../app/dashboard/sedes/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(siigoSource, /code: codigoSiigo\.trim\(\)/);
  assert.match(siigoSource, /impuesto\.percentage !== regla\.porcentaje/);
  assert.doesNotMatch(siigoSource, /applianceItemCode|buildSyntheticImei|exemptItemLimit|maxInvoiceTotal/);
  assert.match(sedesSource, /regla fiscal de cada categoría/);
});

test("reporte identifica producto 002 con IVA 19 sin modificar Siigo", async () => {
  const siigoSource = await readFile(
    new URL("../lib/siigo.ts", import.meta.url),
    "utf8",
  );
  const routeSource = await readFile(
    new URL(
      "../app/api/facturador/siigo/reporte/electrodomesticos/route.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const workspaceSource = await readFile(
    new URL("../app/facturador/registros/workspace.tsx", import.meta.url),
    "utf8",
  );

  assert.match(siigoSource, /code === "002"/);
  assert.match(siigoSource, /isVat19Tax\(tax, vat19TaxIds\)/);
  assert.match(siigoSource, /response\.status === 429/);
  assert.match(siigoSource, /await wait\(retryAfterMs\)/);
  assert.match(siigoSource, /await wait\(500\)/);
  assert.doesNotMatch(
    siigoSource,
    /const \[invoices, creditNotes, taxes\] = await Promise\.all/,
  );
  assert.match(routeSource, /export async function GET/);
  assert.doesNotMatch(routeSource, /export async function (POST|PUT|PATCH|DELETE)/);
  assert.match(routeSource, /puedeConsultarReporteSiigo/);
  assert.match(
    workspaceSource,
    /\/api\/facturador\/siigo\/reporte\/electrodomesticos/,
  );
});
