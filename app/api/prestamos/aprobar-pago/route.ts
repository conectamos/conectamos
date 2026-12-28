import { NextResponse } from "next/server";
import { CONCEPTO_CAJA_IPHONE_ANGIE } from "@/lib/cash-sede-policy";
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
  NOMBRE_SEDE_BODEGA,
  ESTADO_INVENTARIO_PRESTAMO_PAGO,
  etiquetaSedeAcreedora,
  esDeudaEntreSedes,
  esDeudaProveedor,
  esEstadoDeuda,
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
        { error: "Este perfil no puede aprobar pagos de prestamos" },
        { status: 403 }
      );
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());
    const body = await req.json();
    const prestamoId = Number(body.prestamoId ?? body.id);

    if (!prestamoId) {
      return NextResponse.json(
        { error: "ID de prestamo invalido" },
        { status: 400 }
      );
    }

    const prestamo = await prisma.prestamoSede.findUnique({
      where: { id: prestamoId },
      select: {
        id: true,
        imei: true,
        referencia: true,
        color: true,
        costo: true,
        sedeOrigenId: true,
        sedeDestinoId: true,
        estado: true,
        montoPago: true,
      },
    });

    if (!prestamo) {
      return NextResponse.json(
        { error: "Prestamo no encontrado" },
        { status: 404 }
      );
    }

    if (prestamo.estado !== "PAGO_PENDIENTE_APROBACION") {
      return NextResponse.json(
        { error: "Este prestamo no esta pendiente de aprobacion" },
        { status: 400 }
      );
    }

    const montoEsperado = Number(prestamo.costo || 0);
    const montoSolicitado = Number(prestamo.montoPago || 0);

    if (!montoSolicitado || montoSolicitado <= 0) {
      return NextResponse.json(
        { error: "El prestamo no tiene un monto de pago valido" },
        { status: 400 }
      );
    }

    if (montoSolicitado !== montoEsperado) {
      return NextResponse.json(
        {
          error: `El monto de pago debe ser exacto. Valor esperado: ${montoEsperado}`,
        },
        { status: 400 }
      );
    }

    const sedeBodegaPrincipal = await prisma.sede.findFirst({
      where: {
        nombre: {
          equals: NOMBRE_SEDE_BODEGA,
          mode: "insensitive",
        },
      },
      select: {
        id: true,
      },
    });
    const sedeBodegaId = sedeBodegaPrincipal?.id ?? -1;

    const equipoDestino = await prisma.inventarioSede.findFirst({
      where: {
        imei: prestamo.imei,
        sedeId: prestamo.sedeDestinoId,
      },
      select: {
        id: true,
        estadoFinanciero: true,
        deboA: true,
        origen: true,
        inventarioPrincipalId: true,
      },
    });

    const equipoOrigen = await prisma.inventarioSede.findFirst({
      where: {
        imei: prestamo.imei,
        sedeId: prestamo.sedeOrigenId,
        estadoActual: "PRESTAMO",
      },
      select: {
        id: true,
        estadoFinanciero: true,
        deboA: true,
      },
    });

    if (!equipoDestino) {
      return NextResponse.json(
        { error: "No se encontraron los registros del prestamo" },
        { status: 404 }
      );
    }

    const trasladoIphone = await obtenerTrasladoIphoneParaCobro(prisma, prestamo.id, equipoDestino);
    const destinoMarcadoComoPrincipal =
      String(equipoDestino.origen || "").trim().toUpperCase() ===
        "PRINCIPAL" || !!equipoDestino.inventarioPrincipalId;
    const destinoTieneDeudaProveedor =
      esEstadoDeuda(equipoDestino.estadoFinanciero) &&
      esDeudaProveedor(equipoDestino.deboA);
    const prestamoDesdeBodegaPrincipal =
      !trasladoIphone && destinoMarcadoComoPrincipal && destinoTieneDeudaProveedor;
    const sedeAcreedoraId =
      prestamoDesdeBodegaPrincipal && sedeBodegaId > 0
        ? sedeBodegaId
        : prestamo.sedeOrigenId;
    const sedes = await prisma.sede.findMany({
      where: {
        id: {
          in: Array.from(
            new Set([
              prestamo.sedeOrigenId,
              prestamo.sedeDestinoId,
              sedeAcreedoraId,
            ])
          ),
        },
      },
      select: {
        id: true,
        nombre: true,
        soloInventarioPorCobrar: true,
      },
    });
    const nombresSede = new Map(sedes.map((sede) => [sede.id, sede.nombre]));
    const sedeDestinoNombre = etiquetaSedeAcreedora(
      prestamo.sedeDestinoId,
      nombresSede.get(prestamo.sedeDestinoId)
    );
    const sedeAcreedoraNombre = trasladoIphone
      ? "Bodega iPhone"
      : prestamoDesdeBodegaPrincipal && sedeBodegaPrincipal?.id === sedeAcreedoraId
        ? NOMBRE_SEDE_BODEGA
        : etiquetaSedeAcreedora(sedeAcreedoraId, nombresSede.get(sedeAcreedoraId));

    if (!esAdmin && user.sedeId !== sedeAcreedoraId) {
      return NextResponse.json({ error: "No autorizado" }, { status: 403 });
    }

    if (!trasladoIphone && !prestamoDesdeBodegaPrincipal && !equipoOrigen) {
      return NextResponse.json(
        { error: "No se encontraron los registros del prestamo" },
        { status: 404 }
      );
    }

    if (
      prestamoDesdeBodegaPrincipal &&
      (!esEstadoDeuda(equipoDestino.estadoFinanciero) ||
        !esDeudaProveedor(equipoDestino.deboA))
    ) {
      return NextResponse.json(
        {
          error:
            "Este equipo no tiene una deuda de bodega principal pendiente de aprobacion.",
        },
        { status: 400 }
      );
    }

    if (!trasladoIphone && !prestamoDesdeBodegaPrincipal && !esDeudaEntreSedes(equipoDestino.deboA)) {
      return NextResponse.json(
        {
          error:
            "Este equipo no tiene una deuda entre sedes pendiente de aprobacion.",
        },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      const sedeDestinoActual = await tx.sede.findUniqueOrThrow({
        where: { id: prestamo.sedeDestinoId },
        select: { soloInventarioPorCobrar: true },
      });
      const sedeDestinoSoloInventario = sedeDestinoActual.soloInventarioPorCobrar === true;
      const data = {
        sedeOrigenId: sedeAcreedoraId,
        estado: "PAGADO",
        fechaAprobacionPago: new Date(),
      };
      if (trasladoIphone) {
        await bloquearInventariosParaCobroIphone(tx, [equipoDestino.id]);
        const cambio = await tx.prestamoSede.updateMany({
          where: {
            id: prestamo.id,
            estado: "PAGO_PENDIENTE_APROBACION",
            montoPago: montoSolicitado,
          },
          data,
        });
        if (cambio.count !== 1) throw new CobroSedeIphoneModificadoError();
      } else {
        await tx.prestamoSede.update({ where: { id: prestamo.id }, data });
      }

      await tx.cajaMovimiento.create({
        data: {
          tipo: "INGRESO",
          concepto: trasladoIphone ? CONCEPTO_CAJA_IPHONE_ANGIE : "PAGO PRESTAMO ENTRE SEDES",
          valor: montoSolicitado,
          descripcion: trasladoIphone
            ? `Ingreso por aprobación de pago a Bodega iPhone desde ${sedeDestinoNombre}. Préstamo #${prestamo.id}. 1 equipo: IMEI ${prestamo.imei}.`
            : prestamoDesdeBodegaPrincipal
              ? `Ingreso por aprobacion de pago a bodega principal IMEI ${prestamo.imei} desde ${sedeDestinoNombre}`
              : `Ingreso por aprobacion de pago prestamo IMEI ${prestamo.imei} desde ${sedeDestinoNombre}`,
          sedeId: sedeAcreedoraId,
        },
      });

      // The payment remains in the loan ledger/receipt. Inventory-only sites
      // do not operate a cash drawer, while the creditor still receives income.
      if (!sedeDestinoSoloInventario) await tx.cajaMovimiento.create({
        data: {
          tipo: "EGRESO",
          concepto: "PAGO PRESTAMO ENTRE SEDES",
          valor: montoSolicitado,
          descripcion: prestamoDesdeBodegaPrincipal || trasladoIphone
            ? `Egreso por pago aprobado a ${trasladoIphone ? "Bodega iPhone" : "bodega principal"} IMEI ${prestamo.imei}`
            : `Egreso por pago aprobado de prestamo IMEI ${prestamo.imei} hacia ${sedeAcreedoraNombre}`,
          sedeId: prestamo.sedeDestinoId,
        },
      });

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
            tipo: "INGRESO",
            concepto: "PAGO PRESTAMO ENTRE SEDES",
            valor: montoSolicitado,
            sedeId: sedeAcreedoraId,
          },
        });
      } else {
        await tx.movimientoCajaSede.create({
          data: {
            sedeId: sedeAcreedoraId,
            tipo: "INGRESO",
            concepto: "PAGO PRESTAMO ENTRE SEDES",
            valor: montoSolicitado,
            prestamoId: prestamo.id,
          },
        });
      }

      await tx.movimientoCajaSede.create({
        data: {
          sedeId: prestamo.sedeDestinoId,
          tipo: "EGRESO",
          concepto: "PAGO PRESTAMO ENTRE SEDES",
          valor: montoSolicitado,
          prestamoId: prestamo.id,
        },
      });

      if (sedeDestinoSoloInventario && !trasladoIphone) {
        await tx.inventarioSede.delete({
          where: { id: equipoDestino.id },
        });
      } else {
        await tx.inventarioSede.update({
          where: { id: equipoDestino.id },
          data: {
            estadoFinanciero: "PAGO",
            deboA: null,
            fechaMovimiento: new Date(),
            observacion: prestamoDesdeBodegaPrincipal
              ? "Pago aprobado a bodega principal"
              : `Pago aprobado a ${sedeAcreedoraNombre}`,
          },
        });
      }

      if (prestamoDesdeBodegaPrincipal) {
        if (equipoDestino.inventarioPrincipalId) {
          await tx.inventarioPrincipal.update({
            where: { id: equipoDestino.inventarioPrincipalId },
            data: {
              estado: "PAGO",
              estadoCobro: "PAGADO",
            },
          });
        } else {
          await tx.inventarioPrincipal.updateMany({
            where: {
              imei: prestamo.imei,
              estado: "PRESTAMO",
            },
            data: {
              estado: "PAGO",
              estadoCobro: "PAGADO",
            },
          });
        }
      } else if (equipoOrigen && !trasladoIphone) {
        const origenConDeudaProveedor =
          esEstadoDeuda(equipoOrigen.estadoFinanciero) &&
          esDeudaProveedor(equipoOrigen.deboA);

        if (origenConDeudaProveedor) {
          await tx.inventarioSede.update({
            where: { id: equipoOrigen.id },
            data: {
              estadoActual: ESTADO_INVENTARIO_PRESTAMO_PAGO,
              fechaMovimiento: new Date(),
              observacion: `Prestamo pagado por ${sedeDestinoNombre}. Queda cerrado como prestamo pago y la deuda con proveedor sigue pendiente.`,
            },
          });
        } else {
          await tx.inventarioSede.delete({
            where: { id: equipoOrigen.id },
          });
        }
      }

      const observacionPagoPrincipal = sedeDestinoSoloInventario
        ? `Pago total aprobado a bodega principal. Sede destino: ${sedeDestinoNombre}. Inventario del stand retirado por pago.`
        : `Pago total aprobado a bodega principal. Sede destino: ${sedeDestinoNombre}.`;

      await tx.movimientoInventario.create({
        data: {
          imei: prestamo.imei,
          tipoMovimiento: "PAGO_PRESTAMO_APROBADO",
          referencia: prestamo.referencia,
          color: prestamo.color || null,
          costo: prestamo.costo,
          sedeId: prestamo.sedeDestinoId,
          deboA: null,
          estadoFinanciero: "PAGO",
          origen: trasladoIphone
            ? "BODEGA_IPHONE"
            : prestamoDesdeBodegaPrincipal
              ? "PAGO_BODEGA_PRINCIPAL"
              : "PRESTAMO_SEDE",
          observacion: prestamoDesdeBodegaPrincipal
            ? observacionPagoPrincipal
            : `Pago total aprobado del prestamo. Sede origen: ${sedeAcreedoraNombre}. Sede destino: ${sedeDestinoNombre}.`,
        },
      });
      if (trasladoIphone) {
        const actor = { id: user.id, nombre: user.perfilNombre || user.nombre };
        await agregarEventoIphone(tx, trasladoIphone.equipoId, "PAGO_SEDE", actor, {
          prestamoId: prestamo.id, sedeId: prestamo.sedeDestinoId, valor: montoSolicitado,
        });
      }
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Pago aprobado correctamente",
    });
  } catch (error) {
    if (error instanceof CobroSedeIphoneModificadoError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("ERROR APROBAR PAGO PRESTAMO:", error);
    return NextResponse.json(
      { error: "Error interno al aprobar pago" },
      { status: 500 }
    );
  }
}
