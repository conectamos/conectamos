import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import {
  esAdministradorCentral, esPerfilAuditor, esRolAdministrativo,
  normalizarPerfilTipo, puedeAccederModulosOperativos,
} from "@/lib/access-control";
import { esAcreedorPagoFinser, esAcreedorPagoIphoneAngie, esEstadoDeuda, esProveedorPagoRequiereAprobacion, etiquetaSedeAcreedora, NOMBRE_SEDE_BODEGA } from "@/lib/prestamos";
import { resolverIdentidadesAcreedores } from "@/lib/inventory-creditors";
import { CONCEPTO_CAJA_IPHONE_ANGIE, NOMBRE_CAJA_IPHONE } from "@/lib/cash-sede-policy";
import {
  bloquearSolicitudPagoProveedor, coincideSolicitudPagoProveedor,
  ensureSolicitudesPagoProveedorSchema, listarSolicitudesPagoProveedorPendientes,
  obtenerSolicitudPagoProveedor, resolverSolicitudPagoProveedor,
} from "@/lib/inventario-pagos-proveedor";
import {
  estadoPermitePagoProveedor, inventarioPagoSelect, type InventarioPagoProveedor,
  liquidarPagoDirectoProveedor, obtenerContextoPagoProveedor,
} from "@/lib/inventario-pago-directo-proveedor";

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json({ error: "Este perfil no tiene acceso a solicitudes de pago" }, { status: 403 });
    }

    const puedeAprobar = esAdministradorCentral(user);
    const accesoTotal = puedeAprobar ||
      (esRolAdministrativo(user.rolNombre) &&
        (!normalizarPerfilTipo(user.perfilTipo) || esPerfilAuditor(user.perfilTipo)));
    const sedeSesion = Number(user.sedeId || 0);
    const filtro = new URL(req.url).searchParams.get("sedeId");
    const sedeFiltro = filtro ? Number(filtro) : null;
    if (sedeFiltro !== null && (!Number.isSafeInteger(sedeFiltro) || sedeFiltro <= 0)) {
      return NextResponse.json({ error: "Sede inválida" }, { status: 400 });
    }

    // Equivalente a la cobertura de las solicitudes en Aprobaciones. La
    // consulta de terceros no puede ampliarse cambiando el filtro del navegador.
    if (!accesoTotal && (!Number.isSafeInteger(sedeSesion) || sedeSesion <= 0 ||
      (sedeFiltro !== null && sedeSesion !== sedeFiltro))) {
      return NextResponse.json([]);
    }
    const sedeId = accesoTotal ? sedeFiltro : sedeSesion;
    const bodegaPrincipal = await prisma.sede.findFirst({
      where: { nombre: { equals: NOMBRE_SEDE_BODEGA, mode: "insensitive" } },
      select: { id: true, nombre: true },
    });
    const consultaBodega = accesoTotal && sedeId !== null && sedeId === bodegaPrincipal?.id;
    const solicitudes = (await listarSolicitudesPagoProveedorPendientes({ sedeId: consultaBodega ? null : sedeId }))
      .filter((solicitud) => sedeId === null || solicitud.sedeId === sedeId ||
        (consultaBodega && esAcreedorPagoFinser(solicitud.acreedor)));
    if (!solicitudes.length) return NextResponse.json([]);

    const [sedes, acreedores] = await Promise.all([
      prisma.sede.findMany({
        where: { id: { in: [...new Set(solicitudes.map((solicitud) => solicitud.sedeId))] } },
        select: { id: true, nombre: true },
      }),
      resolverIdentidadesAcreedores(solicitudes.map((solicitud) => ({ deboA: solicitud.acreedor }))),
    ]);
    const nombresSede = new Map(sedes.map((sede) => [sede.id, sede.nombre]));
    return NextResponse.json(solicitudes.map((solicitud) => ({
      ...solicitud,
      acreedorId: acreedores.get(solicitud.acreedor)?.id ?? null,
      sedeNombre: etiquetaSedeAcreedora(solicitud.sedeId, nombresSede.get(solicitud.sedeId)),
      destinoPago: esAcreedorPagoIphoneAngie(solicitud.acreedor)
        ? NOMBRE_CAJA_IPHONE
        : esAcreedorPagoFinser(solicitud.acreedor) ? bodegaPrincipal?.nombre ?? null : null,
      destinoPagoId: esAcreedorPagoFinser(solicitud.acreedor) ? bodegaPrincipal?.id ?? null : null,
      puedeAprobar,
    })));
  } catch (error) {
    console.error("ERROR CONSULTAR PAGOS PROVEEDOR INVENTARIO:", error);
    return NextResponse.json({ error: "Error interno consultando pagos" }, { status: 500 });
  }
}

function parseIds(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const ids = value.map((id) => typeof id === "number" || (typeof id === "string" && /^\d+$/.test(id)) ? Number(id) : NaN);
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) return null;
  return [...new Set(ids)].sort((a, b) => a - b);
}

function detalleLote(ids: number[], items: InventarioPagoProveedor[]) {
  const imeis = items.slice(0, 8).map((item) => item.imei).join(", ");
  const restantes = items.length > 8 ? ` y ${items.length - 8} más` : "";
  return `Solicitudes #${ids.join(", #")}. ${items.length} equipo(s): ${imeis}${restantes}.`;
}

export async function PATCH(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    if (!esAdministradorCentral(user)) {
      return NextResponse.json({ error: "Solo Administración central puede resolver estas solicitudes" }, { status: 403 });
    }

    const body = await req.json();
    const ids = parseIds(body.ids ?? [body.id]);
    const accion = body.accion;
    if (!ids || !["APROBAR", "RECHAZAR"].includes(accion)) {
      return NextResponse.json({ error: "Solicitud o acción inválida" }, { status: 400 });
    }

    await ensureSolicitudesPagoProveedorSchema();
    const actor = { id: user.id, nombre: user.perfilNombre || user.nombre };
    return await prisma.$transaction(async (tx) => {
      const inventarioIds: number[] = [];
      for (const id of ids) {
        const referencia = await obtenerSolicitudPagoProveedor(tx, id);
        if (!referencia) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
        inventarioIds.push(referencia.inventarioId);
      }

      // Todos los inventarios se bloquean antes de las solicitudes, siempre en
      // orden ascendente, para que lotes solapados e individuales no dupliquen pagos.
      const inventariosExistentes = new Set<number>();
      for (const inventarioId of [...new Set(inventarioIds)].sort((a, b) => a - b)) {
        const bloqueo = await tx.$queryRaw<{ id: number }[]>`
          SELECT "id" FROM "InventarioSede" WHERE "id" = ${inventarioId} FOR UPDATE
        `;
        if (bloqueo.length) inventariosExistentes.add(inventarioId);
      }
      const solicitudes = [];
      for (const id of ids) {
        const solicitud = await bloquearSolicitudPagoProveedor(tx, id);
        if (!solicitud || solicitud.estado !== "PENDIENTE") {
          return NextResponse.json({ error: "Una solicitud del lote ya fue resuelta" }, { status: 409 });
        }
        solicitudes.push(solicitud);
      }
      const primera = solicitudes[0];
      // InventarioAcreedorIdentidad identifica el legado por nombre exacto
      // (COLLATE C). Así no se fusionan entidades similares, p. ej. Finser/FINSer.
      if (solicitudes.some((solicitud) => solicitud.sedeId !== primera.sedeId ||
        solicitud.acreedor !== primera.acreedor)) {
        return NextResponse.json({
          error: "Las solicitudes de un lote deben pertenecer a la misma sede y al mismo acreedor",
        }, { status: 400 });
      }
      if (accion === "RECHAZAR") {
        for (const id of ids) await resolverSolicitudPagoProveedor(tx, id, "RECHAZADA", actor);
        return NextResponse.json({
          ok: true,
          mensaje: ids.length === 1 ? "Solicitud rechazada. La deuda sigue pendiente." :
            `${ids.length} solicitudes rechazadas. Las deudas siguen pendientes.`,
        });
      }

      const contextos = [];
      for (const solicitud of solicitudes) {
        const item = inventariosExistentes.has(solicitud.inventarioId) ? await tx.inventarioSede.findUnique({
          where: { id: solicitud.inventarioId }, select: inventarioPagoSelect,
        }) : null;
        if (!item || !esEstadoDeuda(item.estadoFinanciero) || !estadoPermitePagoProveedor(item) ||
          !esProveedorPagoRequiereAprobacion(item.deboA) || !Number.isFinite(item.costo) || item.costo <= 0 ||
          !coincideSolicitudPagoProveedor(solicitud, item)) {
          return NextResponse.json({
            error: "La deuda de un equipo cambió. Rechaza esta solicitud y solicita el pago nuevamente.",
          }, { status: 409 });
        }

        const contexto = await obtenerContextoPagoProveedor(tx, item);
        if (contexto.deudaProveedorDebeAprobarBodegaPrincipal) {
          return NextResponse.json({
            error: "Un equipo ahora tiene un cobro vinculado a Bodega. Rechaza esta solicitud y solicita el pago desde el flujo de Préstamos.",
          }, { status: 409 });
        }
        contextos.push({ item, contexto });
      }

      const items = contextos.map(({ item }) => item);
      const esFinser = esAcreedorPagoFinser(primera.acreedor);
      const ingresoBodegaIphone = esAcreedorPagoIphoneAngie(primera.acreedor);
      const sedeBodegaId = contextos[0].contexto.sedeBodegaId;
      if ((esFinser || ingresoBodegaIphone) && sedeBodegaId <= 0) {
        return NextResponse.json({ error: "Bodega principal no está configurada" }, { status: 409 });
      }
      const ingresoBodegaPrincipal = esFinser && primera.sedeId !== sedeBodegaId;
      const total = items.reduce((acumulado, item) => acumulado + item.costo, 0);
      if (!Number.isFinite(total) || total <= 0) {
        return NextResponse.json({ error: "El valor total del lote no es válido" }, { status: 409 });
      }
      const sedeNombre = etiquetaSedeAcreedora(primera.sedeId, items[0].sede?.nombre);
      const concepto = ingresoBodegaPrincipal ? "PAGO PRESTAMO ENTRE SEDES" : "PAGO DEUDA INVENTARIO";
      const detalle = detalleLote(ids, items);

      for (const { item, contexto } of contextos) {
        await liquidarPagoDirectoProveedor(tx, item, contexto.prestamosActivos, { registrarEgreso: false, cerrarPrestamosActivos: false });
      }
      if (ingresoBodegaPrincipal || ingresoBodegaIphone) await tx.cajaMovimiento.create({
        data: {
          tipo: "INGRESO", concepto: ingresoBodegaIphone ? CONCEPTO_CAJA_IPHONE_ANGIE : concepto,
          valor: total, sedeId: sedeBodegaId,
          descripcion: ingresoBodegaIphone
            ? `Ingreso por pago ${primera.acreedor} aprobado desde ${sedeNombre} a ${NOMBRE_CAJA_IPHONE}. ${detalle}`
            : `Ingreso por pago ${primera.acreedor} aprobado desde ${sedeNombre}. ${detalle}`,
        },
      });
      if (items[0].sede?.soloInventarioPorCobrar !== true) await tx.cajaMovimiento.create({
        data: {
          tipo: "EGRESO", concepto, valor: total, sedeId: primera.sedeId,
          descripcion: `Egreso por pago aprobado a ${primera.acreedor}${ingresoBodegaPrincipal ? " (Bodega principal)" : ""}. ${detalle}`,
        },
      });
      for (const id of ids) await resolverSolicitudPagoProveedor(tx, id, "APROBADA", actor);
      return NextResponse.json({
        ok: true,
        mensaje: ingresoBodegaIphone
          ? `Pago aprobado de ${items.length} equipo(s). El ingreso quedó registrado en caja de ${NOMBRE_CAJA_IPHONE}.`
          : ingresoBodegaPrincipal
            ? `Pago aprobado de ${items.length} equipo(s). El ingreso quedó registrado en caja de Bodega principal.`
          : ids.length === 1 ? "Solicitud aprobada. Deuda pagada correctamente." :
            `${ids.length} solicitudes aprobadas. Deudas pagadas correctamente.`,
        total,
        cantidad: items.length,
      });
    }, { isolationLevel: "ReadCommitted", timeout: 30_000 });
  } catch (error) {
    console.error("ERROR RESOLVER PAGO PROVEEDOR INVENTARIO:", error);
    return NextResponse.json({ error: "Error interno resolviendo el pago" }, { status: 500 });
  }
}
