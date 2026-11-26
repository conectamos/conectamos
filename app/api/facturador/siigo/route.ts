import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import {
  getSiigoErrorMessage,
  getSiigoErrorStatus,
  getSiigoCreditNoteLabel,
  getSiigoInvoiceLabel,
  SiigoConfigurationError,
  createSiigoCreditNoteForRegistro,
  createSiigoInvoiceForRegistro,
  sendSiigoInvoiceEmailForRegistro,
} from "@/lib/siigo";
import { avanzarIntentoFacturaSiigo } from "@/lib/siigo-attempt";
import { guardarFacturacionVentasSiigo, leerFacturacionVentasSiigo } from "@/lib/siigo-sales-billing";
import {
  esAdministradorCentral,
  esPerfilAdministrativo,
  esRolAdministrativo,
  puedeAccederPanelFacturador,
} from "@/lib/access-control";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import prisma from "@/lib/prisma";
import { esElectrodomestico } from "@/lib/product-types";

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

function toNumberMoneda(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return 0;
  }

  const parsed = Number(String(value).replace(/[^\d.-]/g, ""));

  return Number.isFinite(parsed) ? parsed : 0;
}

function readSiigoMaxInvoiceTotal() {
  const parsed = Number(
    String(process.env.SIIGO_MAX_INVOICE_TOTAL || "").replace(/[^\d.-]/g, "")
  );

  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2300000;
}

function calcularTotalFacturableSiigo(registro: {
  plataformaCredito?: string | null;
  creditoAutorizado?: unknown;
  cuotaInicial?: unknown;
  medioPago1Valor?: unknown;
  medioPago2Valor?: unknown;
  financierasDetalle?: unknown;
}) {
  const pago1 = toNumberMoneda(registro.medioPago1Valor);
  const pago2 = toNumberMoneda(registro.medioPago2Valor);

  if (
    String(registro.plataformaCredito || "").trim().toUpperCase().startsWith("CONTADO") &&
    pago1 + pago2 > 0
  ) {
    return Math.round(pago1 + pago2);
  }

  const detalle = Array.isArray(registro.financierasDetalle)
    ? registro.financierasDetalle
    : [];
  const totalDetalle = detalle.reduce((total, item) => {
    if (!item || typeof item !== "object") {
      return total;
    }

    const row = item as Record<string, unknown>;

    return total + toNumberMoneda(row.creditoAutorizado) + toNumberMoneda(row.cuotaInicial);
  }, 0);

  if (totalDetalle > 0) {
    return Math.round(totalDetalle);
  }

  const totalBase =
    toNumberMoneda(registro.creditoAutorizado) +
    toNumberMoneda(registro.cuotaInicial);

  if (totalBase > 0) {
    return Math.round(totalBase);
  }

  return Math.round(pago1 + pago2);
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
  registro: Parameters<typeof createSiigoInvoiceForRegistro>[0] & {
    id: number;
    sede: null | { nombre?: string | null; codigo?: string | null };
  }
) {
  const registroConIntento = await avanzarIntentoFacturaSiigo(registro);
  const registroParaSiigo = await aplicarResolucionOnlineParaStands(
    registroConIntento
  );
  const invoice = await createSiigoInvoiceForRegistro(registroParaSiigo);
  const invoiceLabel = getSiigoInvoiceLabel(invoice);

  if (!invoice.id || !invoiceLabel) {
    throw new Error(
      "Siigo creo la factura, pero no retorno identificador suficiente"
    );
  }

  const actualizado = await prisma.registroVendedorVenta.update({
    where: { id: registro.id },
    data: {
      numeroFactura: invoiceLabel,
      estadoFacturacion: "FACTURADO",
      siigoInvoiceId: invoice.id,
      siigoInvoiceName: invoiceLabel,
      siigoInvoiceStatus: invoice.status ?? null,
      siigoInvoiceUrl: invoice.public_url ?? null,
      siigoInvoiceError: null,
      siigoInvoiceCreatedAt: new Date(),
      siigoCreditNoteId: null,
      siigoCreditNoteName: null,
      siigoCreditNoteStatus: null,
      siigoCreditNoteUrl: null,
      siigoCreditNoteError: null,
      siigoCreditNoteCreatedAt: null,
    },
    select: REGISTRO_FACTURADOR_SELECT,
  });

  return {
    actualizado,
    invoice,
    invoiceLabel,
  };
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
  let registroId: number | null = null;
  let contextoSiigo = "";
  let modoOperacion = "";

  try {
    const access = await requireFacturador();

    if (!access.ok) {
      return access.response;
    }

    await ensureVendorProfilesSchema();

    const body = (await req.json()) as Record<string, unknown>;
    const id = Number(body.id);
    const modo = String(body.modo || "").trim().toUpperCase();
    modoOperacion = modo;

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
      const pendientes = await prisma.registroVendedorVenta.findMany({
        where: {
          eliminadoEn: null,
          numeroFactura: null,
          siigoInvoiceId: null,
          siigoCreditNoteId: null,
          siigoOmitidaPorPausa: false,
          OR: [
            { siigoInvoiceError: null },
            {
              siigoInvoiceError: {
                contains: "document_settings",
                mode: "insensitive",
              },
            },
            {
              siigoInvoiceError: {
                contains: "number cannot be used",
                mode: "insensitive",
              },
            },
            {
              OR: [
                {
                  siigoInvoiceError: {
                    contains: "document_query_service",
                    mode: "insensitive",
                  },
                },
                {
                  siigoInvoiceError: {
                    contains: "temporalmente no disponible",
                    mode: "insensitive",
                  },
                },
                {
                  siigoInvoiceError: {
                    contains: "temporarily unavailable",
                    mode: "insensitive",
                  },
                },
              ],
            },
            {
              OR: [
                {
                  siigoInvoiceError: {
                    contains: "invalid_dian_resolution",
                    mode: "insensitive",
                  },
                },
                {
                  siigoInvoiceError: {
                    contains: "resolucion DIAN",
                    mode: "insensitive",
                  },
                },
              ],
            },
          ],
          AND: [
            {
              OR: [
                {
                  ventaIdRelacionada: {
                    not: null,
                  },
                },
                {
                  estadoVentaRegistro: "CONVERTIDO_EN_VENTA",
                },
              ],
            },
          ],
        },
        orderBy: {
          createdAt: "asc",
        },
        take: limit,
        select: REGISTRO_FACTURADOR_SELECT,
      });

      const registrosActualizados: unknown[] = [];
      const errores: Array<{ id: number; error: string }> = [];
      let emitidas = 0;
      let omitidasTope = 0;
      let procesadas = 0;
      let facturacionPausada = false;
      const maxInvoiceTotal = readSiigoMaxInvoiceTotal();

      for (const pendiente of pendientes) {
        if (!(await leerFacturacionVentasSiigo())) {
          facturacionPausada = true;
          break;
        }
        procesadas += 1;

        try {
          const totalSiigo = calcularTotalFacturableSiigo(pendiente);

          if (!esElectrodomestico(pendiente.tipoProducto) && totalSiigo > maxInvoiceTotal) {
            const message = `Supera tope Siigo: ${totalSiigo.toLocaleString(
              "es-CO"
            )}. Maximo ${maxInvoiceTotal.toLocaleString("es-CO")}.`;
            const actualizado = await prisma.registroVendedorVenta.update({
              where: { id: pendiente.id },
              data: {
                siigoInvoiceError: message.slice(0, 2000),
              },
              select: REGISTRO_FACTURADOR_SELECT,
            });

            registrosActualizados.push(serializarRegistro(actualizado));
            errores.push({ id: pendiente.id, error: message });
            omitidasTope += 1;
            continue;
          }

          const { actualizado } = await emitirFacturaParaRegistro(pendiente);
          registrosActualizados.push(serializarRegistro(actualizado));
          emitidas += 1;
        } catch (error) {
          const contexto = describirConfiguracionSiigo(pendiente.sede);
          const baseMessage = getSiigoErrorMessage(error);
          const message = contexto
            ? `${baseMessage} Configuracion enviada: ${contexto}.`
            : baseMessage;

          errores.push({ id: pendiente.id, error: message });

          try {
            const actualizado = await prisma.registroVendedorVenta.update({
              where: { id: pendiente.id },
              data: {
                siigoInvoiceError: message.slice(0, 2000),
              },
              select: REGISTRO_FACTURADOR_SELECT,
            });

            registrosActualizados.push(serializarRegistro(actualizado));
          } catch (updateError) {
            console.error("ERROR GUARDANDO ERROR SIIGO LOTE:", updateError);
          }
        }
      }

      return NextResponse.json({
        ok: true,
        mensaje:
          facturacionPausada
            ? `${PAUSA_SIIGO} Facturas emitidas antes de la pausa: ${emitidas}.`
            : pendientes.length === 0
              ? "No hay ventas convertidas pendientes para facturar en Siigo"
              : `Lote Siigo procesado: ${emitidas} factura(s) emitida(s), ${errores.length} con error, ${omitidasTope} sobre tope.`,
        ...(facturacionPausada ? { facturacionSiigoHabilitada: false } : {}),
        registros: registrosActualizados,
        resumen: {
          procesadas,
          emitidas,
          errores: errores.length,
          omitidasTope,
          limite: limit,
        },
        errores,
      });
    }

    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Registro invalido" }, { status: 400 });
    }

    registroId = id;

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
      const creditNote = await createSiigoCreditNoteForRegistro(
        registroParaSiigo,
        registro.siigoInvoiceId,
        registro.siigoInvoiceName || registro.numeroFactura
      );
      const creditNoteLabel = getSiigoCreditNoteLabel(creditNote);

      if (!creditNote.id || !creditNoteLabel) {
        return NextResponse.json(
          {
            error:
              "Siigo creo la nota credito, pero no retorno identificador suficiente",
          },
          { status: 502 }
        );
      }

      const actualizado = await prisma.registroVendedorVenta.update({
        where: { id },
        data: {
          numeroFactura: null,
          estadoFacturacion: "NOTA_CREDITO",
          siigoInvoiceId: null,
          siigoInvoiceName: null,
          siigoInvoiceStatus: null,
          siigoInvoiceUrl: null,
          siigoInvoiceError: null,
          siigoInvoiceCreatedAt: null,
          siigoCreditNoteId: creditNote.id,
          siigoCreditNoteName: creditNoteLabel,
          siigoCreditNoteStatus: creditNote.status ?? null,
          siigoCreditNoteUrl: creditNote.public_url ?? null,
          siigoCreditNoteError: null,
          siigoCreditNoteCreatedAt: new Date(),
        },
        select: REGISTRO_FACTURADOR_SELECT,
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
      const actualizado = await prisma.registroVendedorVenta.update({
        where: { id },
        data: {
          siigoInvoiceError: null,
        },
        select: REGISTRO_FACTURADOR_SELECT,
      });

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
          error:
            "Este registro ya tiene numero de factura manual. Limpia o ajusta el registro antes de emitir en Siigo.",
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

    const registroParaSiigo = await aplicarResolucionOnlineParaStands(registro);
    contextoSiigo = describirConfiguracionSiigo(registroParaSiigo.sede);
    if (!(await leerFacturacionVentasSiigo())) return responderFacturacionPausada();
    const { actualizado, invoice, invoiceLabel } =
      await emitirFacturaParaRegistro(registroParaSiigo);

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
    const message = contextoSiigo
      ? `${baseMessage} Configuracion enviada: ${contextoSiigo}.`
      : baseMessage;
    let registroConError: unknown = null;

    console.error("ERROR POST FACTURADOR SIIGO:", error);

    if (registroId && modoOperacion !== "REENVIAR_CORREO") {
      try {
        registroConError = await prisma.registroVendedorVenta.update({
          where: { id: registroId },
          data: {
            ...(modoOperacion === "NOTA_CREDITO"
              ? { siigoCreditNoteError: message.slice(0, 2000) }
              : { siigoInvoiceError: message.slice(0, 2000) }),
          },
          select: REGISTRO_FACTURADOR_SELECT,
        });
      } catch (updateError) {
        console.error("ERROR GUARDANDO ERROR SIIGO:", updateError);
      }
    }

    return NextResponse.json(
      {
        error: message,
        registro: registroConError
          ? serializarRegistro(
              registroConError as Parameters<typeof serializarRegistro>[0]
            )
          : null,
      },
      { status: getSiigoErrorStatus(error) }
    );
  }
}
