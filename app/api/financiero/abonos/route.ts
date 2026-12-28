import { NextResponse } from "next/server";
import { esRolAdmin } from "@/lib/access-control";
import {
  desglosarTipoAbono,
  esAbonoFinanciera,
  esAbonoFinancieraTransferencia,
  resolverTipoAbono,
} from "@/lib/abonos-financieros";
import { requireFinancialAccess } from "@/lib/financial-access";
import prisma from "@/lib/prisma";

const ABONO_CAJA_MARKER = "ABONO_FINANCIERO_ID:";
const CONCEPTOS_ABONO_CAJA = ["ABONO FINANCIERA", "ABONO TRANSFERENCIA"];

const abonoSelect = {
  id: true,
  tipo: true,
  entidad: true,
  valor: true,
  observacion: true,
  sedeId: true,
  createdAt: true,
} as const;

function numeroValido(value: unknown) {
  return typeof value === "number" || typeof value === "string"
    ? Number(value)
    : NaN;
}

function idValido(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

async function leerObjeto(req: Request) {
  try {
    const value: unknown = await req.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function normalizarPayload(body: Record<string, unknown>) {
  return {
    entidad: typeof body.entidad === "string" ? body.entidad.trim() : "",
    observacion: String(body.observacion ?? "").trim(),
    sedeId: numeroValido(body.sedeId),
    valor: numeroValido(body.valor),
  };
}

function conceptoAbonoCaja(tipo: string) {
  return esAbonoFinanciera(tipo) ? "ABONO FINANCIERA" : "ABONO TRANSFERENCIA";
}

function descripcionAbonoCaja(abono: {
  id: number;
  tipo: string;
  entidad?: string | null;
  observacion?: string | null;
}) {
  const partes = [`${ABONO_CAJA_MARKER}${abono.id}`];

  if (esAbonoFinanciera(abono.tipo) && abono.entidad) {
    partes.push(`Entidad: ${abono.entidad}`);
  }

  if (abono.observacion) {
    partes.push(`Obs: ${abono.observacion}`);
  }

  return partes.join(" | ");
}

function movimientoAbonoWhere(id: number) {
  const marcador = `${ABONO_CAJA_MARKER}${id}`;
  // Match the entire ID, including receipts without entity or observation.
  return {
    concepto: { in: CONCEPTOS_ABONO_CAJA },
    OR: [
      { descripcion: marcador },
      { descripcion: { startsWith: `${marcador} | ` } },
    ],
  };
}

function publicarAbono<T extends { tipo: string }>(abono: T) {
  return { ...abono, ...desglosarTipoAbono(abono.tipo) };
}

function errorJson(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

class AbonoOperacionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function GET(req: Request) {
  try {
    const access = await requireFinancialAccess();

    if (!access.ok) {
      return access.response;
    }

    const { user, esAdmin: usuarioEsAdmin } = access;
    const url = new URL(req.url);
    const sedeIdParam = url.searchParams.get("sedeId");

    let where: { sedeId?: number } = {};

    if (usuarioEsAdmin) {
      if (sedeIdParam) {
        const sedeId = numeroValido(sedeIdParam);
        if (!idValido(sedeId)) return errorJson("Sede inválida", 400);
        where = { sedeId };
      }
    } else {
      if (!idValido(user.sedeId)) return errorJson("No tienes una sede autorizada", 403);
      where = { sedeId: user.sedeId };
    }

    const items = await prisma.abonoFinanciero.findMany({
      where,
      select: {
        ...abonoSelect,
        sede: {
          select: {
            nombre: true,
          },
        },
      },
      orderBy: {
        id: "desc",
      },
    });

    const total = items.reduce((acc, item) => acc + Number(item.valor || 0), 0);

    return NextResponse.json({
      ok: true,
      total,
      items: items.map(publicarAbono),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("ERROR LISTANDO ABONOS:", error);
    return errorJson("Error cargando detalle de abonos", 500);
  }
}

export async function POST(req: Request) {
  try {
    const access = await requireFinancialAccess();
    if (!access.ok) return access.response;

    const { user, esAdmin: usuarioEsAdmin } = access;
    const body = await leerObjeto(req);
    if (!body) return errorJson("La solicitud no es válida", 400);

    const { entidad, observacion, valor } = normalizarPayload(body);
    const sedeId = usuarioEsAdmin
      ? numeroValido(body.sedeId ?? user.sedeId)
      : user.sedeId;

    const resuelto = resolverTipoAbono(body.tipo, body.medioPago);
    if ("error" in resuelto) return errorJson(resuelto.error, 400);
    const tipo = resuelto.tipoAlmacenado;

    if (!Number.isFinite(valor) || valor <= 0) {
      return errorJson("El valor debe ser mayor a 0", 400);
    }
    if (esAbonoFinanciera(tipo) && !entidad) {
      return errorJson("Debes seleccionar una entidad", 400);
    }
    if (!idValido(sedeId)) {
      return errorJson("Sede inválida", 400);
    }

    const abono = await prisma.$transaction(async (tx) => {
      const sede = await tx.sede.findUnique({ where: { id: sedeId }, select: { id: true } });
      if (!sede) throw new AbonoOperacionError("Sede no encontrada", 404);

      const creado = await tx.abonoFinanciero.create({
        data: {
          tipo,
          entidad: esAbonoFinanciera(tipo) ? entidad : null,
          valor,
          observacion: observacion || null,
          sedeId,
        },
        select: abonoSelect,
      });

      if (!esAbonoFinancieraTransferencia(tipo)) {
        await tx.cajaMovimiento.create({
          data: {
            tipo: "INGRESO",
            concepto: conceptoAbonoCaja(tipo),
            valor,
            descripcion: descripcionAbonoCaja(creado),
            sedeId,
            createdAt: creado.createdAt,
          },
        });
      }

      return creado;
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Abono registrado correctamente",
      abono: publicarAbono(abono),
    });
  } catch (error) {
    if (error instanceof AbonoOperacionError) return errorJson(error.message, error.status);
    console.error("ERROR REGISTRANDO ABONO:", error);
    return errorJson("Error registrando abono", 500);
  }
}

export async function PATCH(req: Request) {
  try {
    const access = await requireFinancialAccess();
    if (!access.ok) return access.response;

    if (!access.esAdmin) {
      return errorJson("Solo el administrador puede editar abonos", 403);
    }

    const body = await leerObjeto(req);
    if (!body) return errorJson("La solicitud no es válida", 400);

    const id = numeroValido(body.id);
    const { entidad, observacion, sedeId, valor } = normalizarPayload(body);

    if (!idValido(id)) return errorJson("ID inválido", 400);
    const validado = resolverTipoAbono(body.tipo, body.medioPago);
    if ("error" in validado) return errorJson(validado.error, 400);

    if (!Number.isFinite(valor) || valor <= 0) {
      return errorJson("El valor debe ser mayor a 0", 400);
    }
    if (esAbonoFinanciera(validado.tipoAlmacenado) && !entidad) {
      return errorJson("Debes seleccionar una entidad", 400);
    }
    if (!idValido(sedeId)) return errorJson("Sede inválida", 400);

    const abono = await prisma.$transaction(async (tx) => {
      // Serialize corrections/deletions of the same receipt and its cash movement.
      await tx.$queryRaw`SELECT id FROM "AbonoFinanciero" WHERE id = ${id} FOR UPDATE`;
      const existente = await tx.abonoFinanciero.findUnique({
        where: { id },
        select: { tipo: true },
      });
      if (!existente) throw new AbonoOperacionError("Abono no encontrado", 404);

      const sede = await tx.sede.findUnique({ where: { id: sedeId }, select: { id: true } });
      if (!sede) throw new AbonoOperacionError("Sede no encontrada", 404);

      const resuelto = resolverTipoAbono(body.tipo, body.medioPago, existente.tipo);
      if ("error" in resuelto) throw new AbonoOperacionError(resuelto.error, 400);
      const tipo = resuelto.tipoAlmacenado;

      const actualizado = await tx.abonoFinanciero.update({
        where: { id },
        data: {
          tipo,
          entidad: esAbonoFinanciera(tipo) ? entidad : null,
          valor,
          observacion: observacion || null,
          sedeId,
        },
        select: { ...abonoSelect, updatedAt: true },
      });

      const movimientoWhere = movimientoAbonoWhere(id);
      if (esAbonoFinancieraTransferencia(tipo)) {
        // A financial receipt deposited in transfers does not affect cash.
        await tx.cajaMovimiento.deleteMany({ where: movimientoWhere });
      } else {
        const movimiento = await tx.cajaMovimiento.findFirst({
          where: movimientoWhere,
          select: { id: true },
          orderBy: { id: "asc" },
        });

        const dataMovimiento = {
          tipo: "INGRESO",
          concepto: conceptoAbonoCaja(tipo),
          valor,
          descripcion: descripcionAbonoCaja(actualizado),
          sedeId,
        };

        if (movimiento) {
          await tx.cajaMovimiento.update({
            where: { id: movimiento.id },
            data: dataMovimiento,
          });
          await tx.cajaMovimiento.deleteMany({
            where: { ...movimientoWhere, id: { not: movimiento.id } },
          });
        } else {
          await tx.cajaMovimiento.create({
            data: { ...dataMovimiento, createdAt: actualizado.createdAt },
          });
        }
      }

      return actualizado;
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Abono actualizado correctamente",
      abono: publicarAbono(abono),
    });
  } catch (error) {
    if (error instanceof AbonoOperacionError) return errorJson(error.message, error.status);
    console.error("ERROR ACTUALIZANDO ABONO:", error);
    return errorJson("Error actualizando abono", 500);
  }
}

export async function DELETE(req: Request) {
  try {
    const access = await requireFinancialAccess();
    if (!access.ok) return access.response;

    if (!esRolAdmin(access.user.rolNombre)) {
      return errorJson("Solo el administrador puede eliminar abonos", 403);
    }

    const body = await leerObjeto(req);
    if (!body) return errorJson("La solicitud no es válida", 400);
    const id = numeroValido(body.id);
    if (!idValido(id)) return errorJson("ID inválido", 400);

    await prisma.$transaction(async (tx) => {
      const eliminado = await tx.abonoFinanciero.deleteMany({ where: { id } });
      if (!eliminado.count) throw new AbonoOperacionError("Abono no encontrado", 404);

      await tx.cajaMovimiento.deleteMany({ where: movimientoAbonoWhere(id) });
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Abono eliminado correctamente",
    });
  } catch (error) {
    if (error instanceof AbonoOperacionError) return errorJson(error.message, error.status);
    console.error("ERROR ELIMINANDO ABONO:", error);
    return errorJson("Error eliminando abono", 500);
  }
}
