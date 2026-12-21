import { NextResponse } from "next/server";
import { procesarPrestamoIphone } from "@/lib/bodega-iphone-logistica";
import { IphoneError } from "@/lib/bodega-iphone-domain";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esRolBodega, puedeAccederModulosOperativos } from "@/lib/access-control";
import {
  ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR,
  NOMBRE_SEDE_BODEGA,
  esEstadoInventarioBloqueadoPorPrestamo,
  etiquetaSedeAcreedora,
} from "@/lib/prestamos";

type AccionCierre = "RECHAZADO" | "CANCELADO";

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede cerrar solicitudes de prestamos" },
        { status: 403 }
      );
    }

    const body = await req.json();
    const id = Number(body.id);
    const accion = String(body.accion || "").toUpperCase() as AccionCierre;

    if (!id || (accion !== "RECHAZADO" && accion !== "CANCELADO")) {
      return NextResponse.json({ error: "Datos invalidos" }, { status: 400 });
    }

    const prestamo = await prisma.prestamoSede.findUnique({
      where: { id },
      select: {
        id: true,
        imei: true,
        referencia: true,
        color: true,
        costo: true,
        sedeOrigenId: true,
        sedeDestinoId: true,
        estado: true,
      },
    });

    if (!prestamo) {
      return NextResponse.json(
        { error: "Prestamo no encontrado" },
        { status: 404 }
      );
    }

    const mensajeIphone = await procesarPrestamoIphone(id, accion, user);
    if (mensajeIphone) return NextResponse.json({ ok: true, mensaje: mensajeIphone });

    const esBodega = esRolBodega(user.rolNombre);
    if (esBodega) {
      const principal = await prisma.sede.findFirst({
        where: { nombre: { equals: NOMBRE_SEDE_BODEGA, mode: "insensitive" } },
        select: { id: true },
      });
      if (!principal || (prestamo.sedeOrigenId !== principal.id && prestamo.sedeDestinoId !== principal.id)) {
        return NextResponse.json({ error: "BODEGA solo puede gestionar préstamos de bodega principal" }, { status: 403 });
      }
    }
    const esAdmin = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase()) || esBodega;
    const esOrigen = Number(user.sedeId) === Number(prestamo.sedeOrigenId);
    const esDestino = Number(user.sedeId) === Number(prestamo.sedeDestinoId);

    if (accion === "RECHAZADO" && !esAdmin && !esDestino) {
      return NextResponse.json(
        { error: "Solo la sede destino o el admin pueden rechazar la solicitud" },
        { status: 403 }
      );
    }

    if (accion === "CANCELADO" && !esAdmin && !esOrigen) {
      return NextResponse.json(
        { error: "Solo la sede origen o el admin pueden cancelar la solicitud" },
        { status: 403 }
      );
    }

    if (String(prestamo.estado || "").toUpperCase() !== "PENDIENTE") {
      return NextResponse.json(
        { error: "Solo se pueden cerrar prestamos pendientes" },
        { status: 400 }
      );
    }
    const sedes = await prisma.sede.findMany({
      where: {
        id: {
          in: [prestamo.sedeOrigenId, prestamo.sedeDestinoId],
        },
      },
      select: {
        id: true,
        nombre: true,
      },
    });
    const nombresSede = new Map(sedes.map((sede) => [sede.id, sede.nombre]));
    const sedeOrigenNombre = etiquetaSedeAcreedora(
      prestamo.sedeOrigenId,
      nombresSede.get(prestamo.sedeOrigenId)
    );
    const sedeDestinoNombre = etiquetaSedeAcreedora(
      prestamo.sedeDestinoId,
      nombresSede.get(prestamo.sedeDestinoId)
    );

    const itemOrigen = await prisma.inventarioSede.findFirst({
      where: {
        imei: prestamo.imei,
        sedeId: prestamo.sedeOrigenId,
      },
      select: {
        id: true,
        estadoActual: true,
        estadoAnterior: true,
        estadoFinanciero: true,
        deboA: true,
      },
    });

    await prisma.$transaction(async (tx) => {
      await tx.prestamoSede.update({
        where: { id: prestamo.id },
        data: {
          estado: accion,
        },
      });

      if (
        itemOrigen &&
        esEstadoInventarioBloqueadoPorPrestamo(itemOrigen.estadoActual)
      ) {
        await tx.inventarioSede.update({
          where: { id: itemOrigen.id },
          data: {
            estadoAnterior:
              itemOrigen.estadoActual || ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR,
            estadoActual: itemOrigen.estadoAnterior || "BODEGA",
            fechaMovimiento: new Date(),
            observacion:
              accion === "RECHAZADO"
                ? `Solicitud rechazada por la sede destino ${sedeDestinoNombre}.`
                : `Solicitud cancelada antes de aprobacion hacia ${sedeDestinoNombre}.`,
          },
        });
      }

      await tx.movimientoInventario.create({
        data: {
          imei: prestamo.imei,
          tipoMovimiento:
            accion === "RECHAZADO" ? "PRESTAMO_RECHAZADO" : "PRESTAMO_CANCELADO",
          referencia: prestamo.referencia,
          color: prestamo.color || null,
          costo: Number(prestamo.costo),
          sedeId: prestamo.sedeOrigenId,
          deboA: itemOrigen?.deboA ?? null,
          estadoFinanciero: itemOrigen?.estadoFinanciero ?? null,
          origen: "PRESTAMO",
          observacion:
            accion === "RECHAZADO"
              ? `${sedeDestinoNombre} rechazo la solicitud pendiente.`
              : `${sedeOrigenNombre} cancelo la solicitud pendiente antes de aprobacion.`,
        },
      });
    });

    return NextResponse.json({
      ok: true,
      mensaje:
        accion === "RECHAZADO"
          ? "Solicitud rechazada correctamente"
          : "Solicitud cancelada correctamente",
    });
  } catch (error) {
    if (error instanceof IphoneError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("ERROR CERRAR PRESTAMO PENDIENTE:", error);
    return NextResponse.json(
      { error: "Error cerrando la solicitud pendiente" },
      { status: 500 }
    );
  }
}
