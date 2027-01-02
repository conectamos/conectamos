import type { Prisma } from "@/app/generated/prisma/client";
import { puedeGestionarBodegaIphone } from "@/lib/bodega-iphone-access";
import { agregarEventoIphone, bloquearLoteIphones, obtenerTrasladoIphone, obtenerTrasladoIphonePorInventario } from "@/lib/bodega-iphone-data";
import { IPHONE_ANGIE, IphoneError, type IphoneActor, type IphoneTraslado } from "@/lib/bodega-iphone-domain";
import { EntidadOperativaInactivaError, validarSedesActivasOperacion } from "@/lib/active-operational-entities";
import { NOMBRE_SEDE_BODEGA } from "@/lib/prestamos";
import prisma from "@/lib/prisma";
import { esSedeVentas } from "@/lib/sedes";

export const NOMBRE_BODEGA_IPHONE = "BODEGA IPHONE";
const ORIGEN_IPHONE = "BODEGA_IPHONE";
const MENSAJE_INGRESO_DIRECTO = "Equipo ingresado directamente a la sede desde Bodega iPhone.";

type EquipoTraslado = {
  id: number;
  imei: string;
  referencia: string;
  capacidad: string;
  condicion: string;
  bateria: number | null;
  color: string;
  costo: string;
};

type EquipoParaEnviar = EquipoTraslado & { archivado: boolean };

type AccionPrestamoIphone = "RECIBIR" | "RECHAZADO" | "CANCELADO" | "SOLICITAR_DEVOLUCION" | "DEVOLVER" | "RECHAZAR_DEVOLUCION";
type UsuarioLogistica = {
  id: number;
  nombre: string;
  rolNombre: string;
  sedeId: number;
  perfilId?: number | null;
  perfilNombre?: string | null;
  perfilTipo?: string | null;
};

const acciones = {
  RECIBIR: { previo: "PENDIENTE", nuevo: "APROBADO", evento: "PRESTAMO_RECIBIDO", mensaje: "Equipo recibido en sede." },
  RECHAZADO: { previo: "PENDIENTE", nuevo: "RECHAZADO", evento: "PRESTAMO_RECHAZADO", mensaje: "Solicitud rechazada." },
  CANCELADO: { previo: "PENDIENTE", nuevo: "CANCELADO", evento: "PRESTAMO_CANCELADO", mensaje: "Solicitud cancelada." },
  SOLICITAR_DEVOLUCION: { previo: "APROBADO", nuevo: "DEVOLUCION_PENDIENTE", evento: "PRESTAMO_DEVOLUCION_SOLICITADA", mensaje: "Devolución solicitada a Bodega iPhone." },
  DEVOLVER: { previo: "DEVOLUCION_PENDIENTE", nuevo: "DEVUELTO", evento: "PRESTAMO_DEVUELTO", mensaje: "Equipo devuelto a Bodega iPhone." },
  RECHAZAR_DEVOLUCION: { previo: "DEVOLUCION_PENDIENTE", nuevo: "APROBADO", evento: "PRESTAMO_DEVOLUCION_RECHAZADA", mensaje: "Devolución rechazada. El equipo queda disponible en la sede." },
} as const satisfies Record<AccionPrestamoIphone, { previo: string; nuevo: string; evento: string; mensaje: string }>;

async function validarRutaIphone(tx: Prisma.TransactionClient, ids: number[]) {
  try {
    await validarSedesActivasOperacion(tx, ids);
  } catch (error) {
    if (error instanceof EntidadOperativaInactivaError) throw new IphoneError(error.message, error.status);
    throw error;
  }
}

export async function listarSedesIphone() {
  const sedes = await prisma.sede.findMany({
    where: { activa: true }, select: { id: true, nombre: true }, orderBy: { nombre: "asc" },
  });
  return sedes.filter(sede => !esSedeVentas(sede.nombre) && sede.nombre.trim().toUpperCase() !== NOMBRE_SEDE_BODEGA);
}

export async function enviarIphones(ids: number[], sedeId: number, actor: IphoneActor) {
  if (!ids.length || ids.some(id => !Number.isInteger(id) || id <= 0) || new Set(ids).size !== ids.length || !Number.isInteger(sedeId) || sedeId <= 0) {
    throw new IphoneError("Selecciona equipos y una sede válida.", 400);
  }

  return prisma.$transaction(async tx => {
    const [origen, destino] = await Promise.all([
      tx.sede.findFirst({ where: { nombre: { equals: NOMBRE_SEDE_BODEGA, mode: "insensitive" } }, select: { id: true } }),
      tx.sede.findUnique({ where: { id: sedeId }, select: { id: true, nombre: true } }),
    ]);
    if (!origen) throw new IphoneError("La sede de origen logística no está configurada.", 409);
    if (!destino || destino.id === origen.id || esSedeVentas(destino.nombre)) {
      throw new IphoneError("Selecciona una sede operativa de destino.", 400);
    }
    await validarRutaIphone(tx, [origen.id, destino.id]);

    const equipos = await tx.$queryRaw<EquipoParaEnviar[]>`
      SELECT id, imei, referencia, capacidad, condicion, bateria, color, costo::text AS costo, archivado
      FROM "BodegaIphoneEquipo"
      WHERE id IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      ORDER BY id FOR NO KEY UPDATE
    `;
    if (equipos.length !== ids.length) throw new IphoneError("Alguno de los equipos seleccionados no existe.", 404);
    if (equipos.some(equipo => equipo.archivado)) {
      throw new IphoneError("Restaura los equipos archivados antes de enviarlos.", 409);
    }
    const ocupados = await tx.$queryRaw<{ equipoId: number }[]>`
      SELECT "equipoId" FROM "BodegaIphoneTraslado"
      WHERE "equipoId" IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
        AND estado IN ('PENDIENTE', 'RECIBIDO')
    `;
    if (ocupados.length) throw new IphoneError("Algún equipo ya está en tránsito o en sede.", 409);

    const prestamoIds: number[] = [];
    for (const equipo of equipos) {
      const prestamo = await tx.prestamoSede.create({
        data: {
          imei: equipo.imei, referencia: equipo.referencia, color: equipo.color, costo: Number(equipo.costo),
          sedeOrigenId: origen.id, sedeDestinoId: destino.id, estado: "PENDIENTE",
        },
        select: { id: true },
      });
      const [{ id: trasladoId }] = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO "BodegaIphoneTraslado" ("equipoId", "prestamoId", estado)
        VALUES (${equipo.id}, ${prestamo.id}, 'PENDIENTE')
        RETURNING id
      `;
      const movimiento = await tx.movimientoInventario.create({
        data: {
          imei: equipo.imei, referencia: equipo.referencia, color: equipo.color, costo: Number(equipo.costo),
          tipoMovimiento: "SALIDA_BODEGA_IPHONE", origen: ORIGEN_IPHONE, sedeId: destino.id,
          observacion: `Bodega iPhone envía a ${destino.nombre} con ingreso directo a inventario.`,
        },
        select: { id: true },
      });
      await agregarEventoIphone(tx, equipo.id, "ENVIO", actor, {
        prestamoId: prestamo.id, movimientoInventarioId: movimiento.id,
        sedeId: destino.id, sede: destino.nombre, costo: Number(equipo.costo),
      });
      // Los estados pendientes permiten la reserva del IMEI durante el INSERT
      // en InventarioSede; el despacho completo se confirma en una transacción.
      const inventarioSedeId = await recibirEquipoIphone(tx, equipo, trasladoId, destino.id, MENSAJE_INGRESO_DIRECTO);
      await registrarAccionPrestamoIphone(tx, equipo, "RECIBIR", actor, {
        prestamoId: prestamo.id, estadoPrevio: acciones.RECIBIR.previo, inventarioSedeId,
        sedeId: destino.id, sedeNombre: destino.nombre, ingresoDirecto: true,
      });
      prestamoIds.push(prestamo.id);
    }
    return { cantidad: prestamoIds.length, prestamoIds };
  }, { timeout: 60_000 });
}

async function recibirEquipoIphone(
  tx: Prisma.TransactionClient,
  equipo: EquipoTraslado,
  trasladoId: number,
  sedeId: number,
  observacion = "Recibido desde Bodega iPhone.",
) {
  const existente = await tx.inventarioSede.findFirst({
    where: { imei: equipo.imei, sedeId }, select: { id: true, estadoActual: true },
  });
  if (existente) {
    const historial = await obtenerTrasladoIphonePorInventario(tx, existente.id);
    if (existente.estadoActual !== "TRASLADO" || historial?.equipoId !== equipo.id || historial.estado !== "DEVUELTO") {
      throw new IphoneError("Ese IMEI ya está registrado en la sede de destino.", 409);
    }
  }
  const fecha = new Date();
  const datos = {
    imei: equipo.imei, referencia: equipo.referencia, tipoProducto: "TELEFONIA", color: equipo.color,
    costo: Number(equipo.costo), sedeId, distribuidor: IPHONE_ANGIE, estadoFinanciero: "DEUDA", deboA: IPHONE_ANGIE,
    estadoActual: "BODEGA", origen: ORIGEN_IPHONE, fechaMovimiento: fecha, observacion,
  };
  const inventario = existente
    ? await tx.inventarioSede.update({ where: { id: existente.id }, data: { ...datos, estadoAnterior: "TRASLADO" }, select: { id: true } })
    : await tx.inventarioSede.create({ data: datos, select: { id: true } });

  await tx.$executeRaw`
    UPDATE "InventarioSede"
    SET "ivaCompraId" = (SELECT "ivaCompraId" FROM "BodegaIphoneEquipo" WHERE id = ${equipo.id}),
        "capacidadIphone" = ${equipo.capacidad}, "condicionIphone" = ${equipo.condicion}, "bateriaIphone" = ${equipo.bateria}
    WHERE id = ${inventario.id}
  `;
  await tx.$executeRaw`
    UPDATE "BodegaIphoneTraslado" SET estado = 'RECIBIDO', "inventarioSedeId" = ${inventario.id} WHERE id = ${trasladoId}
  `;
  return inventario.id;
}

async function registrarAccionPrestamoIphone(
  tx: Prisma.TransactionClient,
  equipo: EquipoTraslado,
  accion: AccionPrestamoIphone,
  actor: IphoneActor,
  datos: {
    prestamoId: number;
    estadoPrevio: string;
    inventarioSedeId: number | null;
    sedeId: number;
    sedeNombre: string | null;
    ingresoDirecto?: boolean;
  },
) {
  const transicion = acciones[accion];
  const actualizado = await tx.prestamoSede.updateMany({
    where: { id: datos.prestamoId, estado: datos.estadoPrevio }, data: { estado: transicion.nuevo },
  });
  if (!actualizado.count) throw new IphoneError("El estado del envío cambió durante la operación.", 409);

  const movimiento = await tx.movimientoInventario.create({
    data: {
      imei: equipo.imei, referencia: equipo.referencia, color: equipo.color, costo: Number(equipo.costo),
      tipoMovimiento: transicion.evento, origen: ORIGEN_IPHONE, sedeId: datos.sedeId,
      deboA: accion === "RECIBIR" || accion === "SOLICITAR_DEVOLUCION" || accion === "RECHAZAR_DEVOLUCION" ? IPHONE_ANGIE : null,
      estadoFinanciero: accion === "DEVOLVER" ? "PAGO" : accion === "RECIBIR" ? "DEUDA" : null,
      observacion: datos.ingresoDirecto ? MENSAJE_INGRESO_DIRECTO : transicion.mensaje,
    },
    select: { id: true },
  });
  await agregarEventoIphone(tx, equipo.id, transicion.evento, actor, {
    prestamoId: datos.prestamoId, movimientoInventarioId: movimiento.id, inventarioSedeId: datos.inventarioSedeId,
    sedeId: datos.sedeId, sede: datos.sedeNombre, accion, costo: Number(equipo.costo),
    ...(datos.ingresoDirecto ? { ingresoDirecto: true } : {}),
  });
}

function validarUsuarioRegresoIphone(usuario: UsuarioLogistica) {
  if (!puedeGestionarBodegaIphone(usuario)) {
    throw new IphoneError("No tienes permiso para regresar este equipo a Bodega iPhone.", 403);
  }
}

async function regresarEquipoIphone(tx: Prisma.TransactionClient, equipoId: number, usuario: UsuarioLogistica) {
  const [traslado] = await tx.$queryRaw<IphoneTraslado[]>`
    SELECT "id", "equipoId", "prestamoId", "inventarioSedeId", "estado" FROM "BodegaIphoneTraslado"
    WHERE "equipoId" = ${equipoId} AND "estado" = 'RECIBIDO'
  `;
  if (!traslado) throw new IphoneError("El equipo no tiene un envío recibido que pueda regresar a la bodega.", 409);
  const mensaje = await procesarTrasladoIphone(tx, traslado, "DEVOLVER", usuario, { recepcionDirecta: true });
  if (!mensaje) throw new IphoneError("El envío ya no está disponible para la devolución.", 409);
  return { ok: true, mensaje, prestamoId: traslado.prestamoId };
}

export async function regresarIphone(equipoId: number, usuario: UsuarioLogistica) {
  validarUsuarioRegresoIphone(usuario);
  return prisma.$transaction((tx) => regresarEquipoIphone(tx, equipoId, usuario));
}

export async function regresarIphones(ids: number[], usuario: UsuarioLogistica) {
  validarUsuarioRegresoIphone(usuario);
  return prisma.$transaction(async (tx) => {
    const equipos = await bloquearLoteIphones(tx, ids, true);
    const prestamoIds: number[] = [];
    for (const id of equipos) {
      const resultado = await regresarEquipoIphone(tx, id, usuario);
      prestamoIds.push(resultado.prestamoId);
    }
    return { ok: true, cantidad: equipos.length, prestamoIds };
  }, { maxWait: 15_000, timeout: 60_000 });
}

async function procesarTrasladoIphone(
  tx: Prisma.TransactionClient,
  traslado: IphoneTraslado,
  accion: AccionPrestamoIphone,
  usuario: UsuarioLogistica,
  opciones?: { recepcionDirecta: true },
) {
  const prestamoId = traslado.prestamoId;
  const transicion = acciones[accion];
  const [equipo] = await tx.$queryRaw<EquipoTraslado[]>`
    SELECT id, imei, referencia, capacidad, condicion, bateria, color, costo::text AS costo
    FROM "BodegaIphoneEquipo" WHERE id = ${traslado.equipoId} FOR NO KEY UPDATE
  `;
  if (!equipo) throw new IphoneError("El equipo no existe en Bodega iPhone.", 404);
  const actual = await obtenerTrasladoIphone(tx, prestamoId);
  const prestamo = await tx.prestamoSede.findUnique({ where: { id: prestamoId }, select: { estado: true, sedeOrigenId: true, sedeDestinoId: true } });
  if (!actual || !prestamo) throw new IphoneError("El envío ya no existe.", 404);

  const operaDestino = accion === "RECIBIR" || accion === "RECHAZADO" || accion === "SOLICITAR_DEVOLUCION";
  if (!puedeGestionarBodegaIphone(usuario) && (!operaDestino || usuario.sedeId !== prestamo.sedeDestinoId)) {
    throw new IphoneError("No tienes permiso para realizar esta acción en Bodega iPhone.", 403);
  }
  const retornoDirecto = accion === "DEVOLVER" && opciones?.recepcionDirecta && prestamo.estado === "APROBADO";
  const estadoPrestamoPrevio = retornoDirecto ? "APROBADO" : transicion.previo;
  if (prestamo.estado !== estadoPrestamoPrevio || actual.estado !== (estadoPrestamoPrevio === "PENDIENTE" ? "PENDIENTE" : "RECIBIDO")) {
    throw new IphoneError("El estado del envío cambió. Actualiza la pantalla y vuelve a intentar.", 409);
  }
  let inventarioSedeId = actual.inventarioSedeId;
  if (accion === "RECIBIR") {
    await validarRutaIphone(tx, [prestamo.sedeOrigenId, prestamo.sedeDestinoId]);
    inventarioSedeId = await recibirEquipoIphone(tx, equipo, actual.id, prestamo.sedeDestinoId);
  } else if (accion === "RECHAZADO" || accion === "CANCELADO") {
    await tx.$executeRaw`UPDATE "BodegaIphoneTraslado" SET estado = 'CANCELADO' WHERE id = ${actual.id}`;
  } else {
    if (!actual.inventarioSedeId) throw new IphoneError("El inventario de sede del traslado no está registrado.", 409);
    const estadoActual = accion === "SOLICITAR_DEVOLUCION" || retornoDirecto ? "BODEGA" : "DEVOLUCION_PENDIENTE";
    const estadoNuevo = accion === "DEVOLVER" ? "TRASLADO" : accion === "SOLICITAR_DEVOLUCION" ? "DEVOLUCION_PENDIENTE" : "BODEGA";
    const inventario = await tx.inventarioSede.updateMany({
      where: { id: actual.inventarioSedeId, sedeId: prestamo.sedeDestinoId, imei: equipo.imei, estadoActual, estadoFinanciero: "DEUDA", deboA: IPHONE_ANGIE },
      data: {
        estadoAnterior: estadoActual, estadoActual: estadoNuevo, fechaMovimiento: new Date(), observacion: transicion.mensaje,
        ...(accion === "DEVOLVER" ? { estadoFinanciero: "PAGO", deboA: null } : {}),
      },
    });
    if (!inventario.count) throw new IphoneError("El equipo ya no está disponible para devolución.", 409);
    if (accion === "DEVOLVER") {
      await tx.$executeRaw`UPDATE "BodegaIphoneTraslado" SET estado = 'DEVUELTO' WHERE id = ${actual.id}`;
    }
  }

  const actor = { id: usuario.id, nombre: usuario.perfilNombre || usuario.nombre };
  const destino = await tx.sede.findUnique({ where: { id: prestamo.sedeDestinoId }, select: { nombre: true } });
  await registrarAccionPrestamoIphone(tx, equipo, accion, actor, {
    prestamoId, estadoPrevio: estadoPrestamoPrevio, inventarioSedeId,
    sedeId: prestamo.sedeDestinoId, sedeNombre: destino?.nombre ?? null,
  });
  return transicion.mensaje;
}

export async function procesarPrestamoIphone(
  prestamoId: number,
  accion: AccionPrestamoIphone,
  usuario: UsuarioLogistica,
  opciones?: { recepcionDirecta: true },
) {
  const traslado = await obtenerTrasladoIphone(prisma, prestamoId);
  if (!traslado) return null;
  return prisma.$transaction((tx) => procesarTrasladoIphone(tx, traslado, accion, usuario, opciones));
}
