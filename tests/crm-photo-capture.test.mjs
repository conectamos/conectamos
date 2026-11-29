import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createJiti } from "jiti";
import { adapter, admin, advisor, fixture, other, root } from "./crm-test-helpers.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { captureToken, createCrmPhotoCaptureStore } = await jiti.import("../lib/crm-photo-capture.ts");
const schema = readFileSync(path.join(root, "scripts/apply-crm-photo-capture-schema.sql"), "utf8");
const photo = { mimeType: "image/png", bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2uoAAAAASUVORK5CYII=", "base64") };

async function arrange(t) {
  const f = await fixture(t);
  await f.db.exec(schema);
  await f.db.exec(schema);
  await f.store.setAdvisor(admin, { profileId: advisor.profileId, enabled: true });
  await f.store.setAdvisor(admin, { profileId: other.profileId, enabled: true });
  await f.ingest([f.inbound()]);
  const [chat] = (await f.list()).conversations;
  await f.act(admin, chat.id, "assign", { profileId: advisor.profileId });
  return { f, capture: createCrmPhotoCaptureStore(adapter(f.db), f.now), target: { kind: "conversation", targetId: chat.id } };
}

test("la captura se guarda como borrador privado, autentica el token y repite el mismo UUID sin otra foto", async t => {
  const { f, capture, target } = await arrange(t);
  await assert.rejects(capture.create(other, target), { status: 404 });
  const link = await capture.create(advisor, target);
  assert.equal(captureToken(`Bearer ${link.token}`), link.token);
  assert.throws(() => captureToken(`Bearer ${link.token}/`), { status: 403 });
  const stored = (await f.db.query('SELECT "tokenHash","sessionHash" FROM "CrmPhotoCapture"')).rows[0];
  assert.match(stored.tokenHash, /^[a-f0-9]{64}$/);
  assert.notEqual(stored.tokenHash, link.token);
  assert.notEqual(stored.sessionHash, advisor.sessionKey);
  const attempt = randomUUID();
  assert.deepEqual(await capture.upload(link.token, attempt, photo), { count: 1 });
  assert.deepEqual(await capture.upload(link.token, attempt, photo), { count: 1 });
  await assert.rejects(capture.upload(link.token, randomUUID(), { ...photo, mimeType: "image/gif" }), { status: 415 });
  await assert.rejects(capture.upload(link.token, randomUUID(), { ...photo, bytes: new Uint8Array(5 * 1024 * 1024 + 1) }), { status: 413 });
  const [saved] = await capture.list(advisor, target);
  assert.equal(saved.mimeType, "image/png");
  assert.deepEqual(Buffer.from((await capture.photo(advisor, saved.id)).bytes), photo.bytes);
  await assert.rejects(capture.photo(admin, saved.id), { status: 404 });
  assert.equal((await f.store.detail(advisor, target.targetId)).messages.length, 1);
});

test("renovar el QR, superar el límite, reasignar o cerrar sesión impide cargas indebidas", async t => {
  const { f, capture, target } = await arrange(t);
  const old = await capture.create(advisor, target);
  const active = await capture.create(advisor, target);
  await assert.rejects(capture.authorizeUpload(old.token), { status: 410 });
  for (let number = 1; number <= 6; number++) {
    assert.deepEqual(await capture.upload(active.token, randomUUID(), photo), { count: number });
  }
  await assert.rejects(capture.upload(active.token, randomUUID(), photo), { code: "CAPTURE_LIMIT_REACHED" });
  const [saved] = await capture.list(advisor, target);
  await f.act(admin, target.targetId, "assign", { profileId: other.profileId });
  await assert.rejects(capture.authorizeUpload(active.token), { status: 403, code: "CAPTURE_SCOPE_CHANGED" });
  assert.deepEqual(await capture.list(other, target), []);
  await assert.rejects(capture.photo(advisor, saved.id), { status: 404 });
  const next = await capture.create(other, target);
  await f.db.query('UPDATE "PerfilVendedor" SET "activeSessionKey"=$2 WHERE id=$1', [other.profileId, "replacement-session"]);
  await assert.rejects(capture.authorizeUpload(next.token), { status: 403 });
});

test("el QR vence a los diez minutos y las fotos borrador dejan de estar disponibles a las 24 horas", async t => {
  const { f, capture, target } = await arrange(t);
  const link = await capture.create(advisor, target);
  await capture.upload(link.token, randomUUID(), photo);
  f.advance(10 * 60_000);
  await assert.rejects(capture.authorizeUpload(link.token), { status: 410 });
  assert.equal((await capture.list(advisor, target)).length, 1);
  f.advance(24 * 60 * 60_000);
  await f.refreshSessions();
  assert.deepEqual(await capture.list(advisor, target), []);
  await capture.create(advisor, target);
  assert.equal((await f.db.query('SELECT COUNT(*)::integer count FROM "CrmCapturedPhoto"')).rows[0].count, 0);
});

test("las fotos de grupo pertenecen a su canal y perfil incluso si cambia la cuenta configurada", async t => {
  const { capture } = await arrange(t);
  const target = { kind: "group", targetId: "grupo-captura-fixture" };
  const settings = {
    CRM_WHATSAPP_GROUPS_WABA_ID: "33000000000002", CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID: "22000000000002",
    CRM_WHATSAPP_GROUPS_GROUP_ID: target.targetId, CRM_WHATSAPP_GROUPS_NAME: "Grupo de prueba",
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const groupLink = await capture.create(advisor, target);
  await capture.upload(groupLink.token, randomUUID(), photo);
  const [saved] = await capture.list(advisor, target);
  assert.equal(saved.size, photo.bytes.length);
  assert.deepEqual(await capture.list(other, target), []);
  process.env.CRM_WHATSAPP_GROUPS_WABA_ID = "33000000000003";
  await assert.rejects(capture.authorizeUpload(groupLink.token), { code: "CAPTURE_SCOPE_CHANGED" });
  assert.deepEqual(await capture.list(advisor, target), []);
  await assert.rejects(capture.photo(advisor, saved.id), { status: 404 });
});

test("el borrado de una conversación elimina sus fotos temporales y revoca el QR", async t => {
  const { f, capture, target } = await arrange(t);
  const link = await capture.create(advisor, target);
  await capture.upload(link.token, randomUUID(), photo);
  const { conversation } = await f.store.detail(admin, target.targetId);
  await f.store.deleteConversation(admin, target.targetId, { version: conversation.version, requestId: randomUUID(), confirmation: "ELIMINAR" });
  assert.equal((await f.db.query('SELECT COUNT(*)::integer count FROM "CrmCapturedPhoto"')).rows[0].count, 0);
  await assert.rejects(capture.authorizeUpload(link.token), { status: 403 });
});
