import type { Prisma } from "@/app/generated/prisma/client";
import { obtenerTrasladoIphonePorInventario } from "@/lib/bodega-iphone-data";
import { NOMBRE_SEDE_BODEGA, esAcreedorPagoIphoneAngie, esDeudaProveedor, esProveedorPagoRequiereAprobacion } from "@/lib/prestamos";

export const inventarioPagoSelect = {
  id: true,
  imei: true,
  referencia: true,
  color: true,
  costo: true,
  sedeId: true,
  estadoActual: true,
  estadoAnterior: true,
  estadoFinanciero: true,
  deboA: true,
  origen: true,
  inventarioPrincipalId: true,
  sede: {
    select: {
      nombre: true,
      soloInventarioPorCobrar: true,
    },
  },
} satisfies Prisma.InventarioSedeSelect;

export type InventarioPagoProveedor = Prisma.InventarioSedeGetPayload<{ select: typeof inventarioPagoSelect }>;

export function estadoPermitePagoProveedor(item: InventarioPagoProveedor) {
  const estado = String(item.estadoActual || "").toUpperCase();
  return estado === "BODEGA" || estado === "VENDIDO" ||
    (esDeudaProveedor(item.deboA) && ["PRESTAMO", "TRASLADO", "PRESTAMO_PAGO"].includes(estado));
}

export async function obtenerContextoPagoProveedor(tx: Prisma.TransactionClient, item: InventarioPagoProveedor) {
  const trasladoIphone = esAcreedorPagoIphoneAngie(item.deboA)
    ? await obtenerTrasladoIphonePorInventario(tx, item.id)
    : null;
  const sedeBodegaPrincipal = await tx.sede.findFirst({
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
  const inventarioPrincipalRelacionado = trasladoIphone
    ? null
    : await tx.inventarioPrincipal.findUnique({
        where: item.inventarioPrincipalId ? { id: item.inventarioPrincipalId } : { imei: item.imei },
        select: { id: true },
      });
  const inventarioPrincipalRelacionadoId =
    item.inventarioPrincipalId || inventarioPrincipalRelacionado?.id || null;

  const prestamosActivos = await tx.prestamoSede.findMany({
    where: {
      imei: item.imei,
      estado: {
        in: ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
      },
    },
    select: {
      id: true,
      sedeOrigenId: true,
      sedeDestinoId: true,
      estado: true,
      costo: true,
    },
  });

  const prestamosDestinoActual = prestamosActivos.filter(
    (prestamo) => prestamo.sedeDestinoId === item.sedeId
  );
  const prestamoPrincipal = prestamosDestinoActual.find((prestamo) => prestamo.sedeOrigenId === sedeBodegaId);
  const requiereAprobacion = esProveedorPagoRequiereAprobacion(item.deboA);
  const vinculoPrincipal = requiereAprobacion
    ? Boolean(inventarioPrincipalRelacionado || prestamoPrincipal)
    : String(item.origen || "").trim().toUpperCase() === "PRINCIPAL" || !!inventarioPrincipalRelacionadoId;
  const deudaProveedorDebeAprobarBodegaPrincipal =
    esDeudaProveedor(item.deboA) &&
    (Boolean(trasladoIphone) || (item.sedeId !== sedeBodegaId && vinculoPrincipal));
  const prestamoBodegaPrincipal = trasladoIphone
    ? prestamosDestinoActual.find((prestamo) => prestamo.id === trasladoIphone.prestamoId)
    : deudaProveedorDebeAprobarBodegaPrincipal
      ? prestamoPrincipal || (requiereAprobacion ? null : prestamosDestinoActual[0])
      : null;
  return { trasladoIphone, sedeBodegaId, inventarioPrincipalRelacionadoId, prestamosActivos,
    deudaProveedorDebeAprobarBodegaPrincipal, prestamoBodegaPrincipal };
}

export async function liquidarPagoDirectoProveedor(
  tx: Prisma.TransactionClient,
  item: InventarioPagoProveedor,
  prestamosActivos: Awaited<ReturnType<typeof obtenerContextoPagoProveedor>>["prestamosActivos"],
  { registrarEgreso = true, cerrarPrestamosActivos = true }: { registrarEgreso?: boolean; cerrarPrestamosActivos?: boolean } = {},
) {
  const estadoActual = String(item.estadoActual || "").toUpperCase();
  const deudaProveedor = esDeudaProveedor(item.deboA);
  const equipoPrestadoConDeudaProveedor = estadoActual === "PRESTAMO" && deudaProveedor;
  const equipoTrasladadoConDeudaProveedor = estadoActual === "TRASLADO" && deudaProveedor;
  const equipoPrestamoPagoConDeudaProveedor = estadoActual === "PRESTAMO_PAGO" && deudaProveedor;
  const equipoYaVendido = estadoActual === "VENDIDO";
  const sedeSoloInventario = item.sede?.soloInventarioPorCobrar === true;

  const prestamosConPlaceholder = prestamosActivos.filter(
    (prestamo) => prestamo.sedeOrigenId !== item.sedeId
  );
  const prestamosPorCobrarDesdeEstaSede = prestamosActivos.filter(
    (prestamo) => prestamo.sedeOrigenId === item.sedeId
  );

  if (equipoPrestadoConDeudaProveedor) {
    if (registrarEgreso && !sedeSoloInventario) await tx.cajaMovimiento.create({
      data: {
        tipo: "EGRESO",
        concepto: "PAGO DEUDA INVENTARIO",
        valor: item.costo,
        descripcion: `Pago de deuda del equipo prestado IMEI ${item.imei}${item.deboA ? ` a ${item.deboA}` : ""}`,
        sedeId: item.sedeId,
      },
    });

    if (prestamosPorCobrarDesdeEstaSede.length > 0) {
      await tx.inventarioSede.update({
        where: { id: item.id },
        data: {
          estadoFinanciero: "PAGO",
          deboA: null,
          estadoAnterior: item.estadoAnterior || item.estadoActual || null,
          estadoActual: "PRESTAMO",
          fechaMovimiento: new Date(),
          observacion:
            "Deuda pagada al proveedor. El equipo sigue prestado hasta que la sede destino pague.",
        },
      });
    } else {
      await tx.inventarioSede.delete({
        where: { id: item.id },
      });
    }

    await tx.movimientoInventario.create({
      data: {
        imei: item.imei,
        tipoMovimiento: "PAGO_DEUDA_INVENTARIO",
        referencia: item.referencia,
        color: item.color || null,
        costo: item.costo,
        sedeId: item.sedeId,
        deboA: null,
        estadoFinanciero: "PAGO",
        origen: item.origen || "INVENTARIO",
        observacion:
          prestamosPorCobrarDesdeEstaSede.length > 0
            ? "Se pago la deuda al proveedor. Queda pendiente el cobro del prestamo a la sede destino."
            : "Se pago la deuda al proveedor y se retiro el registro informativo del prestamo.",
      },
    });

    return;
  }

  if (equipoTrasladadoConDeudaProveedor || equipoPrestamoPagoConDeudaProveedor) {
    if (registrarEgreso && !sedeSoloInventario) await tx.cajaMovimiento.create({
      data: {
        tipo: "EGRESO",
        concepto: "PAGO DEUDA INVENTARIO",
        valor: item.costo,
        descripcion: `Pago de deuda del equipo trasladado IMEI ${item.imei}${item.deboA ? ` a ${item.deboA}` : ""}`,
        sedeId: item.sedeId,
      },
    });

    await tx.inventarioSede.update({
      where: { id: item.id },
      data: {
        estadoFinanciero: "PAGO",
        deboA: null,
        estadoAnterior: item.estadoAnterior || item.estadoActual || null,
        estadoActual: estadoActual === "PRESTAMO_PAGO" ? "PRESTAMO_PAGO" : "TRASLADO",
        fechaMovimiento: new Date(),
        observacion:
          estadoActual === "PRESTAMO_PAGO"
            ? "Deuda pagada al proveedor. El registro queda como prestamo pago."
            : "Deuda pagada al proveedor. El registro queda como traslado operativo.",
      },
    });

    await tx.movimientoInventario.create({
      data: {
        imei: item.imei,
        tipoMovimiento: "PAGO_DEUDA_INVENTARIO",
        referencia: item.referencia,
        color: item.color || null,
        costo: item.costo,
        sedeId: item.sedeId,
        deboA: null,
        estadoFinanciero: "PAGO",
        origen: item.origen || estadoActual,
        observacion:
          estadoActual === "PRESTAMO_PAGO"
            ? "Se pago la deuda al proveedor de un prestamo ya pagado por la sede destino."
            : "Se pago la deuda al proveedor de un equipo ya trasladado.",
      },
    });

    return;
  }

  if (registrarEgreso && !sedeSoloInventario) await tx.cajaMovimiento.create({
    data: {
      tipo: "EGRESO",
      concepto: "PAGO DEUDA INVENTARIO",
      valor: item.costo,
      descripcion: `Pago de deuda del equipo IMEI ${item.imei}${item.deboA ? ` a ${item.deboA}` : ""}`,
      sedeId: item.sedeId,
    },
  });

  await tx.inventarioSede.update({
    where: { id: item.id },
    data: {
      estadoFinanciero: "PAGO",
      deboA: null,
      estadoAnterior: equipoYaVendido
        ? item.estadoAnterior || item.estadoActual || null
        : item.estadoActual || null,
      estadoActual: equipoYaVendido ? "VENDIDO" : "BODEGA",
      fechaMovimiento: new Date(),
      observacion: equipoYaVendido
        ? "Deuda pagada al proveedor. Equipo vendido queda en PAGO."
        : "Deuda pagada al proveedor. Equipo queda en PAGO.",
    },
  });

  if (cerrarPrestamosActivos && prestamosActivos.length > 0) {
    await tx.prestamoSede.updateMany({
      where: {
        id: {
          in: prestamosActivos.map((prestamo) => prestamo.id),
        },
      },
      data: {
        estado: "PAGADO",
        fechaAprobacionPago: new Date(),
      },
    });

    for (const prestamo of prestamosConPlaceholder) {
      await tx.inventarioSede.deleteMany({
        where: {
          imei: item.imei,
          sedeId: prestamo.sedeOrigenId,
          estadoActual: "PRESTAMO",
        },
      });

      await tx.movimientoCajaSede.updateMany({
        where: {
          prestamoId: prestamo.id,
          tipo: "PENDIENTE_APROBACION",
        },
        data: {
          tipo: "ANULADO",
        },
      });
    }

    await tx.inventarioPrincipal.updateMany({
      where: {
        imei: item.imei,
        estado: "PRESTAMO",
      },
      data: {
        estado: "PAGO",
        estadoCobro: "PAGADO",
      },
    });
  }

  await tx.movimientoInventario.create({
    data: {
      imei: item.imei,
      tipoMovimiento: "PAGO_DEUDA_INVENTARIO",
      referencia: item.referencia,
      color: item.color || null,
      costo: item.costo,
      sedeId: item.sedeId,
      deboA: null,
      estadoFinanciero: "PAGO",
      origen: item.origen || "INVENTARIO",
      observacion:
        cerrarPrestamosActivos && prestamosActivos.length > 0
          ? "Se pago la deuda del proveedor y se cerraron los prestamos activos del equipo."
          : "Se pago la deuda del equipo.",
    },
  });

  return;
}
