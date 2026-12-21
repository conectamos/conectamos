import { NextResponse } from "next/server";
import { obtenerTrasladoIphonePorInventario } from "@/lib/bodega-iphone-data";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esRolBodega, puedeAccederModulosOperativos } from "@/lib/access-control";
import {
  ESTADO_INVENTARIO_PRESTAMO,
  NOMBRE_SEDE_BODEGA,
  ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR,
  etiquetaSedeAcreedora,
  esEstadoDeuda,
  esProveedorFinser,
  esRegistroDestinoBloqueanteParaPrestamo,
} from "@/lib/prestamos";
import { esSedeVentas } from "@/lib/sedes";
import { EntidadOperativaInactivaError, validarSedesActivasOperacion } from "@/lib/active-operational-entities";

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede crear prestamos" },
        { status: 403 }
      );
    }

    const body = await req.json();
    const inventarioId = Number(body.inventarioId);
    const sedeDestinoId = Number(body.sedeDestinoId);

    if (!inventarioId || !sedeDestinoId) {
      return NextResponse.json({ error: "Datos invalidos" }, { status: 400 });
    }

    const inventario = await prisma.inventarioSede.findUnique({
      where: { id: inventarioId },
      select: {
        id: true,
        imei: true,
        referencia: true,
        color: true,
        costo: true,
        sedeId: true,
        estadoActual: true,
        estadoFinanciero: true,
        deboA: true,
        distribuidor: true,
        origen: true,
        inventarioPrincipalId: true,
        sede: {
          select: {
            nombre: true,
          },
        },
      },
    });

    if (!inventario) {
      return NextResponse.json(
        { error: "Equipo no encontrado en inventario" },
        { status: 404 }
      );
    }

    if (await obtenerTrasladoIphonePorInventario(prisma, inventario.id)) {
      return NextResponse.json({ error: "Devuelve el equipo a Bodega iPhone antes de reasignarlo a otra sede." }, { status: 409 });
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());
    if (esRolBodega(user.rolNombre)) {
      const principal = await prisma.sede.findFirst({
        where: { nombre: { equals: NOMBRE_SEDE_BODEGA, mode: "insensitive" } },
        select: { id: true },
      });
      if (!principal || inventario.sedeId !== principal.id) {
        return NextResponse.json({ error: "BODEGA solo puede enviar equipos de bodega principal" }, { status: 403 });
      }
    }

    if (!esAdmin && inventario.sedeId !== user.sedeId) {
      return NextResponse.json(
        { error: "No puedes prestar un equipo que no pertenece a tu sede" },
        { status: 403 }
      );
    }

    if (inventario.sedeId === sedeDestinoId) {
      return NextResponse.json(
        { error: "No puedes enviar un prestamo a la misma sede" },
        { status: 400 }
      );
    }

    if (esSedeVentas(inventario.sede?.nombre)) {
      return NextResponse.json(
        {
          error:
            "La sede VENTAS es informativa y no puede enviar equipos de inventario",
        },
        { status: 400 }
      );
    }

    if (String(inventario.estadoActual || "").toUpperCase() !== "BODEGA") {
      return NextResponse.json(
        {
          error: `Solo se pueden prestar equipos en BODEGA. Estado actual: ${inventario.estadoActual}`,
        },
        { status: 400 }
      );
    }

    const trasladaDeudaDePrincipal =
      esEstadoDeuda(inventario.estadoFinanciero) &&
      esProveedorFinser(inventario.deboA);
    const sedeOrigenNombre = etiquetaSedeAcreedora(
      inventario.sedeId,
      inventario.sede?.nombre
    );

    const sedeDestino = await prisma.sede.findUnique({
      where: { id: sedeDestinoId },
      select: { id: true, nombre: true },
    });

    if (!sedeDestino) {
      return NextResponse.json(
        { error: "La sede destino no existe" },
        { status: 404 }
      );
    }

    if (esSedeVentas(sedeDestino.nombre)) {
      return NextResponse.json(
        {
          error:
            "La sede VENTAS es informativa y no puede recibir equipos de inventario",
        },
        { status: 400 }
      );
    }

    const existeEnDestino = await prisma.inventarioSede.findFirst({
      where: {
        imei: inventario.imei,
        sedeId: sedeDestinoId,
      },
      select: {
        id: true,
        estadoActual: true,
      },
    });

    if (
      existeEnDestino &&
      esRegistroDestinoBloqueanteParaPrestamo(existeEnDestino.estadoActual)
    ) {
      return NextResponse.json(
        {
          error: `Ese IMEI ya existe activo en la sede destino. Estado actual: ${existeEnDestino.estadoActual || "SIN ESTADO"}`,
        },
        { status: 400 }
      );
    }

    const prestamoActivoSalida = await prisma.prestamoSede.findFirst({
      where: {
        imei: inventario.imei,
        sedeOrigenId: inventario.sedeId,
        estado: {
          in: ["PENDIENTE", "APROBADO", "PAGO_PENDIENTE_APROBACION"],
        },
      },
      select: { id: true },
    });

    if (prestamoActivoSalida) {
      return NextResponse.json(
        { error: "Ese equipo ya tiene un prestamo saliente activo desde tu sede" },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await validarSedesActivasOperacion(tx, [inventario.sedeId, sedeDestinoId]);
      await tx.prestamoSede.create({
        data: {
          imei: inventario.imei,
          referencia: inventario.referencia,
          color: inventario.color || null,
          costo: inventario.costo,
          sedeOrigenId: inventario.sedeId,
          sedeDestinoId,
          estado: "PENDIENTE",
        },
      });

      await tx.inventarioSede.update({
        where: { id: inventario.id },
        data: {
          estadoAnterior: inventario.estadoActual || null,
          estadoActual: ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR,
          fechaMovimiento: new Date(),
          observacion: trasladaDeudaDePrincipal
            ? `Solicitud enviada a ${sedeDestino.nombre}. La deuda FINSER solo se trasladara cuando la sede destino apruebe el prestamo.`
            : `Solicitud enviada a ${sedeDestino.nombre}. Pendiente por aprobacion en sede destino.`,
        },
      });

      await tx.movimientoInventario.create({
        data: {
          imei: inventario.imei,
          tipoMovimiento: "PRESTAMO_ENTRE_SEDES",
          referencia: inventario.referencia,
          color: inventario.color || null,
          costo: inventario.costo,
          sedeId: inventario.sedeId,
          deboA: inventario.deboA,
          estadoFinanciero: inventario.estadoFinanciero,
          origen: ESTADO_INVENTARIO_PRESTAMO,
          observacion: trasladaDeudaDePrincipal
            ? `Solicitud de prestamo enviada desde ${sedeOrigenNombre} hacia ${sedeDestino.nombre}. La deuda FINSER se trasladara cuando el destino apruebe.`
            : `Solicitud de prestamo enviada desde ${sedeOrigenNombre} hacia ${sedeDestino.nombre}. Pendiente por aprobacion.`,
        },
      });
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Solicitud de prestamo enviada. La sede destino debe aprobarla para recibir el equipo.",
    });
  } catch (error) {
    if (error instanceof EntidadOperativaInactivaError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("ERROR CREAR PRESTAMO DESDE INVENTARIO:", error);
    return NextResponse.json(
      { error: "Error interno al crear prestamo entre sedes" },
      { status: 500 }
    );
  }
}
