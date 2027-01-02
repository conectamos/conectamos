import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migracion = readFileSync(new URL("../scripts/apply-registro-admin-actor.sql", import.meta.url), "utf8");

test("la migración conserva históricos y admite al administrador real sin perfil de vendedor", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Usuario" (id integer PRIMARY KEY, nombre text NOT NULL);
    CREATE TABLE "PerfilVendedor" (id integer PRIMARY KEY, nombre text NOT NULL);
    CREATE TABLE "Sede" (id integer PRIMARY KEY);
    CREATE TABLE "RegistroVendedorVenta" (
      id integer PRIMARY KEY,
      "perfilVendedorId" integer NOT NULL REFERENCES "PerfilVendedor"(id),
      "sedeId" integer NOT NULL REFERENCES "Sede"(id),
      "asesorNombre" text,
      "clienteNombre" text NOT NULL,
      "creditoAutorizado" numeric(12,2),
      "cuotaInicial" numeric(12,2),
      "estadoVentaRegistro" text DEFAULT 'PENDIENTE',
      "createdAt" timestamptz DEFAULT '2026-12-15T12:00:00Z'
    );
    INSERT INTO "Usuario" VALUES (1,'Administrador QA'),(2,'Usuario sede QA');
    INSERT INTO "PerfilVendedor" VALUES (3,'Vendedor QA');
    INSERT INTO "Sede" VALUES (7);
    INSERT INTO "RegistroVendedorVenta"
      (id,"perfilVendedorId","sedeId","asesorNombre","clienteNombre","creditoAutorizado","cuotaInicial")
      VALUES (10,3,7,'Vendedor QA','Cliente histórico QA',1000000,100000);
  `);
  const historico = async () => (await db.query(`
    SELECT to_jsonb(r) - 'usuarioRegistroId' AS registro
    FROM "RegistroVendedorVenta" r WHERE id=10
  `)).rows[0].registro;
  const anterior = await historico();
  await db.exec(migracion);
  await db.exec(migracion);
  assert.deepEqual(await historico(), anterior);
  assert.equal((await db.query('SELECT "usuarioRegistroId" FROM "RegistroVendedorVenta" WHERE id=10')).rows[0].usuarioRegistroId, null);
  await db.exec(`
    INSERT INTO "RegistroVendedorVenta"
      (id,"perfilVendedorId","usuarioRegistroId","sedeId","asesorNombre","clienteNombre","creditoAutorizado","cuotaInicial")
      VALUES (11,NULL,1,7,'Administrador QA','Cliente admin QA',1100000,150000),
             (12,3,2,7,'Vendedor QA','Cliente asesor QA',1000000,100000);
  `);
  assert.deepEqual((await db.query(`
    SELECT id,"perfilVendedorId","usuarioRegistroId","estadoVentaRegistro"
    FROM "RegistroVendedorVenta" WHERE id IN (11,12) ORDER BY id
  `)).rows, [
    { id:11, perfilVendedorId:null, usuarioRegistroId:1, estadoVentaRegistro:"PENDIENTE" },
    { id:12, perfilVendedorId:3, usuarioRegistroId:2, estadoVentaRegistro:"PENDIENTE" },
  ]);
  await assert.rejects(db.exec(`
    INSERT INTO "RegistroVendedorVenta" (id,"perfilVendedorId","usuarioRegistroId","sedeId","clienteNombre")
    VALUES (13,NULL,999,7,'Cliente inválido QA')
  `), /foreign key/i);
  await assert.rejects(db.exec(`
    INSERT INTO "RegistroVendedorVenta" (id,"perfilVendedorId","usuarioRegistroId","sedeId","clienteNombre")
    VALUES (13,999,1,7,'Cliente inválido QA')
  `), /foreign key/i);
  assert.deepEqual(await historico(), anterior);
  const constraints = (await db.query(`
    SELECT COUNT(*)::int AS total FROM pg_constraint
    WHERE conrelid = '"RegistroVendedorVenta"'::regclass
      AND conname = 'RegistroVendedorVenta_usuarioRegistroId_fkey'
  `)).rows[0];
  assert.equal(constraints.total, 1);
  await db.exec('DELETE FROM "Usuario" WHERE id=1');
  assert.deepEqual((await db.query('SELECT "usuarioRegistroId","asesorNombre" FROM "RegistroVendedorVenta" WHERE id=11')).rows,
    [{ usuarioRegistroId:null, asesorNombre:"Administrador QA" }]);
  assert.deepEqual(await historico(), anterior);
});
