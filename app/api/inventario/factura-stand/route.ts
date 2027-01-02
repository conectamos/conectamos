import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import { centavos, motivoPausaLoteInventario } from "@/lib/iva";
import {
  auditarSiigo, estadoDian, guardarControlSiigo, guardarLoteFiscal, leerControlSiigo, obtenerLoteFiscal, registrarIvaFacturado,
  requiereConsultaDian, verificarEquiposStand,
} from "@/lib/siigo-fiscal";
import {
  consultarFacturaOriginal,
  createSiigoInvoiceForRegistro,
  findSiigoCreditNoteForInvoice,
  getSiigoErrorMessage,
  getSiigoErrorStatus,
  getSiigoInvoiceLabel,
  SiigoFacturaObservada,
  SiigoValidationError,
  validarCodigoLoteSiigo,
  type ControlSiigo,
  type DocumentoFiscalSiigo,
  type SiigoInvoiceResponse,
} from "@/lib/siigo";

const SIIGO_SEDE_SELECT = {
  id: true,
  nombre: true,
  codigo: true,
  siigoEnabled: true,
  siigoInvoiceDocumentId: true,
  siigoSellerId: true,
  siigoPaymentTypeId: true,
  siigoItemCode: true,
  siigoCostCenterId: true,
  siigoDefaultCountryCode: true,
  siigoDefaultStateCode: true,
  siigoDefaultCityCode: true,
  siigoDefaultPostalCode: true,
  siigoStampSend: true,
  siigoMailSend: true,
  siigoPaymentDueDays: true,
} as const;

const MAX_EQUIPOS_POR_FACTURA = 500;
const MINUTOS_PROCESANDO = 10;

function idsPositivosUnicos(value: unknown) {
  if (!Array.isArray(value)) return [];

  return Array.from(
    new Set(
      value
        .map((item) => Number(item))
        .filter((item) => Number.isInteger(item) && item > 0)
    )
  );
}

function texto(value: unknown) {
  return String(value || "").trim();
}

function mismoConjunto(actual: string[], esperado: string[]) {
  if (actual.length !== esperado.length) return false;

  const conjunto = new Set(actual);
  return esperado.every((item) => conjunto.has(item));
}

function errorDuplicado(error: unknown) {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002"
  );
}

type Lote = { id: number; estado: string; siigoInvoiceId: string | null; siigoInvoiceAttempt: number };

async function guardarResultado(
  lote: Lote, invoice: SiigoInvoiceResponse, fiscal: DocumentoFiscalSiigo, autor: string, observacion?: string
) {
  const nombre = getSiigoInvoiceLabel(invoice);
  if (!invoice.id || !nombre) throw new SiigoValidationError("Siigo no retornó el identificador de la factura.");
  const diagnostico = estadoDian(invoice, observacion);
  const estado = diagnostico.mensaje ? diagnostico.estado : "EMITIDA";
  await prisma.$transaction(async (tx) => {
    const cambio = await tx.facturaInventarioStand.updateMany({
      where: {
        id: lote.id, estado: lote.estado, siigoInvoiceId: lote.siigoInvoiceId,
        siigoInvoiceAttempt: lote.siigoInvoiceAttempt,
      },
      data: {
        estado, siigoInvoiceId: invoice.id, siigoInvoiceName: nombre,
        siigoInvoiceStatus: invoice.stamp?.status ?? invoice.status ?? null,
        siigoInvoiceUrl: invoice.public_url ?? null, siigoInvoiceError: diagnostico.mensaje,
        ...(!lote.siigoInvoiceId && { siigoInvoiceCreatedAt: new Date() }),
      },
    });
    if (cambio.count !== 1) throw new SiigoValidationError("El lote cambió. Actualiza el listado.");
    const confirmado = diagnostico.mensaje ? null :
      await registrarIvaFacturado(tx, { loteId: lote.id }, invoice, fiscal, autor, "FV");
    await auditarSiigo(tx, `CSTAND${lote.id}N1`, autor, confirmado ? "CONFIRMADO" : estado, {
      loteId: lote.id, id: invoice.id, total: invoice.total, estado: invoice.stamp?.status, ...confirmado,
    });
  });
  return { nombre, estado, mensaje: diagnostico.mensaje || `Factura ${nombre} aceptada por la DIAN.` };
}

async function consultarEstado(loteId: number, autor: string) {
  if (!Number.isSafeInteger(loteId) || loteId <= 0) {
    return NextResponse.json({ error: "Indica el identificador del lote." }, { status: 400 });
  }
  const lote = await prisma.facturaInventarioStand.findUnique({ where: { id: loteId } });
  if (!lote?.siigoInvoiceId || !requiereConsultaDian(lote.estado)) {
    return NextResponse.json({ error: "No hay una factura pendiente de consulta para este lote." }, { status: 409 });
  }
  const fiscal = await obtenerLoteFiscal(loteId);
  const control = await leerControlSiigo(`CSTAND${loteId}N1`);
  const factura = await consultarFacturaOriginal({ fiscal, control }, lote.siigoInvoiceId);
  const resultado = await guardarResultado(lote, factura, fiscal, autor);
  return NextResponse.json({ ok: true, ...resultado });
}

export async function POST(req: Request) {
  let loteId: number | null = null;
  let intento: number | undefined;
  let facturaAnteriorAnulada: {
    factura: string;
    notaCredito: string | null;
  } | null = null;

  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    const rol = texto(user.rolNombre).toUpperCase();
    if (!["ADMIN", "AUDITOR"].includes(rol)) {
      return NextResponse.json(
        { error: "Solo Administrador o Auditor pueden emitir esta factura" },
        { status: 403 }
      );
    }

    await ensureVendorProfilesSchema();

    const body = await req.json();
    if (body.modo === "CONSULTAR_ESTADO") return await consultarEstado(body.loteId, user.usuario);
    if (body.modo !== undefined) return NextResponse.json({ error: "Operación desconocida." }, { status: 400 });
    const inventarioIds = idsPositivosUnicos(body.inventarioIds);
    if (inventarioIds.length === 0) {
      return NextResponse.json(
        { error: "Selecciona al menos un equipo para facturar" },
        { status: 400 }
      );
    }

    if (inventarioIds.length > MAX_EQUIPOS_POR_FACTURA) {
      return NextResponse.json(
        {
          error: `Una factura admite hasta ${MAX_EQUIPOS_POR_FACTURA} equipos seleccionados`,
        },
        { status: 400 }
      );
    }

    const equipos = await prisma.inventarioSede.findMany({
      where: { id: { in: inventarioIds } },
      orderBy: { id: "asc" },
      select: {
        id: true,
        imei: true,
        referencia: true,
        tipoProducto: true,
        color: true,
        costo: true,
        sedeId: true,
        sede: {
          select: {
            id: true,
            nombre: true,
            soloInventarioPorCobrar: true,
            facturacionNombre: true,
            facturacionTipoDocumento: true,
            facturacionDocumento: true,
            facturacionCorreo: true,
            facturacionTelefono: true,
            facturacionDireccion: true,
          },
        },
      },
    });

    if (equipos.length !== inventarioIds.length) {
      return NextResponse.json(
        { error: "Uno o mas equipos seleccionados ya no existen" },
        { status: 409 }
      );
    }

    const sedeIds = new Set(equipos.map((item) => item.sedeId));
    if (sedeIds.size !== 1) {
      return NextResponse.json(
        { error: "La factura debe contener equipos de un solo stand" },
        { status: 400 }
      );
    }

    const sede = equipos[0].sede;
    if (!sede?.soloInventarioPorCobrar) {
      return NextResponse.json(
        {
          error:
            "La sede seleccionada no esta configurada como stand de solo inventario",
        },
        { status: 400 }
      );
    }

    const sedeSiigo = await prisma.sede.findUnique({
      where: { id: sede.id },
      select: SIIGO_SEDE_SELECT,
    });

    if (!sedeSiigo) {
      return NextResponse.json(
        { error: "No fue posible cargar la configuracion Siigo del stand" },
        { status: 409 }
      );
    }

    const diasVencimiento = sedeSiigo.siigoPaymentDueDays;
    if (!Number.isInteger(diasVencimiento) || diasVencimiento < 0 || diasVencimiento > 3650) {
      return NextResponse.json(
        { error: `El plazo Siigo configurado para ${sede.nombre} no es valido` },
        { status: 400 }
      );
    }

    const total = equipos.reduce((suma, item) => suma + centavos(Number(item.costo)), 0) / 100;
    const pausa = motivoPausaLoteInventario(total);
    if (pausa) return NextResponse.json({ error: `Facturación en pausa. ${pausa}.` }, { status: 409 });
    if (!sedeSiigo.siigoStampSend) {
      return NextResponse.json({ error: "Activa el envío a la DIAN en el stand para evitar borradores." }, { status: 409 });
    }

    const fiscal = {
      nombre: texto(sede.facturacionNombre),
      tipoDocumento: texto(sede.facturacionTipoDocumento).toUpperCase(),
      documento: texto(sede.facturacionDocumento),
      correo: texto(sede.facturacionCorreo),
      telefono: texto(sede.facturacionTelefono),
      direccion: texto(sede.facturacionDireccion),
    };
    const faltantes = [
      !fiscal.nombre ? "nombre o razon social" : null,
      !["NIT", "CC", "CE", "PPT"].includes(fiscal.tipoDocumento)
        ? "tipo de documento"
        : null,
      !fiscal.documento ? "documento" : null,
      !fiscal.correo ? "correo" : null,
      !fiscal.telefono ? "telefono" : null,
      !fiscal.direccion ? "direccion" : null,
    ].filter(Boolean);

    if (faltantes.length > 0) {
      return NextResponse.json(
        {
          error: `Completa los datos de facturacion de ${sede.nombre}: ${faltantes.join(", ")}`,
        },
        { status: 400 }
      );
    }

    const equipoSinCosto = equipos.find(
      (item) => Number(item.costo || 0) <= 0
    );
    if (equipoSinCosto) {
      return NextResponse.json(
        {
          error: `El IMEI ${equipoSinCosto.imei} no tiene un costo valido para facturar`,
        },
        { status: 400 }
      );
    }

    const imeis = equipos.map((item) => item.imei);
    const itemsExistentes = await prisma.facturaInventarioStandItem.findMany({
      where: { imei: { in: imeis } },
      select: {
        imei: true,
        factura: {
          select: {
            id: true,
            estado: true,
            sedeId: true,
            siigoInvoiceAttempt: true,
            siigoInvoiceId: true,
            siigoInvoiceName: true,
            siigoInvoiceUrl: true,
            siigoInvoiceCreatedAt: true,
            diasVencimiento: true,
            createdAt: true,
            updatedAt: true,
            items: {
              select: {
                inventarioSedeId: true,
                imei: true,
                referencia: true,
                tipoProducto: true,
                color: true,
                costo: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });

    if (itemsExistentes.length > 0) {
      const facturas = Array.from(
        new Map(
          itemsExistentes.map((item) => [item.factura.id, item.factura])
        ).values()
      );

      if (
        facturas.length !== 1 ||
        !mismoConjunto(
          facturas[0].items.map((item) => item.imei),
          imeis
        )
      ) {
        return NextResponse.json(
          {
            error:
              "Uno o mas IMEI ya pertenecen a otra factura de stand. Revisa la seleccion.",
          },
          { status: 409 }
        );
      }

      const factura = facturas[0];
      const original = await obtenerLoteFiscal(factura.id);
      if (factura.sedeId !== sede.id) {
        return NextResponse.json({ error: "El lote pertenece a otra sede." }, { status: 409 });
      }
      if (factura.estado === "EMITIDA") {
        const notaCredito = await findSiigoCreditNoteForInvoice({
          fiscal: original,
          control: await leerControlSiigo(`CSTANDNC${factura.id}N1`),
          controlFactura: await leerControlSiigo(`CSTAND${factura.id}N1`),
          invoiceId: factura.siigoInvoiceId,
          invoiceName: factura.siigoInvoiceName,
          invoiceCreatedAt:
            factura.siigoInvoiceCreatedAt || factura.createdAt,
        });

        if (!notaCredito || notaCredito.total !== original.total) {
          return NextResponse.json(
            {
              error: `La factura ${factura.siigoInvoiceName || `lote #${factura.id}`} sigue bloqueada porque Siigo no devolvio una nota credito valida que la relacione. Verifica que la NC este emitida y vuelve a intentar.`,
              facturaUrl: factura.siigoInvoiceUrl,
            },
            { status: 409 }
          );
        }

        const liberadoPor = `${user.nombre} (${rol})`;
        const itemsAnulados = factura.items.map((item) => ({
          inventarioSedeId: item.inventarioSedeId,
          imei: item.imei,
          referencia: item.referencia,
          tipoProducto: item.tipoProducto,
          color: item.color,
          costo: Number(item.costo),
          createdAt: item.createdAt.toISOString(),
        }));

        await prisma.$transaction(async (tx) => {
          await tx.facturaInventarioStand.update({
            where: { id: factura.id, estado: "EMITIDA" },
            data: {
              estado: "ANULADA",
              siigoCreditNoteId: notaCredito.id,
              siigoCreditNoteName: notaCredito.name,
              siigoCreditNoteStatus: notaCredito.status,
              siigoCreditNoteUrl: notaCredito.url,
              siigoCreditNoteCreatedAt:
                notaCredito.createdAt || new Date(),
              itemsAnulados,
              itemsLiberadosAt: new Date(),
              itemsLiberadosPor: liberadoPor,
            },
          });
          await tx.facturaInventarioStandItem.deleteMany({ where: { facturaId: factura.id } });
          const confirmado = await registrarIvaFacturado(tx, { loteId: factura.id }, notaCredito.documento, original, liberadoPor, "NC");
          await auditarSiigo(tx, `CSTANDNC${factura.id}N1`, liberadoPor, "CONFIRMADO", {
            loteId: factura.id, id: notaCredito.id, total: original.total, estado: notaCredito.status, ...confirmado,
          });
        });

        facturaAnteriorAnulada = {
          factura:
            factura.siigoInvoiceName || `lote #${factura.id}`,
          notaCredito: notaCredito.name,
        };
      }

      if (factura.estado !== "EMITIDA") {
        if (factura.siigoInvoiceId) {
          return NextResponse.json({ error: "Ya existe una factura para este lote. Consulta su estado DIAN." }, { status: 409 });
        }
        const pausaOriginal = motivoPausaLoteInventario(original.total);
        if (pausaOriginal) return NextResponse.json({ error: `Facturación en pausa. ${pausaOriginal}.` }, { status: 409 });
        validarCodigoLoteSiigo(original, sedeSiigo.siigoItemCode);
        if (original.total !== total) {
          return NextResponse.json({ error: "El costo de los equipos cambió. Concilia el lote original." }, { status: 409 });
        }
        if (factura.diasVencimiento !== diasVencimiento) {
          const condicionOriginal =
            factura.diasVencimiento > 0
              ? `crédito a ${factura.diasVencimiento} días`
              : "pago inmediato";
          return NextResponse.json(
            {
              error: `Este lote ya fue creado con ${condicionOriginal}. La configuracion actual del stand es diferente.`,
            },
            { status: 409 }
          );
        }

        const procesandoReciente =
          factura.estado === "PROCESANDO" &&
          Date.now() - factura.updatedAt.getTime() <
            MINUTOS_PROCESANDO * 60_000;
        if (procesandoReciente) {
          return NextResponse.json(
            {
              error:
                "Este lote ya se esta enviando a Siigo. Espera unos minutos.",
            },
            { status: 409 }
          );
        }

        const reserva = await prisma.$transaction(async (tx) => {
          await verificarEquiposStand(tx, equipos);
          const reserva = await tx.facturaInventarioStand.updateMany({
            where: { id: factura.id, updatedAt: factura.updatedAt, siigoInvoiceId: null, siigoCreditNoteId: null },
            data: {
              estado: "PROCESANDO",
              siigoInvoiceError: null,
              siigoInvoiceAttempt: { increment: 1 },
            },
          });
          if (reserva.count === 1) {
            await auditarSiigo(tx, `CSTAND${factura.id}N1`, user.usuario, "REINTENTO", { loteId: factura.id });
          }
          return reserva;
        });
        if (reserva.count !== 1) {
          return NextResponse.json({ error: "El lote ya está siendo procesado." }, { status: 409 });
        }
        loteId = factura.id;
        intento = factura.siigoInvoiceAttempt + 1;
      }
    }

    if (!loteId) {
      const lote = await prisma.$transaction(async (tx) => {
        await verificarEquiposStand(tx, equipos);
        const nuevo = await tx.facturaInventarioStand.create({
          data: {
            sedeId: sede.id,
            estado: "PROCESANDO",
            total,
            cantidad: equipos.length,
            diasVencimiento,
            creadoPor: `${user.nombre} (${rol})`,
            siigoInvoiceAttempt: 1,
            items: {
              create: equipos.map((item) => ({
                inventarioSedeId: item.id,
                imei: item.imei,
                referencia: item.referencia,
                tipoProducto: item.tipoProducto,
                color: item.color,
                costo: Number(item.costo || 0),
              })),
            },
          },
          select: { id: true },
        });
        const detalle = await guardarLoteFiscal(tx, nuevo.id, equipos, user.usuario);
        validarCodigoLoteSiigo(detalle, sedeSiigo.siigoItemCode);
        return nuevo;
      });
      loteId = lote.id;
      intento = 1;
    }

    const lote = await prisma.facturaInventarioStand.findUniqueOrThrow({
      where: { id: loteId },
      include: {
        items: { orderBy: { id: "asc" } },
      },
    });

    if (lote.siigoInvoiceAttempt !== intento || lote.estado !== "PROCESANDO" || lote.siigoInvoiceId) {
      return NextResponse.json({ error: "Cambió la reserva del lote." }, { status: 409 });
    }
    const solicitud = {
      id: lote.id,
      createdAt: lote.createdAt,
      puntoVenta: sede.nombre,
      clienteNombre: fiscal.nombre,
      tipoDocumento: fiscal.tipoDocumento,
      documentoNumero: fiscal.documento,
      correo: fiscal.correo,
      whatsapp: fiscal.telefono,
      direccion: fiscal.direccion,
      plataformaCredito: "FACTURA INVENTARIO STAND",
      referenciaEquipo: `${lote.cantidad} equipos para ${sede.nombre}`,
      tipoEquipo: "NUEVO",
      tipoProducto: "MIXTO",
      fiscal: await obtenerLoteFiscal(lote.id),
      siigoIdempotencyKey: `CSTAND${lote.id}N1`,
      guardarControl: (control: ControlSiigo) => guardarControlSiigo(`CSTAND${lote.id}N1`, user.usuario, control),
      siigoPaymentDueDays: lote.diasVencimiento,
      siigoObservaciones: [
        `Factura de inventario para ${sede.nombre}`,
        `Lote CONECTAMOS #${lote.id}`,
        `${lote.cantidad} equipos seleccionados`,
        lote.diasVencimiento > 0
          ? `Condición de pago a crédito con plazo de ${lote.diasVencimiento} días`
          : "Condición de pago inmediato",
        `IMEI: ${lote.items.map((item) => item.imei).join(", ")}`,
      ].join(" | "),
      sede: sedeSiigo,
    };
    let invoice: SiigoInvoiceResponse;
    let observacion: string | undefined;
    try {
      invoice = await createSiigoInvoiceForRegistro(solicitud);
    } catch (error) {
      if (!(error instanceof SiigoFacturaObservada)) throw error;
      invoice = error.factura;
      observacion = error.message;
    }
    const { nombre: invoiceLabel, estado, mensaje } =
      await guardarResultado(lote, invoice, solicitud.fiscal, user.usuario, observacion);
    if (estado !== "EMITIDA") {
      return NextResponse.json({ error: mensaje, estado, loteId: lote.id }, { status: 409 });
    }

    return NextResponse.json({
      ok: true,
      mensaje: `Factura ${invoiceLabel} emitida correctamente`,
      factura: {
        id: lote.id,
        estado: "EMITIDA",
        nombre: invoiceLabel,
        url: invoice.public_url || null,
        total: Number(lote.total),
        cantidad: lote.cantidad,
        sedeNombre: sede.nombre,
        diasVencimiento: lote.diasVencimiento,
      },
      facturaAnteriorAnulada,
    });
  } catch (error) {
    console.error("ERROR FACTURA INVENTARIO STAND:", error);

    if (loteId) {
      try {
        await prisma.facturaInventarioStand.updateMany({
          where: { id: loteId, estado: "PROCESANDO", siigoInvoiceId: null, siigoInvoiceAttempt: intento },
          data: {
            estado: "ERROR",
            siigoInvoiceError: getSiigoErrorMessage(error).slice(0, 4000),
          },
        });
      } catch (updateError) {
        console.error("ERROR GUARDANDO FALLA FACTURA STAND:", updateError);
      }
    }

    if (errorDuplicado(error)) {
      return NextResponse.json(
        { error: "Uno de los IMEI seleccionados ya pertenece a una factura" },
        { status: 409 }
      );
    }

    return NextResponse.json(
      { error: getSiigoErrorMessage(error) },
      { status: getSiigoErrorStatus(error) }
    );
  }
}
