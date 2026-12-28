import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esAdministradorCentral } from "@/lib/access-control";
import { esEstadoDeuda, esProveedorPagoRequiereAprobacion } from "@/lib/prestamos";
import {
  bloquearSolicitudPagoProveedor, coincideSolicitudPagoProveedor,
  ensureSolicitudesPagoProveedorSchema, obtenerSolicitudPagoProveedor,
  resolverSolicitudPagoProveedor,
} from "@/lib/inventario-pagos-proveedor";
import {
  estadoPermitePagoProveedor, inventarioPagoSelect,
  liquidarPagoDirectoProveedor, obtenerContextoPagoProveedor,
} from "@/lib/inventario-pago-directo-proveedor";

export async function PATCH(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    if (!esAdministradorCentral(user)) {
      return NextResponse.json({ error: "Solo Administración central puede resolver estas solicitudes" }, { status: 403 });
    }

    const body = await req.json();
    const id = Number(body.id);
    const accion = body.accion;
    if (!Number.isSafeInteger(id) || id <= 0 || !["APROBAR", "RECHAZAR"].includes(accion)) {
      return NextResponse.json({ error: "Solicitud o acción inválida" }, { status: 400 });
    }

    await ensureSolicitudesPagoProveedorSchema();
    const actor = { id: user.id, nombre: user.perfilNombre || user.nombre };
    return await prisma.$transaction(async (tx) => {
      const referencia = await obtenerSolicitudPagoProveedor(tx, id);
      if (!referencia) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });

      // Misma dirección de bloqueo que la solicitud original: inventario, solicitud.
      const inventarios = await tx.$queryRaw<{ id: number }[]>`
        SELECT "id" FROM "InventarioSede" WHERE "id" = ${referencia.inventarioId} FOR UPDATE
      `;
      const solicitud = await bloquearSolicitudPagoProveedor(tx, id);
      if (!solicitud || solicitud.estado !== "PENDIENTE") {
        return NextResponse.json({ error: "Esta solicitud ya fue resuelta" }, { status: 409 });
      }
      if (accion === "RECHAZAR") {
        await resolverSolicitudPagoProveedor(tx, id, "RECHAZADA", actor);
        return NextResponse.json({ ok: true, mensaje: "Solicitud rechazada. La deuda sigue pendiente." });
      }

      const item = inventarios.length ? await tx.inventarioSede.findUnique({
        where: { id: solicitud.inventarioId }, select: inventarioPagoSelect,
      }) : null;
      if (!item || !esEstadoDeuda(item.estadoFinanciero) || !estadoPermitePagoProveedor(item) ||
        !esProveedorPagoRequiereAprobacion(item.deboA) || !coincideSolicitudPagoProveedor(solicitud, item)) {
        return NextResponse.json({
          error: "La deuda del equipo cambió. Rechaza esta solicitud y solicita el pago nuevamente.",
        }, { status: 409 });
      }

      const contexto = await obtenerContextoPagoProveedor(tx, item);
      if (contexto.deudaProveedorDebeAprobarBodegaPrincipal) {
        return NextResponse.json({
          error: "El equipo ahora tiene un cobro vinculado a Bodega. Rechaza esta solicitud y solicita el pago desde el flujo de Préstamos.",
        }, { status: 409 });
      }

      await liquidarPagoDirectoProveedor(tx, item, contexto.prestamosActivos);
      await resolverSolicitudPagoProveedor(tx, id, "APROBADA", actor);
      return NextResponse.json({ ok: true, mensaje: "Solicitud aprobada. Deuda pagada correctamente." });
    }, { isolationLevel: "ReadCommitted", timeout: 15_000 });
  } catch (error) {
    console.error("ERROR RESOLVER PAGO PROVEEDOR INVENTARIO:", error);
    return NextResponse.json({ error: "Error interno resolviendo el pago" }, { status: 500 });
  }
}
