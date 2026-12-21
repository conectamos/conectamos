import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import {
  IPHONE_ANGIE, IphoneError, leerCentavosIphone, leerCuerpoIphone, leerFechaIphone,
  leerIdIphone, leerLoteIphone, leerTextoIphone,
  type IphoneActor, type IphoneEvento, type IphoneFicha, type IphoneItem, type IphoneTraslado,
} from "@/lib/bodega-iphone-domain";
import { proveedorActivoIphone } from "@/lib/bodega-iphone-proveedores";

type QueryDb = Pick<Prisma.TransactionClient, "$queryRaw">;
type WriteDb = Pick<Prisma.TransactionClient, "$executeRaw">;
type ObligacionIphone = { valor: number; fecha: string; vencimiento: string; proveedorId?: number };

export async function esquemaIphoneDisponible(db: QueryDb) {
  if (typeof db.$queryRaw !== "function") return false;
  const filas = await db.$queryRaw<{ disponible: boolean }[]>`
    SELECT to_regclass('"BodegaIphoneTraslado"') IS NOT NULL AS disponible
  `;
  return filas?.[0]?.disponible === true;
}

export async function obtenerTrasladosIphone(db: QueryDb, ids: readonly number[]) {
  if (!ids.length || !(await esquemaIphoneDisponible(db))) return [];
  return db.$queryRaw<IphoneTraslado[]>`
    SELECT "id", "equipoId", "prestamoId", "inventarioSedeId", "estado"
    FROM "BodegaIphoneTraslado"
    WHERE "prestamoId" IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
}

export async function obtenerTrasladoIphone(db: QueryDb, prestamoId: number) {
  return (await obtenerTrasladosIphone(db, [prestamoId]))[0] ?? null;
}

export async function obtenerTrasladoIphonePorInventario(db: QueryDb, inventarioSedeId: number) {
  if (!(await esquemaIphoneDisponible(db))) return null;
  const [traslado] = await db.$queryRaw<IphoneTraslado[]>`
    SELECT "id", "equipoId", "prestamoId", "inventarioSedeId", "estado"
    FROM "BodegaIphoneTraslado" WHERE "inventarioSedeId" = ${inventarioSedeId}
    ORDER BY "id" DESC LIMIT 1
  `;
  return traslado ?? null;
}

export async function agregarEventoIphone(db: WriteDb, equipoId: number, tipo: string, actor: IphoneActor, detalle: object) {
  await db.$executeRaw`
    INSERT INTO "BodegaIphoneEvento" ("equipoId", "tipo", "usuarioId", "usuario", "detalle")
    VALUES (${equipoId}, ${tipo}, ${actor.id}, ${actor.nombre}, ${JSON.stringify(detalle)}::jsonb)
  `;
}

export async function imeisExistentesIphone(imeis: readonly string[], db: QueryDb = prisma) {
  const filas = await db.$queryRaw<{ imei: string }[]>`
    WITH solicitados AS (SELECT value AS imei FROM jsonb_array_elements_text(${JSON.stringify(imeis)}::jsonb))
    SELECT imei FROM solicitados s
    WHERE EXISTS (SELECT 1 FROM "BodegaIphoneEquipo" WHERE "imei" = s.imei)
       OR EXISTS (SELECT 1 FROM "InventarioPrincipal" WHERE btrim("imei") = s.imei)
       OR EXISTS (SELECT 1 FROM "InventarioSede" WHERE btrim("imei") = s.imei)
       OR EXISTS (SELECT 1 FROM "Inventario" WHERE btrim("imei") = s.imei)
  `;
  return filas.map((fila) => fila.imei);
}

async function registrarUnaVez<T extends object>(
  actor: IphoneActor, accion: string, clave: string, solicitud: object,
  registrar: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  const datos = JSON.stringify(solicitud);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO "BodegaIphoneSolicitud" ("usuarioId", "accion", "clave", "solicitud")
      VALUES (${actor.id}, ${accion}, ${clave}, ${datos}::jsonb)
      ON CONFLICT ("usuarioId", "accion", "clave") DO NOTHING
    `;
    const [intento] = await tx.$queryRaw<{ coincide: boolean; resultado: T | null }[]>`
      SELECT "solicitud" = ${datos}::jsonb AS coincide, "resultado"
      FROM "BodegaIphoneSolicitud"
      WHERE "usuarioId" = ${actor.id} AND "accion" = ${accion} AND "clave" = ${clave} FOR UPDATE
    `;
    if (!intento?.coincide) throw new IphoneError("Este intento corresponde a datos diferentes. Inicia una operación nueva.", 409);
    if (intento.resultado) return intento.resultado;

    const resultado = await registrar(tx);
    await tx.$executeRaw`
      UPDATE "BodegaIphoneSolicitud" SET "resultado" = ${JSON.stringify(resultado)}::jsonb
      WHERE "usuarioId" = ${actor.id} AND "accion" = ${accion} AND "clave" = ${clave}
    `;
    return resultado;
  }, { maxWait: 15_000, timeout: 60_000 });
}

export function leerObligacionIphone(body: Record<string, unknown>): ObligacionIphone | null {
  if (body.estadoFinanciero === "CANCELADO") return null;
  if (body.estadoFinanciero !== "PENDIENTE") throw new IphoneError("Selecciona el estado financiero inicial.");
  const deuda = leerCuerpoIphone(body.deuda);
  const fecha = leerFechaIphone(deuda.fecha, "la deuda");
  const vencimiento = leerFechaIphone(deuda.vencimiento, "vencimiento");
  if (deuda.proveedor !== undefined && deuda.proveedor !== IPHONE_ANGIE) throw new IphoneError("Selecciona un proveedor del catálogo.");
  if (vencimiento < fecha) throw new IphoneError("El vencimiento debe coincidir con la fecha de deuda o ser posterior.");
  return {
    valor: leerCentavosIphone(deuda.valor, "la deuda") / 100, fecha, vencimiento,
    ...(deuda.proveedorId === undefined ? {} : { proveedorId: leerIdIphone(deuda.proveedorId) }),
  };
}

export async function ingresarIphones(
  imeis: string[], ficha: IphoneFicha, deuda: ObligacionIphone | null, actor: IphoneActor, clave: string,
) {
  return registrarUnaVez(actor, "INGRESAR", clave, { imeis, ficha, deuda }, async (tx) => {
    for (const imei of imeis) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`inventario-imei:${imei}`}, 0))::text`;
    }
    const existentes = await imeisExistentesIphone(imeis, tx);
    if (existentes.length) throw new IphoneError(`Ya registrados en CONECTAMOS: ${existentes.join(", ")}.`, 409);
    const proveedor = deuda ? await proveedorActivoIphone(tx, deuda.proveedorId) : null;

    for (const imei of imeis) {
      const [{ id }] = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO "BodegaIphoneEquipo" (
          "imei", "referencia", "capacidad", "condicion", "bateria", "color", "costo",
          "fechaIngreso", "observaciones", "creadoPorId", "creadoPor"
        )
        VALUES (
          ${imei}, ${ficha.referencia}, ${ficha.capacidad}, ${ficha.condicion}, ${ficha.bateria}::smallint,
          ${ficha.color}, ${ficha.costo}::numeric, ${ficha.fechaIngreso}::date, ${ficha.observaciones}, ${actor.id}, ${actor.nombre}
        ) RETURNING "id"
      `;
      if (deuda && proveedor) {
        await tx.$executeRaw`
          INSERT INTO "BodegaIphoneObligacion" ("equipoId", "valor", "fecha", "vencimiento", "proveedorId", "proveedor")
          VALUES (${id}, ${deuda.valor}::numeric, ${deuda.fecha}::date, ${deuda.vencimiento}::date, ${proveedor.id}, ${proveedor.nombre})
        `;
      }
      await agregarEventoIphone(tx, id, "INGRESO", actor, {
        imei, ...ficha, estadoFinanciero: deuda ? "PENDIENTE" : "CANCELADO",
        ...(deuda && proveedor ? { ...deuda, proveedor: proveedor.nombre } : {}),
      });
    }
    return { cantidad: imeis.length };
  });
}

export async function listarIphones() {
  return prisma.$queryRaw<IphoneItem[]>`
    SELECT e."id", e."imei", e."referencia", e."capacidad", e."condicion", e."bateria", e."color",
      e."costo"::float8 AS costo, to_char(e."fechaIngreso", 'YYYY-MM-DD') AS "fechaIngreso", e."observaciones",
      CASE
        WHEN t."estado" = 'PENDIENTE' THEN 'PENDIENTE_RECEPCION'
        WHEN t."estado" = 'DEVUELTO' THEN 'DEVUELTO'
        WHEN t."estado" = 'RECIBIDO' AND i."estadoActual" = 'VENDIDO' THEN 'VENDIDO'
        WHEN t."estado" = 'RECIBIDO' THEN 'EN_SEDE'
        ELSE 'DISPONIBLE'
      END AS "estadoFisico",
      CASE WHEN t."estado" IN ('PENDIENTE', 'RECIBIDO') THEN p."sedeDestinoId" END AS "sedeId",
      CASE WHEN t."estado" IN ('PENDIENTE', 'RECIBIDO') THEN s."nombre" END AS "sedeNombre",
      CASE
        WHEN o."valor" IS NULL OR a."pagado" >= o."valor" THEN 'CANCELADO'
        WHEN a."pagado" > 0 THEN 'ABONO_PARCIAL'
        ELSE 'PENDIENTE'
      END AS "estadoFinanciero",
      o."proveedor", o."proveedorId",
      COALESCE(o."valor", 0)::float8 AS deuda,
      COALESCE(o."valor" - a."pagado", 0)::float8 AS saldo,
      (CASE WHEN o."valor" IS NULL THEN e."costo" ELSE a."pagado" END)::float8 AS pagado,
      to_char(o."vencimiento", 'YYYY-MM-DD') AS vencimiento,
      (CASE WHEN t."estado" = 'RECIBIDO'
        AND p."estado" IN ('APROBADO', 'PAGO_PENDIENTE_APROBACION', 'DEVOLUCION_PENDIENTE')
        AND i."estadoFinanciero" = 'DEUDA' THEN p."costo" ELSE 0 END)::float8 AS "porRecuperar",
      EXISTS (SELECT 1 FROM "BodegaIphoneTraslado" h WHERE h."equipoId" = e."id") AS enviado
    FROM "BodegaIphoneEquipo" e
    LEFT JOIN "BodegaIphoneObligacion" o ON o."equipoId" = e."id"
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(a."valor"), 0) AS pagado FROM "BodegaIphonePago" a WHERE a."equipoId" = e."id"
    ) a ON TRUE
    LEFT JOIN LATERAL (
      SELECT * FROM "BodegaIphoneTraslado" t WHERE t."equipoId" = e."id" AND t."estado" <> 'CANCELADO'
      ORDER BY t."id" DESC LIMIT 1
    ) t ON TRUE
    LEFT JOIN "PrestamoSede" p ON p."id" = t."prestamoId"
    LEFT JOIN "InventarioSede" i ON i."id" = t."inventarioSedeId"
    LEFT JOIN "Sede" s ON s."id" = p."sedeDestinoId"
    ORDER BY e."id" DESC
  `;
}

export async function historialIphone(id: number): Promise<IphoneEvento[]> {
  const filas = await prisma.$queryRaw<(Omit<IphoneEvento, "fecha"> & { fecha: Date })[]>`
    SELECT h.tipo, h.usuario, h.fecha, h.detalle FROM (
      SELECT "tipo", "usuario", "createdAt" AS fecha, "detalle", "id" AS orden
      FROM "BodegaIphoneEvento" WHERE "equipoId" = ${id}
      UNION ALL
      SELECT m."tipoMovimiento", NULL, m."createdAt" AT TIME ZONE 'UTC',
        jsonb_build_object('sedeId', m."sedeId", 'observacion', m."observacion"), m."id"
      FROM "MovimientoInventario" m
      JOIN "BodegaIphoneEquipo" e ON e."imei" = m."imei"
      WHERE e."id" = ${id} AND m."tipoMovimiento" IN ('VENTA_EDITADA', 'VENTA_ELIMINADA')
    ) h ORDER BY h.fecha DESC, h.orden DESC
  `;
  if (!filas.length) throw new IphoneError("Equipo no encontrado.", 404);
  return filas.map((fila) => ({ ...fila, fecha: new Date(fila.fecha).toISOString() }));
}

export async function editarIphone(id: number, ficha: IphoneFicha, actor: IphoneActor) {
  return prisma.$transaction(async (tx) => {
    const [actual] = await tx.$queryRaw<IphoneFicha[]>`
      SELECT "referencia", "capacidad", "condicion", "bateria", "color", "costo"::float8 AS costo,
        to_char("fechaIngreso", 'YYYY-MM-DD') AS "fechaIngreso", "observaciones"
      FROM "BodegaIphoneEquipo" WHERE "id" = ${id} FOR UPDATE
    `;
    if (!actual) throw new IphoneError("Equipo no encontrado.", 404);
    const [bloqueos] = await tx.$queryRaw<{ activo: boolean; enviado: boolean; obligacion: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM "BodegaIphoneTraslado" WHERE "equipoId" = ${id} AND "estado" IN ('PENDIENTE', 'RECIBIDO')
      ) AS activo, EXISTS (
        SELECT 1 FROM "BodegaIphoneTraslado" WHERE "equipoId" = ${id}
      ) AS enviado, EXISTS (
        SELECT 1 FROM "BodegaIphoneObligacion" WHERE "equipoId" = ${id}
      ) AS obligacion
    `;
    if (bloqueos.activo) throw new IphoneError("El equipo tiene un envío activo. Actualiza la lista para revisar su estado.", 409);
    if ((bloqueos.enviado || bloqueos.obligacion) &&
      (actual.costo !== ficha.costo || actual.fechaIngreso !== ficha.fechaIngreso)) {
      throw new IphoneError("El costo y la fecha de ingreso están vinculados a una obligación o a un envío.", 409);
    }
    const cambios = Object.fromEntries((Object.keys(ficha) as (keyof IphoneFicha)[])
      .filter((campo) => ficha[campo] !== actual[campo])
      .map((campo) => [campo, { antes: actual[campo], despues: ficha[campo] }]));
    if (!Object.keys(cambios).length) return { ok: true };

    await tx.$executeRaw`
      UPDATE "BodegaIphoneEquipo" SET "referencia" = ${ficha.referencia}, "capacidad" = ${ficha.capacidad},
        "condicion" = ${ficha.condicion}, "bateria" = ${ficha.bateria}::smallint, "color" = ${ficha.color},
        "costo" = ${ficha.costo}::numeric, "fechaIngreso" = ${ficha.fechaIngreso}::date, "observaciones" = ${ficha.observaciones}
      WHERE "id" = ${id}
    `;
    await agregarEventoIphone(tx, id, "EDICION", actor, cambios);
    return { ok: true };
  });
}

export function leerPagosIphone(body: Record<string, unknown>) {
  const pagos = leerLoteIphone(body.pagos, (valor) => {
    const pago = leerCuerpoIphone(valor);
    return { id: leerIdIphone(pago.id), centavos: leerCentavosIphone(pago.valor, "el pago") };
  }).sort((a, b) => a.id - b.id);
  if (new Set(pagos.map((pago) => pago.id)).size !== pagos.length) {
    throw new IphoneError("Cada equipo debe aparecer una sola vez en el pago masivo.");
  }
  return {
    pagos, fecha: leerFechaIphone(body.fecha, "pago"), referencia: leerTextoIphone(body.referencia, "referencia del pago", 160),
    observaciones: leerTextoIphone(body.observaciones, "observaciones del pago", 1000),
  };
}

export async function pagarObligacionesIphone(datos: ReturnType<typeof leerPagosIphone>, actor: IphoneActor, clave: string) {
  return registrarUnaVez(actor, "PAGAR_PROVEEDOR", clave, datos, async (tx) => {
    const { pagos, fecha, referencia, observaciones } = datos;
    const ids = JSON.stringify(pagos.map((pago) => pago.id));
    await tx.$queryRaw`
      SELECT "equipoId" FROM "BodegaIphoneObligacion"
      WHERE "equipoId" IN (SELECT value::integer FROM jsonb_array_elements_text(${ids}::jsonb))
      ORDER BY "equipoId" FOR UPDATE
    `;
    const deudas = await tx.$queryRaw<{ id: number; fecha: string; saldo: string; proveedor: string; proveedorId: number }[]>`
      SELECT o."equipoId" AS id, to_char(o."fecha", 'YYYY-MM-DD') AS fecha,
        (o."valor" - COALESCE(sum(p."valor"), 0))::text AS saldo, o."proveedor", o."proveedorId"
      FROM "BodegaIphoneObligacion" o
      LEFT JOIN "BodegaIphonePago" p ON p."equipoId" = o."equipoId"
      WHERE o."equipoId" IN (SELECT value::integer FROM jsonb_array_elements_text(${ids}::jsonb))
      GROUP BY o."equipoId"
    `;
    const porId = new Map(deudas.map((deuda) => [deuda.id, deuda]));
    const pagosValidados = pagos.map((pago) => {
      const deuda = porId.get(pago.id);
      if (!deuda || leerCentavosIphone(deuda.saldo, "el saldo", true) < pago.centavos) {
        throw new IphoneError(`El saldo del equipo #${pago.id} cambió o es menor al pago. Revisa el lote.`, 409);
      }
      if (fecha < deuda.fecha) throw new IphoneError(`La fecha de pago del equipo #${pago.id} es anterior a la deuda.`);
      return { ...pago, proveedor: deuda.proveedor, proveedorId: deuda.proveedorId };
    });
    if (new Set(pagosValidados.map((pago) => pago.proveedorId)).size > 1) {
      throw new IphoneError("Selecciona equipos del mismo proveedor para registrar el pago.", 409);
    }
    for (const { id, centavos, proveedor } of pagosValidados) {
      const valor = centavos / 100;
      await tx.$executeRaw`
        INSERT INTO "BodegaIphonePago" ("equipoId", "valor", "fecha", "referencia", "observaciones", "usuarioId", "usuario")
        VALUES (${id}, ${valor}::numeric, ${fecha}::date, ${referencia}, ${observaciones}, ${actor.id}, ${actor.nombre})
      `;
      await agregarEventoIphone(tx, id, "PAGO_PROVEEDOR", actor, { proveedor, valor, fecha, referencia, observaciones });
    }
    return { cantidad: pagos.length };
  });
}
