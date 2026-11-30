import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createJiti } from "jiti";
import { adapter, fixture, root } from "./crm-test-helpers.mjs";
import { verifyCrmInternalSchema } from "../scripts/verify-crm-internal-schema.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createCrmInternalStore } = await jiti.import("../lib/crm-internal-storage.ts");
const { crmInternalSession, canAccessCrmInternal, publicCrmInternalActor } = await jiti.import("../lib/crm-internal-access.ts");
const { readCrmInternalUpload } = await jiti.import("../lib/crm-internal-media.ts");
const { CRM_INTERNAL_STICKERS } = await jiti.import("../lib/crm-internal-stickers.ts");
const migration = readFileSync(path.join(root, "scripts/apply-crm-internal-schema.sql"), "utf8");
const rawSeller = { id: 2, sedeId: 1, perfilId: 10, perfilTipo: "VENDEDOR", perfilNombre: "Asesor A", sessionKey: "advisor-a-session", rolNombre: "ADMIN" };
const seller = crmInternalSession(rawSeller);
const supervisor = crmInternalSession({ ...rawSeller, perfilId: 15, perfilTipo: "SUPERVISOR_TIENDA", perfilNombre: "Supervisora", sessionKey: "supervisor-session" });
const other = crmInternalSession({ ...rawSeller, perfilId: 11, sessionKey: "advisor-b-session" });
const remote = crmInternalSession({ ...rawSeller, id: 3, sedeId: 2, perfilId: 16, sessionKey: "remote-session" });
const administrator = crmInternalSession({ ...rawSeller, id: 1, perfilId: 13, perfilTipo: "ADMINISTRADOR", sessionKey: "admin-profile-session" });
const auditor = crmInternalSession({ ...rawSeller, id: 3, sedeId: 2, perfilId: 14, perfilTipo: "AUDITOR", sessionKey: "auditor-profile-session" });
const warehouse = crmInternalSession({ ...rawSeller, id: 4, sedeId: 3, perfilId: 18, perfilTipo: "BODEGA", sessionKey: "warehouse-session" });
const billing = crmInternalSession({ ...rawSeller, perfilId: 12, perfilTipo: "FACTURADOR", sessionKey: "facturador-session" });
const support = crmInternalSession({ ...rawSeller, perfilId: 19, perfilTipo: "APOYO_OPERATIVO", sessionKey: "support-session" });

async function setup(t) {
  const f = await fixture(t);
  await f.db.exec(`INSERT INTO "PerfilVendedor"(id,nombre,tipo,activo,"activeSessionKey","activeSessionLastSeenAt") VALUES
    (15,'Supervisora','SUPERVISOR_TIENDA',true,'supervisor-session','2026-11-28T15:00:00Z'),
    (16,'Vendedor de otra sede','VENDEDOR',true,'remote-session','2026-11-28T15:00:00Z'),
    (17,'Vendedor retirado','VENDEDOR',false,null,null),
    (18,'Bodega','BODEGA',true,'warehouse-session','2026-11-28T15:00:00Z'),
    (19,'Apoyo','APOYO_OPERATIVO',true,'support-session','2026-11-28T15:00:00Z');
    INSERT INTO "PerfilVendedor"(id,nombre,tipo,activo,"eliminadoEn") VALUES
      (20,'Auditor eliminado','AUDITOR',true,'2026-11-28T15:00:00Z');
    INSERT INTO "Sede"(id,nombre) VALUES(3,'BODEGA PRINCIPAL');
    INSERT INTO "Usuario"(id,nombre,"sedeId","rolId") VALUES(4,'Cuenta de bodega',3,2);
    INSERT INTO "PerfilVendedorSede"("perfilVendedorId","sedeId") VALUES(15,1),(16,2),(17,1),(18,3),(19,1);`);
  await f.db.exec(migration);
  return { ...f, internal: createCrmInternalStore(adapter(f.db), f.now) };
}

test("the directory admits every active profile across sites and keeps each history private", async t => {
  const { db, internal } = await setup(t);
  for (const perfilTipo of ["ADMINISTRADOR", "AUDITOR", "BODEGA", "FACTURADOR", "SUPERVISOR_TIENDA", "VENDEDOR", "APOYO_OPERATIVO"]) {
    assert.equal(canAccessCrmInternal({ ...rawSeller, perfilTipo }), true);
  }
  assert.equal(canAccessCrmInternal({ ...rawSeller, perfilId: null }), false);
  assert.equal(canAccessCrmInternal({ ...rawSeller, sessionKey: null }), false);
  assert.deepEqual(publicCrmInternalActor(rawSeller), { profileId: 10, role: "seller", name: "Asesor A" });
  const directory = (await internal.peers(supervisor)).sort((a, b) => a.id - b.id);
  assert.deepEqual(directory.map(p => [p.id, p.role, p.sites]), [
    [10, "seller", ["Central"]], [11, "seller", ["Central"]], [12, "billing", ["Central"]],
    [13, "admin", []], [14, "auditor", []], [16, "seller", ["Otra sede"]],
    [18, "warehouse", ["BODEGA PRINCIPAL"]], [19, "support", ["Central"]],
  ]);

  for (const id of [15, 17, 20, 999]) {
    await assert.rejects(internal.send(supervisor, id, "Destinatario no disponible", randomUUID()), { status: 404 });
  }
  const sentAcrossSites = await internal.send(seller, 16, "Consulta entre vendedores de distintas sedes", randomUUID());
  assert.deepEqual((await internal.detail(remote, 10)).messages, [sentAcrossSites]);
  const stages = [auditor, warehouse, billing, support, administrator];
  for (let index = 0; index < stages.length - 1; index++) {
    const author = stages[index], recipient = stages[index + 1];
    const sent = await internal.send(author, recipient.profileId, "Consulta del equipo", randomUUID());
    assert.deepEqual((await internal.detail(recipient, author.profileId)).messages, [sent]);
  }
  const sent = await internal.send(supervisor, 10, "Mensaje privado", randomUUID());
  assert.deepEqual((await internal.detail(other, 15)).messages, []);
  assert.deepEqual((await internal.detail(administrator, 10)).messages, []);
  await assert.rejects(internal.detail(administrator, 10, sent.id), { status: 404 });
  await assert.rejects(internal.detail(other, 15, sent.id), { status: 404 });
  await assert.rejects(internal.markRead(other, 15, sent.id), { status: 404 });
  assert.deepEqual(await internal.summary(other), { unreadCount: 0, receivedCount: 0 });

  await db.query(`DELETE FROM "PerfilVendedorSede" WHERE "perfilVendedorId"=$1 AND "sedeId"=1`, [seller.profileId]);
  await assert.rejects(internal.detail(seller, 15), { status: 403 });
  assert.deepEqual((await internal.detail(supervisor, 10)).messages, [sent]);
  await db.query(`UPDATE "PerfilVendedor" SET activo=false WHERE id=10`);
  await assert.rejects(internal.detail(supervisor, 10), { status: 404 });
  assert.equal((await db.query(`SELECT count(*)::int AS count FROM "CrmInternalMessage" WHERE id=$1`, [sent.id])).rows[0].count, 1);

  await db.query(`UPDATE "Sede" SET nombre='Sucursal' WHERE id=3`);
  await assert.rejects(internal.summary(warehouse), { status: 403 });

  await db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='replaced' WHERE id=15`);
  await assert.rejects(internal.summary(supervisor), { status: 401 });
});

test("retries do not duplicate messages and reading marks only earlier messages received from that peer", async t => {
  const { db, internal } = await setup(t);
  const requestId = randomUUID();
  const [sent, retry] = await Promise.all([
    internal.send(supervisor, 10, "Primera consulta", requestId),
    internal.send(supervisor, 10, "Primera consulta", requestId),
  ]);
  assert.deepEqual(retry, sent);
  await assert.rejects(internal.send(supervisor, 11, "Primera consulta", requestId), { status: 409 });
  await assert.rejects(internal.send(supervisor, 10, "Texto distinto", requestId), { status: 409 });
  const reply = await internal.send(seller, 15, "Respuesta del vendedor", randomUUID());
  const newer = await internal.send(supervisor, 10, "Segunda consulta", randomUUID());
  assert.equal((await internal.peers(seller))[0].lastMessage.text, newer.text);
  assert.deepEqual(await internal.summary(seller), { unreadCount: 2, receivedCount: 2 });

  await assert.rejects(internal.markRead(seller, 15, reply.id), { status: 404 });
  await internal.markRead(seller, 15, sent.id);
  const { messages } = await internal.detail(supervisor, 10);
  assert.deepEqual(messages.map(m => m.id), [sent.id, reply.id, newer.id]);
  assert.ok(messages[0].readAt);
  assert.equal(messages[2].readAt, null);
  assert.deepEqual(await internal.summary(seller), { unreadCount: 1, receivedCount: 2 });
  assert.deepEqual(await internal.summary(supervisor), { unreadCount: 1, receivedCount: 1 });

  await db.exec(migration);
  await verifyCrmInternalSchema(db);
  assert.deepEqual((await internal.detail(supervisor, 10)).messages, messages);
});

test("the chat-only phone stays signed in beyond desktop inactivity and revokes separately", async t => {
  const { db, internal, advance, refreshSessions } = await setup(t);
  await db.exec(`ALTER TABLE "Usuario" ADD COLUMN "claveHash" text DEFAULT 'password-fixture';
    ALTER TABLE "PerfilVendedor" ADD COLUMN "pinHash" text DEFAULT 'pin-fixture',
      ADD COLUMN "debeCambiarPin" boolean DEFAULT false;`);
  const mobile = { ...seller, mobile: true, sessionKey: randomUUID() };
  const enroll = () => db.query(`INSERT INTO crm_internal_mobile_sessions ("profileId","userId","sessionKey","credentialTag","expiresAt")
    SELECT p.id,u.id,$1,sha256(convert_to(jsonb_build_array(u."claveHash",p."pinHash")::text,'UTF8')),'2027-11-28'
    FROM "PerfilVendedor" p CROSS JOIN "Usuario" u WHERE p.id=10 AND u.id=2`, [mobile.sessionKey]);
  await enroll();
  const sent = await internal.send(seller, 15, "Escritorio", randomUUID());
  assert.deepEqual((await internal.detail(mobile, 15)).messages, [sent]);
  advance(10 * 60 * 60 * 1000);
  await assert.rejects(internal.detail(seller, 15), { status: 401 });
  assert.deepEqual((await internal.detail(mobile, 15)).messages, [sent]);
  await assert.rejects(internal.detail({ ...mobile, sessionKey: randomUUID() }, 15), { status: 401 });
  await refreshSessions();
  await db.exec(`UPDATE "PerfilVendedor" SET "pinHash"='changed' WHERE id=10`);
  await assert.rejects(internal.detail(mobile, 15), { status: 401 });
  await db.exec(`DELETE FROM crm_internal_mobile_sessions WHERE "profileId"=10`);
  await enroll();
  await db.exec(`UPDATE "PerfilVendedor" SET "debeCambiarPin"=true WHERE id=10`);
  await assert.rejects(internal.detail(mobile, 15), { status: 401 });
  await db.exec(`UPDATE "PerfilVendedor" SET "debeCambiarPin"=false WHERE id=10;
    DELETE FROM crm_internal_mobile_sessions WHERE "profileId"=10;`);
  assert.deepEqual((await internal.detail(seller, 15)).messages, [sent]);
  await assert.rejects(internal.detail(mobile, 15), { status: 401 });
});

test("history uses a cursor to load earlier messages without overlap", async t => {
  const { db, internal } = await setup(t);
  await db.exec(`INSERT INTO "CrmInternalMessage" ("senderId","recipientId",text,"requestId","createdAt")
    SELECT 15,10,'Mensaje '||number,gen_random_uuid(),'2026-11-28T15:00:00Z' FROM generate_series(1,52) AS number;`);
  const latest = await internal.detail(seller, 15);
  assert.equal(latest.messages.length, 50);
  assert.equal(latest.messages[0].text, "Mensaje 3");
  assert.equal(latest.messages.at(-1).text, "Mensaje 52");
  const older = await internal.detail(seller, 15, latest.nextCursor);
  assert.deepEqual(older.messages.map(m => m.text), ["Mensaje 1", "Mensaje 2"]);
  assert.equal(older.nextCursor, null);
  assert.deepEqual([...older.messages, ...latest.messages].map(m => m.text), Array.from({ length: 52 }, (_, index) => `Mensaje ${index + 1}`));
  assert.equal(Object.hasOwn(latest.messages[0], "sequence"), false);
});

function mediaForm(file) {
  const fields = new FormData();
  fields.set("peerId", "15");
  fields.set("requestId", randomUUID());
  fields.set("file", file);
  return new Request("https://conectamos.app/api/crm/internos", { method: "POST", body: fields });
}

test("files and stickers persist with private attachment URLs and useful previews", async t => {
  const { db, internal } = await setup(t);
  const bytes = new Uint8Array([255, 216, 255, 224, 8, 2]);
  const { requestId, upload } = await readCrmInternalUpload(mediaForm(new File([bytes], "Imagen de atención.jpg", { type: "image/jpeg" })));
  const message = await internal.send(seller, 15, "", requestId, upload);
  assert.deepEqual(message.attachment, {
    kind: "image", name: "Imagen de atención.jpg", mimeType: "image/jpeg", size: bytes.length,
    url: `/api/crm/internos?media=${message.id}&profileId=10`,
  });
  assert.deepEqual(await internal.send(seller, 15, "", requestId, upload), message);
  const different = await readCrmInternalUpload(mediaForm(new File([bytes.slice(0, -1)], "Imagen de atención.jpg", { type: "image/jpeg" })));
  await assert.rejects(internal.send(seller, 15, "", requestId, different.upload), { status: 409 });

  const [received] = (await internal.detail(supervisor, 10)).messages;
  assert.equal(received.attachment.url, `/api/crm/internos?media=${message.id}&profileId=15`);
  assert.equal((await internal.peers(supervisor))[0].lastMessage.text, "Imagen");
  assert.deepEqual((await internal.media(supervisor, message.id, null)).bytes, bytes);
  const partial = await internal.media(seller, message.id, "bytes=1-2");
  assert.deepEqual(partial.range, { start: 1, end: 2 });
  assert.deepEqual(partial.bytes, bytes.slice(1, 3));
  assert.deepEqual((await internal.media(seller, message.id, "bytes=-2")).bytes, bytes.slice(-2));
  assert.equal((await internal.media(seller, message.id, "bytes=99-")).bytes, null);
  await assert.rejects(internal.media(other, message.id, null), { status: 404 });
  await assert.rejects(internal.media(administrator, message.id, null), { status: 404 });

  const sticker = { kind: "sticker", stickerId: CRM_INTERNAL_STICKERS[0].id };
  const reply = await internal.send(supervisor, 10, "", randomUUID(), sticker);
  assert.deepEqual(reply.attachment, sticker);
  assert.equal((await internal.peers(seller))[0].lastMessage.text, "Sticker");
  await assert.rejects(internal.media(seller, reply.id, null), { status: 404 });
  await db.query(`UPDATE "PerfilVendedor" SET activo=false WHERE id=15`);
  await assert.rejects(internal.media(seller, message.id, null), { status: 404 });
});

test("upload validation recognizes recorded audio, video and office files and rejects unsupported formats", async () => {
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x77, 0x65, 0x62, 0x6d]);
  const audio = await readCrmInternalUpload(mediaForm(new File([webm], "grabacion.webm", { type: "audio/webm;codecs=opus" })));
  assert.equal(audio.upload.metadata.kind, "audio");
  const video = await readCrmInternalUpload(mediaForm(new File([webm], "video.webm", { type: "video/webm" })));
  assert.equal(video.upload.metadata.kind, "video");
  const pdf = await readCrmInternalUpload(mediaForm(new File(["%PDF-1.7\n%%EOF"], "archivo.pdf")));
  assert.equal(pdf.upload.metadata.kind, "document");
  assert.equal(pdf.upload.metadata.mimeType, "application/pdf");
  const office = await readCrmInternalUpload(mediaForm(new File(["PK\u0003\u0004[Content_Types].xml\0xl/workbook.xml"], "archivo.xlsx")));
  assert.equal(office.upload.metadata.kind, "document");
  await assert.rejects(readCrmInternalUpload(mediaForm(new File(["<html>"], "archivo.png", { type: "image/png" }))), { status: 415 });
  await assert.rejects(readCrmInternalUpload(mediaForm(new File(["<svg/>"], "archivo.svg", { type: "image/svg+xml" }))), { status: 415 });
  await assert.rejects(readCrmInternalUpload(mediaForm(new File([], "archivo.pdf"))), { status: 413 });
});
