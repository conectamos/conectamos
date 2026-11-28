import test from "node:test";
import assert from "node:assert/strict";
import { modules } from "./invoice-payments-test-helpers.mjs";
const load = () => modules({}, { mocks: { "server-only": {} } }).load("lib/crm-http.ts");
const id = "11111111-1111-4111-8111-111111111111";

test("CRM bloquea escrituras cross-origin incluso con sesión y permite su origen", () => {
  const { assertCrmOrigin } = load();
  const request = (origin, site = "same-origin") => new Request("https://conectamos.test/api/crm", { method: "POST", headers: { origin, "sec-fetch-site": site } });
  assert.doesNotThrow(() => assertCrmOrigin(request("https://conectamos.test")));
  assert.throws(() => assertCrmOrigin(request("https://otro.test")), e => e.status === 403);
  assert.throws(() => assertCrmOrigin(request("https://conectamos.test", "cross-site")), e => e.status === 403);
  assert.throws(() => assertCrmOrigin(new Request("https://conectamos.test/api/crm")), e => e.status === 403);
});
test("CRM limita bytes reales aunque Content-Length sea omitido o falso", async () => {
  const { readCrmBody, readCrmJson } = load();
  await assert.rejects(readCrmBody(new Request("https://app.test", { method: "POST", body: "123456" }), 5), e => e.status === 413);
  await assert.rejects(readCrmBody(new Request("https://app.test", { method: "POST", body: "1", headers: { "content-length": "100" } }), 5), e => e.status === 413);
  await assert.rejects(readCrmJson(new Request("https://app.test", { method: "POST", body: "[]", headers: { "content-type": "application/json" } })), /Solicitud inválida/);
});
test("multipart valida contenido real y admite texto y PDF sin exponer IDs del proveedor", async () => {
  const { readCrmReply } = load();
  const form = () => { const f = new FormData(); f.set("requestId", id); f.set("version", "1"); return f; };
  const f = form(); f.set("text", "Hola");
  assert.deepEqual(await readCrmReply(new Request("https://app.test", { method: "POST", body: f })), { requestId: id, version: 1, text: "Hola" });
  const pdf = form(); pdf.set("file", new Blob(["%PDF-1.4\nQA\n%%EOF"], { type: "application/pdf" }), "documento.pdf");
  const result = await readCrmReply(new Request("https://app.test", { method: "POST", body: pdf }));
  assert.equal(result.attachment.kind, "document"); assert.equal(result.attachment.sha256.length, 64);
  const invalid = form(); invalid.set("file", new Blob(["<script>alert(1)</script>"], { type: "image/png" }), "foto.png");
  await assert.rejects(readCrmReply(new Request("https://app.test", { method: "POST", body: invalid })), e => e.status === 415);
  const duplicated = form(); duplicated.append("requestId", id); duplicated.set("text", "Hola");
  await assert.rejects(readCrmReply(new Request("https://app.test", { method: "POST", body: duplicated })), /repetidos/);
});
test("errores desconocidos no revelan SQL, mensajes ni secretos y todas las respuestas son privadas", async () => {
  const { crmHttpError, crmJson } = load();
  const r = crmHttpError(new Error("secret SQL token=private"));
  assert.equal(r.status, 500); assert.doesNotMatch(await r.text(), /secret|SQL|token=private/);
  assert.match(crmJson({}).headers.get("cache-control"), /private, no-store/);
});
