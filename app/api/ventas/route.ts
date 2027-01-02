import { NextResponse } from "next/server";
import { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import {
  esAdministradorCentral,
  esPerfilAdministrativo,
  esRolAdministrativo,
  puedeAccederModulosOperativos,
} from "@/lib/access-control";
import {
  buildLegacyFinancieraPayload,
  construirDetalleFinancieras,
  totalFinancierasBrutas,
  type CatalogoFinanciera,
} from "@/lib/ventas-financieras";
import { obtenerCatalogoPersonalVenta } from "@/lib/ventas-personal";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import {
  getSiigoErrorMessage,
  getSiigoErrorStatus,
  getSiigoInvoiceLabel,
  SiigoConfigurationError,
} from "@/lib/siigo";
import { emitirFacturaFiscal } from "@/lib/siigo-fiscal";
import { ErrorFiscal, fechaBogota, liquidarVenta, netoVoucher } from "@/lib/iva";
import { esIphoneParaUtilidad } from "@/lib/iva-utilidad-equipo";
import { guardarVentaFiscal, reglaVigente } from "@/lib/iva-server";
import { costoContableInventario } from "@/lib/iva-compras";
import { ensureSiigoSalesBillingConfig, leerFacturacionVentasSiigo } from "@/lib/siigo-sales-billing";
import { valorCajaOperativa } from "@/lib/cash-sede-policy";
import { eliminarVenta, leerVentaArchivada, VentaEliminacionError } from "@/lib/venta-eliminacion";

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
    ? netoVoucher(valorBase)
    : valorBase;
}

function ingresoCajaOficina(valorBase: number, tipoIngreso: string): number {
  const tipo = tipoIngreso.trim().toUpperCase();

  if (tipo === "TRANSFERENCIA") return 0;
  if (tipo === "VOUCHER") return netoVoucher(valorBase);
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

async function emitirFacturaSiigoAlConvertir(registroId: number, ventaId: number, usuario: string) {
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

    if (registro.siigoInvoiceId && !registro.numeroFactura) {
      return { ok: false as const, error: "Documento en Siigo pendiente de confirmación. Consulta su estado en Facturación." };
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
    const invoice = await emitirFacturaFiscal(registroParaSiigo, "AUTO", usuario);
    const invoiceLabel = getSiigoInvoiceLabel(invoice);

    if (!invoice.id || !invoiceLabel) {
      throw new Error(
        "Siigo creo la factura, pero no retorno identificador suficiente"
      );
    }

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

    return {
      ok: false as const,
      error: message,
      status: getSiigoErrorStatus(error),
    };
  }
}

function buildVentaData(
  input: VentaInput,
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

  const cajaOficina = totalCajaIngresos - input.comision - input.salida;

  return {
    detalleFinancieras,
    payloadFinancieras: buildLegacyFinancieraPayload(detalleFinancieras),
    totalIngresosNetos,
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

      const activa = await getVentaById(ventaId);
      const archivada = activa ? null : await leerVentaArchivada(ventaId);
      const venta = activa ?? archivada?.venta;

      if (!venta || (!esAdmin && venta.sedeId !== user.sedeId)) {
        return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
      }

      return NextResponse.json({
        ...ventaConCajaOperativa(venta),
        ...(archivada ? { eliminada: true, eliminacion: archivada.eliminacion } : {}),
      });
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
              numeroFactura: true,
              siigoInvoiceId: true,
              siigoCreditNoteId: true,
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
          ["CANCELADO", "CONVERTIDO_EN_VENTA", "ANULADA", "ELIMINANDO"].includes(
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

      if (!registroVendedor) {
        return NextResponse.json({ error: "Vincula el registro del cliente para emitir la factura de esta venta." }, { status: 409 });
      }
      if (Array.isArray(registroVendedor.financierasDetalle) &&
          registroVendedor.financierasDetalle.slice(2).some(item => item && typeof item === "object" &&
            "cuotaInicial" in item && Number(item.cuotaInicial) > 0)) {
        return NextResponse.json({ error: "Hay una inicial adicional sin conciliar. Revisa los dos medios de cobro antes de aprobar." }, { status: 409 });
      }
      if (registroVendedor.numeroFactura || registroVendedor.siigoInvoiceId || registroVendedor.siigoCreditNoteId) {
        return NextResponse.json({ error: "Ya existe un documento para este registro. Revisa la facturación antes de continuar." }, { status: 409 });
      }
      if (tieneRevision && registroVendedor.updatedAt.toISOString() !== registroRevision) {
        return NextResponse.json(
          {
            code: "REGISTRO_CAMBIO",
            error: "Los datos del registro cambiaron. Actualiza el registro y revisa la proyeccion antes de aprobar.",
          },
          { status: 409 }
        );
      }

      const inputVenta = !adminPuedeEditarRegistroVendedor
        ? aplicarRegistroVendedorInput(input, registroVendedor)
        : input;
      const validationError = validateVentaInput(inputVenta);

      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }

      const confirmacionesError = validateConfirmacionesRegistroVendedor(inputVenta);
      if (confirmacionesError) {
        return NextResponse.json({ error: confirmacionesError }, { status: 400 });
      }

      const sedeVentaId = registroVendedor.sedeId;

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
          tipoProducto: true,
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

      // Comparte la reserva por IMEI con el flujo de stand. Una nota confirmada
      // libera el vínculo del lote en la ruta de anulación de inventario.
      const lote = await tx.facturaInventarioStandItem.findUnique({
        where: { imei: inventario.imei }, select: { facturaId: true },
      });
      if (lote) return NextResponse.json({
        error: "El equipo está vinculado al lote de facturación de stand #" + lote.facturaId + ". Concilia el documento antes de venderlo.",
      }, { status: 409 });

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
      const calculo = buildVentaData(inputVenta, catalogo.financieras);
      const fecha = fechaBogota(now);
      const regla = await reglaVigente(tx, inventario.tipoProducto, fecha);
      if (!regla || !["TELEFONIA", "ELECTRODOMESTICO"].includes(inventario.tipoProducto)) {
        return NextResponse.json({ error: "El equipo no tiene tratamiento de IVA vigente. Consulta con administración." }, { status: 409 });
      }
      const costoContable = await costoContableInventario(tx, inventario.id, inventario.costo);
      const esIphone = esIphoneParaUtilidad(inventario);
      const servicio = Number(data.valorServicio ?? 0);
      const descuento = Number(data.descuento ?? 0);
      if ((servicio || descuento) && !esAdministradorCentral(user))
        return NextResponse.json({ error: "Solo administración central puede desglosar servicios o descuentos." }, { status: 403 });
      const reglaServicio = servicio > 0 ? await reglaVigente(tx, "SERVICIO", fecha) : null;
      if ((data.reglaId !== undefined && regla.id !== data.reglaId) ||
          (servicio > 0 && reglaServicio?.id !== data.reglaServicioId) ||
          (data.costoContableEsperado !== undefined && data.costoContableEsperado !== costoContable) ||
          (data.esIphoneEsperado !== undefined && data.esIphoneEsperado !== esIphone)) {
        return NextResponse.json({ code: "COSTO_CAMBIO", error: "Cambió el costo, la tarifa o la clasificación del equipo. Vuelve a consultar el IMEI." }, { status: 409 });
      }
      const pagos = [
        { valor: inputVenta.ingreso1Base, tipo: inputVenta.tipoIngreso1 },
        { valor: inputVenta.ingreso2Base, tipo: inputVenta.tipoIngreso2 },
      ];
      const totalMedios = Math.round((inputVenta.ingreso1Base + inputVenta.ingreso2Base +
        totalFinancierasBrutas(calculo.detalleFinancieras)) * 100) / 100;
      const fiscal = liquidarVenta({
        descripcion: inputVenta.descripcion, precioFinal: data.precioFinal === undefined ? totalMedios : Number(data.precioFinal),
        descuento, servicio, detalleServicio: String(data.detalleServicio ?? ""),
        costoBruto: inventario.costo, costoContable, pagos, financieras: calculo.detalleFinancieras,
        comision: inputVenta.comision, salida: inputVenta.salida,
      }, regla, reglaServicio, { fecha, esIphone });
      const autor = [user.id, user.perfilNombre || user.nombre].join(" · ");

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
          utilidad: fiscal.utilidad,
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

      const factura = {
        ...fiscal, ventaId: creada.id, registroId: registroVendedor.id, fecha,
        descripcion: inputVenta.descripcion, serial: inventario.imei, pagos,
        financieras: calculo.detalleFinancieras,
      };
      await guardarVentaFiscal(tx, factura, sedeVentaId, autor);
      const facturarEnSiigo = await leerFacturacionVentasSiigo(tx);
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
      return { venta: { ...creada, fiscal }, registroVendedorId: registroVendedor.id, facturarEnSiigo, autor };
    }, { maxWait: 10000, timeout: 20000 });

    if (resultado instanceof NextResponse) {
      return resultado;
    }

    const { venta, registroVendedorId, facturarEnSiigo } = resultado;

    const siigo =
      registroVendedorId && facturarEnSiigo && !venta.fiscal.pausaFacturacion
        ? await emitirFacturaSiigoAlConvertir(registroVendedorId, venta.id, resultado.autor)
        : null;

    const mensaje = venta.fiscal.pausaFacturacion
      ? `Venta registrada. Factura en pausa. ${venta.fiscal.pausaFacturacion}. Revisa la obligación de facturar en Facturación.`
      : siigo?.ok
      ? siigo.skipped
        ? "Venta registrada correctamente"
        : "Venta registrada y factura emitida correctamente en Siigo"
      : siigo
        ? "Venta registrada. Emisión sin confirmar. Revisa el estado en Facturación antes de reintentar."
        : "Venta registrada correctamente";

    return NextResponse.json({
      ok: true,
      mensaje,
      venta,
      ...(siigo ? { siigo } : {}),
    });
  } catch (error) {
    if (error instanceof ErrorFiscal)
      return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("ERROR POST VENTAS:", error);
    return NextResponse.json({ error: "Error guardando venta" }, { status: 500 });
  }
}

// La venta confirmada sustenta caja y cierres. Las correcciones fiscales
// se documentan aparte para conservar la utilidad ya registrada.
async function impedirReescritura(eliminar: boolean) {
  const session = await requireSessionUser();
  if (!session.ok) return session.response;
  const { user } = session;
  const permitido = eliminar ? canDeleteRecords(user.rolNombre) : isAdminRole(user.rolNombre);
  if (!permitido || !puedeAccederModulosOperativos(user.perfilTipo))
    return NextResponse.json({ error: "Acceso restringido." }, { status: 403 });
  return NextResponse.json({
    error: "La venta confirmada es de solo lectura. Gestiona los ajustes mediante una nota crédito vinculada."
  }, { status: 409 });
}

export async function PUT() { return impedirReescritura(false); }
export async function DELETE(req: Request) {
  try {
    const session = await requireSessionUser();
    if (!session.ok) return session.response;
    if (!esAdministradorCentral(session.user))
      return NextResponse.json({ error: "Solo ADMIN puede eliminar ventas." }, { status: 403 });
    const id = Number(new URL(req.url).searchParams.get("id"));
    const input = await req.json().catch(() => ({}));
    return NextResponse.json(await eliminarVenta(session.user, id, input));
  } catch (error) {
    if (error instanceof VentaEliminacionError)
      return NextResponse.json({ error: error.message }, { status: error.status });
    const status = getSiigoErrorStatus(error);
    console.error("ERROR DELETE VENTAS:", getSiigoErrorMessage(error));
    return NextResponse.json({ error: status === 500
      ? "No se pudo eliminar la venta. Se conserva para reintentar y conciliar."
      : getSiigoErrorMessage(error) }, { status });
  }
}
