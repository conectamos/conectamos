import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import archiver from "archiver";
import { modules } from "../invoice-payments-test-helpers.mjs";

function adapter(pg) {
  return {
    async $queryRaw(strings, ...params) {
      const sql = strings.map((part, index) => index === 0 ? part : `$${index}${part}`).join("");
      try {
        return (await pg.query(sql, params)).rows;
      } catch (error) {
        throw Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { code: error.code }, cause: error });
      }
    },
    $transaction: (callback) => pg.transaction(transaction => callback(adapter(transaction))),
  };
}

export function monthlyObligationRoutes(db, { session, today } = {}) {
  const mocks = {
    archiver,
    ...(today ? {
      "@/lib/credit-date-utils": { ...modules(db).load("lib/credit-date-utils.ts"), getDateKeyInColombia: () => today },
    } : {}),
  };
  const loader = modules(db, { session, mocks });
  const { obligationCategories, obligationConceptLabel, registeredObligationConcepts } = loader.load("lib/monthly-obligation-types.ts");
  return {
    month: loader.load("app/api/obligaciones/route.ts"),
    item: loader.load("app/api/obligaciones/[id]/route.ts"),
    dueDate: loader.load("app/api/obligaciones/[id]/due-date/route.ts"),
    paymentDate: loader.load("app/api/obligaciones/[id]/payment-date/route.ts"),
    catalogue: loader.load("app/api/obligaciones/conceptos/route.ts"),
    support: loader.load("app/api/obligaciones/[id]/support/route.ts"),
    supports: loader.load("app/api/obligaciones/supports/route.ts"),
    categories: obligationCategories,
    obligationConceptLabel,
    registeredObligationConcepts,
  };
}

export async function monthlyObligationFixture(options, beforeMigration) {
  const migration = readFileSync(new URL("../../scripts/apply-obligaciones-schema.sql", import.meta.url), "utf8");
  const pg = new PGlite();
  try {
    await beforeMigration?.(pg, migration);
    await pg.exec(migration);
    return { ...monthlyObligationRoutes(adapter(pg), options), pg, applySchemaAgain: () => pg.exec(migration) };
  } catch (error) {
    await pg.close();
    throw error;
  }
}
