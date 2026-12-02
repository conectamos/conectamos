import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

const schema = readFileSync(new URL("../scripts/apply-sede-order-schema.sql", import.meta.url), "utf8");

function sedeClient(pg) {
  const raw = (strings, ...params) => {
    const sql = strings.map((part, index) => index === 0 ? part : `$${index}${part}`).join("");
    return pg.query(sql, params);
  };
  return {
    $queryRaw: raw,
    $executeRaw: raw,
    sede: {
      async findMany({ where, orderBy, select }) {
        assert.deepEqual(orderBy, [{ orden: { sort: "asc", nulls: "last" } }, { id: "asc" }]);
        const condition = where ? 'WHERE "eliminadoEn" IS NULL' : "";
        if (where) assert.deepEqual(where, { eliminadoEn: null });
        const { rows } = await pg.query(`SELECT * FROM "Sede" ${condition} ORDER BY "orden" ASC NULLS LAST, id ASC`);
        return rows.map(row => Object.fromEntries(Object.keys(select).map(key => [key, key === "usuarios" ? [] : row[key]])));
      },
    },
  };
}

function routes(prisma, session) {
  const loader = modules(prisma, {
    session,
    mocks: {
      "next/server": { NextResponse: Response },
      "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    },
  });
  return {
    catalogue: loader.load("app/api/sedes/route.ts"),
    config: loader.load("app/api/sedes/admin/route.ts"),
  };
}

function change(config, sedeId, direccion, sedeVecinaId) {
  return config.PATCH(new Request("http://qa.local/api/sedes/admin", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accion: "reordenar", sedeId, direccion, sedeVecinaId }),
  }));
}

test("mover una sede persiste el orden compartido, conserva accesos y añade nuevas sedes al final", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Sede" (
      id INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL,
      activa BOOLEAN NOT NULL,
      "eliminadoEn" TIMESTAMP,
      "updatedAt" TIMESTAMP NOT NULL DEFAULT '2026-12-02 10:00:00'
    );
    INSERT INTO "Sede" (id, nombre, activa, "eliminadoEn") VALUES
      (7, 'SEDE 7', true, NULL),
      (1, 'BODEGA PRINCIPAL', true, NULL),
      (4, 'SEDE RETIRADA', false, '2026-11-01'),
      (8, 'SEDE INACTIVA', false, NULL),
      (9, 'SEDE 9', true, NULL);
  `);
  const getAccessFields = async () => (await pg.query('SELECT id, activa, "eliminadoEn", "updatedAt" FROM "Sede" ORDER BY id')).rows;
  const initialAccess = await getAccessFields();
  await pg.exec(schema);

  const prisma = {
    ...sedeClient(pg),
    $transaction: (callback) => pg.transaction(tx => callback(sedeClient(tx))),
  };
  const { catalogue, config } = routes(prisma, admin);
  const configIds = async () => (await (await config.GET()).json()).sedes.map(({ id }) => id);
  const catalogueIds = async () => (await (await catalogue.GET()).json()).map(({ id }) => id);
  assert.deepEqual(await configIds(), [1, 7, 8, 9]);
  assert.deepEqual(await catalogueIds(), [1, 4, 7, 8, 9]);

  const [response, duplicate] = await Promise.all([change(config, 9, "subir", 8), change(config, 9, "subir", 8)]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, sedes: [1, 7, 9, 8].map(id => ({ id })) });
  assert.equal(duplicate.status, 409);
  assert.deepEqual((await duplicate.json()).sedes, [1, 7, 9, 8].map(id => ({ id })));
  assert.equal((await change(config, 1, "subir", 7)).status, 409);
  assert.equal((await change(config, 9, "bajar", 4)).status, 409);
  assert.equal((await change(config, 9, "down", 8)).status, 400);
  assert.deepEqual(await configIds(), [1, 7, 9, 8]);
  assert.deepEqual(await catalogueIds(), [1, 7, 9, 8, 4]);
  assert.deepEqual(await getAccessFields(), initialAccess);

  await pg.exec(schema);
  await pg.exec(`INSERT INTO "Sede" (id, nombre, activa) VALUES (12, 'SEDE NUEVA', true)`);
  assert.deepEqual(await configIds(), [1, 7, 9, 8, 12]);
  assert.equal((await change(config, 7, "bajar", 9)).status, 200);
  assert.deepEqual(await configIds(), [1, 9, 7, 8, 12]);
});

test("solo el administrador central puede guardar el orden", async () => {
  const prisma = { $transaction: () => assert.fail("El permiso se verifica antes de abrir la transacción") };
  for (const session of [null, { ...admin, rolNombre: "AUDITOR" }, { ...admin, perfilTipo: "VENDEDOR" }]) {
    const { config } = routes(prisma, session);
    assert.equal((await change(config, 7, "subir", 1)).status, session ? 403 : 401);
  }
});
