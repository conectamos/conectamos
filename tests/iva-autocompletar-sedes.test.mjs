import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";
import { configuracion, perfiles } from "./iva-sedes-local.mjs";

const accion = "autocompletarProductoSiigo";
const auditor = { ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" };

function cliente(prisma, session = admin) {
  const { PATCH } = modules(prisma, {
    session,
    mocks: {
      "next/server": { NextResponse: Response },
      "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    },
  }).load("app/api/sedes/admin/route.ts");
  return async (sedes, extra = {}) => {
    const response = await PATCH(new Request("http://qa.invalid/api/sedes/admin", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion, sedes, ...extra }),
    }));
    return { status: response.status, body: await response.json() };
  };
}

const unaSede = { id: 1, siigoItemCode: "002" };

test("Siigo 001 · requiere sesión con permiso para gestionar sedes", async () => {
  for (const [session, status] of [[null, 401], [{ ...admin, rolNombre: "USUARIO" }, 403]]) {
    const aplicar = cliente({}, session);
    assert.equal((await aplicar([unaSede])).status, status);
  }
});

test("Siigo 001 · rechaza listas inválidas, duplicados y cambios ajenos al producto", async () => {
  const aplicar = cliente({});
  for (const sedes of [null, [], unaSede, [null], [unaSede, unaSede], [{ id: 1 }],
    [{ id: 0, siigoItemCode: null }], [{ id: "1", siigoItemCode: null }],
    [{ id: 1.5, siigoItemCode: null }], [{ id: 1, siigoItemCode: 1 }],
    [{ ...unaSede, siigoEnabled: true }]]) {
    assert.equal((await aplicar(sedes)).status, 400, JSON.stringify(sedes));
  }
  for (const extra of [{ siigoItemCode: "002" }, { siigoEnabled: true }, { clave: "qa" }]) {
    assert.equal((await aplicar([unaSede], extra)).status, 400);
  }
});

async function laboratorio(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  // No se crean usuarios ni tablas de documentos. Toda la configuración queda en memoria.
  await pg.exec(`
    CREATE TABLE "Sede" (
      id integer PRIMARY KEY, nombre text NOT NULL, activa boolean DEFAULT true,
      "eliminadoEn" timestamp, "updatedAt" timestamp NOT NULL DEFAULT '2026-12-01',
      "soloInventarioPorCobrar" boolean, "siigoEnabled" boolean,
      "siigoInvoiceDocumentId" integer, "siigoItemCode" text, "siigoSellerId" integer,
      "siigoCostCenterId" integer, "siigoPaymentTypeId" integer, "siigoPaymentDueDays" integer,
      "siigoStampSend" boolean, "siigoMailSend" boolean, "siigoDefaultCountryCode" text,
      "siigoDefaultStateCode" text, "siigoDefaultCityCode" text
    );
    INSERT INTO "Sede" (id,nombre,"siigoItemCode","eliminadoEn")
    VALUES (99,'Retirada QA','002','2026-12-15');
  `);
  for (const p of perfiles) {
    const fila = { ...configuracion(p), activa: p.id !== 13, soloInventarioPorCobrar: p.lote,
      siigoEnabled: p.id !== 13, siigoStampSend: p.id !== 13,
      siigoItemCode: p.id === 1 ? "001" : p.id === 8 ? null : "002" };
    const columnas = Object.keys(fila).map(key => `"${key}"`).join(", ");
    const valores = Object.keys(fila).map((_, i) => `$${i + 1}`).join(", ");
    await pg.query(`INSERT INTO "Sede" (${columnas}) VALUES (${valores})`, Object.values(fila));
  }
  const escrituras = [];
  const prisma = {
    $transaction: callback => pg.transaction(tx => {
      const ejecutar = (partes, ...params) =>
        tx.query(partes.map((parte, i) => i ? `$${i}${parte}` : parte).join(""), params);
      return callback({
        $queryRaw: async (...args) => (await ejecutar(...args)).rows,
        $executeRaw: async (...args) => {
          const { affectedRows } = await ejecutar(...args);
          escrituras.push(affectedRows);
          return affectedRows;
        },
      });
    }),
  };
  const leer = async () => (await pg.query('SELECT * FROM "Sede" ORDER BY id')).rows;
  const ver = async () => (await leer()).filter(s => !s.eliminadoEn)
    .map(({ id, siigoItemCode }) => ({ id, siigoItemCode }));
  return { pg, prisma, leer, ver, escrituras };
}

test("Siigo 001 · protege la lista completa, persiste el cambio y conserva los ajustes de las 15 sedes", async t => {
  const auditoria = t.mock.method(console, "info", () => {});
  const { prisma, leer, ver, escrituras } = await laboratorio(t);
  const aplicar = cliente(prisma);
  const antes = await leer();
  const sedes = await ver();
  assert.equal(sedes.length, 15);

  await t.test("una sede omitida, retirada, reemplazada o editada impide cambios parciales", async () => {
    for (const lista of [sedes.slice(1), [...sedes, { id: 99, siigoItemCode: "002" }],
      sedes.map(s => s.id === 15 ? { ...s, id: 99 } : s),
      sedes.map(s => s.id === 8 ? { ...s, siigoItemCode: "002" } : s)]) {
      assert.equal((await aplicar(lista)).status, 409);
    }
    assert.deepEqual(escrituras, []);
    assert.deepEqual(await leer(), antes);
    assert.equal(auditoria.mock.callCount(), 0);
  });

  await t.test("solo cambia el producto, incluso en Sede 8, MOVIL SOLUTIONS y Stand Jesus", async () => {
    const { status, body } = await aplicar([...sedes].reverse());
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.siigoItemCode, "001");
    assert.equal(body.actualizadas, 14);
    assert.deepEqual(escrituras, [14]);
    const despues = await leer();
    assert.deepEqual(despues, antes.map(s => s.eliminadoEn ? s : { ...s, siigoItemCode: "001" }));
    assert.equal(auditoria.mock.callCount(), 1);
    const [accionRegistrada, detalle] = auditoria.mock.calls[0].arguments;
    assert.equal(accionRegistrada, "SIIGO_PRODUCTO_SEDES");
    assert.equal(detalle.autorId, admin.id);
    assert.equal(detalle.producto, "001");
    assert.ok(Number.isFinite(Date.parse(detalle.fecha)));
    assert.deepEqual(detalle.anteriores, sedes.filter(s => s.siigoItemCode !== "001"));
    for (const nombre of ["Sede 8", "MOVIL SOLUTIONS", "Stand Jesus"]) {
      const s = despues.find(fila => fila.nombre === nombre);
      const p = perfiles.find(fila => fila.nombre === nombre);
      assert.deepEqual([s.siigoInvoiceDocumentId, s.siigoCostCenterId, s.siigoPaymentTypeId, s.siigoPaymentDueDays],
        [p.fv, p.centro, p.pago, p.dias], nombre);
    }
  });

  await t.test("guardar de nuevo las 15 sedes en 001 desde auditoría no produce escrituras", async () => {
    const guardado = await leer();
    const { status, body } = await cliente(prisma, auditor)(await ver());
    assert.equal(status, 200);
    assert.equal(body.actualizadas, 0);
    assert.deepEqual(escrituras, [14]);
    assert.deepEqual(await leer(), guardado);
    assert.equal(auditoria.mock.callCount(), 1);
  });
});

test("Siigo 001 · una actualización incompleta revierte todo el lote sin registrar un éxito", async t => {
  const { pg, prisma, leer, ver, escrituras } = await laboratorio(t);
  const antes = await leer();
  // El disparador permite observar una actualización parcial real dentro de la transacción.
  await pg.exec(`
    CREATE FUNCTION omitir_una_sede() RETURNS trigger AS $$
    BEGIN
      IF OLD.id = 15 THEN RETURN NULL; END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER fallo_qa BEFORE UPDATE ON "Sede" FOR EACH ROW EXECUTE FUNCTION omitir_una_sede();
  `);
  const auditoria = t.mock.method(console, "info", () => {});
  const errores = t.mock.method(console, "error", () => {});
  const { status } = await cliente(prisma, auditor)(await ver());
  assert.equal(status, 500);
  assert.deepEqual(escrituras, [13]);
  assert.deepEqual(await leer(), antes);
  assert.equal(auditoria.mock.callCount(), 0);
  assert.equal(errores.mock.callCount(), 1);
  assert.match(errores.mock.calls[0].arguments[1].message, /actualización incompleta/i);
});
