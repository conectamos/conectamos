import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { esProveedorPagoRequiereAprobacion } from "@/lib/prestamos";
import type { InventarioPagoProveedor } from "@/lib/inventario-pago-directo-proveedor";

export { esProveedorPagoRequiereAprobacion };

export type SolicitudPagoProveedorPendiente = {
  id: number;
  inventarioId: number;
  imei: string;
  referencia: string;
  acreedor: string;
  valor: number;
  sedeId: number;
  solicitadoEn: Date;
  solicitadoPor: string;
};

type SolicitudPagoProveedor = SolicitudPagoProveedorPendiente & {
  estado: "PENDIENTE" | "APROBADA" | "RECHAZADA";
  estadoEquipo: string;
  origen: string | null;
  inventarioPrincipalId: number | null;
};

type Actor = { id: number; nombre?: string | null };
let ensureSchemaPromise: Promise<void> | null = null;

export function ensureSolicitudesPagoProveedorSchema() {
  if (!ensureSchemaPromise) {
    ensureSchemaPromise = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('conectamos:inventario:solicitud-pago-proveedor-schema', 0))::text`;
      await tx.$executeRaw`
        CREATE TABLE IF NOT EXISTS "InventarioSolicitudPagoProveedor" (
          "id" SERIAL PRIMARY KEY,
          "inventarioId" INTEGER NOT NULL,
          "sedeId" INTEGER NOT NULL,
          "imei" TEXT NOT NULL,
          "referencia" TEXT NOT NULL,
          "acreedor" TEXT NOT NULL,
          "valor" DOUBLE PRECISION NOT NULL,
          "estadoEquipo" TEXT NOT NULL,
          "origen" TEXT,
          "inventarioPrincipalId" INTEGER,
          "estado" TEXT NOT NULL DEFAULT 'PENDIENTE'
            CHECK ("estado" IN ('PENDIENTE', 'APROBADA', 'RECHAZADA')),
          "solicitadoPorId" INTEGER NOT NULL,
          "solicitadoPor" TEXT NOT NULL,
          "solicitadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "resueltoPorId" INTEGER,
          "resueltoPor" TEXT,
          "resueltoEn" TIMESTAMP(3)
        )
      `;
      // No FK: algunos registros informativos de préstamos se retiran al pagar.
      // El historial de la solicitud debe sobrevivir a esa transición.
      await tx.$executeRaw`
        CREATE UNIQUE INDEX IF NOT EXISTS "InventarioSolicitudPagoProveedor_pendiente_key"
        ON "InventarioSolicitudPagoProveedor" ("inventarioId") WHERE "estado" = 'PENDIENTE'
      `;
      await tx.$executeRaw`
        CREATE INDEX IF NOT EXISTS "InventarioSolicitudPagoProveedor_estado_sede_idx"
        ON "InventarioSolicitudPagoProveedor" ("estado", "sedeId", "solicitadoEn")
      `;
    }).catch((error: unknown) => {
      ensureSchemaPromise = null;
      throw error;
    });
  }
  return ensureSchemaPromise;
}

export async function listarSolicitudesPagoProveedorPendientes({
  sedeId = null, inventarioIds,
}: { sedeId?: number | null; inventarioIds?: number[] } = {}): Promise<SolicitudPagoProveedorPendiente[]> {
  if (inventarioIds?.length === 0) return [];
  await ensureSolicitudesPagoProveedorSchema();
  return prisma.$queryRaw<SolicitudPagoProveedorPendiente[]>`
    SELECT "id", "inventarioId", "imei", "referencia", "acreedor", "valor",
      "sedeId", "solicitadoEn", "solicitadoPor"
    FROM "InventarioSolicitudPagoProveedor"
    WHERE "estado" = 'PENDIENTE'
      AND (${sedeId}::integer IS NULL OR "sedeId" = ${sedeId}::integer)
      AND (${inventarioIds ?? null}::integer[] IS NULL OR "inventarioId" = ANY(${inventarioIds ?? null}::integer[]))
    ORDER BY "solicitadoEn", "id"
  `;
}

export async function contarSolicitudesPagoProveedorPendientes({
  sedeId = null, fechaCorte = null,
}: { sedeId?: number | null; fechaCorte?: Date | null } = {}): Promise<number> {
  await ensureSolicitudesPagoProveedorSchema();
  const [fila] = await prisma.$queryRaw<{ total: bigint }[]>`
    SELECT COUNT(*) AS "total" FROM "InventarioSolicitudPagoProveedor"
    WHERE "estado" = 'PENDIENTE'
      AND (${sedeId}::integer IS NULL OR "sedeId" = ${sedeId}::integer)
      AND (${fechaCorte}::timestamp IS NULL OR "solicitadoEn" < ${fechaCorte}::timestamp)
  `;
  return Number(fila?.total ?? 0);
}

export async function obtenerSolicitudPagoProveedorPendiente(tx: Prisma.TransactionClient, inventarioId: number) {
  const [solicitud] = await tx.$queryRaw<{ id: number }[]>`
    SELECT "id" FROM "InventarioSolicitudPagoProveedor"
    WHERE "inventarioId" = ${inventarioId} AND "estado" = 'PENDIENTE'
  `;
  return solicitud ?? null;
}

export async function crearSolicitudPagoProveedor(tx: Prisma.TransactionClient, item: InventarioPagoProveedor, actor: Actor) {
  const [solicitud] = await tx.$queryRaw<{ id: number }[]>`
    INSERT INTO "InventarioSolicitudPagoProveedor" (
      "inventarioId", "sedeId", "imei", "referencia", "acreedor", "valor",
      "estadoEquipo", "origen", "inventarioPrincipalId", "solicitadoPorId", "solicitadoPor"
    ) VALUES (
      ${item.id}, ${item.sedeId}, ${item.imei}, ${item.referencia}, ${item.deboA}, ${item.costo},
      ${item.estadoActual}, ${item.origen}, ${item.inventarioPrincipalId}, ${actor.id}, ${actor.nombre || "Usuario"}
    ) RETURNING "id"
  `;
  return solicitud;
}

export async function obtenerSolicitudPagoProveedor(tx: Prisma.TransactionClient, id: number) {
  const [solicitud] = await tx.$queryRaw<{ inventarioId: number }[]>`
    SELECT "inventarioId" FROM "InventarioSolicitudPagoProveedor" WHERE "id" = ${id}
  `;
  return solicitud ?? null;
}

export async function bloquearSolicitudPagoProveedor(tx: Prisma.TransactionClient, id: number) {
  const [solicitud] = await tx.$queryRaw<SolicitudPagoProveedor[]>`
    SELECT * FROM "InventarioSolicitudPagoProveedor" WHERE "id" = ${id} FOR UPDATE
  `;
  return solicitud ?? null;
}

export function coincideSolicitudPagoProveedor(solicitud: SolicitudPagoProveedor, item: InventarioPagoProveedor) {
  const estadoCompatible = solicitud.estadoEquipo === item.estadoActual ||
    (solicitud.estadoEquipo === "BODEGA" && item.estadoActual === "VENDIDO");
  return solicitud.inventarioId === item.id && solicitud.sedeId === item.sedeId &&
    solicitud.imei === item.imei && solicitud.referencia === item.referencia &&
    solicitud.acreedor === item.deboA && solicitud.valor === item.costo &&
    estadoCompatible && solicitud.origen === item.origen &&
    solicitud.inventarioPrincipalId === item.inventarioPrincipalId;
}

export async function resolverSolicitudPagoProveedor(tx: Prisma.TransactionClient, id: number,
  estado: "APROBADA" | "RECHAZADA", actor: Actor) {
  const actualizadas = await tx.$executeRaw`
    UPDATE "InventarioSolicitudPagoProveedor"
    SET "estado" = ${estado}, "resueltoPorId" = ${actor.id},
      "resueltoPor" = ${actor.nombre || "Usuario"}, "resueltoEn" = CURRENT_TIMESTAMP
    WHERE "id" = ${id} AND "estado" = 'PENDIENTE'
  `;
  if (actualizadas !== 1) throw new Error("La solicitud cambió de estado.");
}
