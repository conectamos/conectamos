import { documentoFacturableVenta } from "@/lib/iva-facturacion";
import { completarIphoneVentasPendientes } from "@/lib/iva-pausa-emision";
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { fechaBogota, liquidarLinea, motivoPausaVenta, type ReglaIva, type VentaFiscal } from "@/lib/iva";
import { obtenerVentaFiscal, registrarReversionFiscal, reglaVigente } from "@/lib/iva-server";
import {
  certificarIvaSiigo,
  fechaAceptadaDian,
  createSiigoInvoiceForRegistro,
  consultarFacturaOriginal,
  SiigoFacturaObservada,
  createSiigoCreditNoteForRegistro,
  findSiigoCreditNoteForInvoice,
  getSiigoErrorMessage,
  getSiigoInvoiceLabel,
  SiigoValidationError,
  validarCompradorFinalSiigo,
  type ControlSiigo,
  type DocumentoFiscalSiigo,
  type RegistroSiigoInput,
  type SiigoInvoiceResponse,
} from "@/lib/siigo";

type Tx = Prisma.TransactionClient;
type Canal = "AUTO" | "LOTE" | "MANUAL" | "NC";
class DocumentoRegistrado extends SiigoValidationError {}

export function requiereConsultaDian(estado: string) {
  return ["PENDIENTE_DIAN", "RECHAZADA_DIAN", "POR_CONCILIAR"].includes(estado);
}

export function estadoDian(factura: SiigoInvoiceResponse, observacion?: string) {
  const estado = String(factura.stamp?.status || "").trim().toUpperCase();
  if (observacion || factura.annulled === true) {
    return { estado: "POR_CONCILIAR", mensaje: observacion || "Documento anulado en Siigo. Requiere conciliación." };
  }
  if (fechaAceptadaDian(factura)) return { estado: "FACTURADO", mensaje: null };
  if (estado === "ACCEPTED") return { estado: "POR_CONCILIAR", mensaje: "Revisa la fecha y el estado del documento aceptado en Siigo." };
  if (estado === "REJECTED") {
    return { estado: "RECHAZADA_DIAN", mensaje: "La DIAN rechazó la factura. Corrige el mismo documento en Siigo y consulta su estado." };
  }
  return { estado: "PENDIENTE_DIAN", mensaje: estado === "DRAFT"
    ? "Siigo conservó un borrador. Revisa el envío del documento original en Siigo."
    : "Documento creado en Siigo, pendiente de aceptación por la DIAN. Consulta su estado." };
}

function datosFactura(factura: SiigoInvoiceResponse, observacion?: string) {
  const { estado, mensaje } = estadoDian(factura, observacion);
  const nombre = getSiigoInvoiceLabel(factura);
  return {
    estadoFacturacion: estado, numeroFactura: mensaje ? null : nombre,
    siigoInvoiceId: factura.id, siigoInvoiceName: nombre,
    siigoInvoiceStatus: factura.stamp?.status ?? factura.status ?? estado,
    siigoInvoiceUrl: factura.public_url ?? null, siigoInvoiceError: mensaje,
  };
}
type Registro = RegistroSiigoInput & {
  ventaIdRelacionada?: number | null;
  siigoInvoiceId?: string | null;
};

export async function auditarSiigo(tx: Tx, clave: string, autor: string, accion: string, detalle: object) {
  await tx.$executeRaw`
    INSERT INTO "SiigoEventoFiscal" ("clave", "autor", "accion", "detalle")
    VALUES (${clave}, ${autor}, ${accion}, ${JSON.stringify(detalle)}::jsonb)
  `;
}

function exigir(condicion: unknown, mensaje: string): asserts condicion {
  if (!condicion) throw new SiigoValidationError(mensaje);
}

// Las operaciones previas al control conservan la validación disponible en
// su fecha. No reconstruir datos con la configuración vigente de la sede.
export async function leerControlSiigo(clave: string): Promise<ControlSiigo | null> {
  const [fila] = await prisma.$queryRaw<{ detalle: ControlSiigo }[]>`
    SELECT "detalle" FROM "SiigoEventoFiscal"
    WHERE "clave" = ${clave} AND "accion" = 'CONTEXTO' ORDER BY "id" LIMIT 1
  `;
  return fila?.detalle ?? null;
}

async function leerNotaObservada(clave: string): Promise<string | null> {
  const [fila] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "detalle"->>'id' AS id FROM "SiigoEventoFiscal"
    WHERE "clave" = ${clave} AND "accion" = 'NOTA_OBSERVADA' ORDER BY "id" LIMIT 1
  `;
  return fila?.id ?? null;
}

// Persistir antes del POST sin mantener abierta la transacción durante la
// llamada al proveedor. Un envío incierto conserva la reserva del consecutivo.
export async function guardarControlSiigo(clave: string, autor: string, datos: ControlSiigo) {
  const control: ControlSiigo = {
    documento: datos.documento, numero: datos.numero, centro: datos.centro,
    vendedor: datos.vendedor, cliente: datos.cliente, factura: datos.factura,
    pagos: datos.pagos.map(({ id, value, due_date }) => ({ id, value, due_date })),
    descuentos: datos.descuentos,
  };
  exigir(Number.isSafeInteger(control.documento) && control.documento > 0 &&
    (control.numero === null || (Number.isSafeInteger(control.numero) && control.numero > 0)),
    "El comprobante o su consecutivo de Siigo no es válido.");
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"control-siigo:" + clave}, 0))::text`;
    const [previo] = await tx.$queryRaw<{ coincide: boolean }[]>`
      SELECT "detalle" = ${JSON.stringify(control)}::jsonb AS coincide FROM "SiigoEventoFiscal"
      WHERE "clave" = ${clave} AND "accion" = 'CONTEXTO' ORDER BY "id" LIMIT 1
    `;
    if (previo) {
      exigir(previo.coincide, "Los datos de emisión cambiaron. Se requiere conciliación del envío original en Siigo.");
      exigir(!control.factura, "Ya existe un envío de nota crédito por verificar en Siigo. Se requiere conciliación.");
      return;
    }
    if (control.numero !== null) {
      const serie = `consecutivo-siigo:${control.documento}:${control.numero}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${serie}, 0))::text`;
      const colision = await tx.$queryRaw<{ id: bigint }[]>`
        SELECT "id" FROM "SiigoEventoFiscal" WHERE "accion" = 'CONTEXTO'
          AND "detalle"->>'documento' = ${String(control.documento)}
          AND "detalle"->>'numero' = ${String(control.numero)} LIMIT 1
      `;
      exigir(colision.length === 0, "El consecutivo ya está reservado para otra operación. Revisa Siigo antes de continuar.");
    }
    await auditarSiigo(tx, clave, autor, "CONTEXTO", control);
  }, { isolationLevel: "ReadCommitted" });
}

type Origen = { ventaId: number; loteId?: never } | { loteId: number; ventaId?: never };

// Se ejecuta en la misma transacción de confirmación y auditoría. La sede
// procede de la operación original y la NC total debe cruzar su propia FV.
export async function registrarIvaFacturado(
  tx: Tx, origen: Origen, documento: SiigoInvoiceResponse, fiscal: DocumentoFiscalSiigo,
  autor: string, tipo: "FV" | "NC"
) {
  const { id, fecha, iva } = certificarIvaSiigo(documento, fiscal);
  const referencia = (documento.invoice as { id?: string } | undefined)?.id ?? null;
  const filas = await tx.$executeRaw`
    WITH origen AS (
      SELECT "sedeId", "ventaId", NULL::int AS "loteId" FROM "VentaFiscal"
      WHERE "ventaId" = ${origen.ventaId ?? null}::int
        AND COALESCE(("detalle"->'facturacion'->>'iva')::numeric, "iva") = ${iva}
        AND COALESCE(("detalle"->'facturacion'->>'total')::numeric, "total") = ${fiscal.total}
      UNION ALL
      SELECT "sedeId", NULL::int, id FROM "FacturaInventarioStand"
      WHERE id = ${origen.loteId ?? null}::int AND total = ${fiscal.total}
    )
    INSERT INTO "IvaFacturado" ("documentoId", "tipo", "fecha", "sedeId", "ventaId", "loteId", "iva", "autor")
    SELECT ${id}, ${tipo}, ${fecha}::date, o."sedeId", o."ventaId", o."loteId", ${iva}, ${autor}
    FROM origen o
    WHERE ${tipo}::text = 'FV' OR EXISTS (
      SELECT 1 FROM "IvaFacturado" f WHERE f.tipo = 'FV' AND f."documentoId" = ${referencia}::text
      AND f."sedeId" = o."sedeId" AND f.iva = ${iva} AND f.fecha <= ${fecha}::date
      AND (f."ventaId" = o."ventaId" OR f."loteId" = o."loteId")
    )
  `;
  exigir(filas === 1, "La sede, los importes o la factura original del documento requieren conciliación.");
  return { fecha, iva };
}

// Una reserva compartida por emisor automático, manual y por lote. No mantener
// bloqueos de base de datos durante llamadas a Siigo. Si se pierde la respuesta,
// todo reintento usa exactamente la misma clave, incluso después de un reinicio.
async function reservar(registro: Registro, canal: Canal, autor: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "RegistroVendedorVenta" WHERE "id" = ${registro.id} FOR UPDATE`;
    const actual = await tx.registroVendedorVenta.findFirst({
      where: { id: registro.id, eliminadoEn: null },
      select: {
        clienteNombre: true, tipoDocumento: true, documentoNumero: true, correo: true,
        direccion: true, whatsapp: true, barrio: true, ciudad: true, plataformaCredito: true,
        ventaIdRelacionada: true, numeroFactura: true, siigoInvoiceId: true, siigoOmitidaPorPausa: true,
        siigoCreditNoteId: true, estadoFacturacion: true, siigoInvoiceName: true,
        estadoVentaRegistro: true,
        siigoInvoiceCreatedAt: true, updatedAt: true,
      },
    });
    const venta = await obtenerVentaFiscal(tx, registro.id);
    exigir(venta && actual && venta.registroId === registro.id &&
      actual.ventaIdRelacionada === venta.ventaId && registro.ventaIdRelacionada === venta.ventaId,
      "No hay una venta fiscal vinculada. Los registros históricos no se pueden facturar automáticamente.");
    const nota = canal === "NC";
    exigir(actual.estadoVentaRegistro !== "ANULADA", "La venta fue eliminada. Se conserva su documento original.");
    exigir(nota || actual.estadoVentaRegistro !== "ELIMINANDO", "La venta está en proceso de eliminación. No se emite otra factura.");
    exigir(!actual.siigoCreditNoteId && actual.estadoFacturacion !== "NOTA_CREDITO", "La venta ya tiene nota crédito.");
    if (nota) {
      exigir(!requiereConsultaDian(actual.estadoFacturacion), "Revisa la aceptación de la factura antes de emitir la nota.");
      exigir(actual.siigoInvoiceId && actual.siigoInvoiceId === registro.siigoInvoiceId,
        "No se encontró la factura original de esta venta.");
    } else {
      const [pendiente] = await completarIphoneVentasPendientes(tx, [venta]);
      const pausa = motivoPausaVenta(pendiente, actual.plataformaCredito ?? registro.plataformaCredito);
      if (pausa) throw new SiigoValidationError(pausa);
      exigir(canal === "MANUAL" || !actual.siigoOmitidaPorPausa, "Venta omitida por pausa. Requiere revisión manual.");

      exigir(!actual.siigoInvoiceId && !actual.numeroFactura && actual.estadoFacturacion !== "FACTURADO",
        "La venta ya tiene factura.");
      validarCompradorFinalSiigo({ ...registro, ...actual, fiscal: detalleVenta(venta) });
    }
    const estado = nota ? "EMITIENDO_NC" : "EMITIENDO_FV";
    exigir(actual.estadoFacturacion !== estado || Date.now() - actual.updatedAt.getTime() > 600_000,
      "Ya hay un envío en curso para esta venta.");
    const clave = `CONECTAMOS${nota ? "NC" : "FV"}V${venta.ventaId}`;
    const reserva = await tx.registroVendedorVenta.update({
      where: { id: registro.id },
      data: { estadoFacturacion: estado, siigoInvoiceAttempt: { increment: 1 } },
      select: { siigoInvoiceAttempt: true },
    });
    await auditarSiigo(tx, clave, autor, "RESERVADO", { canal, ventaId: venta.ventaId, registroId: registro.id });
    return { clave, venta, actual, estado, intento: reserva.siigoInvoiceAttempt };
  });
}

function detalleVenta(venta: VentaFiscal): DocumentoFiscalSiigo {
  const facturable = documentoFacturableVenta(venta);
  return {
    ...facturable,
    lineas: facturable.lineas.map((linea, i) => ({
      ...linea,
      descripcion: i === 0 && venta.serial ? `${linea.descripcion} - IMEI ${venta.serial}` : linea.descripcion,
    })),
  };
}

async function emitir(registro: Registro, canal: Canal, autor: string) {
  const { clave, venta, actual, estado, intento } = await reservar(registro, canal, autor);
  const nota = canal === "NC";
  const doc = {
    ...registro, ...actual, fiscal: detalleVenta(venta), serialImei: venta.serial,
    referenciaEquipo: venta.descripcion, tipoProducto: venta.lineas[0].regla.categoria, siigoIdempotencyKey: clave,
    guardarControl: (control: ControlSiigo) => guardarControlSiigo(clave, autor, control),
  };
  const where = { id: registro.id, estadoFacturacion: estado, siigoInvoiceAttempt: intento };
  try {
    let respuesta: SiigoInvoiceResponse;
    let observacion: string | undefined;
    if (nota) {
      const invoiceId = actual.siigoInvoiceId!;
      const controlFactura = await leerControlSiigo(`CONECTAMOSFVV${venta.ventaId}`);
      const datos = {
        invoiceId, invoiceName: actual.siigoInvoiceName || actual.numeroFactura,
        invoiceCreatedAt: actual.siigoInvoiceCreatedAt, fiscal: doc.fiscal,
        controlFactura, control: await leerControlSiigo(clave),
        creditNoteId: await leerNotaObservada(clave),
      };
      let confirmada = await findSiigoCreditNoteForInvoice(datos);
      if (!confirmada) {
        exigir(!datos.control && !datos.creditNoteId, "La nota crédito ya se intentó enviar. Consulta el documento original en Siigo antes de conciliar.");
        const creada = await createSiigoCreditNoteForRegistro({
          ...doc, control: controlFactura,
          guardarNotaObservada: (notaId: string) => prisma.$transaction(tx => auditarSiigo(tx, clave, autor, "NOTA_OBSERVADA", {
            id: notaId, ventaId: venta.ventaId, registroId: registro.id,
          })),
        }, invoiceId, datos.invoiceName);
        exigir(creada.id, "Siigo no devolvió el identificador de la nota crédito.");
        confirmada = await findSiigoCreditNoteForInvoice({ ...datos, creditNoteId: creada.id, control: await leerControlSiigo(clave) });
        exigir(!confirmada || confirmada.id === creada.id, "La nota consultada difiere de la emitida.");
      }
      exigir(confirmada && confirmada.total === doc.fiscal.total,
        "La nota crédito total aún no se ha confirmado en Siigo. La venta permanece sin reversar.");
      exigir(confirmada.fecha, "La nota crédito requiere una fecha de emisión verificable.");
      respuesta = confirmada.documento;
    } else {
      try {
        respuesta = await createSiigoInvoiceForRegistro(doc);
      } catch (error) {
        if (!(error instanceof SiigoFacturaObservada)) throw error;
        respuesta = error.factura;
        observacion = error.message;
      }
    }
    const nombre = getSiigoInvoiceLabel(respuesta);
    exigir(respuesta.id && nombre, "Siigo requiere conciliación del documento.");
    if (Number(respuesta.total) !== doc.fiscal.total) observacion = "El total devuelto por Siigo requiere conciliación.";
    const factura = datosFactura(respuesta, observacion);
    const pendiente = !nota && factura.siigoInvoiceError;
    await prisma.$transaction(async (tx) => {
      const cambio = await tx.registroVendedorVenta.updateMany({
        where,
        data: nota ? {
          estadoFacturacion: "NOTA_CREDITO", siigoCreditNoteId: respuesta.id,
          siigoCreditNoteName: nombre, siigoCreditNoteStatus: respuesta.stamp?.status ?? null,
          siigoCreditNoteUrl: respuesta.public_url ?? null, siigoCreditNoteError: null,
          siigoCreditNoteCreatedAt: new Date(),
        } : {
          ...factura, siigoInvoiceCreatedAt: new Date(),
        },
      });
      exigir(cambio.count === 1, "Cambió la reserva de envío. Concilia el documento de Siigo.");
      const confirmado = pendiente ? null : await registrarIvaFacturado(
        tx, { ventaId: venta.ventaId }, respuesta, doc.fiscal, autor, nota ? "NC" : "FV"
      );
      if (nota && doc.fiscal.total === venta.total)
        await registrarReversionFiscal(tx, registro.id, autor, `Nota crédito Siigo ${nombre}`, respuesta.date);
      await auditarSiigo(tx, clave, autor, pendiente ? factura.estadoFacturacion : "CONFIRMADO", {
        canal, ventaId: venta.ventaId, registroId: registro.id, id: respuesta.id,
        nombre, total: doc.fiscal.total, totalVenta: venta.total,
        inicialPendiente: venta.facturacion?.pendienteInicial.total ?? 0, estado: respuesta.stamp?.status ?? respuesta.status, fecha: respuesta.date, ...confirmado,
      });
    });
    if (pendiente) throw new DocumentoRegistrado(pendiente);
    return respuesta;
  } catch (error) {
    if (error instanceof DocumentoRegistrado) throw error;
    const mensaje = getSiigoErrorMessage(error).slice(0, 2000);
    await prisma.$transaction(async (tx) => {
      await tx.registroVendedorVenta.updateMany({
        where,
        data: nota
          ? { estadoFacturacion: "FACTURADO", siigoCreditNoteError: mensaje }
          : { estadoFacturacion: "PENDIENTE", siigoInvoiceError: mensaje },
      });
      await auditarSiigo(tx, clave, autor, "POR_CONCILIAR", { canal, ventaId: venta.ventaId, intento });
    });
    throw error;
  }
}

export async function consultarEstadoFiscal(registro: Registro & { estadoFacturacion: string }, autor: string) {
  const id = registro.siigoInvoiceId;
  exigir(id && requiereConsultaDian(registro.estadoFacturacion), "No hay un documento pendiente de conciliación.");
  const venta = await obtenerVentaFiscal(prisma, registro.id);
  exigir(venta && venta.ventaId === registro.ventaIdRelacionada, "No existe la venta fiscal original.");
  const fiscal = detalleVenta(venta);
  const control = await leerControlSiigo(`CONECTAMOSFVV${venta.ventaId}`);
  const original = await consultarFacturaOriginal({ fiscal, control }, id);
  const datos = datosFactura(original);
  await prisma.$transaction(async (tx) => {
    const cambio = await tx.registroVendedorVenta.updateMany({
      where: { id: registro.id, siigoInvoiceId: id, estadoFacturacion: registro.estadoFacturacion, siigoCreditNoteId: null },
      data: datos,
    });
    exigir(cambio.count === 1, "El documento cambió. Actualiza el listado.");
    const confirmado = datos.siigoInvoiceError ? null :
      await registrarIvaFacturado(tx, { ventaId: venta.ventaId }, original, fiscal, autor, "FV");
    await auditarSiigo(tx, `CONECTAMOSFVV${venta.ventaId}`, autor,
      datos.siigoInvoiceError ? datos.estadoFacturacion : "CONFIRMADO",
      { id, registroId: registro.id, ventaId: venta.ventaId, estado: datos.siigoInvoiceStatus, fecha: original.date, ...confirmado });
  });
  return datos.siigoInvoiceError || "Factura aceptada por la DIAN.";
}

export function emitirFacturaFiscal(registro: Registro, canal: Exclude<Canal, "NC">, autor: string) {
  return emitir(registro, canal, autor);
}

export function emitirNotaFiscal(registro: Registro, autor: string) {
  return emitir(registro, "NC", autor);
}

type Equipo = { id: number; sedeId: number; tipoProducto: string; imei: string; referencia: string; costo: number };

// Compartimos el bloqueo con la venta minorista, siempre en orden de IMEI.
// Tras adquirirlo, la segunda consulta observa las ventas que acaban de confirmar.
export async function verificarEquiposStand(tx: Tx, equipos: Equipo[]) {
  const imeis = equipos.map((item) => item.imei);
  exigir(new Set(imeis).size === equipos.length, "Hay IMEI repetidos en el lote.");
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(hashtextextended('venta-imei:' || imei, 0))::text
    FROM (SELECT jsonb_array_elements_text(${JSON.stringify(imeis)}::jsonb) AS imei ORDER BY imei) AS equipos
  `;
  const filas = await tx.$queryRaw<Equipo[]>`
    SELECT i.id, i.imei, i."sedeId", i.costo, i."tipoProducto", i.referencia
    FROM "InventarioSede" i
    WHERE i.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(equipos.map((e) => e.id))}::jsonb)::int)
      AND i."estadoActual" = 'BODEGA'
      AND NOT EXISTS (SELECT 1 FROM "Venta" v WHERE v.serial = i.imei)
    ORDER BY i.imei FOR UPDATE OF i
  `;
  const originales = new Map(equipos.map((e) => [e.id, e]));
  exigir(filas.length === equipos.length && filas.every((fila) => {
    const origen = originales.get(fila.id);
    return origen && origen.sedeId === fila.sedeId && origen.imei === fila.imei &&
      origen.costo === fila.costo && origen.tipoProducto === fila.tipoProducto && origen.referencia === fila.referencia;
  }), "El lote contiene equipos vendidos, modificados o fuera de bodega.");
}

export async function guardarLoteFiscal(tx: Tx, loteId: number, equipos: Equipo[], autor: string) {
  const fecha = fechaBogota();
  const reglas = new Map<string, ReglaIva>();
  for (const categoria of new Set(equipos.map((item) => item.tipoProducto))) {
    const regla = await reglaVigente(tx, categoria, fecha);
    exigir(regla, `No hay una regla fiscal vigente para ${categoria}.`);
    reglas.set(categoria, regla);
  }
  const lineas = equipos.map((item) =>
    liquidarLinea(reglas.get(item.tipoProducto)!, `${item.referencia} - IMEI ${item.imei}`, Number(item.costo))
  );
  const total = Math.round(lineas.reduce((suma, l) => suma + l.total, 0) * 100) / 100;
  await tx.$executeRaw`
    INSERT INTO "SiigoLoteFiscal" ("loteId", "detalle", "autor")
    VALUES (${loteId}, ${JSON.stringify({ lineas, total, fecha })}::jsonb, ${autor})
  `;
  await auditarSiigo(tx, `CSTAND${loteId}N1`, autor, "RESERVADO", { loteId, total });
  return { lineas, total };
}

export async function obtenerLoteFiscal(loteId: number) {
  const [fila] = await prisma.$queryRaw<{ detalle: DocumentoFiscalSiigo }[]>`
    SELECT "detalle" FROM "SiigoLoteFiscal" WHERE "loteId" = ${loteId}
  `;
  exigir(fila, "El lote histórico carece de desglose fiscal original. Requiere conciliación.");
  return fila.detalle;
}
