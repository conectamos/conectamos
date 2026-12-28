import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esRolBodega, puedeAccederModulosOperativos } from "@/lib/access-control";
import { agregarEventoIphone } from "@/lib/bodega-iphone-data";
import {
  bloquearInventariosParaCobroIphone,
  CobroSedeIphoneModificadoError,
  obtenerTrasladoIphoneParaCobro,
} from "@/lib/bodega-iphone-cobro";
import {
  etiquetaSedeAcreedora,
  esDeudaEntreSedes,
  esEstadoDeuda,
  SolicitudPagoPrestamoModificadoError,
} from "@/lib/prestamos";

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (esRolBodega(user.rolNombre)) {
      return NextResponse.json(
        { error: "El rol BODEGA no tiene permisos para gestionar pagos" },
        { status: 403 }
      );
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede solicitar pagos de prestamos" },
        { status: 403 }
      );
    }

    const body = await req.json();
    const id = Number(body.id);

    if (!id) {
      return NextResponse.json(
        { error: "ID de prestamo invalido" },
        { status: 400 }
      );
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());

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

    if (!esAdmin && user.sedeId !== prestamo.sedeDestinoId) {
      return NextResponse.json(
        { error: "Solo la sede destino puede solicitar el pago" },
        { status: 403 }
      );
    }

    if (prestamo.estado !== "APROBADO") {
      return NextResponse.json(
        { error: `No se puede solicitar pago. Estado actual: ${prestamo.estado}` },
        { status: 400 }
      );
    }

    const equipoDestino = await prisma.inventarioSede.findFirst({
      where: {
        imei: prestamo.imei,
        sedeId: prestamo.sedeDestinoId,
      },
      select: {
        id: true,
        estadoFinanciero: true,
        deboA: true,
      },
    });

    if (!equipoDestino) {
      return NextResponse.json(
        { error: "El equipo no existe en la sede destino" },
        { status: 404 }
      );
    }

    if (!esEstadoDeuda(equipoDestino.estadoFinanciero)) {
      return NextResponse.json(
        {
          error: `El equipo no esta en DEUDA. Estado financiero actual: ${equipoDestino.estadoFinanciero}`,
        },
        { status: 400 }
      );
    }

    const trasladoIphone = await obtenerTrasladoIphoneParaCobro(prisma, prestamo.id, equipoDestino);
    if (!trasladoIphone && !esDeudaEntreSedes(equipoDestino.deboA)) {
      return NextResponse.json(
        {
          error:
            "Este equipo no debe pagarse entre sedes. El pago al proveedor se hace desde inventario.",
        },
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
    const sedeOrigenNombre = trasladoIphone ? "Bodega iPhone" : etiquetaSedeAcreedora(
      prestamo.sedeOrigenId,
      nombresSede.get(prestamo.sedeOrigenId)
    );
    const sedeDestinoNombre = etiquetaSedeAcreedora(
      prestamo.sedeDestinoId,
      nombresSede.get(prestamo.sedeDestinoId)
    );

    await prisma.$transaction(async (tx) => {
      const data = {
        estado: "PAGO_PENDIENTE_APROBACION",
        montoPago: prestamo.costo,
        fechaSolicitudPago: new Date(),
      };
      if (trasladoIphone) {
        await bloquearInventariosParaCobroIphone(tx, [equipoDestino.id]);
      }
      const cambio = await tx.prestamoSede.updateMany({
        where: {
          id: prestamo.id,
          estado: "APROBADO",
          sedeOrigenId: prestamo.sedeOrigenId,
          sedeDestinoId: prestamo.sedeDestinoId,
          costo: prestamo.costo,
        },
        data,
      });
      if (cambio.count !== 1) {
        if (trasladoIphone) throw new CobroSedeIphoneModificadoError();
        throw new SolicitudPagoPrestamoModificadoError();
      }

      const movimientoPendiente = await tx.movimientoCajaSede.findFirst({
        where: {
          prestamoId: prestamo.id,
        },
        select: {
          id: true,
        },
      });

      if (movimientoPendiente) {
        await tx.movimientoCajaSede.update({
          where: { id: movimientoPendiente.id },
          data: {
            sedeId: prestamo.sedeOrigenId,
            tipo: "PENDIENTE_APROBACION",
            concepto: "PAGO PRESTAMO ENTRE SEDES",
            valor: prestamo.costo,
          },
        });
      } else {
        await tx.movimientoCajaSede.create({
          data: {
            sedeId: prestamo.sedeOrigenId,
            tipo: "PENDIENTE_APROBACION",
            concepto: "PAGO PRESTAMO ENTRE SEDES",
            valor: prestamo.costo,
            prestamoId: prestamo.id,
          },
        });
      }

      await tx.movimientoInventario.create({
        data: {
          imei: prestamo.imei,
          tipoMovimiento: "PRESTAMO_SOLICITA_PAGO",
          referencia: prestamo.referencia,
          color: prestamo.color || null,
          costo: prestamo.costo,
          sedeId: prestamo.sedeDestinoId,
          deboA: equipoDestino.deboA,
          estadoFinanciero: "DEUDA",
          origen: trasladoIphone ? "BODEGA_IPHONE" : "PRESTAMO",
          observacion: `${sedeDestinoNombre} solicita pagar a ${sedeOrigenNombre}. Prestamo #${prestamo.id}.`,
        },
      });
      if (trasladoIphone) {
        const actor = { id: user.id, nombre: user.perfilNombre || user.nombre };
        await agregarEventoIphone(tx, trasladoIphone.equipoId, "SOLICITUD_PAGO_SEDE", actor, {
          prestamoId: prestamo.id, sedeId: prestamo.sedeDestinoId, valor: prestamo.costo,
        });
      }
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Solicitud de pago enviada correctamente",
      valorSolicitado: prestamo.costo,
    });
  } catch (error) {
    if (error instanceof CobroSedeIphoneModificadoError || error instanceof SolicitudPagoPrestamoModificadoError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("ERROR SOLICITAR PAGO PRESTAMO:", error);
    return NextResponse.json(
      { error: "Error interno al solicitar pago" },
      { status: 500 }
    );
  }
}
