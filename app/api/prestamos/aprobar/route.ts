import { NextResponse } from "next/server";
import { procesarPrestamoIphone } from "@/lib/bodega-iphone-logistica";
import { IphoneError } from "@/lib/bodega-iphone-domain";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esRolBodega, puedeAccederModulosOperativos } from "@/lib/access-control";
import {
  ESTADO_INVENTARIO_PRESTAMO,
  NOMBRE_SEDE_BODEGA,
  etiquetaSedeAcreedora,
  esDeudaEntreSedes,
  esEstadoDeuda,
  esProveedorFinser,
  resolverFinanzasDestinoPrestamo,
} from "@/lib/prestamos";
import { esSedeVentas } from "@/lib/sedes";

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede aprobar prestamos" },
        { status: 403 }
      );
    }

    const { id } = await req.json();

    if (!id) {
      return NextResponse.json({ error: "ID requerido" }, { status: 400 });
    }

    const prestamo = await prisma.prestamoSede.findUnique({
      where: { id: Number(id) },
    });

    if (!prestamo) {
      return NextResponse.json(
        { error: "Prestamo no encontrado" },
        { status: 404 }
      );
    }

    const mensajeIphone = await procesarPrestamoIphone(Number(id), "RECIBIR", user);
    if (mensajeIphone) return NextResponse.json({ ok: true, mensaje: mensajeIphone });

    const esAdministrativo = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());
    const esDestino = Number(user.sedeId) === Number(prestamo.sedeDestinoId);
    const sedeBodegaPrincipal = await prisma.sede.findFirst({
      where: {
        nombre: {
          equals: NOMBRE_SEDE_BODEGA,
          mode: "insensitive",
        },
      },
      select: {
        id: true,
        nombre: true,
      },
    });
    const sedeBodegaId = sedeBodegaPrincipal?.id ?? -1;

    const esBodega = esRolBodega(user.rolNombre);
    const relacionadoConPrincipal = sedeBodegaId > 0 &&
      (prestamo.sedeOrigenId === sedeBodegaId || prestamo.sedeDestinoId === sedeBodegaId);
    if (esBodega && !relacionadoConPrincipal) {
      return NextResponse.json({ error: "BODEGA solo puede gestionar préstamos de bodega principal" }, { status: 403 });
    }
    const esAdmin = esAdministrativo || (esBodega && relacionadoConPrincipal);

    if (!esAdmin && !esDestino) {
      return NextResponse.json(
        { error: "No autorizado para aprobar este prestamo" },
        { status: 403 }
      );
    }

    if (String(prestamo.estado).toUpperCase() !== "PENDIENTE") {
      return NextResponse.json(
        { error: "El prestamo no esta pendiente" },
        { status: 400 }
      );
    }

    const sedeDestino = await prisma.sede.findUnique({
      where: { id: Number(prestamo.sedeDestinoId) },
      select: { nombre: true },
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

    const itemOrigen = await prisma.inventarioSede.findFirst({
      where: {
        imei: prestamo.imei,
        sedeId: Number(prestamo.sedeOrigenId),
      },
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

    if (!itemOrigen) {
      return NextResponse.json(
        { error: "Equipo no encontrado en la sede origen" },
        { status: 404 }
      );
    }

    const trasladaDeudaDePrincipal =
      (String(itemOrigen.origen || "").toUpperCase() === "PRINCIPAL" ||
        !!itemOrigen.inventarioPrincipalId) &&
      esEstadoDeuda(itemOrigen.estadoFinanciero) &&
      esProveedorFinser(itemOrigen.deboA);
    const trasladaDeudaProveedorFinser =
      esEstadoDeuda(itemOrigen.estadoFinanciero) &&
      esProveedorFinser(itemOrigen.deboA);
    const trasladaDeudaEntreSedes =
      esEstadoDeuda(itemOrigen.estadoFinanciero) &&
      esDeudaEntreSedes(itemOrigen.deboA);
    const trasladaDeudaProveedor =
      trasladaDeudaDePrincipal || trasladaDeudaProveedorFinser;
    const trasladaDeudaExistente =
      trasladaDeudaProveedor || trasladaDeudaEntreSedes;
    const prestamoAcreedorActivo = trasladaDeudaExistente
      ? await prisma.prestamoSede.findFirst({
          where: {
            imei: prestamo.imei,
            sedeDestinoId: prestamo.sedeOrigenId,
            id: {
              not: prestamo.id,
            },
            estado: {
              in: ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
            },
          },
          orderBy: {
            id: "desc",
          },
          select: {
            id: true,
            sedeOrigenId: true,
          },
        })
      : null;

    const finanzasDestino = resolverFinanzasDestinoPrestamo({
      estadoFinanciero: itemOrigen.estadoFinanciero,
      deboA: itemOrigen.deboA,
      sedeOrigenId: prestamo.sedeOrigenId,
      sedeOrigenNombre: itemOrigen.sede?.nombre,
      trasladaDeudaProveedor,
    });
    const sedeOrigenNombre = etiquetaSedeAcreedora(
      prestamo.sedeOrigenId,
      itemOrigen.sede?.nombre
    );
    const sedeDestinoNombre = sedeDestino.nombre;

    await prisma.$transaction(async (tx) => {
      const existenteDestino = await tx.inventarioSede.findFirst({
        where: {
          imei: prestamo.imei,
          sedeId: Number(prestamo.sedeDestinoId),
        },
      });

      let destinoId: number;
      if (existenteDestino) {
        destinoId = existenteDestino.id;
        await tx.inventarioSede.update({
          where: { id: existenteDestino.id },
          data: {
            referencia: prestamo.referencia,
            color: prestamo.color,
            costo: Number(prestamo.costo),
            distribuidor: itemOrigen.distribuidor,
            deboA: finanzasDestino.deboA,
            estadoFinanciero: finanzasDestino.estadoFinanciero,
            origen: ESTADO_INVENTARIO_PRESTAMO,
            estadoAnterior: existenteDestino.estadoActual,
            estadoActual: "BODEGA",
            fechaMovimiento: new Date(),
            inventarioPrincipalId: itemOrigen.inventarioPrincipalId || null,
            observacion: `Recibido por prestamo desde ${sedeOrigenNombre}`,
          },
        });
      } else {
        const creado = await tx.inventarioSede.create({
          data: {
            imei: prestamo.imei,
            referencia: prestamo.referencia,
            color: prestamo.color,
            costo: Number(prestamo.costo),
            distribuidor: itemOrigen.distribuidor,
            sedeId: Number(prestamo.sedeDestinoId),
            deboA: finanzasDestino.deboA,
            estadoFinanciero: finanzasDestino.estadoFinanciero,
            origen: ESTADO_INVENTARIO_PRESTAMO,
            estadoAnterior: itemOrigen.estadoActual,
            estadoActual: "BODEGA",
            fechaMovimiento: new Date(),
            inventarioPrincipalId: itemOrigen.inventarioPrincipalId || null,
            observacion: `Recibido por prestamo desde ${sedeOrigenNombre}`,
          },
        });
        destinoId = creado.id;
      }

      await tx.$executeRaw`
        UPDATE "InventarioSede" d SET "ivaCompraId" = o."ivaCompraId", "tipoProducto" = o."tipoProducto"
        FROM "InventarioSede" o WHERE d.id = ${destinoId} AND o.id = ${itemOrigen.id} AND d.imei = o.imei
      `;

      if (trasladaDeudaExistente) {
        await tx.inventarioSede.update({
          where: { id: itemOrigen.id },
          data: {
            estadoAnterior: itemOrigen.estadoActual,
            estadoActual: "TRASLADO",
            estadoFinanciero: "PAGO",
            deboA: null,
            fechaMovimiento: new Date(),
            observacion: trasladaDeudaProveedor
              ? `Traslado aprobado hacia ${sedeDestinoNombre}. La deuda del proveedor queda en la sede destino.`
              : `Traslado aprobado hacia ${sedeDestinoNombre}. La deuda original queda en la sede destino.`,
          },
        });
      } else {
        await tx.inventarioSede.update({
          where: { id: itemOrigen.id },
          data: {
            estadoAnterior: itemOrigen.estadoActual,
            estadoActual: ESTADO_INVENTARIO_PRESTAMO,
            fechaMovimiento: new Date(),
            observacion: `Prestamo aprobado hacia ${sedeDestinoNombre}`,
            estadoFinanciero: itemOrigen.estadoFinanciero,
            deboA: itemOrigen.deboA,
          },
        });
      }

      await tx.prestamoSede.update({
        where: { id: prestamo.id },
        data: {
          estado: trasladaDeudaExistente ? "FINALIZADO" : "APROBADO",
        },
      });

      if (trasladaDeudaDePrincipal) {
        if (itemOrigen.inventarioPrincipalId) {
          await tx.inventarioPrincipal.update({
            where: { id: itemOrigen.inventarioPrincipalId },
            data: {
              estado: "PRESTAMO",
              sedeDestinoId: prestamo.sedeDestinoId,
              estadoCobro: "PENDIENTE",
              fechaEnvio: new Date(),
              observacion: `Deuda activa trasladada a ${sedeDestinoNombre} despues de aprobacion desde ${sedeOrigenNombre}.`,
            },
          });
        } else {
          await tx.inventarioPrincipal.updateMany({
            where: {
              imei: prestamo.imei,
            },
            data: {
              estado: "PRESTAMO",
              sedeDestinoId: prestamo.sedeDestinoId,
              estadoCobro: "PENDIENTE",
              fechaEnvio: new Date(),
              observacion: `Deuda activa trasladada a ${sedeDestinoNombre} despues de aprobacion desde ${sedeOrigenNombre}.`,
            },
          });
        }

      }

      if (prestamoAcreedorActivo) {
        await tx.prestamoSede.update({
          where: {
            id: prestamoAcreedorActivo.id,
          },
          data: {
            sedeOrigenId:
              trasladaDeudaDePrincipal &&
              prestamoAcreedorActivo.sedeOrigenId !== sedeBodegaId &&
              sedeBodegaId > 0
                ? sedeBodegaId
                : prestamoAcreedorActivo.sedeOrigenId,
            sedeDestinoId: prestamo.sedeDestinoId,
            estado: "APROBADO",
            montoPago: null,
            fechaSolicitudPago: null,
            fechaAprobacionPago: null,
          },
        });
      }

      await tx.movimientoInventario.create({
        data: {
          imei: prestamo.imei,
          tipoMovimiento: "PRESTAMO_RECIBIDO",
          referencia: prestamo.referencia,
          color: prestamo.color || null,
          costo: Number(prestamo.costo),
          sedeId: Number(prestamo.sedeDestinoId),
          deboA: finanzasDestino.deboA,
          estadoFinanciero: finanzasDestino.estadoFinanciero,
          origen: ESTADO_INVENTARIO_PRESTAMO,
          observacion: trasladaDeudaProveedor
            ? `Prestamo aprobado desde ${sedeOrigenNombre}. La deuda del proveedor queda ahora en la sede destino.`
            : `Prestamo aprobado y recibido desde ${sedeOrigenNombre}.`,
        },
      });
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Prestamo aprobado correctamente",
    });
  } catch (error) {
    if (error instanceof IphoneError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("ERROR APROBANDO PRESTAMO:", error);
    return NextResponse.json(
      { error: "Error aprobando prestamo" },
      { status: 500 }
    );
  }
}
