import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { esAdministradorCentral } from "@/lib/access-control";
import { NOMBRE_SEDE_BODEGA } from "@/lib/prestamos";

type CorrectionSession = {
  id: number; usuario?: string; rolNombre?: string | null;
  perfilId?: number | null; perfilTipo?: string | null;
} | null | undefined;

export class WarehouseCorrectionError extends Error {
  constructor(public status: number, public code: string, message: string, public bloqueos?: string[]) {
    super(message);
  }
}

export function assertWarehouseCorrectionAccess(session: CorrectionSession) {
  if (!session) throw new WarehouseCorrectionError(401, "UNAUTHENTICATED", "No autenticado");
  if (!esAdministradorCentral(session)) {
    throw new WarehouseCorrectionError(403, "FORBIDDEN", "Solo el administrador central puede corregir este equipo");
  }
  return session;
}

export function parseWarehouseCorrectionId(value: unknown, query = false) {
  const number = query && typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 || number > 2147483647) {
    throw new WarehouseCorrectionError(400, "INVALID_ID", "ID inválido");
  }
  return number;
}

function correctionInput(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WarehouseCorrectionError(400, "INVALID_INPUT", "Solicitud inválida");
  }
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(key => !["id", "motivo", "expectedUpdatedAt"].includes(key))) {
    throw new WarehouseCorrectionError(400, "INVALID_INPUT", "La solicitud contiene campos no permitidos");
  }
  const id = parseWarehouseCorrectionId(body.id);
  const motivo = typeof body.motivo === "string" ? body.motivo.trim() : "";
  if (motivo.length < 10 || motivo.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(motivo)) {
    throw new WarehouseCorrectionError(400, "INVALID_REASON", "Escribe un motivo de 10 a 500 caracteres");
  }
  const expected = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
  const expectedUpdatedAt = new Date(expected);
  if (!Number.isFinite(expectedUpdatedAt.getTime()) || expectedUpdatedAt.toISOString() !== expected) {
    throw new WarehouseCorrectionError(400, "INVALID_VERSION", "Revisa nuevamente el equipo antes de corregirlo");
  }
  return { id, motivo, expectedUpdatedAt };
}

const equipoSelect = {
  id: true, imei: true, referencia: true, color: true, costo: true,
  estado: true, estadoCobro: true, sedeDestinoId: true,
  fechaEnvio: true, observacion: true, updatedAt: true,
} satisfies Prisma.InventarioPrincipalSelect;
type Equipo = Prisma.InventarioPrincipalGetPayload<{ select: typeof equipoSelect }>;

function equipoDto(equipo: Equipo, sedeDestinoNombre: string | null) {
  return {
    id: equipo.id, imei: equipo.imei, referencia: equipo.referencia,
    estado: equipo.estado, estadoCobro: equipo.estadoCobro,
    sedeDestinoNombre, updatedAt: equipo.updatedAt.toISOString(),
  };
}

const terminalLoanStates = new Set(["PAGADO", "DEVUELTO", "RECHAZADO", "CANCELADO", "FINALIZADO"]);
const activeLoanStates = new Set(["PENDIENTE", "APROBADO", "PAGO_PENDIENTE_APROBACION", "DEVOLUCION_PENDIENTE"]);

async function review(tx: Prisma.TransactionClient, id: number) {
  const equipo = await tx.inventarioPrincipal.findUnique({ where: { id }, select: equipoSelect });
  if (!equipo) throw new WarehouseCorrectionError(404, "NOT_FOUND", "Equipo no encontrado");
  const [inventario, venta, prestamos, registro, facturaStand, sede, bodega] = await Promise.all([
    tx.inventarioSede.findFirst({ where: { OR: [{ imei: equipo.imei }, { inventarioPrincipalId: id }] }, select: { id: true } }),
    tx.venta.findFirst({ where: { serial: equipo.imei }, select: { id: true } }),
    tx.prestamoSede.findMany({ where: { imei: equipo.imei }, select: { id: true, estado: true }, orderBy: { id: "asc" } }),
    tx.registroVendedorVenta.findFirst({
      where: { serialImei: equipo.imei, eliminadoEn: null },
      select: { id: true },
    }),
    // Successful Stand credit notes release these links atomically. A remaining
    // item must be resolved by that workflow, even when its invoice says ANULADA.
    tx.facturaInventarioStandItem.findFirst({ where: { imei: equipo.imei }, select: { id: true } }),
    equipo.sedeDestinoId === null ? null : tx.sede.findUnique({ where: { id: equipo.sedeDestinoId }, select: { nombre: true } }),
    tx.sede.findFirst({ where: { nombre: { equals: NOMBRE_SEDE_BODEGA, mode: "insensitive" } }, select: { id: true } }),
  ]);
  const bloqueos: string[] = [];
  if (!bodega) bloqueos.push("No existe la sede configurada como BODEGA PRINCIPAL.");
  if (equipo.estado !== "PAGO" || equipo.estadoCobro !== "PAGADO") {
    bloqueos.push("El equipo debe estar en PAGO y tener el cobro PAGADO para esta corrección.");
  }
  if (inventario) bloqueos.push("El equipo todavía tiene inventario en una sede. Resuelve ese inventario antes de devolverlo.");
  if (venta) bloqueos.push("El equipo tiene una venta vigente. Resuelve la venta antes de devolverlo.");
  if (prestamos.some(item => activeLoanStates.has(item.estado))) bloqueos.push("El equipo tiene un préstamo o trámite de devolución/pago activo.");
  if (prestamos.some(item => !activeLoanStates.has(item.estado) && !terminalLoanStates.has(item.estado))) {
    bloqueos.push("Hay un préstamo con estado no reconocido que requiere revisión.");
  }
  // A credit note does not make a still-editable commercial record historical.
  // Its normal deletion/release workflow must finish before correcting stock.
  if (registro) bloqueos.push("El equipo tiene un registro comercial vigente. Resuélvelo antes de devolverlo a bodega.");
  if (facturaStand) bloqueos.push("El equipo sigue vinculado a una factura de inventario Stand. Debe liberarse primero.");
  return {
    equipo, sedeDestinoNombre: sede?.nombre ?? null, bodegaId: bodega?.id ?? null, bloqueos,
    prestamosPagadosIds: prestamos.filter(item => item.estado === "PAGADO").map(item => item.id),
  };
}

export async function readWarehousePrincipalCorrection(idValue: unknown, session: CorrectionSession) {
  assertWarehouseCorrectionAccess(session);
  const id = parseWarehouseCorrectionId(idValue);
  return prisma.$transaction(async tx => {
    const current = await review(tx, id);
    return { equipo: equipoDto(current.equipo, current.sedeDestinoNombre), puedeCorregir: current.bloqueos.length === 0,
      bloqueos: current.bloqueos, pagosConservados: true as const };
  }, { isolationLevel: "RepeatableRead" });
}

function snapshot(equipo: Equipo) {
  return {
    id: equipo.id, estado: equipo.estado, estadoCobro: equipo.estadoCobro,
    sedeDestinoId: equipo.sedeDestinoId, fechaEnvio: equipo.fechaEnvio?.toISOString() ?? null,
    updatedAt: equipo.updatedAt.toISOString(),
  };
}

export async function correctWarehousePrincipalToStock(value: unknown, session: CorrectionSession) {
  const actor = assertWarehouseCorrectionAccess(session);
  const input = correctionInput(value);
  try {
    return await prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
      // Legacy writers do not all share an IMEI advisory lock. These short-lived
      // SHARE locks protect absent commercial/stock/loan rows from concurrent
      // insertion as well as existing rows. Acquire before the snapshot/read.
      await tx.$executeRaw`LOCK TABLE "FacturaInventarioStand", "FacturaInventarioStandItem", "InventarioSede", "PrestamoSede", "RegistroVendedorVenta", "Venta" IN SHARE MODE`;
      await tx.$queryRaw`SELECT "id" FROM "InventarioPrincipal" WHERE "id" = ${input.id} FOR UPDATE`;
      const current = await review(tx, input.id);
      if (current.equipo.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
        throw new WarehouseCorrectionError(409, "STALE_REVIEW", "El equipo cambió. Vuelve a revisar antes de corregirlo.");
      }
      if (current.bloqueos.length) {
        throw new WarehouseCorrectionError(409, "NOT_ELIGIBLE", "El equipo no puede volver a bodega mediante esta corrección.", current.bloqueos);
      }
      const annotation = `Corrección administrativa a BODEGA. Motivo: ${input.motivo}. Pagos y movimientos de caja conservados.`;
      const changed = await tx.inventarioPrincipal.updateMany({
        where: { id: input.id, updatedAt: input.expectedUpdatedAt, estado: "PAGO", estadoCobro: "PAGADO" },
        data: { estado: "BODEGA", estadoCobro: null, sedeDestinoId: null, fechaEnvio: null,
          observacion: current.equipo.observacion ? `${current.equipo.observacion}\n${annotation}` : annotation },
      });
      if (changed.count !== 1) throw new WarehouseCorrectionError(409, "STALE_REVIEW", "El equipo cambió. Vuelve a revisarlo.");
      const updated = await tx.inventarioPrincipal.findUniqueOrThrow({ where: { id: input.id }, select: equipoSelect });
      await tx.movimientoInventario.create({ data: {
        imei: updated.imei, tipoMovimiento: "CORRECCION_RETORNO_PAGADO_PRINCIPAL", referencia: updated.referencia,
        color: updated.color, costo: updated.costo, origen: "ADMIN", estadoFinanciero: null, sedeId: current.bodegaId,
        observacion: JSON.stringify({ version: 1, motivo: input.motivo, pagosConservados: true,
          actor: { usuarioId: actor.id, perfilId: actor.perfilId ?? null, perfilTipo: actor.perfilTipo ?? null, usuario: actor.usuario ?? null },
          antes: snapshot(current.equipo), despues: snapshot(updated),
          prestamosPagadosIds: current.prestamosPagadosIds }),
      } });
      return { ok: true as const, equipo: equipoDto(updated, null), pagosConservados: true as const };
    }, { isolationLevel: "Serializable", maxWait: 5000, timeout: 10000 });
  } catch (error) {
    if (error instanceof WarehouseCorrectionError) throw error;
    const databaseError = error as { code?: string; meta?: { code?: string } };
    if (["P2034", "P2028", "40001", "40P01", "55P03", "57014"].includes(databaseError.code ?? "")
      || ["40001", "40P01", "55P03", "57014"].includes(databaseError.meta?.code ?? "")) {
      throw new WarehouseCorrectionError(409, "CONCURRENT_CHANGE", "Hay otra operación en curso. Vuelve a revisar el equipo antes de corregirlo.");
    }
    throw error;
  }
}
