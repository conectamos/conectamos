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
const { crmInternalSession, canAccessCrmInternal } = await jiti.import("../lib/crm-internal-access.ts");
const migration = readFileSync(path.join(root, "scripts/apply-crm-internal-schema.sql"), "utf8");
const rawSeller = { id: 2, sedeId: 1, perfilId: 10, perfilTipo: "VENDEDOR", perfilNombre: "Asesor A", sessionKey: "advisor-a-session", rolNombre: "ADMIN" };
const seller = crmInternalSession(rawSeller);
const supervisor = crmInternalSession({ ...rawSeller, perfilId: 15, perfilTipo: "SUPERVISOR_TIENDA", perfilNombre: "Supervisora", sessionKey: "supervisor-session" });
const other = crmInternalSession({ ...rawSeller, perfilId: 11, sessionKey: "advisor-b-session" });

async function setup(t) {
  const f = await fixture(t);
  await f.db.exec(`INSERT INTO "PerfilVendedor"(id,nombre,tipo,activo,"activeSessionKey","activeSessionLastSeenAt") VALUES
    (15,'Supervisora','SUPERVISOR_TIENDA',true,'supervisor-session','2026-11-28T15:00:00Z'),
    (16,'Vendedor de otra sede','VENDEDOR',true,null,null),
    (17,'Vendedor retirado','VENDEDOR',false,null,null);
    INSERT INTO "PerfilVendedorSede"("perfilVendedorId","sedeId") VALUES(15,1),(16,2),(17,1);`);
  await f.db.exec(migration);
  return { ...f, internal: createCrmInternalStore(adapter(f.db), f.now) };
}

test("directory and history are limited to the two participants with an active shared store", async t => {
  const { db, internal } = await setup(t);
  assert.equal(canAccessCrmInternal({ ...rawSeller, perfilTipo: "AUDITOR" }), false);
  assert.equal(canAccessCrmInternal({ ...rawSeller, perfilId: null }), false);
  assert.deepEqual((await internal.peers(supervisor)).map(p => [p.id, p.role, p.sites]), [[10, "seller", ["Central"]], [11, "seller", ["Central"]]]);
  assert.deepEqual((await internal.peers(seller)).map(p => p.id), [15]);

  await assert.rejects(internal.send(supervisor, 16, "No autorizado", randomUUID()), { status: 404 });
  await assert.rejects(internal.detail(seller, 11), { status: 404 });
  const sent = await internal.send(supervisor, 10, "Mensaje privado", randomUUID());
  assert.deepEqual((await internal.detail(other, 15)).messages, []);
  await assert.rejects(internal.detail(other, 15, sent.id), { status: 404 });
  await assert.rejects(internal.markRead(other, 15, sent.id), { status: 404 });

  await db.query(`DELETE FROM "PerfilVendedorSede" WHERE "perfilVendedorId"=$1 AND "sedeId"=1`, [seller.profileId]);
  await assert.rejects(internal.detail(seller, 15), { status: 403 });
  await assert.rejects(internal.detail(supervisor, 10), { status: 404 });
  assert.equal((await db.query(`SELECT count(*)::int AS count FROM "CrmInternalMessage"`)).rows[0].count, 1);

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
