import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "../invoice-payments-test-helpers.mjs";

const schema = `
  CREATE TABLE "Sede" (id INT PRIMARY KEY, nombre TEXT NOT NULL, activa BOOLEAN DEFAULT TRUE, "soloInventarioPorCobrar" BOOLEAN DEFAULT FALSE);
  CREATE TABLE "Inventario" (id SERIAL PRIMARY KEY, imei TEXT NOT NULL UNIQUE);
  CREATE TABLE "InventarioPrincipal" (id SERIAL PRIMARY KEY, imei TEXT NOT NULL UNIQUE, costo FLOAT);
  CREATE TABLE "InventarioSede" (
    id SERIAL PRIMARY KEY, imei TEXT NOT NULL, referencia TEXT, "tipoProducto" TEXT DEFAULT 'TELEFONIA',
    color TEXT, costo FLOAT, distribuidor TEXT, "sedeId" INT REFERENCES "Sede"(id),
    "deboA" TEXT, "estadoFinanciero" TEXT, origen TEXT, "inventarioPrincipalId" INT REFERENCES "InventarioPrincipal"(id),
    "estadoActual" TEXT DEFAULT 'BODEGA', "estadoAnterior" TEXT, "fechaMovimiento" TIMESTAMPTZ, observacion TEXT,
    "createdAt" TIMESTAMPTZ DEFAULT NOW(), "updatedAt" TIMESTAMPTZ DEFAULT NOW()
  );
  CREATE TABLE "PrestamoSede" (
    id SERIAL PRIMARY KEY, imei TEXT NOT NULL, referencia TEXT, color TEXT, costo FLOAT, "sedeOrigenId" INT, "sedeDestinoId" INT,
    estado TEXT, "montoPago" FLOAT, "fechaSolicitudPago" TIMESTAMPTZ, "fechaAprobacionPago" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ DEFAULT NOW(), "updatedAt" TIMESTAMPTZ DEFAULT NOW()
  );
  CREATE TABLE "MovimientoInventario" (
    id SERIAL PRIMARY KEY, imei TEXT NOT NULL, "tipoMovimiento" TEXT, referencia TEXT, color TEXT, costo FLOAT, "sedeId" INT,
    "deboA" TEXT, "estadoFinanciero" TEXT, origen TEXT, observacion TEXT, "createdAt" TIMESTAMPTZ DEFAULT NOW()
  );
  CREATE TABLE "CajaMovimiento" (
    id SERIAL PRIMARY KEY, tipo TEXT NOT NULL, concepto TEXT NOT NULL, valor FLOAT NOT NULL,
    descripcion TEXT, "sedeId" INT REFERENCES "Sede"(id)
  );
  CREATE TABLE "MovimientoCajaSede" (
    id SERIAL PRIMARY KEY, "sedeId" INT REFERENCES "Sede"(id), tipo TEXT NOT NULL,
    concepto TEXT NOT NULL, valor FLOAT NOT NULL, "prestamoId" INT REFERENCES "PrestamoSede"(id)
  );
  CREATE TABLE "Usuario" (id INT PRIMARY KEY, nombre TEXT, usuario TEXT);
  CREATE TABLE "Venta" (
    id SERIAL PRIMARY KEY, "idVenta" TEXT, serial TEXT, "usuarioId" INT, "sedeId" INT, "inventarioSedeId" INT,
    fecha TIMESTAMPTZ DEFAULT NOW(), "createdAt" TIMESTAMPTZ DEFAULT NOW()
  );
  CREATE TABLE "RegistroVendedorVenta" (
    id SERIAL PRIMARY KEY, "serialImei" TEXT, "eliminadoEn" TIMESTAMPTZ, "ventaIdRelacionada" INT
  );
  INSERT INTO "Sede" VALUES
    (1, 'BODEGA PRINCIPAL', true, false), (2, 'SEDE NORTE', true, false), (3, 'SEDE SUR', true, false),
    (4, 'SEDE INACTIVA', false, false), (5, 'VENTAS', true, false);
`;
const migration = readFileSync(new URL("../../scripts/apply-bodega-iphone-schema.sql", import.meta.url), "utf8");
const migrationProveedores = readFileSync(new URL("../../scripts/apply-bodega-iphone-proveedores-schema.sql", import.meta.url), "utf8");
const migrationCompra = readFileSync(new URL("../../scripts/apply-bodega-iphone-compra-schema.sql", import.meta.url), "utf8");
const migrationArchivo = readFileSync(new URL("../../scripts/apply-bodega-iphone-archivo-schema.sql", import.meta.url), "utf8");
const models = {
  sede: "Sede", inventarioSede: "InventarioSede", inventarioPrincipal: "InventarioPrincipal", inventario: "Inventario",
  prestamoSede: "PrestamoSede", movimientoInventario: "MovimientoInventario", venta: "Venta", usuario: "Usuario",
  registroVendedorVenta: "RegistroVendedorVenta", cajaMovimiento: "CajaMovimiento", movimientoCajaSede: "MovimientoCajaSede",
};

function ident(name) {
  if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(name)) throw new Error(`Columna inesperada ${name}`);
  return `"${name}"`;
}

function whereSql(where, values) {
  if (!Object.keys(where).length) return "TRUE";
  const param = value => `$${values.push(value)}`;
  return Object.entries(where).map(([field, rule]) => {
    if (field === "OR" || field === "AND") return `(${rule.map(item => whereSql(item, values)).join(` ${field} `)})`;
    if (rule === null) return `${ident(field)} IS NULL`;
    if (rule && typeof rule === "object" && !(rule instanceof Date)) {
      if (Object.hasOwn(rule, "not")) {
        const value = rule.not;
        const scalar = value === null || value instanceof Date || ["string", "number", "bigint", "boolean"].includes(typeof value);
        if (!scalar || Object.keys(rule).length !== 1) throw new Error(`Filtro no simulado en ${field}`);
        return value === null ? `${ident(field)} IS NOT NULL` : `${ident(field)} <> ${param(value)}`;
      }
      if ("in" in rule) return rule.in.length ? `${ident(field)} IN (${rule.in.map(param).join(",")})` : "FALSE";
      if (rule.mode === "insensitive") return `lower(${ident(field)}) = lower(${param(rule.equals)})`;
      throw new Error(`Filtro no simulado en ${field}`);
    }
    return `${ident(field)} = ${param(rule)}`;
  }).join(" AND ");
}

function columnas(select) {
  return select ? Object.keys(select).filter(key => select[key] === true).map(ident).join(",") : "*";
}

function adapter(pg) {
  const raw = (parts, ...values) => pg.query(parts.reduce((sql, part, index) => sql + (index ? `$${index}` : "") + part, ""), values);
  const prisma = {
    $queryRaw: async (...args) => (await raw(...args)).rows,
    $executeRaw: async (...args) => (await raw(...args)).affectedRows,
    $transaction: async callback => pg.transaction(tx => callback(adapter(tx))),
  };
  for (const [key, table] of Object.entries(models)) {
    const from = ident(table);
    function ordenar(orderBy) {
      if (!orderBy) return "";
      const fields = Array.isArray(orderBy) ? orderBy.flatMap(order => Object.entries(order)) : Object.entries(orderBy);
      return ` ORDER BY ${fields.map(([column, direction]) => `${ident(column)} ${direction === "desc" ? "DESC" : "ASC"}`).join(",")}`;
    }
    prisma[key] = {
      async findMany({ where = {}, select, orderBy, take } = {}) {
        const values = [];
        const filter = whereSql(where, values);
        return (await pg.query(`SELECT ${columnas(select)} FROM ${from} WHERE ${filter}${ordenar(orderBy)}${Number.isInteger(take) ? ` LIMIT ${take}` : ""}`, values)).rows;
      },
      async findFirst(args) { return (await this.findMany({ ...args, take: 1 }))[0] ?? null; },
      async findUnique(args) { return this.findFirst(args); },
      async findUniqueOrThrow(args) {
        const item = await this.findUnique(args);
        if (!item) throw new Error(`Registro no encontrado en ${table}.`);
        return item;
      },
      async count(args) { return (await this.findMany(args)).length; },
      async create({ data, select }) {
        const entries = Object.entries(data);
        return (await pg.query(`INSERT INTO ${from} (${entries.map(([column]) => ident(column)).join(",")})
          VALUES (${entries.map((_, i) => `$${i + 1}`).join(",")}) RETURNING ${columnas(select)}`, entries.map(([, value]) => value))).rows[0];
      },
      async updateMany({ where = {}, data }) {
        const entries = Object.entries(data);
        const values = entries.map(([, value]) => value);
        const filter = whereSql(where, values);
        const result = await pg.query(`UPDATE ${from} SET ${entries.map(([column], i) => `${ident(column)} = $${i + 1}`).join(",")} WHERE ${filter}`, values);
        return { count: result.affectedRows };
      },
      async update({ where, data, select }) {
        const result = await this.updateMany({ where, data });
        if (result.count !== 1) throw new Error("Se esperaba actualizar una fila.");
        return this.findUnique({ where, select });
      },
    };
  }
  return prisma;
}

export { adapter as prismaPGlite };

export const iphoneAdmin = { id: 1, nombre: "Administración QA", perfilId: 11, perfilTipo: "ADMINISTRADOR", rolNombre: "ADMIN", sedeId: 1 };
export const iphoneOperadorSede = { id: 2, nombre: "Operación QA", perfilId: 12, perfilTipo: "SUPERVISOR_TIENDA", rolNombre: "SUPERVISOR", sedeId: 2 };

export async function crearBaseIphone(test, { aplicarMigracion = true, aplicarProveedores = true, aplicarCompra = true } = {}) {
  const pg = new PGlite();
  test.after(() => pg.close());
  await pg.exec(schema);
  async function migrar() {
    await pg.exec(migration);
    await pg.exec(readFileSync(new URL("../../scripts/apply-iva-compras.sql", import.meta.url), "utf8"));
    if (aplicarProveedores) {
      await pg.exec(migrationProveedores);
      if (aplicarCompra) await pg.exec(migrationCompra);
      await pg.exec(migrationArchivo);
    }
  }
  if (aplicarMigracion) await migrar();
  const prisma = adapter(pg);
  const next = { NextResponse: { json: (body, options) => Response.json(body, options) } };
  return {
    pg, prisma, aplicarMigracion: migrar, aplicarMigracionProveedores: () => pg.exec(migrationProveedores),
    aplicarMigracionCompra: () => pg.exec(migrationCompra), aplicarMigracionArchivo: () => pg.exec(migrationArchivo),
    load: (path, session = iphoneAdmin) => modules(prisma, { session, mocks: { "next/server": next } }).load(path),
  };
}
