import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { selectMateoTest } from "../lib/mateo-test-receiver.ts";

const conversation = "00000000-0000-0000-0000-000000000001";
const message = "00000000-0000-0000-0000-000000000009";
const start = "2026-12-25T21:00:00.000Z";
const params = [conversation, start, "10000", "20000", "retiro mi consentimiento", "atencion humana", "PRUEBA MATEO V3", null];

test("consulta parametrizada PostgreSQL aislada selecciona sólo la plaza y detecta respuesta o retirada", async () => {
  const db = new PGlite();
  try {
    // Minimal projection of the CRM table types, including the deployed
    // readSequence column documented by the CRM readiness check.
    await db.exec(`
      CREATE TABLE "CrmConversation" (
        id uuid PRIMARY KEY, scope text NOT NULL, version integer NOT NULL,
        status text NOT NULL, "lastInboundAt" timestamptz, "deletedAt" timestamptz,
        "phoneNumberId" text NOT NULL, "wabaId" text NOT NULL
      );
      CREATE TABLE "CrmMessage" (
        id uuid PRIMARY KEY, "conversationId" uuid NOT NULL, scope text NOT NULL,
        wamid text, direction text NOT NULL, text text NOT NULL,
        "sentAt" timestamptz NOT NULL, "createdAt" timestamptz NOT NULL,
        "readSequence" bigint NOT NULL, attachment jsonb, "attachmentBytes" bytea
      );
    `);
    await db.query(`
      INSERT INTO "CrmConversation"
      VALUES ($1, 'test', 1, 'pending', '2026-12-25T21:53:00Z', NULL, '10000', '20000')
    `, [conversation]);
    await db.query(`
      INSERT INTO "CrmMessage"
      VALUES ($1, $2, 'test', 'fixture', 'inbound', 'PRUEBA MATEO V3',
      '2026-12-25T21:53:00Z', '2026-12-25T21:53:01Z', 1, NULL, NULL)
    `, [message, conversation]);
    const initial = (await db.query(selectMateoTest, params)).rows;
    assert.equal(initial.length, 1);
    assert.equal(initial[0].inboundText, "PRUEBA MATEO V3");
    assert.equal(initial[0].uniqueMarker, true);
    assert.equal(initial[0].withdrawn, false);
    assert.equal(initial[0].humanOrOtherOutbound, false);
    assert.equal((await db.query(selectMateoTest, [conversation, start, "99999", "20000", ...params.slice(4)])).rows.length, 0);
    assert.equal((await db.query(selectMateoTest, [...params.slice(0,7), message])).rows.length, 1);
    assert.equal((await db.query(selectMateoTest, [...params.slice(0,7), conversation])).rows.length, 0);
    await db.query(`
      INSERT INTO "CrmMessage"
      VALUES ('00000000-0000-0000-0000-000000000010', $1, 'test', 'fixture-out', 'outbound',
      'Respuesta humana de prueba', '2026-12-25T21:54:00Z', '2026-12-25T21:54:00Z', 2, NULL, NULL)
    `, [conversation]);
    assert.equal((await db.query(selectMateoTest, params)).rows[0].humanOrOtherOutbound, true);
    await db.query(`
      INSERT INTO "CrmMessage"
      VALUES ('00000000-0000-0000-0000-000000000011', $1, 'test', 'fixture-withdrawal', 'inbound',
      'Retiro mi consentimiento', '2026-12-25T21:52:00Z', '2026-12-25T21:52:00Z', 0, NULL, NULL)
    `, [conversation]);
    assert.equal((await db.query(selectMateoTest, params)).rows[0].withdrawn, true);
    await db.query(`
      INSERT INTO "CrmMessage"
      VALUES ('00000000-0000-0000-0000-000000000012', $1, 'test', 'fixture-duplicate', 'inbound',
      'PRUEBA MATEO V3', '2026-12-25T21:55:00Z', '2026-12-25T21:55:00Z', 3, NULL, NULL)
    `, [conversation]);
    assert.equal((await db.query(selectMateoTest, params)).rows[0].uniqueMarker, false);
    assert.equal((await db.query(selectMateoTest, [...params.slice(0,7), message])).rows.length, 0);
    await db.query(`
      INSERT INTO "CrmMessage"
      VALUES ('00000000-0000-0000-0000-000000000013', $1, 'test', 'fixture-later', 'inbound',
      'Otro texto de prueba', '2026-12-25T21:56:00Z', '2026-12-25T21:56:00Z', 4, NULL, NULL)
    `, [conversation]);
    assert.equal((await db.query(selectMateoTest, params)).rows.length, 0);
  } finally {
    await db.close();
  }
});
