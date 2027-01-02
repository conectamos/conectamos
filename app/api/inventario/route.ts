import { NextResponse } from "next/server";
import { ErrorCompra, comprasPorEquipo, registrarCompras, validarCompraEquipo } from "@/lib/iva-compras";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esRolBodega, puedeAccederModulosOperativos } from "@/lib/access-control";
import { esAcreedorPagoIphoneAngie, esDeudaEntreSedes, esEstadoDeuda, esProveedorPagoRequiereAprobacion, NOMBRE_SEDE_BODEGA } from "@/lib/prestamos";
import { listarSolicitudesPagoProveedorPendientes } from "@/lib/inventario-pagos-proveedor";
import { obtenerTrasladosIphone } from "@/lib/bodega-iphone-data";
import { esSedeVentas } from "@/lib/sedes";
import { normalizarTipoProducto } from "@/lib/product-types";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import { InventoryIntakeError, leerClaveCarga, leerImeisCarga, registrarCargaInventarioUnaVez } from "@/lib/inventory-intake-registration";
import { INGRESO_DIRECTO_DESHABILITADO, puedeIngresarInventarioSede } from "@/lib/inventory-intake-access";
import { consultarPermisoIngresoSede, leerIngresoDirectoSede } from "@/lib/inventory-intake-policy";
import { EntidadOperativaInactivaError, validarSedesActivasOperacion } from "@/lib/active-operational-entities";
import {
  nombreHistoricoAcreedor,
  obtenerSaldoPendienteInventario,
  resolverIdentidadesAcreedores,
} from "@/lib/inventory-creditors";

function parseSedeId(value: string | null) {
  const sedeId = Number(value);
  return Number.isInteger(sedeId) && sedeId > 0 ? sedeId : null;
}

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json(
        { error: "No autenticado" },
        { status: 401 }
      );
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no tiene acceso a inventario" },
        { status: 403 }
      );
    }

    await ensureVendorProfilesSchema();

    const esAdmin = ["ADMIN", "AUDITOR"].includes(user.rolNombre.toUpperCase());
    const requestUrl = new URL(req.url);
    const sedeIdFiltro = parseSedeId(requestUrl.searchParams.get("sedeId"));

    const inventario = await prisma.inventarioSede.findMany({
      where: esAdmin
        ? sedeIdFiltro
          ? { sedeId: sedeIdFiltro }
          : {}
        : { sedeId: user.sedeId },
      orderBy: { id: "desc" },
      select: {
        id: true,
        imei: true,
        referencia: true,
        tipoProducto: true,
        color: true,
        costo: true,
        distribuidor: true,
        deboA: true,
        estadoActual: true,
        estadoFinanciero: true,
        origen: true,
        inventarioPrincipalId: true,
        sedeId: true,
        sede: {
          select: {
            id: true,
            nombre: true,
            soloInventarioPorCobrar: true,
          },
        },
        facturaStandItem: {
          select: {
            factura: {
              select: {
                id: true,
                estado: true,
                siigoInvoiceName: true,
                siigoInvoiceUrl: true,
                siigoInvoiceError: true,
              },
            },
          },
        },
      },
    });

    const identidadesAcreedores = await resolverIdentidadesAcreedores(inventario);
    const imeis = [...new Set(inventario.map((item) => item.imei))];
    const sedesOrigenIds = [...new Set(inventario.map((item) => item.sedeId))];
    const deudasEntreSedes = esRolBodega(user.rolNombre) ? [] : inventario.filter(
      (item) => esEstadoDeuda(item.estadoFinanciero) && esDeudaEntreSedes(item.deboA)
    );
    const sedesDeudorasIds = [...new Set(deudasEntreSedes.map((item) => item.sedeId))];
    const deudasProveedor = inventario.filter(
      (item) => esEstadoDeuda(item.estadoFinanciero) && esProveedorPagoRequiereAprobacion(item.deboA)
    );
    const sedesDeudorasProveedorIds = [...new Set(deudasProveedor.map((item) => item.sedeId))];
    const estadosPrestamoPagable = ["APROBADO", "PAGO_PENDIENTE_APROBACION"];

    const prestamosRelacionados =
      imeis.length > 0 && sedesOrigenIds.length > 0
        ? await prisma.prestamoSede.findMany({
            where: {
              imei: {
                in: imeis,
              },
              OR: [
                { sedeOrigenId: { in: sedesOrigenIds } },
                ...(sedesDeudorasIds.length ? [{
                  sedeDestinoId: { in: sedesDeudorasIds },
                  estado: { in: estadosPrestamoPagable },
                }] : []),
                ...(sedesDeudorasProveedorIds.length ? [{
                  sedeDestinoId: { in: sedesDeudorasProveedorIds },
                  estado: "PAGO_PENDIENTE_APROBACION",
                }] : []),
              ],
              estado: {
                in: [
                  "PENDIENTE",
                  "APROBADO",
                  "PAGO_PENDIENTE_APROBACION",
                  "DEVOLUCION_PENDIENTE",
                  "PAGADO",
                  "FINALIZADO",
                ],
              },
            },
            orderBy: {
              id: "desc",
            },
            select: {
              id: true,
              imei: true,
              estado: true,
              costo: true,
              sedeOrigenId: true,
              sedeDestinoId: true,
            },
          })
        : [];

    const sedesRelacionadasIds = [
      ...new Set(prestamosRelacionados.flatMap((prestamo) => [
        prestamo.sedeOrigenId, prestamo.sedeDestinoId,
      ])),
    ];
    const sedesRelacionadas =
      sedesRelacionadasIds.length > 0
        ? await prisma.sede.findMany({
            where: {
              id: {
                in: sedesRelacionadasIds,
              },
            },
            select: {
              id: true,
              nombre: true,
            },
          })
        : [];
    const sedesPorId = new Map(
      sedesRelacionadas.map((sede) => [sede.id, sede])
    );
    const prestamosPorOrigen = new Map<
      string,
      (typeof prestamosRelacionados)[number]
    >();

    for (const prestamo of prestamosRelacionados) {
      const key = `${prestamo.imei}|${prestamo.sedeOrigenId}`;

      if (!prestamosPorOrigen.has(key)) {
        prestamosPorOrigen.set(key, prestamo);
      }
    }

    // The creditor identity in the inventory is a historical label, not a
    // Sede.id. Find the original payable inbound loan for this equipment;
    // forwarded loans retain their original creditor and update their destination.
    const prestamosPorDestino = new Map<string, typeof prestamosRelacionados>();
    for (const prestamo of prestamosRelacionados) {
      if (!estadosPrestamoPagable.includes(prestamo.estado) || prestamo.sedeOrigenId === prestamo.sedeDestinoId) continue;
      const key = `${prestamo.imei}|${prestamo.sedeDestinoId}`;
      const existentes = prestamosPorDestino.get(key) ?? [];
      existentes.push(prestamo);
      prestamosPorDestino.set(key, existentes);
    }

    const cantidadInventarioPorSede = new Map<string, number>();
    for (const item of inventario) {
      const key = `${item.imei}|${item.sedeId}`;
      cantidadInventarioPorSede.set(key, (cantidadInventarioPorSede.get(key) ?? 0) + 1);
    }

    const deudasVisiblesIds = inventario.filter((item) => esEstadoDeuda(item.estadoFinanciero)).map((item) => item.id);
    const solicitudesProveedor = deudasVisiblesIds.length
      ? await listarSolicitudesPagoProveedorPendientes({ inventarioIds: deudasVisiblesIds })
      : [];
    const pagosProveedorPendientes = new Set(solicitudesProveedor.map((solicitud) => solicitud.inventarioId));
    const pendientesPorDestino = (item: (typeof inventario)[number]) =>
      (prestamosPorDestino.get(`${item.imei}|${item.sedeId}`) ?? [])
        .filter((prestamo) => prestamo.estado === "PAGO_PENDIENTE_APROBACION");
    const prestamosProveedorIds = [...new Set(deudasProveedor.flatMap((item) =>
      pendientesPorDestino(item).map((prestamo) => prestamo.id)
    ))];
    const trasladosIphone = prestamosProveedorIds.length
      ? await obtenerTrasladosIphone(prisma, prestamosProveedorIds)
      : [];
    const trasladosIphonePorPrestamo = new Map(trasladosIphone.map((traslado) => [traslado.prestamoId, traslado]));
    for (const item of deudasProveedor) {
      const pendientes = pendientesPorDestino(item);
      if (esAcreedorPagoIphoneAngie(item.deboA) && pendientes.some((prestamo) => {
        const traslado = trasladosIphonePorPrestamo.get(prestamo.id);
        return traslado?.estado === "RECIBIDO" && traslado.inventarioSedeId === item.id;
      })) {
        pagosProveedorPendientes.add(item.id);
      } else if (cantidadInventarioPorSede.get(`${item.imei}|${item.sedeId}`) === 1 &&
        (item.inventarioPrincipalId || String(item.origen || "").trim().toUpperCase() === "PRINCIPAL") &&
        pendientes.some((prestamo) =>
          !trasladosIphonePorPrestamo.has(prestamo.id) &&
          sedesPorId.get(prestamo.sedeOrigenId)?.nombre.trim().toUpperCase() === NOMBRE_SEDE_BODEGA
        )) {
        pagosProveedorPendientes.add(item.id);
      }
    }

    const posiblesPagosPorInventario = new Map<number, (typeof prestamosRelacionados)[number]>();
    for (const item of deudasEntreSedes) {
      const key = `${item.imei}|${item.sedeId}`;
      if (cantidadInventarioPorSede.get(key) !== 1) continue;
      const candidatos = (prestamosPorDestino.get(key) ?? []).filter((prestamo) =>
        sedesPorId.get(prestamo.sedeOrigenId)?.nombre?.trim() === item.deboA?.trim()
      );
      if (candidatos.length === 1) {
        posiblesPagosPorInventario.set(item.id, candidatos[0]);
      }
    }

    // Approval of a regular inter-site debt needs the original equipment
    // record in PRESTAMO. Validate all candidates with one scoped lookup.
    const posiblesPagos = [...posiblesPagosPorInventario.values()].filter(
      (prestamo) => prestamo.estado === "APROBADO"
    );
    const inventarioOrigenPago = posiblesPagos.length
      ? await prisma.inventarioSede.findMany({
          where: {
            imei: { in: [...new Set(posiblesPagos.map((prestamo) => prestamo.imei))] },
            sedeId: { in: [...new Set(posiblesPagos.map((prestamo) => prestamo.sedeOrigenId))] },
            estadoActual: "PRESTAMO",
          },
          select: { imei: true, sedeId: true, estadoActual: true },
        })
      : [];
    const cantidadInventarioOrigen = new Map<string, number>();
    for (const item of inventarioOrigenPago) {
      if (item.estadoActual !== "PRESTAMO") continue;
      const key = `${item.imei}|${item.sedeId}`;
      cantidadInventarioOrigen.set(key, (cantidadInventarioOrigen.get(key) ?? 0) + 1);
    }

    const compras = await comprasPorEquipo(prisma, "SEDE", inventario.map((item) => item.id));
    const inventarioConPrestamo = inventario.map((item) => {
      const { facturaStandItem, ...inventarioItem } = item;
      const nombreAcreedor = nombreHistoricoAcreedor(item.deboA);
      const acreedor = nombreAcreedor === null
        ? null
        : identidadesAcreedores.get(nombreAcreedor);
      const estadoInventario = String(item.estadoActual || "")
        .trim()
        .toUpperCase();
      const debeMostrarDestinoPrestamo = [
        "PRESTAMO",
        "PRESTAMO_PAGO",
        "PRESTAMO_POR_ACEPTAR",
        "TRASLADO",
      ].includes(estadoInventario);
      const prestamo = debeMostrarDestinoPrestamo
        ? prestamosPorOrigen.get(`${item.imei}|${item.sedeId}`)
        : null;
      const sedeDestino = prestamo
        ? sedesPorId.get(prestamo.sedeDestinoId)
        : null;
      const destinoEsLaMismaSede =
        prestamo && prestamo.sedeDestinoId === item.sedeId;
      const prestamoEntrante = posiblesPagosPorInventario.get(item.id);
      const prestamoEntrantePago = prestamoEntrante &&
        (prestamoEntrante.estado === "PAGO_PENDIENTE_APROBACION" ||
          (Number.isFinite(prestamoEntrante.costo) && prestamoEntrante.costo > 0 &&
            cantidadInventarioOrigen.get(`${prestamoEntrante.imei}|${prestamoEntrante.sedeOrigenId}`) === 1))
        ? {
            id: prestamoEntrante.id,
            estado: prestamoEntrante.estado,
            costo: prestamoEntrante.costo,
            sedeOrigenId: prestamoEntrante.sedeOrigenId,
            sedeDestinoId: prestamoEntrante.sedeDestinoId,
          }
        : null;

      return {
        ...inventarioItem,
        compra: compras.get(item.id) ?? null,
        inventarioPrincipalId: undefined,
        acreedorId: acreedor?.id ?? null,
        acreedorNombre: acreedor?.nombre ?? null,
        deudaPendiente: obtenerSaldoPendienteInventario(item),
        pagoProveedorPendiente: pagosProveedorPendientes.has(item.id),
        prestamoEntrantePago,
        facturaStand: facturaStandItem
          ? {
              id: facturaStandItem.factura.id,
              estado: facturaStandItem.factura.estado,
              nombre: facturaStandItem.factura.siigoInvoiceName,
              url: facturaStandItem.factura.siigoInvoiceUrl,
              error: facturaStandItem.factura.siigoInvoiceError,
            }
          : null,
        prestamoDestino:
          prestamo && sedeDestino && !destinoEsLaMismaSede
            ? {
                id: sedeDestino.id,
                nombre: sedeDestino.nombre,
                prestamoId: prestamo.id,
                estado: prestamo.estado,
              }
            : null,
      };
    });

    return NextResponse.json(inventarioConPrestamo);
  } catch (error) {
    console.error("ERROR GET INVENTARIO:", error);

    return NextResponse.json(
      { error: "Error cargando inventario" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    if (!puedeIngresarInventarioSede(user, true)) {
      return NextResponse.json({ error: "Este perfil no puede ingresar inventario" }, { status: 403 });
    }
    if (!(await consultarPermisoIngresoSede(user))) {
      return NextResponse.json({ error: INGRESO_DIRECTO_DESHABILITADO }, { status: 403 });
    }
    let data: Record<string, unknown>;
    try {
      const parsed: unknown = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      data = parsed as Record<string, unknown>;
    } catch { return NextResponse.json({ error: "La solicitud de carga no es válida." }, { status: 400 }); }
    const clave = leerClaveCarga(req, data);
    const imeis = leerImeisCarga(data);
    const referencia = String(data.referencia ?? "").trim();
    const tipoProducto = normalizarTipoProducto(data.tipoProducto);
    const color = String(data.color ?? "").trim();
    const costo = typeof data.costo === "number" || typeof data.costo === "string" ? Number(data.costo) : NaN;
    const distribuidor = String(data.distribuidor ?? "").trim();
    const estadoFinanciero = String(data.estadoFinanciero ?? "").trim().toUpperCase();
    const deboA = data.deboA ? String(data.deboA).trim() : null;
    const esAdmin = puedeIngresarInventarioSede(user);
    const sedeSolicitada = data.sedeId === undefined ? user.sedeId :
      typeof data.sedeId === "number" || typeof data.sedeId === "string" ? Number(data.sedeId) : NaN;
    if (!Number.isInteger(sedeSolicitada) || sedeSolicitada <= 0) throw new InventoryIntakeError("Sede inválida.");
    if (!esAdmin && sedeSolicitada !== user.sedeId) {
      return NextResponse.json({ error: "No tienes permiso para ingresar inventario en esa sede." }, { status: 403 });
    }
    const sedeId = esAdmin ? sedeSolicitada : user.sedeId;
    if (!referencia) throw new InventoryIntakeError("La referencia es obligatoria.");
    if (!Number.isFinite(costo) || costo <= 0) throw new InventoryIntakeError("El costo debe ser mayor a 0.");
    if (!distribuidor) throw new InventoryIntakeError("Debes seleccionar un distribuidor.");
    if (!estadoFinanciero) throw new InventoryIntakeError("Debes seleccionar el estado financiero.");
    if (estadoFinanciero === "DEUDA" && !deboA) throw new InventoryIntakeError("Debes seleccionar 'Debe a'.");
    await ensureVendorProfilesSchema();
    const resultado = await registrarCargaInventarioUnaVez({
      usuarioId: user.id, destino: "SEDE", clave, imeis,
      solicitud: { imeis, referencia, tipoProducto, color, costo, distribuidor, sedeId, estadoFinanciero, deboA, compra: data.compra },
      registrar: async (tx) => {
        if (!esAdmin && !(await leerIngresoDirectoSede(tx))) {
          throw new InventoryIntakeError(INGRESO_DIRECTO_DESHABILITADO, 403, "INGRESO_DESHABILITADO");
        }
        await validarSedesActivasOperacion(tx, [sedeId]);
        const sede = await tx.sede.findUnique({ where: { id: sedeId }, select: { nombre: true } });
        if (!sede) throw new InventoryIntakeError("Sede inválida.");
        if (esSedeVentas(sede.nombre)) throw new InventoryIntakeError("La sede VENTAS es informativa y no puede recibir equipos de inventario.");
        const compra = validarCompraEquipo(data.compra, costo);
        const equipos = await tx.inventarioSede.createManyAndReturn({
          select: { id: true, imei: true },
          data: imeis.map((imei) => ({
            imei, referencia, tipoProducto, color: color || null, costo, distribuidor, sedeId,
            estadoFinanciero, deboA, estadoActual: "BODEGA", origen: "MANUAL", inventarioPrincipalId: null,
          })),
        });
        if (equipos.length !== imeis.length) throw new Error("La carga no se pudo completar.");
        await registrarCompras(tx, { origen: "SEDE", usuarioId: user.id, sedeId, proveedor: distribuidor, equipos, compra });
        await tx.movimientoInventario.createMany({
          data: imeis.map((imei) => ({
            imei, tipoMovimiento: "INGRESO_SEDE", referencia, color: color || null,
            costo, sedeId, deboA, estadoFinanciero, origen: "MANUAL",
            observacion: `Ingreso manual desde ${distribuidor}`,
          })),
        });
        const item = imeis.length === 1 ? await tx.inventarioSede.findFirst({
          where: { sedeId, imei: imeis[0] },
          select: { id: true, imei: true, referencia: true, tipoProducto: true, sedeId: true, estadoActual: true, estadoFinanciero: true },
        }) : null;
        return { ok: true, mensaje: "Guardado correctamente", item, insertados: equipos.length, omitidos: 0, imeisOmitidos: [] as string[] };
      },
    });
    return NextResponse.json(resultado, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof EntidadOperativaInactivaError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof ErrorCompra) return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof InventoryIntakeError) {
      return NextResponse.json({ error: error.message, codigo: error.codigo }, { status: error.status });
    }
    console.error("ERROR API INVENTARIO:", error);
    return NextResponse.json({ error: "No se pudo confirmar la carga. Conserva los datos y reintenta para recuperar el resultado sin duplicar equipos." }, { status: 500 });
  }
}
