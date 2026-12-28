import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { puedeAccederModulosOperativos } from "@/lib/access-control";
import { agregarEventoIphone } from "@/lib/bodega-iphone-data";
import { inventarioPagoSelect, estadoPermitePagoProveedor, obtenerContextoPagoProveedor, liquidarPagoDirectoProveedor } from "@/lib/inventario-pago-directo-proveedor";
import { ensureSolicitudesPagoProveedorSchema, obtenerSolicitudPagoProveedorPendiente, crearSolicitudPagoProveedor } from "@/lib/inventario-pagos-proveedor";
import {
  etiquetaSedeAcreedora,
  esDeudaEntreSedes,
  esProveedorPagoRequiereAprobacion,
  esEstadoDeuda,
} from "@/lib/prestamos";

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede pagar deuda de inventario" },
        { status: 403 }
      );
    }

    const body = await req.json();
    const id = Number(body.id);

    if (!id) {
      return NextResponse.json({ error: "ID invalido" }, { status: 400 });
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());

    await ensureSolicitudesPagoProveedorSchema();

    return await prisma.$transaction(async (tx) => {
      // Lock the debt before reading its current status, scope and cost. A
      // competing payment waits and then observes the committed settlement or
      // pending approval instead of creating a second expense/request.
      const bloqueo = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "InventarioSede" WHERE "id" = ${id} FOR UPDATE
      `;

      if (bloqueo.length === 0) {
        return NextResponse.json({ error: "Equipo no encontrado" }, { status: 404 });
      }

      const item = await tx.inventarioSede.findUnique({
        where: { id },
        select: inventarioPagoSelect,
      });

      if (!item) {
        return NextResponse.json(
          { error: "Equipo no encontrado" },
          { status: 404 }
        );
      }

      if (!esAdmin && item.sedeId !== user.sedeId) {
        return NextResponse.json({ error: "No autorizado" }, { status: 403 });
      }

      if (!esEstadoDeuda(item.estadoFinanciero)) {
        return NextResponse.json(
          { error: "Este equipo no tiene deuda activa" },
          { status: 400 }
        );
      }

      const sedeItemNombre = etiquetaSedeAcreedora(item.sedeId, item.sede?.nombre);

      if (!estadoPermitePagoProveedor(item)) {
        return NextResponse.json(
          {
            error:
              "Solo se puede pagar deuda del equipo que esta en BODEGA, VENDIDO, PRESTAMO, PRESTAMO PAGO o TRASLADO con deuda a proveedor.",
          },
          { status: 400 }
        );
      }

      if (esDeudaEntreSedes(item.deboA)) {
        return NextResponse.json(
          {
            error:
              "La deuda entre sedes debe solicitarse y aprobarse desde el modulo de prestamos.",
          },
          { status: 400 }
        );
      }

      const pendiente = await obtenerSolicitudPagoProveedorPendiente(tx, item.id);
      if (pendiente) {
        return NextResponse.json(
          { error: "Este pago ya está pendiente de aprobación", solicitudId: pendiente.id },
          { status: 409 }
        );
      }

      const {
        trasladoIphone, sedeBodegaId, inventarioPrincipalRelacionadoId, prestamosActivos,
        deudaProveedorDebeAprobarBodegaPrincipal, prestamoBodegaPrincipal,
      } = await obtenerContextoPagoProveedor(tx, item);

      if (trasladoIphone && (
        trasladoIphone.estado !== "RECIBIDO" || trasladoIphone.inventarioSedeId !== item.id || !prestamoBodegaPrincipal
      )) {
        return NextResponse.json(
          { error: "El cobro iPhone cambió de estado. Actualiza la página e inténtalo de nuevo." },
          { status: 409 }
        );
      }

      if (deudaProveedorDebeAprobarBodegaPrincipal) {
        const sedeAcreedoraId = trasladoIphone ? prestamoBodegaPrincipal!.sedeOrigenId : sedeBodegaId;
        if (sedeAcreedoraId <= 0) {
          return NextResponse.json(
            {
              error:
                "No se encontro Bodega Principal para solicitar aprobacion del pago.",
            },
            { status: 400 }
          );
        }

        if (sedeAcreedoraId === item.sedeId) {
          return NextResponse.json(
            { error: "No se puede solicitar pago hacia la misma sede" },
            { status: 400 }
          );
        }

        if (prestamoBodegaPrincipal?.estado === "PAGO_PENDIENTE_APROBACION") {
          return NextResponse.json(
            { error: "Este pago ya esta pendiente de aprobacion" },
            { status: 400 }
          );
        }

        const montoCobro = trasladoIphone ? prestamoBodegaPrincipal!.costo : item.costo;
        let prestamoPagoId = prestamoBodegaPrincipal?.id ?? null;

        if (prestamoPagoId) {
          await tx.prestamoSede.update({
            where: { id: prestamoPagoId },
            data: {
              sedeOrigenId: sedeAcreedoraId,
              sedeDestinoId: item.sedeId,
              estado: "PAGO_PENDIENTE_APROBACION",
              montoPago: montoCobro,
              fechaSolicitudPago: new Date(),
              fechaAprobacionPago: null,
            },
          });
        } else {
          const prestamoCreado = await tx.prestamoSede.create({
            data: {
              imei: item.imei,
              referencia: item.referencia,
              color: item.color || null,
              costo: item.costo,
              sedeOrigenId: sedeAcreedoraId,
              sedeDestinoId: item.sedeId,
              estado: "PAGO_PENDIENTE_APROBACION",
              montoPago: item.costo,
              fechaSolicitudPago: new Date(),
              fechaAprobacionPago: null,
            },
            select: {
              id: true,
            },
          });

          prestamoPagoId = prestamoCreado.id;
        }

        if (!trasladoIphone && inventarioPrincipalRelacionadoId && !item.inventarioPrincipalId) {
          await tx.inventarioSede.update({
            where: { id: item.id },
            data: {
              inventarioPrincipalId: inventarioPrincipalRelacionadoId,
            },
          });
        }

        const movimientoPendiente = await tx.movimientoCajaSede.findFirst({
          where: {
            prestamoId: prestamoPagoId,
          },
          select: {
            id: true,
          },
        });

        if (movimientoPendiente) {
          await tx.movimientoCajaSede.update({
            where: { id: movimientoPendiente.id },
            data: {
              sedeId: sedeAcreedoraId,
              tipo: "PENDIENTE_APROBACION",
              concepto: "PAGO PRESTAMO ENTRE SEDES",
              valor: montoCobro,
            },
          });
        } else {
          await tx.movimientoCajaSede.create({
            data: {
              sedeId: sedeAcreedoraId,
              tipo: "PENDIENTE_APROBACION",
              concepto: "PAGO PRESTAMO ENTRE SEDES",
              valor: montoCobro,
              prestamoId: prestamoPagoId,
            },
          });
        }

        await tx.movimientoInventario.create({
          data: {
            imei: item.imei,
            tipoMovimiento: "PRESTAMO_SOLICITA_PAGO",
            referencia: item.referencia,
            color: item.color || null,
            costo: montoCobro,
            sedeId: item.sedeId,
            deboA: item.deboA,
            estadoFinanciero: "DEUDA",
            origen: trasladoIphone ? "BODEGA_IPHONE" : item.origen || "PRINCIPAL",
            observacion: `${sedeItemNombre} solicita pagar deuda a ${trasladoIphone ? "Bodega iPhone" : "bodega principal"}. Prestamo #${prestamoPagoId}.`,
          },
        });

        if (trasladoIphone) {
          const actor = { id: user.id, nombre: user.perfilNombre || user.nombre };
          await agregarEventoIphone(tx, trasladoIphone.equipoId, "SOLICITUD_PAGO_SEDE", actor, {
            prestamoId: trasladoIphone.prestamoId, sedeId: item.sedeId, valor: montoCobro,
          });
        }

        return NextResponse.json({
          ok: true,
          mensaje: trasladoIphone
            ? "Solicitud de pago a Bodega iPhone enviada para aprobación en Préstamos."
            : "Solicitud de pago enviada. Bodega principal debe aprobarla desde Prestamos.",
        });
      }

      if (esProveedorPagoRequiereAprobacion(item.deboA)) {
        if (!Number.isFinite(item.costo) || item.costo <= 0) {
          return NextResponse.json({ error: "El valor de la deuda debe ser positivo" }, { status: 400 });
        }
        const solicitud = await crearSolicitudPagoProveedor(tx, item, {
          id: user.id,
          nombre: user.perfilNombre || user.nombre,
        });
        return NextResponse.json({
          ok: true,
          mensaje: "Solicitud de pago a proveedor enviada para aprobación de Administración central.",
          solicitudId: solicitud.id,
        });
      }

      await liquidarPagoDirectoProveedor(tx, item, prestamosActivos);
      return NextResponse.json({ ok: true, mensaje: "Deuda pagada correctamente" });

    }, { isolationLevel: "ReadCommitted", timeout: 15_000 });
  } catch (error) {
    console.error("ERROR PAGAR DEUDA INVENTARIO:", error);
    return NextResponse.json(
      { error: "Error interno pagando deuda" },
      { status: 500 }
    );
  }
}
