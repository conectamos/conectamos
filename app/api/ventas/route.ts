import { NextResponse } from "next/server";
import { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import {
  esPerfilAdministrativo,
  esRolAdministrativo,
  puedeAccederModulosOperativos,
} from "@/lib/access-control";
import {
  buildLegacyFinancieraPayload,
  construirDetalleFinancieras,
  totalFinancierasNetas as sumarFinancierasNetas,
  type CatalogoFinanciera,
} from "@/lib/ventas-financieras";
import { obtenerCatalogoPersonalVenta } from "@/lib/ventas-personal";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import {
  createSiigoCreditNoteForRegistro,
  createSiigoInvoiceForRegistro,
  getSiigoCreditNoteLabel,
  getSiigoErrorMessage,
  getSiigoErrorStatus,
  getSiigoInvoiceLabel,
  SiigoConfigurationError,
} from "@/lib/siigo";
import { avanzarIntentoFacturaSiigo } from "@/lib/siigo-attempt";
import { ensureSiigoSalesBillingConfig, leerFacturacionVentasSiigo } from "@/lib/siigo-sales-billing";
import { valorCajaOperativa } from "@/lib/cash-sede-policy";

type VentaInput = {
  confirmoEfectivoRecibido: boolean;
  confirmoTransferenciaValidada: boolean;
  descripcion: string;
  cerrador: string;
  comision: number;
  finanzas: Array<{
    nombre: string;
    valor: number;
  }>;
  ingreso1Base: number;
  ingreso1Informado: boolean;
  ingreso2Base: number;
  jalador: string;
  registroVendedorId: number | null;
  salida: number;
  serial: string;
  servicio: string;
  tipoIngreso1: string;
  tipoIngreso2: string;
};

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

const REGISTRO_SIIGO_AUTO_SELECT = {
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

function toNumber(value: unknown): number {
  if (value === null || value === undefined || value === "") return 0;
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function toPositiveInt(value: unknown): number | null {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function toBoolean(value: unknown): boolean {
  if (value === true || value === 1) {
    return true;
  }

  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "si";
}

function normalizeServiceValue(servicio: string) {
  return servicio.trim().toUpperCase();
}

function ingresoNeto(valorBase: number, tipoIngreso: string): number {
  return tipoIngreso.trim().toUpperCase() === "VOUCHER"
    ? valorBase * 0.95
    : valorBase;
}

function ingresoCajaOficina(valorBase: number, tipoIngreso: string): number {
  const tipo = tipoIngreso.trim().toUpperCase();

  if (tipo === "TRANSFERENCIA") return 0;
  if (tipo === "VOUCHER") return valorBase * 0.95;
  return valorBase;
}

function normalizeTipoIngreso(value: unknown, fallback = "") {
  const tipo = String(value || "").trim().toUpperCase();

  if (tipo === "EFECTIVO" || tipo === "TRANSFERENCIA" || tipo === "VOUCHER") {
    return tipo;
  }

  return fallback;
}

function puedeConvertirRegistrosDeTodasLasSedes(
  session: Awaited<ReturnType<typeof getSessionUser>>
) {
  if (!session) {
    return false;
  }

  return esPerfilAdministrativo(session.perfilTipo) || esRolAdministrativo(session.rolNombre);
}

function registroVentaScopeWhere(
  session: Awaited<ReturnType<typeof getSessionUser>>
) {
  if (!session || puedeConvertirRegistrosDeTodasLasSedes(session)) {
    return {};
  }

  return {
    OR: [
      { sedeId: session.sedeId },
      {
        puntoVenta: {
          equals: session.sedeNombre,
          mode: "insensitive" as const,
        },
      },
    ],
  };
}

function servicioOcultaFinancieras(servicio: string): boolean {
  const normalized = normalizeServiceValue(servicio);
  return (
    normalized.includes("ACTIVACI") ||
    normalized === "CONTADO" ||
    normalized === "CONTADO CLARO" ||
    normalized === "CONTADO LIBRES"
  );
}

function parseVentaInput(data: Record<string, unknown>): VentaInput {
  const moneda = (value: unknown) =>
    value === null || value === undefined || value === "" ? 0 : Number(value);
  return {
    serial: typeof data.serial === "string" ? data.serial.trim() : "",
    servicio: String(data.servicio ?? "").trim(),
    descripcion: String(data.descripcion ?? "").trim(),
    jalador: String(data.jalador ?? "").trim(),
    cerrador: String(data.cerrador ?? "").trim(),
    registroVendedorId: toPositiveInt(data.registroVendedorId),
    confirmoEfectivoRecibido: toBoolean(data.confirmoEfectivoRecibido),
    confirmoTransferenciaValidada: toBoolean(data.confirmoTransferenciaValidada),
    tipoIngreso1: normalizeTipoIngreso(data.tipoIngreso1, "EFECTIVO"),
    tipoIngreso2: normalizeTipoIngreso(data.tipoIngreso2),
    ingreso1Base: moneda(data.ingreso1Base),
    ingreso1Informado:
      data.ingreso1Base !== null &&
      data.ingreso1Base !== undefined &&
      String(data.ingreso1Base).trim() !== "",
    ingreso2Base: moneda(data.ingreso2Base),
    comision: moneda(data.comision),
    salida: moneda(data.salida),
    finanzas: Array.isArray(data.financierasDetalle)
      ? data.financierasDetalle.map((value) => {
          const row = value && typeof value === "object"
            ? value as Record<string, unknown>
            : {};
          return { nombre: String(row.nombre ?? "").trim(), valor: moneda(row.valor) };
        })
      : [
          {
            nombre: String(data.fin1Nombre ?? "").trim(),
            valor: moneda(data.fin1Valor),
          },
          {
            nombre: String(data.fin2Nombre ?? "").trim(),
            valor: moneda(data.fin2Valor),
          },
          {
            nombre: String(data.fin3Nombre ?? "").trim(),
            valor: moneda(data.fin3Valor),
          },
          {
            nombre: String(data.fin4Nombre ?? "").trim(),
            valor: moneda(data.fin4Valor),
          },
        ],
  };
}

function validateVentaInput(input: VentaInput, options?: { requireSerial?: boolean }) {
  if (options?.requireSerial !== false && !input.serial) {
    return "El IMEI es obligatorio";
  }

  if (options?.requireSerial !== false && !/^\d{15}$/.test(input.serial)) {
    return "El IMEI debe tener exactamente 15 digitos";
  }

  if (!input.servicio) {
    return "Debes seleccionar el servicio";
  }

  if (!input.descripcion) {
    return "La descripcion es obligatoria";
  }

  if (!input.jalador) {
    return "Debes seleccionar el jalador";
  }

  if (!input.cerrador) {
    return "Debes seleccionar el cerrador";
  }

  if (!input.ingreso1Informado || !Number.isFinite(input.ingreso1Base) || input.ingreso1Base < 0) {
    return "Debes ingresar el valor del ingreso 1";
  }

  if (!Number.isFinite(input.ingreso2Base) || input.ingreso2Base < 0) {
    return "El valor del ingreso 2 no es valido";
  }

  if (!Number.isFinite(input.comision) || input.comision < 0) {
    return "La comision no es valida";
  }

  if (!Number.isFinite(input.salida) || input.salida < 0) {
    return "La salida no es valida";
  }

  if (
    !servicioOcultaFinancieras(input.servicio) &&
    input.finanzas.some((item) =>
      !Number.isFinite(item.valor) || item.valor < 0 || (item.valor > 0 && !item.nombre)
    )
  ) {
    return "Revisa el nombre y el valor de cada financiera";
  }

  if (input.ingreso2Base > 0 && !input.tipoIngreso2) {
    return "Debes seleccionar el tipo del ingreso 2";
  }

  return null;
}

function ventaTieneIngresoTipo(input: VentaInput, tipoEsperado: string): boolean {
  const tipo = tipoEsperado.trim().toUpperCase();

  return (
    (input.ingreso1Base > 0 && input.tipoIngreso1.trim().toUpperCase() === tipo) ||
    (input.ingreso2Base > 0 && input.tipoIngreso2.trim().toUpperCase() === tipo)
  );
}

function validateConfirmacionesRegistroVendedor(input: VentaInput) {
  if (
    ventaTieneIngresoTipo(input, "EFECTIVO") &&
    !input.confirmoEfectivoRecibido
  ) {
    return "Debes confirmar que recibiste el efectivo";
  }

  if (
    ventaTieneIngresoTipo(input, "TRANSFERENCIA") &&
    !input.confirmoTransferenciaValidada
  ) {
    return "Debes confirmar que validaste la transferencia";
  }

  return null;
}

function normalizeFinanzas(input: VentaInput) {
  if (servicioOcultaFinancieras(input.servicio)) {
    return input.finanzas.map(() => ({ nombre: "", valor: 0 }));
  }

  return input.finanzas;
}

function buildJsonFinancierasDetalle(detalle: unknown[]) {
  return detalle.length
    ? (JSON.parse(JSON.stringify(detalle)) as Prisma.InputJsonValue)
    : Prisma.JsonNull;
}

function tieneMonedaRegistrada(value: unknown) {
  if (value === null || value === undefined) {
    return false;
  }

  return String(value).trim() !== "";
}

function extraerFinanzasRegistro(registro: {
  plataformaCredito: unknown;
  creditoAutorizado: unknown;
  financierasDetalle: unknown;
}) {
  if (servicioOcultaFinancieras(String(registro.plataformaCredito || ""))) {
    return [];
  }

  const desdeDetalle = Array.isArray(registro.financierasDetalle)
    ? registro.financierasDetalle
        .map((item) => {
          if (!item || typeof item !== "object") {
            return null;
          }

          const row = item as Record<string, unknown>;
          const nombre = String(row.plataformaCredito || "").trim();
          const valor = toNumber(row.creditoAutorizado);

          if (servicioOcultaFinancieras(nombre)) {
            return null;
          }

          return nombre && valor > 0 ? { nombre, valor } : null;
        })
        .filter((item): item is { nombre: string; valor: number } => Boolean(item))
    : [];

  if (desdeDetalle.length) {
    return desdeDetalle;
  }

  const nombre = String(registro.plataformaCredito || "").trim();
  const valor = toNumber(registro.creditoAutorizado);

  return nombre && valor > 0 ? [{ nombre, valor }] : [];
}

function extraerPagosRegistro(registro: {
  cuotaInicial: unknown;
  medioPago1Tipo: unknown;
  medioPago1Valor: unknown;
  medioPago2Tipo: unknown;
  medioPago2Valor: unknown;
  financierasDetalle: unknown;
}) {
  const pagosDirectos = [
    tieneMonedaRegistrada(registro.medioPago1Valor)
      ? {
          valor: toNumber(registro.medioPago1Valor),
          tipo: normalizeTipoIngreso(registro.medioPago1Tipo, "EFECTIVO"),
        }
      : null,
    tieneMonedaRegistrada(registro.medioPago2Valor)
      ? {
          valor: toNumber(registro.medioPago2Valor),
          tipo: normalizeTipoIngreso(registro.medioPago2Tipo, "EFECTIVO"),
        }
      : null,
  ].filter((item): item is { valor: number; tipo: string } => Boolean(item));

  if (pagosDirectos.length) {
    return pagosDirectos;
  }

  const pagosDetalle = Array.isArray(registro.financierasDetalle)
    ? registro.financierasDetalle
        .map((item) => {
          if (!item || typeof item !== "object") {
            return null;
          }

          const row = item as Record<string, unknown>;
          const valor = toNumber(row.cuotaInicial);
          const tipo = normalizeTipoIngreso(row.tipoPagoInicial, "EFECTIVO");

          return tieneMonedaRegistrada(row.cuotaInicial) ? { valor, tipo } : null;
        })
        .filter((item): item is { valor: number; tipo: string } => Boolean(item))
    : [];

  if (pagosDetalle.length) {
    return pagosDetalle;
  }

  const valorInicial = toNumber(registro.cuotaInicial);
  return tieneMonedaRegistrada(registro.cuotaInicial)
    ? [
        {
          valor: valorInicial,
          tipo: normalizeTipoIngreso(registro.medioPago1Tipo, "EFECTIVO"),
        },
      ]
    : [];
}

function aplicarRegistroVendedorInput<
  T extends VentaInput,
>(
  input: T,
  registro: {
    referenciaEquipo: unknown;
    asesorNombre: unknown;
    jaladorNombre: unknown;
    plataformaCredito: unknown;
    creditoAutorizado: unknown;
    cuotaInicial: unknown;
    medioPago1Tipo: unknown;
    medioPago1Valor: unknown;
    medioPago2Tipo: unknown;
    medioPago2Valor: unknown;
    financierasDetalle: unknown;
  }
): T {
  const next: T = { ...input };
  const finanzasRegistro = extraerFinanzasRegistro(registro);
  const referenciaEquipo = String(registro.referenciaEquipo || "").trim();
  const asesorNombre = String(registro.asesorNombre || "").trim();

  if (referenciaEquipo) {
    next.descripcion = referenciaEquipo;
  }

  if (asesorNombre) {
    next.cerrador = asesorNombre;
  }

  if (finanzasRegistro.length) {
    next.servicio = "FINANCIERA";
    next.finanzas = finanzasRegistro;
  } else if (servicioOcultaFinancieras(String(registro.plataformaCredito || ""))) {
    next.servicio = "CONTADO";
    next.finanzas = input.finanzas.map(() => ({ nombre: "", valor: 0 }));
  }

  const pagosRegistro = extraerPagosRegistro(registro);
  next.ingreso1Informado = pagosRegistro.length > 0;

  if (pagosRegistro.length === 1) {
    next.ingreso1Base = pagosRegistro[0].valor;
    next.tipoIngreso1 = pagosRegistro[0].tipo;
    next.ingreso2Base = 0;
    next.tipoIngreso2 = "";
  } else if (
    pagosRegistro.length > 1 &&
    pagosRegistro[0].tipo !== pagosRegistro[1].tipo
  ) {
    next.ingreso1Base = pagosRegistro[0].valor;
    next.tipoIngreso1 = pagosRegistro[0].tipo;
    next.ingreso2Base = pagosRegistro[1].valor;
    next.tipoIngreso2 = pagosRegistro[1].tipo;
  } else if (pagosRegistro.length > 1) {
    next.ingreso1Base = pagosRegistro.reduce(
      (total, item) => total + item.valor,
      0
    );
    next.tipoIngreso1 = pagosRegistro[0].tipo;
    next.ingreso2Base = 0;
    next.tipoIngreso2 = "";
  }

  return next;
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

async function emitirFacturaSiigoAlConvertir(registroId: number, ventaId: number) {
  let contextoSiigo = "";

  try {
    const registro = await prisma.registroVendedorVenta.findFirst({
      where: {
        id: registroId,
        ventaIdRelacionada: ventaId,
        eliminadoEn: null,
      },
      select: REGISTRO_SIIGO_AUTO_SELECT,
    });

    if (!registro) {
      return {
        ok: false as const,
        error: "Registro no encontrado para emitir la factura en Siigo",
      };
    }

    if (!esRegistroConvertidoParaFacturar(registro)) {
      return {
        ok: false as const,
        error: "El registro aun no esta convertido en venta",
      };
    }

    if (registro.siigoInvoiceId || registro.numeroFactura) {
      return {
        ok: true as const,
        skipped: true,
        invoiceLabel: registro.numeroFactura || registro.siigoInvoiceName || null,
      };
    }

    const registroParaSiigo = await aplicarResolucionOnlineParaStands(registro);
    contextoSiigo = describirConfiguracionSiigo(registroParaSiigo.sede);
    if (!(await leerFacturacionVentasSiigo())) {
      await prisma.registroVendedorVenta.updateMany({
        where: { id: registroId, ventaIdRelacionada: ventaId },
        data: { siigoOmitidaPorPausa: true },
      });
      return null;
    }
    const registroConIntento = await avanzarIntentoFacturaSiigo(registroParaSiigo);
    const invoice = await createSiigoInvoiceForRegistro(registroConIntento);
    const invoiceLabel = getSiigoInvoiceLabel(invoice);

    if (!invoice.id || !invoiceLabel) {
      throw new Error(
        "Siigo creo la factura, pero no retorno identificador suficiente"
      );
    }

    await prisma.registroVendedorVenta.update({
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
    });

    return {
      ok: true as const,
      skipped: false,
      invoiceLabel,
      siigo: {
        id: invoice.id,
        name: invoiceLabel,
        status: invoice.status ?? null,
        publicUrl: invoice.public_url ?? null,
      },
    };
  } catch (error) {
    const baseMessage = getSiigoErrorMessage(error);
    const message = contextoSiigo
      ? `${baseMessage} Configuracion enviada: ${contextoSiigo}.`
      : baseMessage;

    console.error("ERROR SIIGO AUTOMATICO AL CONVERTIR VENTA:", error);

    try {
      await prisma.registroVendedorVenta.update({
        where: { id: registroId },
        data: {
          siigoInvoiceError: message.slice(0, 2000),
        },
      });
    } catch (updateError) {
      console.error("ERROR GUARDANDO ERROR SIIGO AUTOMATICO:", updateError);
    }

    return {
      ok: false as const,
      error: message,
      status: getSiigoErrorStatus(error),
    };
  }
}

async function emitirNotaCreditoSiigoAlEliminarVenta(ventaId: number) {
  let contextoSiigo = "";

  try {
    const registro = await prisma.registroVendedorVenta.findFirst({
      where: {
        ventaIdRelacionada: ventaId,
        eliminadoEn: null,
      },
      select: REGISTRO_SIIGO_AUTO_SELECT,
    });

    if (!registro?.siigoInvoiceId) {
      return {
        ok: true as const,
        skipped: true,
        shouldReleaseInvoice: false,
        reason: "sin_factura_siigo",
      };
    }

    if (registro.siigoCreditNoteId && !registro.siigoInvoiceId) {
      return {
        ok: true as const,
        skipped: true,
        shouldReleaseInvoice: true,
        reason: "nota_credito_existente",
        creditNoteLabel: registro.siigoCreditNoteName || null,
      };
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
      throw new Error(
        "Siigo creo la nota credito, pero no retorno identificador suficiente"
      );
    }

    await prisma.registroVendedorVenta.update({
      where: { id: registro.id },
      data: {
        estadoFacturacion: "NOTA_CREDITO",
        siigoCreditNoteId: creditNote.id,
        siigoCreditNoteName: creditNoteLabel,
        siigoCreditNoteStatus: creditNote.status ?? null,
        siigoCreditNoteUrl: creditNote.public_url ?? null,
        siigoCreditNoteError: null,
        siigoCreditNoteCreatedAt: new Date(),
        siigoInvoiceError: null,
      },
    });

    return {
      ok: true as const,
      skipped: false,
      shouldReleaseInvoice: true,
      creditNoteLabel,
      siigo: {
        id: creditNote.id,
        name: creditNoteLabel,
        status: creditNote.status ?? null,
        publicUrl: creditNote.public_url ?? null,
      },
    };
  } catch (error) {
    const baseMessage = getSiigoErrorMessage(error);
    const message = contextoSiigo
      ? `${baseMessage} Configuracion enviada: ${contextoSiigo}.`
      : baseMessage;

    console.error("ERROR SIIGO NOTA CREDITO AL ELIMINAR VENTA:", error);

    try {
      await prisma.registroVendedorVenta.updateMany({
        where: {
          ventaIdRelacionada: ventaId,
          eliminadoEn: null,
        },
        data: {
          siigoCreditNoteError: message.slice(0, 2000),
        },
      });
    } catch (updateError) {
      console.error("ERROR GUARDANDO ERROR NOTA CREDITO SIIGO:", updateError);
    }

    return {
      ok: false as const,
      error: message,
      status: getSiigoErrorStatus(error),
    };
  }
}

function buildVentaData(
  input: VentaInput,
  costoEquipo: number,
  catalogoFinancieras: CatalogoFinanciera[]
) {
  const finanzas = normalizeFinanzas(input);
  const detalleFinancieras = construirDetalleFinancieras(
    finanzas,
    catalogoFinancieras
  );

  const ingreso1Neto = ingresoNeto(input.ingreso1Base, input.tipoIngreso1);
  const ingreso2Neto = ingresoNeto(input.ingreso2Base, input.tipoIngreso2);
  const totalIngresosNetos = ingreso1Neto + ingreso2Neto;
  const totalCajaIngresos =
    ingresoCajaOficina(input.ingreso1Base, input.tipoIngreso1) +
    ingresoCajaOficina(input.ingreso2Base, input.tipoIngreso2);

  const totalFinancierasNetas = sumarFinancierasNetas(detalleFinancieras);

  const utilidad =
    totalIngresosNetos + totalFinancierasNetas - costoEquipo - input.comision - input.salida;
  const cajaOficina = totalCajaIngresos - input.comision - input.salida;

  return {
    detalleFinancieras,
    payloadFinancieras: buildLegacyFinancieraPayload(detalleFinancieras),
    totalIngresosNetos,
    utilidad,
    cajaOficina,
    ingreso1Neto,
    ingreso2Neto,
    finanzas,
  };
}

async function requireSessionUser() {
  const user = await getSessionUser();

  if (!user) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "No autenticado" }, { status: 401 }),
    };
  }

  return { ok: true as const, user };
}

function isAdminRole(roleName: string) {
  return ["ADMIN", "AUDITOR"].includes(String(roleName || "").trim().toUpperCase());
}

function canDeleteRecords(roleName: string) {
  return String(roleName || "").trim().toUpperCase() === "ADMIN";
}

function parseSedeId(value: string | null) {
  const sedeId = Number(value);
  return Number.isInteger(sedeId) && sedeId > 0 ? sedeId : null;
}

async function getVentaById(id: number) {
  return prisma.venta.findUnique({
    where: { id },
    select: {
      id: true,
      idVenta: true,
      fecha: true,
      hora: true,
      servicio: true,
      descripcion: true,
      serial: true,
      jalador: true,
      cerrador: true,
      ingreso: true,
      alcanos: true,
      payjoy: true,
      sistecredito: true,
      addi: true,
      sumaspay: true,
      celya: true,
      bogota: true,
      alocredit: true,
      esmio: true,
      kaiowa: true,
      finser: true,
      gora: true,
      financierasDetalle: true,
      utilidad: true,
      comision: true,
      salida: true,
      cajaOficina: true,
      tipoIngreso: true,
      ingreso1: true,
      ingreso2: true,
      primerValor: true,
      segundoValor: true,
      usuarioId: true,
      sedeId: true,
      inventarioSedeId: true,
      sede: {
        select: {
          id: true,
          nombre: true,
          soloInventarioPorCobrar: true,
        },
      },
      inventarioSede: {
        select: {
          id: true,
          referencia: true,
          color: true,
          costo: true,
          estadoActual: true,
          estadoFinanciero: true,
          origen: true,
        },
      },
    },
  });
}

// Only the read DTO applies the branch cash policy. Persisted values and the
// shared lookup used by PATCH/DELETE retain their original accounting amounts.
function ventaConCajaOperativa<T extends { cajaOficina: unknown; sede: { soloInventarioPorCobrar?: boolean } }>(venta: T) {
  return venta.sede.soloInventarioPorCobrar === true
    ? { ...venta, cajaOficina: valorCajaOperativa(toNumber(venta.cajaOficina), true) }
    : venta;
}

export async function GET(req: Request) {
  try {
    const session = await requireSessionUser();

    if (!session.ok) {
      return session.response;
    }

    const user = session.user;
    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no tiene acceso a ventas" },
        { status: 403 }
      );
    }

    const esAdmin = isAdminRole(user.rolNombre);
    const requestUrl = new URL(req.url);
    const ventaIdParam = requestUrl.searchParams.get("id");
    const sedeIdFiltro = parseSedeId(requestUrl.searchParams.get("sedeId"));

    if (ventaIdParam) {
      const ventaId = Number(ventaIdParam);

      if (!Number.isInteger(ventaId) || ventaId <= 0) {
        return NextResponse.json({ error: "La venta no es valida" }, { status: 400 });
      }

      const venta = await getVentaById(ventaId);

      if (!venta || (!esAdmin && venta.sedeId !== user.sedeId)) {
        return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
      }

      return NextResponse.json(ventaConCajaOperativa(venta));
    }

    const ventas = await prisma.venta.findMany({
      where: esAdmin
        ? sedeIdFiltro
          ? { sedeId: sedeIdFiltro }
          : {}
        : { sedeId: user.sedeId },
      select: {
        id: true,
        idVenta: true,
        fecha: true,
        hora: true,
        servicio: true,
        descripcion: true,
        serial: true,
        jalador: true,
        cerrador: true,
        ingreso: true,
        alcanos: true,
        payjoy: true,
        sistecredito: true,
        addi: true,
        sumaspay: true,
        celya: true,
        bogota: true,
        alocredit: true,
        esmio: true,
        kaiowa: true,
        finser: true,
        gora: true,
        financierasDetalle: true,
        utilidad: true,
        comision: true,
        salida: true,
        cajaOficina: true,
        tipoIngreso: true,
        ingreso1: true,
        ingreso2: true,
        primerValor: true,
        segundoValor: true,
        sede: {
          select: {
            id: true,
            nombre: true,
            soloInventarioPorCobrar: true,
          },
        },
        inventarioSede: {
          select: {
            id: true,
            referencia: true,
            color: true,
            costo: true,
          },
        },
      },
      orderBy: { id: "desc" },
    });

    return NextResponse.json(ventas.map(ventaConCajaOperativa));
  } catch (error) {
    console.error("ERROR GET VENTAS:", error);
    return NextResponse.json({ error: "Error cargando ventas" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireSessionUser();

    if (!session.ok) {
      return session.response;
    }

    const user = session.user;
    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede completar ventas" },
        { status: 403 }
      );
    }

    const data = (await req.json()) as Record<string, unknown>;
    const input = parseVentaInput(data);
    const adminPuedeEditarRegistroVendedor = puedeConvertirRegistrosDeTodasLasSedes(user);
    const tieneRevision = Object.prototype.hasOwnProperty.call(data, "registroRevision");
    const registroRevision = typeof data.registroRevision === "string" ? data.registroRevision : "";
    const fechaRevision = new Date(registroRevision);
    if (tieneRevision && (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(registroRevision) ||
      !Number.isFinite(fechaRevision.getTime()) || fechaRevision.toISOString() !== registroRevision
    )) {
      return NextResponse.json({ error: "La revision del registro no es valida" }, { status: 400 });
    }
    const tieneCostoEsperado = Object.prototype.hasOwnProperty.call(data, "costoEquipoEsperado");
    const costoEquipoEsperado = Number(data.costoEquipoEsperado);
    if (tieneCostoEsperado && (
      !["number", "string"].includes(typeof data.costoEquipoEsperado) ||
      String(data.costoEquipoEsperado).trim() === "" ||
      !Number.isFinite(costoEquipoEsperado) || costoEquipoEsperado < 0
    )) {
      return NextResponse.json({ error: "El costo esperado del equipo no es valido" }, { status: 400 });
    }

    if (!/^\d{15}$/.test(input.serial)) {
      return NextResponse.json(
        { error: "El IMEI debe ser texto con exactamente 15 digitos" },
        { status: 400 }
      );
    }

    await ensureVendorProfilesSchema();
    if (input.registroVendedorId) await ensureSiigoSalesBillingConfig();
    const catalogo = await obtenerCatalogoPersonalVenta();

    const resultado = await prisma.$transaction(async (tx) => {
      // Serialise approvals of the same physical device, including requests
      // from different records or sedes. Re-read the record and stock only
      // after locking them so a retry observes the completed transaction.
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`venta-imei:${input.serial}`}, 0))::text
      `;
      if (input.registroVendedorId) {
        await tx.$queryRaw`
          SELECT "id" FROM "RegistroVendedorVenta"
          WHERE "id" = ${input.registroVendedorId} FOR UPDATE
        `;
      }

      const registroVendedor = input.registroVendedorId
        ? await tx.registroVendedorVenta.findFirst({
            where: {
              id: input.registroVendedorId,
              ...(adminPuedeEditarRegistroVendedor ? {} : { serialImei: input.serial }),
              eliminadoEn: null,
              ventaIdRelacionada: null,
              ...registroVentaScopeWhere(user),
            },
            select: {
              id: true,
              updatedAt: true,
              sedeId: true,
              estadoVentaRegistro: true,
              referenciaEquipo: true,
              asesorNombre: true,
              jaladorNombre: true,
              plataformaCredito: true,
              creditoAutorizado: true,
              cuotaInicial: true,
              medioPago1Tipo: true,
              medioPago1Valor: true,
              medioPago2Tipo: true,
              medioPago2Valor: true,
              financierasDetalle: true,
            },
          })
        : null;

      if (
        input.registroVendedorId &&
        (!registroVendedor ||
          ["CANCELADO", "CONVERTIDO_EN_VENTA"].includes(
            String(registroVendedor.estadoVentaRegistro || "").trim().toUpperCase()
          ))
      ) {
        return NextResponse.json(
          {
            error:
              "El registro del vendedor ya no esta disponible para convertir esta venta",
          },
          { status: 409 }
        );
      }

      if (registroVendedor && tieneRevision && registroVendedor.updatedAt.toISOString() !== registroRevision) {
        return NextResponse.json(
          {
            code: "REGISTRO_CAMBIO",
            error: "Los datos del registro cambiaron. Actualiza el registro y revisa la proyeccion antes de aprobar.",
          },
          { status: 409 }
        );
      }

      const inputVenta = registroVendedor && !adminPuedeEditarRegistroVendedor
        ? aplicarRegistroVendedorInput(input, registroVendedor)
        : input;
      const validationError = validateVentaInput(inputVenta);

      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }

      if (registroVendedor) {
        const confirmacionesError = validateConfirmacionesRegistroVendedor(inputVenta);

        if (confirmacionesError) {
          return NextResponse.json({ error: confirmacionesError }, { status: 400 });
        }
      }

      const sedeVentaId = registroVendedor?.sedeId ?? user.sedeId;

      await tx.$queryRaw`
        SELECT "id" FROM "InventarioSede"
        WHERE "imei" = ${inputVenta.serial} AND "sedeId" = ${sedeVentaId}
        ORDER BY "id" DESC FOR UPDATE
      `;

      const inventario = await tx.inventarioSede.findFirst({
        where: {
          imei: inputVenta.serial,
          sedeId: sedeVentaId,
        },
        select: {
          id: true,
          imei: true,
          referencia: true,
          color: true,
          costo: true,
          estadoFinanciero: true,
          origen: true,
          estadoActual: true,
        },
        orderBy: { id: "desc" },
      });

      if (!inventario) {
        return NextResponse.json(
          {
            error:
              "IMEI no registra en el inventario de la sede donde se esta guardando la venta",
          },
          { status: 404 }
        );
      }

      const estadoActual = String(inventario.estadoActual ?? "").trim().toUpperCase();

      if (estadoActual !== "BODEGA") {
        return NextResponse.json(
          { error: `No se puede vender. Estado actual: ${inventario.estadoActual}` },
          { status: 400 }
        );
      }

      if (tieneCostoEsperado && costoEquipoEsperado !== inventario.costo) {
        return NextResponse.json(
          {
            code: "COSTO_CAMBIO",
            error: "El costo del equipo cambio. Actualiza el registro y revisa la proyeccion antes de aprobar.",
          },
          { status: 409 }
        );
      }

      const devolucionPendiente = await tx.prestamoSede.findFirst({
        where: {
          imei: inputVenta.serial,
          estado: "DEVOLUCION_PENDIENTE",
        },
        select: {
          id: true,
        },
      });

      if (devolucionPendiente) {
        return NextResponse.json(
          {
            error:
              "No se puede vender. Este IMEI tiene una devolucion pendiente por aprobar o rechazar.",
          },
          { status: 400 }
        );
      }

      const yaVendido = await tx.venta.findFirst({
        where: {
          serial: inputVenta.serial,
        },
        select: { id: true },
      });

      if (yaVendido) {
        return NextResponse.json(
          { error: "Ese IMEI ya tiene una venta registrada" },
          { status: 409 }
        );
      }

      const now = new Date();
      const idVenta = `VTA-${Date.now()}`;
      const calculo = buildVentaData(
        inputVenta,
        inventario.costo,
        catalogo.financieras
      );

      const creada = await tx.venta.create({
        data: {
          idVenta,
          fecha: now,
          hora: now.toLocaleTimeString("es-CO", { hour12: false }),
          servicio: inputVenta.servicio,
          descripcion: inputVenta.descripcion || inventario.referencia,
          serial: inputVenta.serial,
          jalador: inputVenta.jalador,
          ingreso: calculo.totalIngresosNetos,
          ...calculo.payloadFinancieras,
          financierasDetalle: buildJsonFinancierasDetalle(calculo.detalleFinancieras),
          utilidad: calculo.utilidad,
          cerrador: inputVenta.cerrador,
          comision: inputVenta.comision,
          salida: inputVenta.salida,
          cajaOficina: calculo.cajaOficina,
          tipoIngreso:
            [inputVenta.tipoIngreso1, inputVenta.tipoIngreso2]
              .filter(Boolean)
              .join(" / ") || null,
          ingreso1: inputVenta.tipoIngreso1 || null,
          ingreso2: inputVenta.tipoIngreso2 || null,
          primerValor: calculo.ingreso1Neto,
          segundoValor: calculo.ingreso2Neto,
          usuarioId: user.id,
          sedeId: sedeVentaId,
          inventarioSedeId: inventario.id,
        },
        select: {
          id: true,
          idVenta: true,
        },
      });

      await tx.movimientoInventario.create({
        data: {
          imei: inventario.imei,
          tipoMovimiento: "VENTA",
          referencia: inventario.referencia,
          color: inventario.color || null,
          costo: inventario.costo,
          sedeId: sedeVentaId,
          estadoFinanciero: inventario.estadoFinanciero,
          origen: inventario.origen,
          observacion: `Venta registrada ${creada.idVenta} desde formulario web`,
        },
      });

      await tx.inventarioSede.update({
        where: { id: inventario.id },
        data: {
          estadoAnterior: inventario.estadoActual,
          estadoActual: "VENDIDO",
          fechaMovimiento: now,
          observacion: "VENTA REGISTRADA DESDE FORMULARIO WEB",
          origen: "VENTA",
        },
      });

      const facturarEnSiigo = registroVendedor ? await leerFacturacionVentasSiigo(tx) : false;
      if (registroVendedor) {
        await tx.registroVendedorVenta.update({
          where: { id: registroVendedor.id },
          data: {
            estadoVentaRegistro: "CONVERTIDO_EN_VENTA",
            ventaIdRelacionada: creada.id,
            convertidoEn: now,
            siigoOmitidaPorPausa: !facturarEnSiigo,
            convertidoPor: user.nombre,
            jaladorNombre: inputVenta.jalador || null,
            cerradorNombre: inputVenta.cerrador || null,
          },
        });
      }

      return { venta: creada, registroVendedorId: registroVendedor?.id ?? null, facturarEnSiigo };
    }, { maxWait: 10000, timeout: 20000 });

    if (resultado instanceof NextResponse) {
      return resultado;
    }

    const { venta, registroVendedorId, facturarEnSiigo } = resultado;

    const siigo =
      registroVendedorId && facturarEnSiigo
        ? await emitirFacturaSiigoAlConvertir(registroVendedorId, venta.id)
        : null;

    const mensaje = siigo?.ok
      ? siigo.skipped
        ? "Venta registrada correctamente"
        : "Venta registrada y factura emitida correctamente en Siigo"
      : siigo
        ? "Venta registrada correctamente, pero Siigo no pudo emitir la factura"
        : "Venta registrada correctamente";

    return NextResponse.json({
      ok: true,
      mensaje,
      venta,
      ...(siigo ? { siigo } : {}),
    });
  } catch (error) {
    console.error("ERROR POST VENTAS:", error);
    return NextResponse.json({ error: "Error guardando venta" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const session = await requireSessionUser();

    if (!session.ok) {
      return session.response;
    }

    const user = session.user;
    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede editar ventas" },
        { status: 403 }
      );
    }

    if (!isAdminRole(user.rolNombre)) {
      return NextResponse.json(
        { error: "Solo el administrador puede editar ventas" },
        { status: 403 }
      );
    }

    const data = (await req.json()) as Record<string, unknown>;
    const ventaId = Number(data.id);

    if (!Number.isInteger(ventaId) || ventaId <= 0) {
      return NextResponse.json({ error: "La venta no es valida" }, { status: 400 });
    }

    const ventaActual = await getVentaById(ventaId);

    if (!ventaActual) {
      return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
    }

    if (!ventaActual.inventarioSede) {
      return NextResponse.json(
        { error: "La venta no tiene inventario asociado para recalcularse" },
        { status: 400 }
      );
    }

    const input = parseVentaInput({
      ...data,
      serial: ventaActual.serial,
    });
    const catalogo = await obtenerCatalogoPersonalVenta();
    const validationError = validateVentaInput(input, { requireSerial: false });

    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const calculo = buildVentaData(
      input,
      ventaActual.inventarioSede.costo,
      catalogo.financieras
    );

    await prisma.$transaction(async (tx) => {
      await tx.venta.update({
        where: { id: ventaId },
        data: {
          servicio: input.servicio,
          descripcion: input.descripcion || ventaActual.inventarioSede?.referencia || ventaActual.descripcion,
          jalador: input.jalador,
          cerrador: input.cerrador,
          ingreso: calculo.totalIngresosNetos,
          ...calculo.payloadFinancieras,
          financierasDetalle: buildJsonFinancierasDetalle(calculo.detalleFinancieras),
          utilidad: calculo.utilidad,
          comision: input.comision,
          salida: input.salida,
          cajaOficina: calculo.cajaOficina,
          tipoIngreso: [input.tipoIngreso1, input.tipoIngreso2].filter(Boolean).join(" / ") || null,
          ingreso1: input.tipoIngreso1 || null,
          ingreso2: input.tipoIngreso2 || null,
          primerValor: calculo.ingreso1Neto,
          segundoValor: calculo.ingreso2Neto,
        },
      });

      await tx.movimientoInventario.create({
        data: {
          imei: ventaActual.serial,
          tipoMovimiento: "VENTA_EDITADA",
          referencia:
            ventaActual.inventarioSede?.referencia || ventaActual.descripcion || "VENTA",
          color: ventaActual.inventarioSede?.color || null,
          costo: ventaActual.inventarioSede?.costo || 0,
          sedeId: ventaActual.sedeId,
          estadoFinanciero: ventaActual.inventarioSede?.estadoFinanciero || null,
          origen: ventaActual.inventarioSede?.origen || "VENTA",
          observacion: `Venta ${ventaActual.idVenta} editada por ${user.nombre}`,
        },
      });
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Venta actualizada correctamente",
    });
  } catch (error) {
    console.error("ERROR PUT VENTAS:", error);
    return NextResponse.json({ error: "Error actualizando venta" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await requireSessionUser();

    if (!session.ok) {
      return session.response;
    }

    const user = session.user;
    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede eliminar ventas" },
        { status: 403 }
      );
    }

    if (!canDeleteRecords(user.rolNombre)) {
      return NextResponse.json(
        { error: "Solo el administrador puede eliminar ventas" },
        { status: 403 }
      );
    }

    const requestUrl = new URL(req.url);
    const ventaId = Number(requestUrl.searchParams.get("id"));

    if (!Number.isInteger(ventaId) || ventaId <= 0) {
      return NextResponse.json({ error: "La venta no es valida" }, { status: 400 });
    }

    const ventaActual = await getVentaById(ventaId);

    if (!ventaActual) {
      return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
    }

    const now = new Date();

    await ensureVendorProfilesSchema();

    const notaCreditoSiigo = await emitirNotaCreditoSiigoAlEliminarVenta(ventaId);

    if (!notaCreditoSiigo.ok) {
      return NextResponse.json(
        {
          error:
            "No se elimino la venta porque Siigo no pudo emitir la nota credito. " +
            notaCreditoSiigo.error,
        },
        { status: notaCreditoSiigo.status }
      );
    }

    const datosRegistroAlEliminar = {
      estadoVentaRegistro: "PENDIENTE",
      ventaIdRelacionada: null,
      convertidoEn: null,
      convertidoPor: null,
      ...(notaCreditoSiigo.shouldReleaseInvoice
        ? {
            numeroFactura: null,
            estadoFacturacion: "NOTA_CREDITO",
            siigoInvoiceId: null,
            siigoInvoiceName: null,
            siigoInvoiceStatus: null,
            siigoInvoiceUrl: null,
            siigoInvoiceError: null,
            siigoInvoiceCreatedAt: null,
          }
        : {}),
    };

    await prisma.$transaction(async (tx) => {
      await tx.venta.delete({
        where: { id: ventaId },
      });

      if (ventaActual.inventarioSede) {
        await tx.inventarioSede.update({
          where: { id: ventaActual.inventarioSede.id },
          data: {
            estadoAnterior: ventaActual.inventarioSede.estadoActual || "VENDIDO",
            estadoActual: "BODEGA",
            fechaMovimiento: now,
            observacion: `VENTA ${ventaActual.idVenta} eliminada por administrador`,
            origen: "VENTA ELIMINADA",
          },
        });
      }

      await tx.movimientoInventario.create({
        data: {
          imei: ventaActual.serial,
          tipoMovimiento: "VENTA_ELIMINADA",
          referencia:
            ventaActual.inventarioSede?.referencia || ventaActual.descripcion || "VENTA",
          color: ventaActual.inventarioSede?.color || null,
          costo: ventaActual.inventarioSede?.costo || 0,
          sedeId: ventaActual.sedeId,
          estadoFinanciero: ventaActual.inventarioSede?.estadoFinanciero || null,
          origen: ventaActual.inventarioSede?.origen || "VENTA",
          observacion: `Venta ${ventaActual.idVenta} eliminada por ${user.nombre}`,
        },
      });

      await tx.registroVendedorVenta.updateMany({
        where: {
          ventaIdRelacionada: ventaId,
        },
        data: datosRegistroAlEliminar,
      });
    });

    const mensaje = notaCreditoSiigo.skipped
      ? "Venta eliminada correctamente"
      : "Venta eliminada correctamente y nota credito emitida en Siigo";

    return NextResponse.json({
      ok: true,
      mensaje,
      ...(notaCreditoSiigo.skipped ? {} : { siigoCreditNote: notaCreditoSiigo.siigo }),
    });
  } catch (error) {
    console.error("ERROR DELETE VENTAS:", error);
    return NextResponse.json({ error: "Error eliminando venta" }, { status: 500 });
  }
}
