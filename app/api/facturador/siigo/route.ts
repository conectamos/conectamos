import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { LIMITE_FACTURACION_VENTA, motivoPausaVenta } from "@/lib/iva";
import { obtenerVentaFiscal } from "@/lib/iva-server";
import { completarIphoneVentasPendientes } from "@/lib/iva-pausa-emision";
import {
  getSiigoErrorMessage,
  getSiigoErrorStatus,
  getSiigoCreditNoteLabel,
  getSiigoInvoiceLabel,
  SiigoConfigurationError,
  sendSiigoInvoiceEmailForRegistro,
} from "@/lib/siigo";
import { consultarEstadoFiscal, emitirFacturaFiscal, emitirNotaFiscal, requiereConsultaDian } from "@/lib/siigo-fiscal";
import { guardarFacturacionVentasSiigo, leerFacturacionVentasSiigo } from "@/lib/siigo-sales-billing";
import {
  esAdministradorCentral,
  esPerfilAdministrativo,
  esRolAdministrativo,
  puedeAccederPanelFacturador,
} from "@/lib/access-control";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import prisma from "@/lib/prisma";

async function requireFacturador() {
  const session = await getSessionUser();

  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "No autenticado" }, { status: 401 }),
    };
  }

  if (!puedeAccederPanelFacturador(session.perfilTipo, session.rolNombre)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Solo el perfil facturador o administrador puede usar este modulo" },
        { status: 403 }
      ),
    };
  }

  return { ok: true as const, session };
}

function serializarRegistro(
  registro: {
    creditoAutorizado: unknown;
    cuotaInicial: unknown;
    medioPago1Valor?: unknown;
    medioPago2Valor?: unknown;
  } & Record<string, unknown>
) {
  return {
    ...registro,
    creditoAutorizado: registro.creditoAutorizado
      ? Number(registro.creditoAutorizado)
      : null,
    cuotaInicial: registro.cuotaInicial ? Number(registro.cuotaInicial) : null,
    medioPago1Valor: registro.medioPago1Valor
      ? Number(registro.medioPago1Valor)
      : null,
    medioPago2Valor: registro.medioPago2Valor
      ? Number(registro.medioPago2Valor)
      : null,
  };
}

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

const REGISTRO_FACTURADOR_SELECT = {
  id: true,
  createdAt: true,
  convertidoEn: true,
  ciudad: true,
  puntoVenta: true,
  clienteNombre: true,
  tipoDocumento: true,
  documentoNumero: true,
  correo: true,
  whatsapp: true,
  direccion: true,
  barrio: true,
  plataformaCredito: true,
  creditoAutorizado: true,
  cuotaInicial: true,
  medioPago1Tipo: true,
  medioPago1Valor: true,
  medioPago2Tipo: true,
  medioPago2Valor: true,
  referenciaEquipo: true,
  serialImei: true,
  tipoEquipo: true,
  tipoProducto: true,
  jaladorNombre: true,
  numeroFactura: true,
  estadoFacturacion: true,
  estadoVentaRegistro: true,
  ventaIdRelacionada: true,
  financierasDetalle: true,
  siigoInvoiceId: true,
  siigoInvoiceName: true,
  siigoInvoiceStatus: true,
  siigoInvoiceUrl: true,
  siigoInvoiceError: true,
  siigoInvoiceCreatedAt: true,
  siigoInvoiceAttempt: true,
  siigoOmitidaPorPausa: true,
  siigoCreditNoteId: true,
  siigoCreditNoteName: true,
  siigoCreditNoteStatus: true,
  siigoCreditNoteUrl: true,
  siigoCreditNoteError: true,
  siigoCreditNoteCreatedAt: true,
  sede: {
    select: SIIGO_SEDE_SELECT,
  },
} as const;

function esSedeOnline(sede: { nombre?: string | null; codigo?: string | null }) {
  const nombre = String(sede.nombre || "").trim().toUpperCase();
  const codigo = String(sede.codigo || "").trim().toUpperCase();

  return nombre === "ONLINE" || codigo === "ONLINE";
}

function usaResolucionOnline(sede: {
  nombre?: string | null;
  codigo?: string | null;
}) {
  const nombre = String(sede.nombre || "").trim().toUpperCase();
  const codigo = String(sede.codigo || "").trim().toUpperCase();

  return (
    esSedeOnline(sede) ||
    nombre.startsWith("STAND ") ||
    codigo.startsWith("STAND-")
  );
}

function describirConfiguracionSiigo(sede: {
  nombre?: string | null;
  codigo?: string | null;
  siigoInvoiceDocumentId?: number | null;
} | null) {
  if (!sede) {
    return "";
  }

  const partes = [
    `sede ${String(sede.nombre || "-").trim()}`,
    sede.codigo ? `codigo ${sede.codigo}` : null,
    sede.siigoInvoiceDocumentId
      ? `document.id ${sede.siigoInvoiceDocumentId}`
      : "sin document.id",
  ].filter(Boolean);

  return partes.join(" / ");
}

function esRegistroConvertidoParaFacturar(registro: {
  estadoVentaRegistro?: string | null;
  ventaIdRelacionada?: number | null;
}) {
  return (
    Boolean(registro.ventaIdRelacionada) ||
    String(registro.estadoVentaRegistro || "").trim().toUpperCase() ===
      "CONVERTIDO_EN_VENTA"
  );
}

async function aplicarResolucionOnlineParaStands<
  T extends { sede: null | { nombre?: string | null; codigo?: string | null } },
>(registro: T): Promise<T> {
  if (!registro.sede || !usaResolucionOnline(registro.sede) || esSedeOnline(registro.sede)) {
    return registro;
  }

  const sedeOnline = await prisma.sede.findFirst({
    where: {
      OR: [
        {
          nombre: {
            equals: "ONLINE",
            mode: "insensitive",
          },
        },
        {
          codigo: {
            equals: "ONLINE",
            mode: "insensitive",
          },
        },
      ],
    },
    select: SIIGO_SEDE_SELECT,
  });

  if (!sedeOnline) {
    throw new SiigoConfigurationError([
      "crear o configurar la sede ONLINE para facturar stands",
    ]);
  }

  return {
    ...registro,
    sede: sedeOnline,
  };
}

async function emitirFacturaParaRegistro(
  registro: Parameters<typeof emitirFacturaFiscal>[0] & { sede: null | { nombre?: string | null; codigo?: string | null } },
  canal: "MANUAL" | "LOTE",
  autor: string
) {
  const configurado = await aplicarResolucionOnlineParaStands(registro);
  const invoice = await emitirFacturaFiscal(configurado, canal, autor);
  const actualizado = await prisma.registroVendedorVenta.findUniqueOrThrow({
    where: { id: registro.id }, select: REGISTRO_FACTURADOR_SELECT,
  });
  return { actualizado, invoice, invoiceLabel: getSiigoInvoiceLabel(invoice) };
}

const PAUSA_SIIGO = "La facturacion electronica de ventas esta pausada.";
const headersEstado = { "Cache-Control": "no-store" };

function responderFacturacionPausada() {
  return NextResponse.json(
    { error: PAUSA_SIIGO, facturacionSiigoHabilitada: false },
    { status: 409 }
  );
}

export async function GET() {
  try {
    const access = await requireFacturador();
    if (!access.ok) return access.response;

    return NextResponse.json(
      { facturacionSiigoHabilitada: await leerFacturacionVentasSiigo() },
      { headers: headersEstado }
    );
  } catch (error) {
    console.error("ERROR CONSULTANDO PAUSA SIIGO:", error);
    return NextResponse.json(
      { error: "No se pudo consultar el estado de la facturacion electronica." },
      { status: 500, headers: headersEstado }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const access = await requireFacturador();
    if (!access.ok) return access.response;
    if (!esAdministradorCentral(access.session)) {
      return NextResponse.json(
        { error: "Solo el administrador central puede cambiar la facturacion electronica." },
        { status: 403 }
      );
    }

    const body: unknown = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || !("habilitada" in body) || typeof body.habilitada !== "boolean") {
      return NextResponse.json({ error: "Estado de facturacion invalido." }, { status: 400 });
    }

    await guardarFacturacionVentasSiigo(body.habilitada, access.session.usuario);
    return NextResponse.json(
      { facturacionSiigoHabilitada: body.habilitada },
      { headers: headersEstado }
    );
  } catch (error) {
    console.error("ERROR ACTUALIZANDO PAUSA SIIGO:", error);
    return NextResponse.json(
      { error: "No se pudo cambiar el estado de la facturacion electronica." },
      { status: 500, headers: headersEstado }
    );
  }
}

export async function POST(req: Request) {
  let contextoSiigo = "";

  try {
    const access = await requireFacturador();

    if (!access.ok) {
      return access.response;
    }

    await ensureVendorProfilesSchema();

    const body = (await req.json()) as Record<string, unknown>;
    const id = Number(body.id);
    const modo = String(body.modo || "").trim().toUpperCase();
    const autor = access.session.usuario;
    if (body.modo !== undefined && (typeof body.modo !== "string" ||
        !["FACTURAR_PENDIENTES", "NOTA_CREDITO", "REENVIAR_CORREO", "CONSULTAR_ESTADO"].includes(modo))) {
      return NextResponse.json({ error: "Operación de facturación desconocida." }, { status: 400 });
    }

    if (modo === "FACTURAR_PENDIENTES") {
      const puedeFacturarPendientes =
        esRolAdministrativo(access.session.rolNombre) ||
        esPerfilAdministrativo(access.session.perfilTipo);

      if (!puedeFacturarPendientes) {
        return NextResponse.json(
          { error: "Solo un administrador puede facturar pendientes en lote" },
          { status: 403 }
        );
      }

      if (!(await leerFacturacionVentasSiigo())) return responderFacturacionPausada();

      const limit = Math.min(
        Math.max(Number(body.limit) || 20, 1),
        50
      );
      const candidatos = await prisma.$queryRaw<{ registroId: number; ventaId: number; esIphone: boolean | null }[]>`
        SELECT f."registroId", f."ventaId", (f."detalle"->>'esIphone')::boolean AS "esIphone" FROM "VentaFiscal" f
        JOIN "RegistroVendedorVenta" r ON r."id" = f."registroId" AND r."ventaIdRelacionada" = f."ventaId"
        LEFT JOIN "ReversionFiscal" a ON a."ventaId" = f."ventaId"
        WHERE a."ventaId" IS NULL AND r."eliminadoEn" IS NULL AND r."numeroFactura" IS NULL
          AND r."siigoInvoiceId" IS NULL AND r."siigoCreditNoteId" IS NULL AND NOT r."siigoOmitidaPorPausa"
          AND r."estadoFacturacion" = 'PENDIENTE' AND r."siigoInvoiceError" IS NULL
          AND COALESCE(r."estadoVentaRegistro",'') NOT IN ('ANULADA','ELIMINANDO')
          AND f."total" <= ${LIMITE_FACTURACION_VENTA}
          AND f."detalle"->>'pausaFacturacion' IS NULL
          AND NOT COALESCE((f."detalle"->>'esIphone')::boolean,false)
          AND NOT COALESCE((f."detalle"->>'contado')::boolean,
            upper(btrim(r."plataformaCredito")) IN ('CONTADO','CONTADO CLARO','CONTADO LIBRES'), false)
        ORDER BY f."ventaId"
      `;
      const fiscales = (await completarIphoneVentasPendientes(prisma, candidatos))
        .filter(fila => !fila.esIphone).slice(0, Math.floor(limit));
      const pendientes = await prisma.registroVendedorVenta.findMany({
        where: {
          eliminadoEn: null,
          numeroFactura: null,
          siigoInvoiceId: null,
          siigoCreditNoteId: null,
          siigoOmitidaPorPausa: false,
          id: { in: fiscales.map((fila) => fila.registroId) },
        },
        orderBy: {
          createdAt: "asc",
        },
        take: Math.floor(limit),
        select: REGISTRO_FACTURADOR_SELECT,
      });

      const registrosActualizados: unknown[] = [];
      const errores: Array<{ id: number; error: string }> = [];
      let emitidas = 0;
      let procesadas = 0;
      let facturacionPausada = false;

      for (const pendiente of pendientes) {
        if (!(await leerFacturacionVentasSiigo())) {
          facturacionPausada = true;
          break;
        }
        procesadas += 1;

        try {
          const { actualizado } = await emitirFacturaParaRegistro(pendiente, "LOTE", autor);
          registrosActualizados.push(serializarRegistro(actualizado));
          emitidas += 1;
        } catch (error) {
          const contexto = describirConfiguracionSiigo(pendiente.sede);
          const baseMessage = getSiigoErrorMessage(error);
          const message = contexto
            ? `${baseMessage} Configuracion enviada: ${contexto}.`
            : baseMessage;

          errores.push({ id: pendiente.id, error: message });
          // Un rechazo DIAN puede tener ID definitivo. Refrescar sin volver a emitir.
          const revisado = await prisma.registroVendedorVenta.findFirst({
            where: { id: pendiente.id, eliminadoEn: null }, select: REGISTRO_FACTURADOR_SELECT,
          });
          if (revisado) registrosActualizados.push(serializarRegistro(revisado));
        }
      }

      return NextResponse.json({
        ok: true,
        mensaje:
          facturacionPausada
            ? `${PAUSA_SIIGO} Facturas emitidas antes de la pausa: ${emitidas}.`
            : pendientes.length === 0
              ? "No hay ventas convertidas pendientes para facturar en Siigo"
              : `Lote Siigo procesado. ${emitidas} facturas emitidas y ${errores.length} con error.`,
        ...(facturacionPausada ? { facturacionSiigoHabilitada: false } : {}),
        registros: registrosActualizados,
        resumen: {
          procesadas,
          emitidas,
          errores: errores.length,
          limite: limit,
        },
        errores,
      });
    }

    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Registro invalido" }, { status: 400 });
    }

    const registro = await prisma.registroVendedorVenta.findFirst({
      where: {
        id,
        eliminadoEn: null,
      },
      select: REGISTRO_FACTURADOR_SELECT,
    });

    if (!registro) {
      return NextResponse.json(
        { error: "Registro no encontrado" },
        { status: 404 }
      );
    }

    if (modo === "CONSULTAR_ESTADO" || (modo === "" && registro.siigoInvoiceId && requiereConsultaDian(registro.estadoFacturacion))) {
      const mensaje = await consultarEstadoFiscal(await aplicarResolucionOnlineParaStands(registro), autor);
      const actualizado = await prisma.registroVendedorVenta.findUniqueOrThrow({
        where: { id }, select: REGISTRO_FACTURADOR_SELECT,
      });
      return NextResponse.json({ ok: true, mensaje, registro: serializarRegistro(actualizado) });
    }
    if ((registro.siigoInvoiceId && requiereConsultaDian(registro.estadoFacturacion)) || registro.siigoCreditNoteId) {
      return NextResponse.json({ error: "La factura requiere conciliación o ya fue anulada." }, { status: 409 });
    }
    if (modo === "NOTA_CREDITO") {
      const puedeEmitirNotaCredito =
        esRolAdministrativo(access.session.rolNombre) ||
        esPerfilAdministrativo(access.session.perfilTipo);

      if (!puedeEmitirNotaCredito) {
        return NextResponse.json(
          { error: "Solo un administrador puede emitir nota credito manual" },
          { status: 403 }
        );
      }

      if (!registro.siigoInvoiceId) {
        return NextResponse.json(
          { error: "Este registro no tiene una factura Siigo vigente para anular" },
          { status: 400 }
        );
      }

      const registroParaSiigo = await aplicarResolucionOnlineParaStands(registro);
      contextoSiigo = describirConfiguracionSiigo(registroParaSiigo.sede);
      const creditNote = await emitirNotaFiscal(registroParaSiigo, autor);
      const creditNoteLabel = getSiigoCreditNoteLabel(creditNote);
      const actualizado = await prisma.registroVendedorVenta.findUniqueOrThrow({
        where: { id }, select: REGISTRO_FACTURADOR_SELECT,
      });

      return NextResponse.json({
        ok: true,
        mensaje: "Nota credito emitida en Siigo sin eliminar la venta",
        registro: serializarRegistro(actualizado),
        siigo: {
          id: creditNote.id,
          name: creditNoteLabel,
          status: creditNote.status ?? null,
          publicUrl: creditNote.public_url ?? null,
        },
      });
    }

    if (modo === "REENVIAR_CORREO") {
      if (!registro.siigoInvoiceId) {
        return NextResponse.json(
          { error: "Este registro no tiene una factura Siigo para reenviar correo" },
          { status: 400 }
        );
      }

      const registroParaSiigo = await aplicarResolucionOnlineParaStands(registro);
      contextoSiigo = describirConfiguracionSiigo(registroParaSiigo.sede);
      const mailResponse = await sendSiigoInvoiceEmailForRegistro(registroParaSiigo);
      const actualizado = registro;

      return NextResponse.json({
        ok: true,
        mensaje: "Correo reenviado desde Siigo",
        registro: serializarRegistro(actualizado),
        siigo: mailResponse,
      });
    }

    if (registro.siigoInvoiceId) {
      return NextResponse.json({
        ok: true,
        mensaje: "La factura ya fue emitida en Siigo",
        registro: serializarRegistro(registro),
      });
    }

    if (registro.numeroFactura) {
      return NextResponse.json(
        {
          error: "Este registro ya tiene una factura manual y no se puede volver a emitir.",
        },
        { status: 400 }
      );
    }

    if (!esRegistroConvertidoParaFacturar(registro)) {
      return NextResponse.json(
        {
          error:
            "Este registro aun no esta convertido en venta.",
        },
        { status: 400 }
      );
    }

    if (!(await leerFacturacionVentasSiigo())) return responderFacturacionPausada();
    const fiscal = await obtenerVentaFiscal(prisma, registro.id);
    const [pendiente] = fiscal ? await completarIphoneVentasPendientes(prisma, [fiscal]) : [];
    const motivo = pendiente && motivoPausaVenta(pendiente, registro.plataformaCredito);
    if (motivo) return NextResponse.json({ error: "Factura en pausa. " + motivo + "." }, { status: 409 });
    const registroParaSiigo = await aplicarResolucionOnlineParaStands(registro);
    contextoSiigo = describirConfiguracionSiigo(registroParaSiigo.sede);
    const { actualizado, invoice, invoiceLabel } =
      await emitirFacturaParaRegistro(registroParaSiigo, "MANUAL", autor);

    return NextResponse.json({
      ok: true,
      mensaje: "Factura emitida correctamente en Siigo",
      registro: serializarRegistro(actualizado),
      siigo: {
        id: invoice.id,
        name: invoiceLabel,
        status: invoice.status ?? null,
        publicUrl: invoice.public_url ?? null,
      },
    });
  } catch (error) {
    const baseMessage = getSiigoErrorMessage(error);
    const message = contextoSiigo ? `${baseMessage} Configuración enviada: ${contextoSiigo}.` : baseMessage;
    return NextResponse.json({ error: message, requiereActualizar: true }, { status: getSiigoErrorStatus(error) });
  }
}
