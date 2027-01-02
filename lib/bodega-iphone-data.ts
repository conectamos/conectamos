import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { comprasPorEquipo, registrarCompras, validarCompra } from "@/lib/iva-compras";
import {
  IPHONE_ANGIE, IphoneError, leerCentavosIphone, leerCuerpoIphone, leerFechaIphone,
  leerCambiosFichaIphone, leerIdIphone, leerIdsIphone, leerLoteIphone, leerTextoIphone, validarBateriaIphone,
  type IphoneActor, type IphoneEvento, type IphoneFicha, type IphoneItem, type IphoneTraslado,
} from "@/lib/bodega-iphone-domain";
import { proveedorActivoIphone } from "@/lib/bodega-iphone-proveedores";
import { CONCEPTO_EGRESO_CAJA_IPHONE } from "@/lib/cash-sede-policy";
import { NOMBRE_SEDE_BODEGA } from "@/lib/prestamos";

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

export async function esquemaCompraIphoneDisponible(db: QueryDb) {
  const [fila] = await db.$queryRaw<{ disponible: boolean }[]>`
    SELECT count(*) = 3 AS disponible FROM pg_attribute
    WHERE attrelid = to_regclass('"BodegaIphoneEquipo"') AND NOT attisdropped
      AND attname IN ('proveedorCompraId', 'proveedorCompra', 'archivado')
  `;
  return fila?.disponible === true;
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

async function registrarEgresoCajaCompraIphone(
  tx: Prisma.TransactionClient, centavos: number, descripcion: string,
) {
  if (centavos === 0) return null;
  if (!Number.isSafeInteger(centavos) || centavos < 0) throw new IphoneError("El valor total del pago no es válido.");

  // Bodega iPhone usa la misma sede logística de respaldo que sus cobros.
  // El concepto reservado identifica su cuenta de caja lógica sin crear una sede.
  const sede = await tx.sede.findFirst({
    where: { nombre: { equals: NOMBRE_SEDE_BODEGA, mode: "insensitive" } },
    select: { id: true },
  });
  if (!sede) throw new IphoneError("Bodega principal no está configurada para registrar el egreso de caja iPhone.", 409);
  const movimiento = await tx.cajaMovimiento.create({
    data: {
      tipo: "EGRESO", concepto: CONCEPTO_EGRESO_CAJA_IPHONE,
      valor: centavos / 100, descripcion, sedeId: sede.id,
    },
    select: { id: true },
  });
  return movimiento.id;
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

export function leerProveedorCompraIphone(body: Record<string, unknown>) {
  return body.proveedorCompraId === undefined ? undefined : leerIdIphone(body.proveedorCompraId);
}

export async function ingresarIphones(
  imeis: string[], ficha: IphoneFicha, deuda: ObligacionIphone | null, actor: IphoneActor, clave: string,
  proveedorCompraId?: number, datosCompra?: unknown,
) {
  return registrarUnaVez(actor, "INGRESAR", clave, { imeis, ficha, deuda, proveedorCompraId, datosCompra }, async (tx) => {
    const proveedorId = proveedorCompraId ?? deuda?.proveedorId;
    if (proveedorId === undefined) throw new IphoneError("Selecciona el proveedor de compra.");
    if (proveedorCompraId !== undefined && deuda?.proveedorId !== undefined && proveedorCompraId !== deuda.proveedorId) {
      throw new IphoneError("El proveedor de la deuda debe coincidir con el proveedor de compra.");
    }
    for (const imei of imeis) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`inventario-imei:${imei}`}, 0))::text`;
    }
    const existentes = await imeisExistentesIphone(imeis, tx);
    if (existentes.length) throw new IphoneError(`Ya registrados en CONECTAMOS: ${existentes.join(", ")}.`, 409);
    const proveedor = await proveedorActivoIphone(tx, proveedorId);
    const compra = validarCompra(datosCompra, ficha.costo);

    const equiposIngresados: { id: number; imei: string }[] = [];
    for (const imei of imeis) {
      const [{ id }] = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO "BodegaIphoneEquipo" (
          "imei", "referencia", "capacidad", "condicion", "bateria", "color", "costo",
          "fechaIngreso", "observaciones", "creadoPorId", "creadoPor", "proveedorCompraId", "proveedorCompra"
        )
        VALUES (
          ${imei}, ${ficha.referencia}, ${ficha.capacidad}, ${ficha.condicion}, ${ficha.bateria}::smallint,
          ${ficha.color}, ${ficha.costo}::numeric, ${ficha.fechaIngreso}::date, ${ficha.observaciones}, ${actor.id}, ${actor.nombre},
          ${proveedor.id}, ${proveedor.nombre}
        ) RETURNING "id"
      `;
      if (deuda) {
        await tx.$executeRaw`
          INSERT INTO "BodegaIphoneObligacion" ("equipoId", "valor", "fecha", "vencimiento", "proveedorId", "proveedor")
          VALUES (${id}, ${deuda.valor}::numeric, ${deuda.fecha}::date, ${deuda.vencimiento}::date, ${proveedor.id}, ${proveedor.nombre})
        `;
      }
      equiposIngresados.push({ id, imei });
    }

    await registrarCompras(tx, { origen: "IPHONE", usuarioId: actor.id, proveedor: proveedor.nombre, equipos: equiposIngresados, compra });
    // Marcar una compra nueva como pagada declara su costo completo satisfecho.
    // El ingreso a crédito solo registra la obligación; no presume un abono.
    const movimientoCajaId = deuda ? null : await registrarEgresoCajaCompraIphone(
      tx, leerCentavosIphone(ficha.costo, "costo", true) * equiposIngresados.length,
      `Compra pagada al ingreso a ${proveedor.nombre} (proveedor #${proveedor.id}). Fecha de ingreso: ${ficha.fechaIngreso}. ${equiposIngresados.length} equipo(s) #${equiposIngresados.map(({ id }) => id).join(", #")}. Registrado por ${actor.nombre}.`,
    );
    for (const { id, imei } of equiposIngresados) {
      await agregarEventoIphone(tx, id, "INGRESO", actor, {
        imei, ...ficha, compra, estadoFinanciero: deuda ? "PENDIENTE" : "CANCELADO",
        ...deuda, proveedorId: proveedor.id, proveedor: proveedor.nombre,
        ...(movimientoCajaId === null ? {} : { movimientoCajaId, valorPagado: ficha.costo }),
      });
    }
    return { cantidad: imeis.length };
  });
}

function consultarIphones(db: QueryDb, incluirArchivados: boolean, equipoId: number | null = null) {
  return db.$queryRaw<IphoneItem[]>`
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
      p."id" AS "prestamoId",
      CASE
        WHEN o."valor" IS NULL OR a."pagado" >= o."valor" THEN 'CANCELADO'
        WHEN a."pagado" > 0 THEN 'ABONO_PARCIAL'
        ELSE 'PENDIENTE'
      END AS "estadoFinanciero",
      COALESCE(e."proveedorCompra", o."proveedor") AS proveedor,
      COALESCE(e."proveedorCompraId", o."proveedorId") AS "proveedorId",
      COALESCE(o."valor", 0)::float8 AS deuda,
      COALESCE(o."valor" - a."pagado", 0)::float8 AS saldo,
      (CASE WHEN o."valor" IS NULL THEN e."costo" ELSE a."pagado" END)::float8 AS pagado,
      to_char(o."fecha", 'YYYY-MM-DD') AS "fechaDeuda",
      to_char(o."vencimiento", 'YYYY-MM-DD') AS vencimiento,
      (CASE WHEN t."estado" = 'RECIBIDO'
        AND p."estado" IN ('APROBADO', 'PAGO_PENDIENTE_APROBACION', 'DEVOLUCION_PENDIENTE')
        AND i."estadoFinanciero" = 'DEUDA' AND upper(trim(regexp_replace(i."deboA", '[[:space:]]+', ' ', 'g'))) IN ('IPHONE ANGIE', 'PROVEEDOR IPHONE ANGIE', 'ANGIE', 'PROVEEDOR ANGIE') THEN p."costo" ELSE 0 END)::float8 AS "porRecuperar",
      e."archivado", h.enviado,
      NOT e."archivado" AND NOT h.activo AS "puedeEliminar",
      NOT e."archivado" AND (
        NOT h.activo OR COALESCE(
          p."imei" = e."imei" AND (
            (t."estado" = 'PENDIENTE' AND p."estado" = 'PENDIENTE' AND t."inventarioSedeId" IS NULL)
            OR (
              t."estado" = 'RECIBIDO' AND i."imei" = e."imei" AND i."sedeId" = p."sedeDestinoId"
              AND i."inventarioPrincipalId" IS NULL AND i."estadoActual" = 'BODEGA' AND (
                (p."estado" IN ('APROBADO', 'PAGO_PENDIENTE_APROBACION')
                  AND i."estadoFinanciero" = 'DEUDA' AND i."deboA" = ${IPHONE_ANGIE})
                OR (p."estado" = 'PAGADO' AND i."estadoFinanciero" = 'PAGO' AND i."deboA" IS NULL)
              )
            )
          ), false
        )
      ) AS "puedeEditar",
      NOT e."archivado" AND COALESCE(
        t."estado" = 'RECIBIDO' AND (
          (p."estado" = 'APROBADO' AND i."estadoActual" = 'BODEGA')
          OR (p."estado" = 'DEVOLUCION_PENDIENTE' AND i."estadoActual" = 'DEVOLUCION_PENDIENTE')
        ) AND i."estadoFinanciero" = 'DEUDA' AND i."deboA" = ${IPHONE_ANGIE}, false
      ) AS "puedeRegresar"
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
    CROSS JOIN LATERAL (
      SELECT
        EXISTS (SELECT 1 FROM "BodegaIphoneTraslado" h WHERE h."equipoId" = e."id") AS enviado,
        EXISTS (SELECT 1 FROM "BodegaIphoneTraslado" h WHERE h."equipoId" = e."id"
          AND h."estado" IN ('PENDIENTE', 'RECIBIDO')) AS activo
    ) h
    WHERE (${incluirArchivados} OR NOT e."archivado")
      AND (${equipoId}::integer IS NULL OR e."id" = ${equipoId}::integer)
    ORDER BY e."id" DESC
  `;
}

export async function listarIphones(incluirArchivados = false) {
  const equipos = await consultarIphones(prisma, incluirArchivados);
  const compras = await comprasPorEquipo(prisma, "IPHONE", equipos.map((equipo) => equipo.id));
  return equipos.map((equipo) => ({ ...equipo, compra: compras.get(equipo.id) ?? null }));
}

export async function puedeArchivarIphone(db: QueryDb, equipoId: number) {
  const [equipo] = await consultarIphones(db, false, equipoId);
  return equipo?.puedeEliminar === true;
}

export async function bloquearLoteIphones(db: QueryDb, ids: number[], incluirTraslados = false) {
  const ordenados = leerIdsIphone(ids);
  const equipos = await db.$queryRaw<{ id: number }[]>`
    SELECT id FROM "BodegaIphoneEquipo"
    WHERE id IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(ordenados)}::jsonb))
    ORDER BY id FOR NO KEY UPDATE
  `;
  if (equipos.length !== ordenados.length) throw new IphoneError("Alguno de los equipos seleccionados no existe.", 404);
  if (incluirTraslados) {
    const traslados = await db.$queryRaw<{ inventarioSedeId: number | null; prestamoId: number }[]>`
      SELECT "inventarioSedeId", "prestamoId" FROM "BodegaIphoneTraslado"
      WHERE "equipoId" IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(ordenados)}::jsonb))
        AND "estado" IN ('PENDIENTE', 'RECIBIDO')
    `;
    const inventarios = traslados.flatMap((traslado) => traslado.inventarioSedeId == null ? [] : [traslado.inventarioSedeId]);
    const prestamos = traslados.map((traslado) => traslado.prestamoId);
    // Los cobros masivos de sede bloquean primero InventarioSede y después PrestamoSede.
    // Bloquear todo el lote en el mismo orden evita esperar por filas de inventario
    // después de haber tomado un préstamo de otro equipo.
    if (inventarios.length) await db.$queryRaw`
      SELECT id FROM "InventarioSede"
      WHERE id IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(inventarios)}::jsonb))
      ORDER BY id FOR UPDATE
    `;
    if (prestamos.length) await db.$queryRaw`
      SELECT id FROM "PrestamoSede"
      WHERE id IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(prestamos)}::jsonb))
      ORDER BY id FOR NO KEY UPDATE
    `;
  }
  return ordenados;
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

async function editarEquipoIphone(
  tx: Prisma.TransactionClient, id: number, campos: Partial<IphoneFicha>, actor: IphoneActor, proveedorCompraId?: number,
) {
  const [actual] = await tx.$queryRaw<(IphoneFicha & { archivado: boolean; ivaCompraId: number | null })[]>`
    SELECT "referencia", "capacidad", "condicion", "bateria", "color", "costo"::float8 AS costo,
      to_char("fechaIngreso", 'YYYY-MM-DD') AS "fechaIngreso", "observaciones", "archivado", "ivaCompraId"
    FROM "BodegaIphoneEquipo" WHERE "id" = ${id} FOR NO KEY UPDATE
  `;
  if (!actual) throw new IphoneError("Equipo no encontrado.", 404);
  if (actual.archivado) throw new IphoneError("Restaura el equipo para editarlo.", 409);
  const ficha = { ...actual, ...campos };
  validarBateriaIphone(ficha.condicion, ficha.bateria);

  const [envio] = await tx.$queryRaw<IphoneTraslado[]>`
    SELECT "id", "equipoId", "prestamoId", "inventarioSedeId", "estado"
    FROM "BodegaIphoneTraslado"
    WHERE "equipoId" = ${id} AND "estado" IN ('PENDIENTE', 'RECIBIDO')
  `;
  // El inventario se bloquea antes del préstamo, igual que en el cobro de sede.
  // Esta fila también es el punto de sincronización con la venta del IMEI.
  if (envio?.inventarioSedeId != null) {
    await tx.$queryRaw`SELECT id FROM "InventarioSede" WHERE id = ${envio.inventarioSedeId} FOR UPDATE`;
  }
  const prestamo = envio ? (await tx.$queryRaw<{ estado: string }[]>`
    SELECT "estado" FROM "PrestamoSede" WHERE id = ${envio.prestamoId} FOR NO KEY UPDATE
  `)[0] : null;
  const [equipo] = await consultarIphones(tx, false, id);
  if (!equipo?.puedeEditar) {
    throw new IphoneError("El equipo no está disponible para editar. Revisa su venta, envío o devolución.", 409);
  }
  if (actual.costo !== ficha.costo ||
    ((actual.ivaCompraId || equipo.enviado || equipo.deuda > 0) && actual.fechaIngreso !== ficha.fechaIngreso)) {
    throw new IphoneError("El costo histórico está protegido. La fecha de ingreso se conserva cuando existe una compra, obligación o envío.", 409);
  }
  const proveedorRegistradoId = equipo.proveedorId;
  if (proveedorCompraId !== undefined && proveedorRegistradoId !== null && proveedorCompraId !== proveedorRegistradoId) {
    throw new IphoneError("El equipo ya tiene un proveedor de compra registrado.", 409);
  }
  const proveedor = proveedorCompraId !== undefined && proveedorRegistradoId === null
    ? await proveedorActivoIphone(tx, proveedorCompraId) : null;
  const cambios = Object.fromEntries((Object.keys(campos) as (keyof IphoneFicha)[])
    .filter((campo) => ficha[campo] !== actual[campo])
    .map((campo) => [campo, { antes: actual[campo], despues: ficha[campo] }]));
  if (proveedor) cambios.proveedor = { antes: null, despues: proveedor.nombre };
  if (!Object.keys(cambios).length) return { ok: true };

  await tx.$executeRaw`
    UPDATE "BodegaIphoneEquipo" SET "referencia" = ${ficha.referencia}, "capacidad" = ${ficha.capacidad},
      "condicion" = ${ficha.condicion}, "bateria" = ${ficha.bateria}::smallint, "color" = ${ficha.color},
      "costo" = ${ficha.costo}::numeric, "fechaIngreso" = ${ficha.fechaIngreso}::date, "observaciones" = ${ficha.observaciones},
      "proveedorCompraId" = COALESCE(${proveedor?.id ?? null}::integer, "proveedorCompraId"),
      "proveedorCompra" = COALESCE(${proveedor?.nombre ?? null}::text, "proveedorCompra")
    WHERE "id" = ${id}
  `;

  if (envio?.inventarioSedeId != null &&
    (cambios.referencia || cambios.color || cambios.capacidad || cambios.condicion || cambios.bateria)) {
    const incluye = (campo: keyof IphoneFicha) => Object.prototype.hasOwnProperty.call(campos, campo);
    await tx.$executeRaw`
      UPDATE "InventarioSede"
      SET referencia = CASE WHEN ${incluye("referencia")} THEN ${ficha.referencia} ELSE referencia END,
        color = CASE WHEN ${incluye("color")} THEN ${ficha.color} ELSE color END,
        "capacidadIphone" = CASE WHEN ${incluye("capacidad")} THEN ${ficha.capacidad} ELSE "capacidadIphone" END,
        "condicionIphone" = CASE WHEN ${incluye("condicion")} THEN ${ficha.condicion} ELSE "condicionIphone" END,
        "bateriaIphone" = CASE WHEN ${incluye("bateria")} THEN ${ficha.bateria}::smallint ELSE "bateriaIphone" END,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE id = ${envio.inventarioSedeId}
    `;
  }
  if (envio && prestamo && prestamo.estado !== "PAGADO" && (cambios.referencia || cambios.color)) {
    await tx.prestamoSede.update({
      where: { id: envio.prestamoId },
      data: {
        ...(campos.referencia === undefined ? {} : { referencia: ficha.referencia }),
        ...(campos.color === undefined ? {} : { color: ficha.color }),
      },
    });
  }
  await agregarEventoIphone(tx, id, "EDICION", actor, {
    ...cambios,
    ...(envio ? { prestamoId: envio.prestamoId, inventarioSedeId: envio.inventarioSedeId } : {}),
  });
  return { ok: true };
}

export async function editarIphone(id: number, ficha: IphoneFicha, actor: IphoneActor, proveedorCompraId?: number) {
  return prisma.$transaction((tx) => editarEquipoIphone(tx, id, ficha, actor, proveedorCompraId));
}

export async function editarIphones(ids: number[], cambios: unknown, actor: IphoneActor) {
  const campos = leerCambiosFichaIphone(cambios);
  return prisma.$transaction(async (tx) => {
    const equipos = await bloquearLoteIphones(tx, ids, true);
    for (const id of equipos) await editarEquipoIphone(tx, id, campos, actor);
    return { ok: true, cantidad: equipos.length };
  }, { maxWait: 15_000, timeout: 60_000 });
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
    const pagosRegistrados = [];
    for (const { id, centavos, proveedor, proveedorId } of pagosValidados) {
      const valor = centavos / 100;
      const [{ id: pagoProveedorId }] = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO "BodegaIphonePago" ("equipoId", "valor", "fecha", "referencia", "observaciones", "usuarioId", "usuario")
        VALUES (${id}, ${valor}::numeric, ${fecha}::date, ${referencia}, ${observaciones}, ${actor.id}, ${actor.nombre})
        RETURNING "id"
      `;
      pagosRegistrados.push({ id, pagoProveedorId, proveedor, proveedorId, valor });
    }

    const centavosTotales = pagosValidados.reduce((total, pago) => total + pago.centavos, 0);
    const proveedores = [...new Set(pagosRegistrados.map(({ proveedor }) => proveedor))].join(" / ");
    const movimientoCajaId = await registrarEgresoCajaCompraIphone(
      tx, centavosTotales,
      `Pago a ${proveedores} (proveedor #${pagosRegistrados[0].proveedorId}). Fecha de pago: ${fecha}. Referencia: ${referencia}. ${pagosRegistrados.length} equipo(s): #${pagosRegistrados.map(({ id }) => id).join(", #")}. Pagos #${pagosRegistrados.map(({ pagoProveedorId }) => pagoProveedorId).join(", #")}. Registrado por ${actor.nombre}.`,
    );
    for (const { id, pagoProveedorId, proveedor, proveedorId, valor } of pagosRegistrados) {
      await agregarEventoIphone(tx, id, "PAGO_PROVEEDOR", actor, {
        proveedor, proveedorId, valor, fecha, referencia, observaciones, pagoProveedorId, movimientoCajaId,
      });
    }
    return { cantidad: pagos.length };
  });
}
