import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { esAdministradorCentral } from "@/lib/access-control";
import { fechaBogota, type VentaFiscal } from "@/lib/iva";
import { registrarReversionFiscal } from "@/lib/iva-server";
import { consultarEstadoFiscal, emitirNotaFiscal, leerControlSiigo, requiereConsultaDian } from "@/lib/siigo-fiscal";
import { SiigoConfigurationError, type RegistroSiigoInput } from "@/lib/siigo";
import { esSedeStand } from "@/lib/sedes";

type Db = Prisma.TransactionClient;
type Actor = { id: number; nombre: string; perfilId?: number | null; perfilNombre?: string | null; perfilTipo?: unknown; rolNombre?: unknown };
type VentaOriginal = {
  id: number; idVenta: string; fecha: string; serial: string; descripcion?: string | null;
  sedeId: number; usuarioId: number; inventarioSedeId: number | null; updatedAt: string;
  cajaOficina: unknown; utilidad: unknown; comision: unknown; salida: unknown; ingreso: unknown;
  [key: string]: unknown;
};
type Registro = RegistroSiigoInput & {
  estadoVentaRegistro: string; estadoFacturacion: string; ventaIdRelacionada: number | null;
  numeroFactura: string | null; siigoInvoiceId: string | null; siigoInvoiceName: string | null; siigoInvoiceAttempt: number;
  siigoCreditNoteId: string | null; siigoCreditNoteName: string | null; siigoCreditNoteStatus: string | null;
  updatedAt: string;
};
type Archivo = {
  venta: VentaOriginal; contexto: { sede: { id: number; nombre: string; soloInventarioPorCobrar: boolean }; inventarioSede: Record<string, unknown> | null; usuario: { id: number; nombre: string } };
  eliminacion: { fecha: string; autor: string; motivo: string; notaCreditoId: string | null; notaCreditoNombre: string | null };
};
type Estado = { venta: VentaOriginal | null; registros: Registro[]; fiscal: VentaFiscal | null; archivo: Archivo | null };

export class VentaEliminacionError extends Error {
  constructor(message: string, readonly status = 409) { super(message); this.name = "VentaEliminacionError"; }
}
function exigir(value: unknown, mensaje: string, status = 409): asserts value {
  if (!value) throw new VentaEliminacionError(mensaje, status);
}
function autor(actor: Actor) { return actor.perfilNombre || actor.nombre; }
function comprobarActor(actor: Actor) { exigir(esAdministradorCentral(actor), "Solo ADMIN puede eliminar ventas.", 403); }
function idValido(id: number) { exigir(Number.isSafeInteger(id) && id > 0 && id <= 2147483647, "La venta no es válida.", 400); }

async function archivo(db: Db, id: number): Promise<Archivo | null> {
  const [row] = await db.$queryRaw<Archivo[]>`
    SELECT "copiaVenta" AS venta, contexto,
      jsonb_build_object('fecha', "eliminadoEn", 'autor', autor, 'motivo', motivo,
        'notaCreditoId', "notaCreditoId", 'notaCreditoNombre', "notaCreditoNombre") AS eliminacion
    FROM "VentaEliminada" WHERE "ventaId" = ${id}
  `;
  return row ?? null;
}

export async function leerVentaArchivada(id: number, db: Db = prisma) {
  const row = await archivo(db, id);
  return row ? { venta: { ...row.venta, ...row.contexto }, eliminacion: row.eliminacion, yaEliminada: true as const } : null;
}

async function leer(db: Db, id: number, bloquear = false): Promise<Estado> {
  if (bloquear) {
    await db.$queryRaw`SELECT id FROM "IdentidadVenta" WHERE id = ${id} FOR UPDATE`;
    await db.$queryRaw`SELECT id FROM "Venta" WHERE id = ${id} FOR UPDATE`;
  }
  const [v] = await db.$queryRaw<{ venta: VentaOriginal }[]>`
    SELECT to_jsonb(v) AS venta FROM "Venta" v WHERE id = ${id}
  `;
  if (bloquear) await db.$queryRaw`
    SELECT id FROM "RegistroVendedorVenta" WHERE "ventaIdRelacionada" = ${id} ORDER BY id FOR UPDATE
  `;
  const rows = await db.$queryRaw<{ registro: Registro }[]>`
    SELECT to_jsonb(r) || jsonb_build_object('sede', to_jsonb(s)) AS registro
    FROM "RegistroVendedorVenta" r LEFT JOIN "Sede" s ON s.id = r."sedeId"
    WHERE r."ventaIdRelacionada" = ${id} ORDER BY r.id
  `;
  const [f] = await db.$queryRaw<{ detalle: VentaFiscal }[]>`
    SELECT detalle FROM "VentaFiscal" WHERE "ventaId" = ${id}
  `;
  return { venta: v?.venta ?? null, registros: rows.map(r => r.registro), fiscal: f?.detalle ?? null,
    archivo: await archivo(db, id) };
}

function registroFiscal(estado: Estado) {
  return estado.fiscal ? estado.registros.find(r => r.id === estado.fiscal!.registroId) ?? null : null;
}

function bloqueo(estado: Estado): string | null {
  if (estado.archivo) return null;
  if (!estado.venta) return "Venta no encontrada.";
  const documentos = estado.registros.filter(r => r.siigoInvoiceId || r.numeroFactura || r.siigoCreditNoteId);
  if (!estado.fiscal && documentos.length)
    return "La venta conserva una factura histórica sin desglose verificable. Concilia su nota crédito en Siigo antes de eliminarla.";
  const r = registroFiscal(estado);
  if (estado.fiscal && !r) return "La venta fiscal no tiene su registro original vinculado.";
  if (documentos.some(doc => !r || doc.id !== r.id))
    return "Existen documentos adicionales vinculados a esta venta. Concilia cada documento antes de eliminarla.";
  if (r && (r.estadoFacturacion === "EMITIENDO_FV" ||
    (r.estadoFacturacion === "EMITIENDO_NC" && Date.now() - new Date(r.updatedAt).getTime() < 600_000)))
    return "Hay un envío a Siigo en curso. Consulta su resultado antes de eliminar la venta.";
  if (r?.numeroFactura && !r.siigoInvoiceId)
    return "La factura tiene número sin identificador verificable de Siigo. Concilia el documento antes de eliminar.";
  if (r && !r.siigoInvoiceId && r.siigoInvoiceAttempt > 0)
    return "Hay un intento de facturación pendiente de conciliación. Confirma su resultado antes de eliminar.";
  return null;
}

async function validarInventario(db: Db, venta: VentaOriginal, bloquear = false) {
  if (!venta.inventarioSedeId) return null;
  if (bloquear) await db.$queryRaw`SELECT id FROM "InventarioSede" WHERE id = ${venta.inventarioSedeId} FOR UPDATE`;
  const equipo = await db.inventarioSede.findUnique({ where: { id: venta.inventarioSedeId } });
  exigir(equipo && equipo.imei === venta.serial, "El inventario asociado no coincide con el equipo original.");
  const otras = await db.venta.count({ where: { inventarioSedeId: venta.inventarioSedeId, id: { not: venta.id } } });
  exigir(otras === 0, "El equipo está vinculado a otra venta activa. Revisa el inventario antes de eliminar.");
  exigir(["VENDIDO", "BODEGA"].includes(String(equipo.estadoActual).toUpperCase()),
    "El equipo tiene otro movimiento operativo. Revisa su ubicación antes de eliminar.");
  return equipo;
}

async function plan(db: Db, id: number) {
  const estado = await leer(db, id);
  const venta = estado.venta ?? estado.archivo?.venta;
  exigir(venta, "Venta no encontrada.", 404);
  const [sede] = await db.$queryRaw<{ nombre: string }[]>`SELECT nombre FROM "Sede" WHERE id = ${venta.sedeId}`;
  const r = registroFiscal(estado);
  let impedimento = bloqueo(estado);
  if (!impedimento && estado.venta && !estado.archivo) {
    try { await validarInventario(db, estado.venta); }
    catch (error) {
      if (!(error instanceof VentaEliminacionError)) throw error;
      impedimento = error.message;
    }
  }
  return {
    ok: true, venta: { id: venta.id, idVenta: venta.idVenta, serial: venta.serial,
      sedeNombre: estado.archivo?.contexto.sede.nombre ?? sede?.nombre ?? "Sede",
      total: estado.fiscal?.total ?? null, updatedAt: venta.updatedAt },
    requiereNotaCredito: Boolean(r?.siigoInvoiceId && !r.siigoCreditNoteId),
    factura: r?.siigoInvoiceName || r?.numeroFactura || null,
    bloqueo: impedimento, yaEliminada: Boolean(estado.archivo),
  };
}
export async function consultarEliminacionVenta(actor: Actor, id: number) {
  comprobarActor(actor); idValido(id);
  return plan(prisma, id);
}

async function resolverEmisor(r: Registro): Promise<Registro> {
  const nombre = String(r.sede?.nombre || "").trim().toUpperCase();
  const codigo = String(r.sede?.codigo || "").trim().toUpperCase();
  const stand = esSedeStand(r.sede?.nombre) || esSedeStand(r.sede?.codigo);
  if (!stand || nombre === "ONLINE" || codigo === "ONLINE") return r;
  const sede = await prisma.sede.findFirst({
    where: { OR: [{ nombre: { equals: "ONLINE", mode: "insensitive" } }, { codigo: { equals: "ONLINE", mode: "insensitive" } }] },
  });
  if (!sede) throw new SiigoConfigurationError(["configurar la sede ONLINE para la nota del stand"]);
  return { ...r, sede };
}

async function validarNotaConfirmada(db: Db, r: Registro, id: number) {
  exigir(r.siigoCreditNoteId, "La nota crédito aún no está confirmada.");
  const [confirmada] = await db.$queryRaw<{ documentoId: string }[]>`
    SELECT "documentoId" FROM "IvaFacturado"
    WHERE tipo = 'NC' AND "ventaId" = ${id} AND "documentoId" = ${r.siigoCreditNoteId}
  `;
  exigir(confirmada, "La nota crédito requiere conciliación antes de retirar la venta.");
}

export type SolicitudEliminarVenta = { motivo?: unknown; confirmar?: unknown; requestId?: unknown; expectedUpdatedAt?: unknown };
export async function eliminarVenta(actor: Actor, id: number, input: SolicitudEliminarVenta) {
  comprobarActor(actor); idValido(id);
  exigir(input.confirmar === true, "Confirma la eliminación de la venta.", 400);
  const motivo = String(input.motivo || "").trim();
  exigir(motivo.length >= 3 && motivo.length <= 500, "Escribe un motivo de entre 3 y 500 caracteres.", 400);
  const solicitudId = input.requestId == null ? null : String(input.requestId);
  exigir(solicitudId === null || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(solicitudId),
    "El identificador de solicitud no es válido.", 400);
  const reservado = await prisma.$transaction(async tx => {
    const estado = await leer(tx, id, true);
    if (estado.archivo) return estado;
    exigir(estado.venta, "Venta no encontrada.", 404);
    if (input.expectedUpdatedAt != null) exigir(
      new Date(String(input.expectedUpdatedAt)).getTime() === new Date(estado.venta.updatedAt).getTime(),
      "La venta cambió. Actualiza la confirmación antes de eliminarla.");
    const impedimento = bloqueo(estado);
    exigir(!impedimento, impedimento || "");
    await validarInventario(tx, estado.venta, true);
    await tx.registroVendedorVenta.updateMany({
      where: { ventaIdRelacionada: id }, data: { estadoVentaRegistro: "ELIMINANDO" },
    });
    return estado;
  });
  if (reservado.archivo) return { ok: true, yaEliminada: true, mensaje: "La venta ya fue eliminada." };

  let r = registroFiscal(reservado);
  if (r?.siigoInvoiceId) {
    if (r.siigoCreditNoteId) await validarNotaConfirmada(prisma, r, id);
    else {
      if (requiereConsultaDian(r.estadoFacturacion)) {
        await consultarEstadoFiscal(r, autor(actor));
        const actual = await leer(prisma, id);
        r = registroFiscal(actual);
        exigir(r && r.estadoFacturacion === "FACTURADO", "La factura sigue pendiente de aceptación o conciliación en Siigo.");
      }
      exigir(r, "Falta el registro original.");
      await emitirNotaFiscal(await resolverEmisor(r), autor(actor));
    }
  } else if (r && r.siigoInvoiceAttempt > 0) {
    // Defensa adicional ante una modificación concurrente de la reserva.
    const contexto = await leerControlSiigo("CONECTAMOSFVV" + id);
    exigir(!contexto, "Existe un envío de factura por conciliar.");
  }

  return prisma.$transaction(async tx => {
    const estado = await leer(tx, id, true);
    if (estado.archivo) return { ok: true, yaEliminada: true, mensaje: "La venta ya fue eliminada." };
    const venta = estado.venta;
    exigir(venta, "Venta no encontrada.", 404);
    exigir(new Date(venta.updatedAt).getTime() === new Date(reservado.venta!.updatedAt).getTime(),
      "La venta cambió durante la anulación. Revisa sus datos antes de reintentar.");
    const fiscal = registroFiscal(estado);
    if (fiscal?.siigoInvoiceId) await validarNotaConfirmada(tx, fiscal, id);
    else exigir(!estado.registros.some(reg => reg.siigoInvoiceId || reg.numeroFactura || reg.siigoCreditNoteId),
      "Apareció un documento durante la eliminación. Revisa Siigo.");

    const equipo = await validarInventario(tx, venta, true);

    await tx.$executeRaw`
      INSERT INTO "VentaEliminada" ("ventaId","idVenta","copiaVenta","copiaRegistros",contexto,
        "usuarioId","perfilId",autor,motivo,"solicitudId","facturaId","notaCreditoId","notaCreditoNombre")
      SELECT v.id,v."idVenta",to_jsonb(v),
        coalesce((SELECT jsonb_agg(to_jsonb(reg) ORDER BY reg.id) FROM "RegistroVendedorVenta" reg WHERE reg."ventaIdRelacionada" = v.id),'[]'::jsonb),
        jsonb_build_object('sede',jsonb_build_object('id',s.id,'nombre',s.nombre,'soloInventarioPorCobrar',s."soloInventarioPorCobrar"),
          'usuario',jsonb_build_object('id',u.id,'nombre',u.nombre),'inventarioSede',to_jsonb(i)),
        ${actor.id},${actor.perfilId ?? null},${autor(actor)},${motivo},${solicitudId},
        ${fiscal?.siigoInvoiceId ?? null},${fiscal?.siigoCreditNoteId ?? null},${fiscal?.siigoCreditNoteName ?? null}
      FROM "Venta" v JOIN "Sede" s ON s.id = v."sedeId" JOIN "Usuario" u ON u.id = v."usuarioId"
      LEFT JOIN "InventarioSede" i ON i.id = v."inventarioSedeId" WHERE v.id = ${id}
    `;
    if (estado.fiscal) await registrarReversionFiscal(tx, estado.fiscal.registroId, autor(actor),
      "Eliminación comercial · " + motivo, fechaBogota());
    await tx.registroVendedorVenta.updateMany({
      where: { ventaIdRelacionada: id }, data: {
        estadoVentaRegistro: "ANULADA",
        ...(!fiscal?.siigoInvoiceId ? { estadoFacturacion: "ANULADA" } : {}),
      },
    });
    if (venta.inventarioSedeId) await tx.inventarioSede.update({
      where: { id: venta.inventarioSedeId },
      data: { estadoAnterior: equipo?.estadoActual || "VENDIDO", estadoActual: "BODEGA", fechaMovimiento: new Date(),
        observacion: "VENTA " + venta.idVenta + " eliminada por administrador", origen: "VENTA ELIMINADA" },
    });
    await tx.movimientoInventario.create({ data: {
      imei: venta.serial, tipoMovimiento: "VENTA_ELIMINADA", referencia: equipo?.referencia || venta.descripcion || "VENTA",
      color: equipo?.color || null, costo: equipo?.costo ?? 0, sedeId: venta.sedeId,
      estadoFinanciero: equipo?.estadoFinanciero || null, origen: equipo?.origen || "VENTA ELIMINADA",
      observacion: "Venta " + venta.idVenta + " eliminada por " + autor(actor) + " · " + motivo,
    } });
    await tx.venta.delete({ where: { id } });
    return { ok: true, yaEliminada: false, mensaje: fiscal?.siigoCreditNoteId
      ? "Venta eliminada y nota crédito confirmada. Se conserva el historial."
      : "Venta eliminada correctamente. Se conserva el historial.",
      ...(fiscal?.siigoCreditNoteId ? { siigoCreditNote: { id: fiscal.siigoCreditNoteId, name: fiscal.siigoCreditNoteName } } : {}) };
  }, { maxWait: 10000, timeout: 20000 });
}
