import prisma from "@/lib/prisma";
import { contarSolicitudesPagoProveedorPendientes } from "@/lib/inventario-pagos-proveedor";

const ESTADOS_APROBACION_PRESTAMO = [
  "PENDIENTE",
  "PAGO_PENDIENTE_APROBACION",
  "DEVOLUCION_PENDIENTE",
];

const ESTADOS_PRESTAMO_ACTIVO = ["APROBADO"];
const ESTADOS_INVENTARIO_ATENCION = ["PENDIENTE", "GARANTIA"];

type DashboardOperationalSummaryOptions = {
  sedeId?: number | null;
  incluirBodegaPrincipal?: boolean;
  puedeVerAprobacionesVenta?: boolean;
  fechaCorte?: Date | null;
};

function alcancePrestamos(sedeId?: number | null) {
  return sedeId
    ? {
        OR: [{ sedeOrigenId: sedeId }, { sedeDestinoId: sedeId }],
      }
    : {};
}

function esVentaAbierta(estado: string | null | undefined) {
  const normalizado = String(estado || "").trim().toUpperCase();
  return !["CONVERTIDO_EN_VENTA", "CANCELADO", "ANULADA", "ELIMINANDO"].includes(normalizado);
}

export async function getDashboardOperationalSummary(
  options: DashboardOperationalSummaryOptions = {}
) {
  const sedeId = options.sedeId ?? null;
  const scopeInventario = sedeId ? { sedeId } : {};
  const scopeRegistros = sedeId ? { sedeId } : {};
  const scopePrestamos = alcancePrestamos(sedeId);
  const scopeFecha = options.fechaCorte
    ? { createdAt: { lt: options.fechaCorte } }
    : {};

  const [
    inventarioSede,
    inventarioPrincipal,
    prestamosPorAprobar,
    prestamosActivos,
    inventarioAtencion,
    registrosVentaPorEstado,
    pagosProveedorPendientes,
  ] = await Promise.all([
    prisma.inventarioSede.count({
      where: {
        estadoActual: "BODEGA",
        ...scopeInventario,
        ...scopeFecha,
      },
    }),
    options.incluirBodegaPrincipal
      ? prisma.inventarioPrincipal.count({
          where: {
            estado: "BODEGA",
            ...scopeFecha,
          },
        })
      : Promise.resolve(0),
    prisma.prestamoSede.count({
      where: {
        estado: {
          in: ESTADOS_APROBACION_PRESTAMO,
        },
        ...scopePrestamos,
        ...scopeFecha,
      },
    }),
    prisma.prestamoSede.count({
      where: {
        estado: {
          in: ESTADOS_PRESTAMO_ACTIVO,
        },
        ...scopePrestamos,
        ...scopeFecha,
      },
    }),
    prisma.inventarioSede.count({
      where: {
        estadoActual: {
          in: ESTADOS_INVENTARIO_ATENCION,
        },
        ...scopeInventario,
        ...scopeFecha,
      },
    }),
    options.puedeVerAprobacionesVenta
      ? prisma.registroVendedorVenta.groupBy({
          by: ["estadoVentaRegistro"],
          where: {
            eliminadoEn: null,
            ventaIdRelacionada: null,
            ...scopeRegistros,
            ...scopeFecha,
          },
          _count: {
            _all: true,
          },
        })
      : Promise.resolve([]),
    contarSolicitudesPagoProveedorPendientes({ sedeId, fechaCorte: options.fechaCorte }),
  ]);

  const ventasPendientes = registrosVentaPorEstado.reduce(
    (total, grupo) =>
      esVentaAbierta(grupo.estadoVentaRegistro)
        ? total + grupo._count._all
        : total,
    0
  );
  const aprobacionesPendientes = prestamosPorAprobar + ventasPendientes + pagosProveedorPendientes;
  const pendientesTotal =
    aprobacionesPendientes + prestamosActivos + inventarioAtencion;

  return {
    equiposEnBodega: inventarioSede + inventarioPrincipal,
    aprobacionesPendientes,
    prestamosActivos,
    inventarioAtencion,
    pendientesTotal,
    detalleAprobaciones: {
      prestamos: prestamosPorAprobar,
      ventas: ventasPendientes,
      pagosProveedor: pagosProveedorPendientes,
    },
  };
}

export type DashboardOperationalSummary = Awaited<
  ReturnType<typeof getDashboardOperationalSummary>
>;
