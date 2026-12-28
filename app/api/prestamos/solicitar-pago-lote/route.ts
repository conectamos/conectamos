import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esRolBodega, puedeAccederModulosOperativos } from "@/lib/access-control";
import { agregarEventoIphone } from "@/lib/bodega-iphone-data";
import {
  bloquearInventariosParaCobroIphone,
  CobroSedeIphoneModificadoError,
  obtenerTrasladosIphoneParaCobro,
} from "@/lib/bodega-iphone-cobro";
import {
  etiquetaSedeAcreedora,
  esDeudaEntreSedes,
  esEstadoDeuda,
  SolicitudPagoPrestamoModificadoError,
} from "@/lib/prestamos";

function parsePrestamoIds(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }

  return Array.from(
    new Set(
      value
        .map((item) => Number(item))
        .filter((item) => Number.isInteger(item) && item > 0)
    )
  );
}

type ContextoInventario = {
  prestamoId: number;
  inventarioId: number;
  sedeOrigenId: number;
  sedeDestinoId: number;
  costo: number;
};

function esIdValido(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseContextosInventario(
  value: unknown,
  idsSolicitados: unknown,
  prestamoIds: number[],
) {
  if (!Array.isArray(value) || value.length !== prestamoIds.length ||
      !Array.isArray(idsSolicitados) || idsSolicitados.length !== prestamoIds.length ||
      !idsSolicitados.every(esIdValido)) {
    return null;
  }

  const ids = new Set(prestamoIds);
  const inventarioIds = new Set<number>();
  const contextos = new Map<number, ContextoInventario>();
  for (const elemento of value) {
    if (!elemento || typeof elemento !== "object" || Array.isArray(elemento)) return null;
    const { prestamoId, inventarioId, sedeOrigenId, sedeDestinoId, costo } = elemento as Record<string, unknown>;
    if (!esIdValido(prestamoId) || !esIdValido(inventarioId) ||
        !esIdValido(sedeOrigenId) || !esIdValido(sedeDestinoId) || sedeOrigenId === sedeDestinoId ||
        typeof costo !== "number" || !Number.isFinite(costo) || costo <= 0 ||
        !ids.has(prestamoId) || contextos.has(prestamoId) || inventarioIds.has(inventarioId)) {
      return null;
    }
    contextos.set(prestamoId, { prestamoId, inventarioId, sedeOrigenId, sedeDestinoId, costo });
    inventarioIds.add(inventarioId);
  }
  return contextos;
}

function resumirImeis(imeis: string[]) {
  const visibles = imeis.slice(0, 8).join(", ");
  return imeis.length > 8 ? `${visibles} y ${imeis.length - 8} mas` : visibles;
}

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
    const idsSolicitados = body.prestamoIds ?? body.ids;
    const prestamoIds = parsePrestamoIds(idsSolicitados);

    if (prestamoIds.length === 0) {
      return NextResponse.json(
        { error: "Debes seleccionar al menos un prestamo para enviar a pagar" },
        { status: 400 }
      );
    }

    const contextosInventario = body.contextosInventario === undefined
      ? null
      : parseContextosInventario(body.contextosInventario, idsSolicitados, prestamoIds);
    if (body.contextosInventario !== undefined && !contextosInventario) {
      return NextResponse.json(
        { error: "Los contextos de inventario deben corresponder a los prestamos seleccionados." },
        { status: 400 }
      );
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(
      String(user.rolNombre || "").toUpperCase()
    );

    const prestamos = await prisma.prestamoSede.findMany({
      where: {
        id: {
          in: prestamoIds,
        },
      },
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

    if (prestamos.length !== prestamoIds.length) {
      if (contextosInventario) throw new SolicitudPagoPrestamoModificadoError();
      return NextResponse.json(
        { error: "Uno o mas prestamos seleccionados no existen" },
        { status: 404 }
      );
    }

    const prestamosOrdenados = prestamoIds
      .map((id) => prestamos.find((prestamo) => prestamo.id === id))
      .filter((prestamo): prestamo is NonNullable<typeof prestamo> =>
        Boolean(prestamo)
      );

    const noAutorizado = prestamosOrdenados.find(
      (prestamo) => !esAdmin && user.sedeId !== prestamo.sedeDestinoId
    );

    if (noAutorizado) {
      return NextResponse.json(
        {
          error: `Solo la sede destino puede solicitar el pago del prestamo #${noAutorizado.id}`,
        },
        { status: 403 }
      );
    }

    // Inventario confirms the original destination, creditor and amount.
    // On a debt reassigned before this request, the loan ID alone is not
    // enough to confirm the selection made by the operator.
    if (contextosInventario && prestamosOrdenados.some((prestamo) => {
      const contexto = contextosInventario.get(prestamo.id)!;
      return prestamo.estado !== "APROBADO" ||
        prestamo.sedeOrigenId !== contexto.sedeOrigenId ||
        prestamo.sedeDestinoId !== contexto.sedeDestinoId ||
        prestamo.costo !== contexto.costo;
    })) {
      throw new SolicitudPagoPrestamoModificadoError();
    }

    const noAprobado = prestamosOrdenados.find(
      (prestamo) => prestamo.estado !== "APROBADO"
    );

    if (noAprobado) {
      return NextResponse.json(
        {
          error: `El prestamo #${noAprobado.id} no esta aprobado. Estado actual: ${noAprobado.estado}`,
        },
        { status: 400 }
      );
    }

    const paresDestino = prestamosOrdenados.map((prestamo) => ({
      imei: prestamo.imei,
      sedeId: prestamo.sedeDestinoId,
    }));

    const inventarioDestino = await prisma.inventarioSede.findMany({
      where: {
        OR: paresDestino,
      },
      select: {
        id: true,
        imei: true,
        sedeId: true,
        estadoFinanciero: true,
        deboA: true,
      },
    });
    const inventarioDestinoMap = new Map<string, (typeof inventarioDestino)[number]>();
    const destinosDuplicados = new Set<string>();
    for (const item of inventarioDestino) {
      const key = `${item.imei}:${item.sedeId}`;
      if (inventarioDestinoMap.has(key)) destinosDuplicados.add(key);
      inventarioDestinoMap.set(key, item);
    }

    if (contextosInventario && prestamosOrdenados.some((prestamo) => {
      const key = `${prestamo.imei}:${prestamo.sedeDestinoId}`;
      return destinosDuplicados.has(key) ||
        inventarioDestinoMap.get(key)?.id !== contextosInventario.get(prestamo.id)!.inventarioId;
    })) {
      throw new SolicitudPagoPrestamoModificadoError();
    }

    const trasladosIphone = await obtenerTrasladosIphoneParaCobro(prisma, prestamosOrdenados.map((prestamo) => ({
      prestamoId: prestamo.id,
      inventario: inventarioDestinoMap.get(`${prestamo.imei}:${prestamo.sedeDestinoId}`),
    })));
    for (const prestamo of prestamosOrdenados) {
      const equipoDestino = inventarioDestinoMap.get(
        `${prestamo.imei}:${prestamo.sedeDestinoId}`
      );

      if (!equipoDestino) {
        return NextResponse.json(
          {
            error: `No se encontro el equipo destino del prestamo #${prestamo.id}`,
          },
          { status: 404 }
        );
      }

      if (!esEstadoDeuda(equipoDestino.estadoFinanciero)) {
        if (contextosInventario) throw new SolicitudPagoPrestamoModificadoError();
        return NextResponse.json(
          {
            error: `El equipo del prestamo #${prestamo.id} no esta en DEUDA`,
          },
          { status: 400 }
        );
      }

      if (!trasladosIphone.has(prestamo.id) && !esDeudaEntreSedes(equipoDestino.deboA)) {
        if (contextosInventario) throw new SolicitudPagoPrestamoModificadoError();
        return NextResponse.json(
          {
            error: `El prestamo #${prestamo.id} no debe pagarse entre sedes. El pago al proveedor se hace desde inventario.`,
          },
          { status: 400 }
        );
      }
    }

    const sedeIds = Array.from(
      new Set(
        prestamosOrdenados.flatMap((prestamo) => [
          prestamo.sedeOrigenId,
          prestamo.sedeDestinoId,
        ])
      )
    );
    const sedes = await prisma.sede.findMany({
      where: {
        id: {
          in: sedeIds,
        },
      },
      select: {
        id: true,
        nombre: true,
      },
    });
    const nombresSede = new Map(sedes.map((sede) => [sede.id, sede.nombre]));
    if (contextosInventario && prestamosOrdenados.some((prestamo) =>
      !trasladosIphone.has(prestamo.id) &&
      nombresSede.get(prestamo.sedeOrigenId)?.trim() !==
        inventarioDestinoMap.get(`${prestamo.imei}:${prestamo.sedeDestinoId}`)?.deboA?.trim()
    )) {
      throw new SolicitudPagoPrestamoModificadoError();
    }
    const solicitudEn = new Date();
    const total = prestamosOrdenados.reduce(
      (acumulado, prestamo) => acumulado + Number(prestamo.costo || 0),
      0
    );
    const imeis = prestamosOrdenados.map((prestamo) => prestamo.imei);

    await prisma.$transaction(async (tx) => {
      const inventariosIphone = [...trasladosIphone.values()].map((traslado) => traslado.inventarioSedeId);
      await bloquearInventariosParaCobroIphone(tx, inventariosIphone);
      // Claim every loan before emitting the movements. Ordered claims avoid
      // opposite lock ordering when two selected batches overlap.
      for (const prestamo of [...prestamosOrdenados].sort((a, b) => a.id - b.id)) {
        const cambio = await tx.prestamoSede.updateMany({
          where: {
            id: prestamo.id,
            estado: "APROBADO",
            sedeOrigenId: prestamo.sedeOrigenId,
            sedeDestinoId: prestamo.sedeDestinoId,
            costo: prestamo.costo,
          },
          data: {
            estado: "PAGO_PENDIENTE_APROBACION",
            montoPago: prestamo.costo,
            fechaSolicitudPago: solicitudEn,
            fechaAprobacionPago: null,
          },
        });
        if (cambio.count !== 1) {
          if (trasladosIphone.has(prestamo.id)) throw new CobroSedeIphoneModificadoError();
          throw new SolicitudPagoPrestamoModificadoError();
        }
      }
      for (const prestamo of prestamosOrdenados) {
        const trasladoIphone = trasladosIphone.get(prestamo.id);
        const sedeOrigenNombre = trasladoIphone ? "Bodega iPhone" : etiquetaSedeAcreedora(
          prestamo.sedeOrigenId,
          nombresSede.get(prestamo.sedeOrigenId)
        );
        const sedeDestinoNombre = etiquetaSedeAcreedora(
          prestamo.sedeDestinoId,
          nombresSede.get(prestamo.sedeDestinoId)
        );
        const equipoDestino = inventarioDestinoMap.get(
          `${prestamo.imei}:${prestamo.sedeDestinoId}`
        )!;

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
            tipoMovimiento: "PRESTAMO_SOLICITA_PAGO_LOTE",
            referencia: prestamo.referencia,
            color: prestamo.color || null,
            costo: prestamo.costo,
            sedeId: prestamo.sedeDestinoId,
            deboA: equipoDestino.deboA,
            estadoFinanciero: "DEUDA",
            origen: trasladoIphone ? "BODEGA_IPHONE" : "PRESTAMO",
            observacion: `${sedeDestinoNombre} solicita pago por lote a ${sedeOrigenNombre}. Prestamo #${prestamo.id}.`,
          },
        });
        if (trasladoIphone) {
          const actor = { id: user.id, nombre: user.perfilNombre || user.nombre };
          await agregarEventoIphone(tx, trasladoIphone.equipoId, "SOLICITUD_PAGO_SEDE", actor, {
            prestamoId: prestamo.id, sedeId: prestamo.sedeDestinoId, valor: prestamo.costo,
          });
        }
      }
    });

    return NextResponse.json({
      ok: true,
      mensaje: `Solicitud de pago enviada por lote: ${prestamosOrdenados.length} equipo(s).`,
      cantidad: prestamosOrdenados.length,
      total,
      imeis: resumirImeis(imeis),
    });
  } catch (error) {
    if (error instanceof CobroSedeIphoneModificadoError || error instanceof SolicitudPagoPrestamoModificadoError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("ERROR SOLICITAR PAGO LOTE:", error);
    return NextResponse.json(
      { error: "Error interno al solicitar pago por lote" },
      { status: 500 }
    );
  }
}
