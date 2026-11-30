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
  assert.deepEqual(await internal.summary(other), { unreadCount: 0 });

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
  assert.deepEqual(await internal.summary(seller), { unreadCount: 2 });

  await assert.rejects(internal.markRead(seller, 15, reply.id), { status: 404 });
  await internal.markRead(seller, 15, sent.id);
  const { messages } = await internal.detail(supervisor, 10);
  assert.deepEqual(messages.map(m => m.id), [sent.id, reply.id, newer.id]);
  assert.ok(messages[0].readAt);
  assert.equal(messages[2].readAt, null);
  assert.deepEqual(await internal.summary(seller), { unreadCount: 1 });
  assert.deepEqual(await internal.summary(supervisor), { unreadCount: 1 });

  await db.exec(migration);
  await verifyCrmInternalSchema(db);
  assert.deepEqual((await internal.detail(supervisor, 10)).messages, messages);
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
