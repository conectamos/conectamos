import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import {
  esPerfilAdministrativo,
  esAdministradorCentral,
  esPerfilAuditor,
  esPerfilRegistroVenta,
  esPerfilSupervisor,
  esPerfilVendedor,
  esRolAdministrativo,
  esRolAuditor,
  puedeAccederPanelVendedor,
} from "@/lib/access-control";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import { EntidadOperativaInactivaError, validarPerfilActivoOperacion, validarSedesActivasOperacion } from "@/lib/active-operational-entities";
import { buscarEquipoRegistroVentaPorImei } from "@/lib/vendor-sale-inventory";
import { buscarDocumentoListaNegra } from "@/lib/vendor-blacklist";
import { normalizarTipoProducto } from "@/lib/product-types";
import { esSedeSoloInventarioParaVenta } from "@/lib/sedes";
import {
  isPayJoyRetailConfigured,
  obtenerCreditoPayJoyPorImei,
  PayJoyRetailConfigError,
} from "@/lib/payjoy-retail";
import {
  FinserpayConsultaConfigError,
  FinserpayConsultaLookupError,
  isFinserpayConsultaConfigured,
  obtenerCreditoFinserpayPorImei,
} from "@/lib/finserpayconsulta";
import { claveNombrePersonalVenta, obtenerCatalogoPersonalVenta, obtenerClavesJaladoresExcluidosParaVendedor } from "@/lib/ventas-personal";
import {
  normalizarCorreoRegistro,
  normalizarFechaIso,
  normalizarFinancierasDetalle,
  normalizarImei,
  normalizarMoneda,
  normalizarTextoCorto,
  normalizarTextoLargo,
  normalizarTipoEquipoRegistro,
  normalizarTipoDocumentoCliente,
  normalizarTipoPagoRegistroVenta,
  normalizarWhatsappRegistro,
  obtenerErrorCorreoRegistro,
  validarDocumentoDiferenteDeContactos,
} from "@/lib/vendor-sale-records";
import { syncVendorRewardSnapshotForSale } from "@/lib/vendor-earnings";
import { enriquecerRegistrosConCatalogo } from "@/lib/record-catalog-media";
import {
  esServicioContadoRegistro as esServicioContado,
} from "@/lib/vendor-sale-service";

const PUNTOS_VENTA_EXCLUIDOS = new Set(["VENTAS", "BODEGA PRINCIPAL"]);
const PUNTO_VENTA_SOLO_INVENTARIO_ERROR = "Ese punto de venta no está disponible para registrar ventas";
const JALADOR_SOLO_INVENTARIO_ERROR = "Este jalador no está disponible para registrar ventas";
const LISTA_NEGRA_ERROR = "CEDULA REPORTADA POR FRAUDE";
const REGISTRO_DUPLICADO_ERROR =
  "REGISTRO DUPLICADO: esta cedula e IMEI ya aparecen en el sistema. Revisa antes de crear otra venta.";

const REGISTRO_RESUMEN_SELECT = {
  id: true,
  clienteNombre: true,
  puntoVenta: true,
  plataformaCredito: true,
  financierasDetalle: true,
  referenciaEquipo: true,
  serialImei: true,
  tipoProducto: true,
  creditoAutorizado: true,
  cuotaInicial: true,
  valorCuota: true,
  numeroCuotas: true,
  medioPago1Tipo: true,
  medioPago1Valor: true,
  medioPago2Tipo: true,
  medioPago2Valor: true,
  jaladorNombre: true,
  createdAt: true,
} as const;

const REGISTRO_DETALLE_SELECT = {
  id: true,
  createdAt: true,
  updatedAt: true,
  ciudad: true,
  puntoVenta: true,
  clienteNombre: true,
  tipoDocumento: true,
  documentoNumero: true,
  plataformaCredito: true,
  financierasDetalle: true,
  aceptaDeclaracionIntermediacion: true,
  aceptaPoliticaGarantia: true,
  aceptaCondicionesCredito: true,
  dobleCredito: true,
  observacion: true,
  referenciaEquipo: true,
  almacenamiento: true,
  color: true,
  serialImei: true,
  tipoEquipo: true,
  tipoProducto: true,
  creditoAutorizado: true,
  cuotaInicial: true,
  valorCuota: true,
  numeroCuotas: true,
  frecuenciaCuota: true,
  correo: true,
  whatsapp: true,
  fechaNacimiento: true,
  fechaExpedicion: true,
  direccion: true,
  barrio: true,
  referenciaFamiliar1Nombre: true,
  referenciaFamiliar1Telefono: true,
  referenciaFamiliar2Nombre: true,
  referenciaFamiliar2Telefono: true,
  telefono: true,
  simCardRegistro1: true,
  simCardRegistro2: true,
  medioPago1Tipo: true,
  medioPago1Valor: true,
  medioPago2Tipo: true,
  medioPago2Valor: true,
  asesorNombre: true,
  jaladorNombre: true,
  cerradorNombre: true,
  numeroFactura: true,
  estadoFacturacion: true,
  estadoVentaRegistro: true,
  ventaIdRelacionada: true,
  firmaClienteDataUrl: true,
  fotoEntregaDataUrl: true,
  facturaFotoDataUrl: true,
  cedulaFrenteDataUrl: true,
  cedulaReversoDataUrl: true,
  clienteSinCedulaFisica: true,
  confirmacionCliente: true,
  perfilVendedor: {
    select: {
      nombre: true,
      tipo: true,
    },
  },
  sede: {
    select: {
      nombre: true,
    },
  },
} as const;

async function requireVendor() {
  const session = await getSessionUser();

  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "No autenticado" }, { status: 401 }),
    };
  }

  if (
    !puedeAccederPanelVendedor(session.perfilTipo, session.rolNombre) ||
    (!session.perfilId && !esRolAdministrativo(session.rolNombre))
  ) {
    return {
      ok: false as const,
      response: NextResponse.json(
        {
          error:
            "Solo un perfil de vendedor, apoyo operativo o administrador puede usar este modulo",
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true as const, session };
}

function puedeGestionarRegistrosConsultados(session: {
  perfilTipo?: unknown;
  rolNombre?: unknown;
}) {
  return !esPerfilRegistroVenta(session.perfilTipo) || esRolAdministrativo(session.rolNombre);
}

function construirScopeRegistros(session: {
  perfilId?: number | null;
  perfilTipo?: unknown;
  rolNombre?: string | null;
}) {
  if (
    esRolAdministrativo(session.rolNombre) ||
    esPerfilAdministrativo(session.perfilTipo)
  ) {
    return {};
  }

  if (session.perfilId) {
    return {
      perfilVendedorId: session.perfilId,
    };
  }

  return {
    perfilVendedorId: -1,
  };
}

function decimalToNumber(value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizarServicioRegistro(
  servicio: unknown,
  plataformaCredito: unknown
) {
  const valor = String(servicio || "").trim().toUpperCase();

  if (esServicioContado(valor) || esServicioContado(plataformaCredito)) {
    return "CONTADO";
  }

  if (valor === "FINANCIERA" || valor === "FINANCIERO") {
    return "FINANCIERA";
  }

  return "FINANCIERA";
}

function monedaMayorQueCero(value: string | null) {
  return value !== null && Number(value) > 0;
}

function monedaNumero(value: string | null) {
  const numero = Number(value);
  return Number.isFinite(numero) ? numero : 0;
}

function monedasSumanIgual(a: string | null, b: string | null, total: string | null) {
  return monedaNumero(a) + monedaNumero(b) === monedaNumero(total);
}

function esPayJoy(value: unknown) {
  return String(value || "").trim().toUpperCase() === "PAYJOY";
}

function esFinserpay(value: unknown) {
  const key = String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]+/gi, "")
    .toUpperCase();

  return key === "FINSERPAY" || key === "FINSER";
}

function formatMoneyValidation(value: number) {
  return `$ ${Math.round(value).toLocaleString("es-CO")}`;
}

function monedaIgual(a: unknown, b: unknown) {
  const left = Math.round(monedaNumero(String(a ?? "")));
  const right = Math.round(monedaNumero(String(b ?? "")));

  return left === right;
}

function textoNormalizado(value: unknown) {
  return String(value || "").trim().toUpperCase();
}

function serializarFinancierasDetalle(valor: unknown) {
  if (!Array.isArray(valor)) {
    return null;
  }

  return valor
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }

      const row = item as Record<string, unknown>;

      return {
        plataformaCredito: String(row.plataformaCredito || "").trim(),
        creditoAutorizado: decimalToNumber(row.creditoAutorizado),
        cuotaInicial: decimalToNumber(row.cuotaInicial),
        tipoPagoInicial: normalizarTextoCorto(row.tipoPagoInicial),
        valorCuota: decimalToNumber(row.valorCuota),
        numeroCuotas: decimalToNumber(row.numeroCuotas),
        frecuenciaCuota: normalizarTextoCorto(row.frecuenciaCuota),
      };
    })
    .filter(
      (
        item
      ): item is {
        plataformaCredito: string;
        creditoAutorizado: number | null;
        cuotaInicial: number | null;
        tipoPagoInicial: string | null;
        valorCuota: number | null;
        numeroCuotas: number | null;
        frecuenciaCuota: string | null;
      } => Boolean(item)
    );
}

function serializarRegistroResumen(
  registro: {
    creditoAutorizado: unknown;
    cuotaInicial: unknown;
    valorCuota: unknown;
    medioPago1Valor: unknown;
    medioPago2Valor: unknown;
    financierasDetalle: unknown;
  } & Record<string, unknown>
) {
  return {
    ...registro,
    creditoAutorizado: decimalToNumber(registro.creditoAutorizado),
    cuotaInicial: decimalToNumber(registro.cuotaInicial),
    valorCuota: decimalToNumber(registro.valorCuota),
    medioPago1Valor: decimalToNumber(registro.medioPago1Valor),
    medioPago2Valor: decimalToNumber(registro.medioPago2Valor),
    totalFinancieras: Array.isArray(registro.financierasDetalle)
      ? registro.financierasDetalle.length
      : 0,
  };
}

function serializarRegistroDetalle(
  registro: {
    referenciaEquipo?: string | null;
    creditoAutorizado: unknown;
    cuotaInicial: unknown;
    valorCuota: unknown;
    medioPago1Valor: unknown;
    medioPago2Valor: unknown;
    financierasDetalle: unknown;
    perfilVendedor?: { nombre: string; tipo: string } | null;
    sede?: { nombre: string } | null;
    fechaNacimiento?: Date | null;
    fechaExpedicion?: Date | null;
  } & Record<string, unknown>
) {
  return {
    ...registro,
    creditoAutorizado: decimalToNumber(registro.creditoAutorizado),
    cuotaInicial: decimalToNumber(registro.cuotaInicial),
    valorCuota: decimalToNumber(registro.valorCuota),
    medioPago1Valor: decimalToNumber(registro.medioPago1Valor),
    medioPago2Valor: decimalToNumber(registro.medioPago2Valor),
    financierasDetalle: serializarFinancierasDetalle(registro.financierasDetalle),
    fechaNacimiento: registro.fechaNacimiento
      ? registro.fechaNacimiento.toISOString()
      : null,
    fechaExpedicion: registro.fechaExpedicion
      ? registro.fechaExpedicion.toISOString()
      : null,
    perfilVendedorNombre: registro.perfilVendedor?.nombre ?? null,
    perfilVendedorTipo: registro.perfilVendedor?.tipo ?? null,
    sedeNombre: registro.sede?.nombre ?? null,
  };
}

const REGISTRO_DUPLICADO_SELECT = {
  id: true,
  clienteNombre: true,
  documentoNumero: true,
  serialImei: true,
  plataformaCredito: true,
  puntoVenta: true,
  estadoVentaRegistro: true,
  createdAt: true,
  perfilVendedor: {
    select: {
      nombre: true,
    },
  },
  sede: {
    select: {
      nombre: true,
    },
  },
} as const;

function serializarRegistroDuplicado(registro: {
  id: number;
  clienteNombre: string;
  documentoNumero: string;
  serialImei: string | null;
  plataformaCredito: string;
  puntoVenta: string | null;
  estadoVentaRegistro: string;
  createdAt: Date;
  perfilVendedor?: { nombre: string } | null;
  sede?: { nombre: string } | null;
}) {
  return {
    id: registro.id,
    clienteNombre: registro.clienteNombre,
    documentoNumero: registro.documentoNumero,
    serialImei: registro.serialImei,
    plataformaCredito: registro.plataformaCredito,
    puntoVenta: registro.puntoVenta,
    estadoVentaRegistro: registro.estadoVentaRegistro,
    createdAt: registro.createdAt.toISOString(),
    perfilVendedorNombre: registro.perfilVendedor?.nombre ?? null,
    sedeNombre: registro.sede?.nombre ?? null,
  };
}

async function buscarRegistroDuplicado(params: {
  documentoNumero: string | null;
  serialImei: string | null;
  excluirId?: number | null;
}) {
  if (!params.documentoNumero || !params.serialImei) {
    return null;
  }

  return await prisma.registroVendedorVenta.findFirst({
    where: {
      documentoNumero: params.documentoNumero,
      serialImei: params.serialImei,
      eliminadoEn: null,
      estadoVentaRegistro: { not: "ANULADA" },
      ...(params.excluirId ? { id: { not: params.excluirId } } : {}),
    },
    select: REGISTRO_DUPLICADO_SELECT,
    orderBy: {
      createdAt: "desc",
    },
  });
}

function responderRegistroDuplicado(
  registro: Awaited<ReturnType<typeof buscarRegistroDuplicado>>
) {
  return NextResponse.json(
    {
      error: REGISTRO_DUPLICADO_ERROR,
      duplicado: registro ? serializarRegistroDuplicado(registro) : null,
    },
    { status: 409 }
  );
}

function validarPayload(
  body: Record<string, unknown>,
  plataformasPermitidas: string[]
) {
  const servicio = normalizarServicioRegistro(
    body.servicio,
    body.plataformaCredito
  );
  const ciudad = normalizarTextoCorto(body.ciudad);
  const puntoVenta = normalizarTextoCorto(body.puntoVenta);
  const clienteNombre = normalizarTextoCorto(body.clienteNombre);
  const tipoDocumento = normalizarTipoDocumentoCliente(body.tipoDocumento);
  const documentoNumero = normalizarTextoCorto(body.documentoNumero);
  const aceptaDeclaracionIntermediacion = Boolean(
    body.aceptaDeclaracionIntermediacion
  );
  const aceptaPoliticaGarantia = Boolean(body.aceptaPoliticaGarantia);
  const aceptaCondicionesCredito = Boolean(body.aceptaCondicionesCredito);
  const observacion = normalizarTextoLargo(body.observacion);
  const referenciaEquipo = normalizarTextoCorto(body.referenciaEquipo);
  const almacenamiento = normalizarTextoCorto(body.almacenamiento);
  const color = normalizarTextoCorto(body.color);
  const serialImei = normalizarImei(body.serialImei);
  const tipoEquipo = normalizarTipoEquipoRegistro(body.tipoEquipo);
  const tipoProducto = normalizarTipoProducto(body.tipoProducto);
  const correoTexto = normalizarTextoCorto(body.correo);
  const correo = normalizarCorreoRegistro(body.correo);
  const whatsappTexto = String(body.whatsapp || "").replace(/\D/g, "").trim();
  const whatsapp = normalizarWhatsappRegistro(body.whatsapp);
  const fechaNacimiento = normalizarFechaIso(body.fechaNacimiento);
  const fechaExpedicion = normalizarFechaIso(body.fechaExpedicion);
  const direccion = normalizarTextoLargo(body.direccion);
  const barrio = normalizarTextoCorto(body.barrio);
  const referenciaFamiliar1Nombre = normalizarTextoCorto(
    body.referenciaFamiliar1Nombre
  );
  const referenciaFamiliar1Telefono = normalizarTextoCorto(
    body.referenciaFamiliar1Telefono
  );
  const referenciaFamiliar2Nombre = normalizarTextoCorto(
    body.referenciaFamiliar2Nombre
  );
  const referenciaFamiliar2Telefono = normalizarTextoCorto(
    body.referenciaFamiliar2Telefono
  );
  const telefono = normalizarTextoCorto(body.telefono);
  const simCardRegistro1 = normalizarTextoCorto(body.simCardRegistro1);
  const simCardRegistro2 = normalizarTextoCorto(body.simCardRegistro2);
  const asesorNombre = normalizarTextoCorto(body.asesorNombre);
  const jaladorNombre = normalizarTextoCorto(body.jaladorNombre);
  const firmaClienteDataUrl = normalizarTextoLargo(body.firmaClienteDataUrl);
  const fotoEntregaDataUrl = normalizarTextoLargo(body.fotoEntregaDataUrl);
  const facturaFotoDataUrl = normalizarTextoLargo(body.facturaFotoDataUrl);
  const cedulaFrenteDataUrl = normalizarTextoLargo(body.cedulaFrenteDataUrl);
  const cedulaReversoDataUrl = normalizarTextoLargo(body.cedulaReversoDataUrl);
  const clienteSinCedulaFisica = Boolean(body.clienteSinCedulaFisica);
  const esContado = servicio === "CONTADO";

  if (!ciudad) return { error: "La ciudad es obligatoria" };
  if (!puntoVenta) return { error: "Debes seleccionar el punto de venta" };
  if (PUNTOS_VENTA_EXCLUIDOS.has(puntoVenta.toUpperCase())) {
    return {
      error: "Ese punto de venta no esta disponible para registrar ventas",
    };
  }
  if (!clienteNombre) return { error: "El nombre del cliente es obligatorio" };
  if (!tipoDocumento) return { error: "Debes seleccionar el tipo de documento" };
  if (!documentoNumero) return { error: "El documento del cliente es obligatorio" };
  if (!serialImei) return { error: "El IMEI debe tener 15 digitos" };
  if (!observacion) return { error: "La observacion es obligatoria" };
  if (!correoTexto) return { error: "El correo es obligatorio" };
  if (!correo) {
    return {
      error: obtenerErrorCorreoRegistro(body.correo) || "El correo no es valido",
    };
  }
  if (!whatsappTexto) return { error: "El WhatsApp es obligatorio" };
  if (!whatsapp) return { error: "El WhatsApp debe tener 10 digitos" };
  const errorDocumentoContacto = validarDocumentoDiferenteDeContactos({
    documentoNumero,
    whatsapp,
  });

  if (errorDocumentoContacto) {
    return { error: errorDocumentoContacto };
  }
  if (!direccion) return { error: "La direccion es obligatoria" };
  if (!simCardRegistro1) return { error: "El registro SIM 1 es obligatorio" };
  if (!tipoEquipo) {
    return { error: "Debes seleccionar un tipo de equipo valido" };
  }
  if (!referenciaEquipo) return { error: "La referencia del equipo es obligatoria" };
  if (!almacenamiento) return { error: "El almacenamiento es obligatorio" };
  if (!color) return { error: "El color es obligatorio" };
  if (!fechaNacimiento) return { error: "La fecha de nacimiento es obligatoria" };
  if (!fechaExpedicion) return { error: "La fecha de expedicion es obligatoria" };
  if (!aceptaDeclaracionIntermediacion || !aceptaPoliticaGarantia) {
    return {
      error: "Debes confirmar la intermediacion y la politica de garantia",
    };
  }
  if (!asesorNombre) return { error: "El asesor es obligatorio" };
  if (!jaladorNombre) return { error: "Debes seleccionar el jalador" };
  if (!firmaClienteDataUrl) {
    return { error: "Debes capturar la firma digital del cliente" };
  }
  if (!fotoEntregaDataUrl) {
    return { error: "Debes adjuntar la foto de entrega del producto" };
  }

  if (esContado) {
    const medioPago1Tipo = normalizarTipoPagoRegistroVenta(body.medioPago1Tipo);
    const medioPago1Valor = normalizarMoneda(body.medioPago1Valor);
    const medioPago2Tipo = normalizarTipoPagoRegistroVenta(body.medioPago2Tipo);
    const medioPago2Valor = normalizarMoneda(body.medioPago2Valor);
    const intentoSegundoPago = Boolean(body.medioPago2Tipo) || Boolean(body.medioPago2Valor);

    if (!medioPago1Tipo) {
      return { error: "Selecciona el tipo del ingreso contado" };
    }

    if (!monedaMayorQueCero(medioPago1Valor)) {
      return { error: "Registra el valor del ingreso contado" };
    }

    if (intentoSegundoPago && !medioPago2Tipo) {
      return { error: "Selecciona el tipo del segundo ingreso contado" };
    }

    if (intentoSegundoPago && !monedaMayorQueCero(medioPago2Valor)) {
      return { error: "Registra el valor del segundo ingreso contado" };
    }
    if (!facturaFotoDataUrl) {
      return { error: "Adjunta el soporte de la venta de contado" };
    }

    return {
      data: {
        ciudad,
        puntoVenta,
        clienteNombre,
        tipoDocumento,
        documentoNumero,
        plataformaCredito: "CONTADO",
        financierasDetalle: [],
        aceptaDeclaracionIntermediacion: true,
        aceptaPoliticaGarantia: true,
        aceptaCondicionesCredito: false,
        dobleCredito: false,
        observacion,
        referenciaEquipo,
        almacenamiento,
        color,
        serialImei,
        tipoEquipo,
        tipoProducto,
        creditoAutorizado: null,
        cuotaInicial: null,
        valorCuota: null,
        numeroCuotas: null,
        frecuenciaCuota: null,
        correo,
        whatsapp,
        fechaNacimiento,
        fechaExpedicion,
        direccion,
        barrio: null,
        referenciaFamiliar1Nombre: null,
        referenciaFamiliar1Telefono: null,
        referenciaFamiliar2Nombre: null,
        referenciaFamiliar2Telefono: null,
        telefono: null,
        simCardRegistro1,
        simCardRegistro2,
        medioPago1Tipo,
        medioPago1Valor,
        medioPago2Tipo: intentoSegundoPago ? medioPago2Tipo : null,
        medioPago2Valor: intentoSegundoPago ? medioPago2Valor : null,
        asesorNombre,
        jaladorNombre,
        firmaClienteDataUrl,
        fotoEntregaDataUrl,
        facturaFotoDataUrl,
        cedulaFrenteDataUrl: null,
        cedulaReversoDataUrl: null,
        clienteSinCedulaFisica: false,
        confirmacionCliente: true,
      },
    };
  }

  if (plataformasPermitidas.length === 0) {
    return {
      error: "No hay financieras creadas en el catalogo comercial",
    };
  }

  const financierasDetalleResult = normalizarFinancierasDetalle(
    body.financierasDetalle,
    plataformasPermitidas
  );

  if ("error" in financierasDetalleResult) {
    return { error: financierasDetalleResult.error };
  }
  if (financierasDetalleResult.data.length === 0) {
    return { error: "Debes registrar al menos una financiera" };
  }
  if (!barrio) return { error: "El barrio es obligatorio" };
  if (!telefono) return { error: "El telefono es obligatorio" };
  if (!referenciaFamiliar1Nombre || !referenciaFamiliar1Telefono) {
    return {
      error:
        "Debes registrar la primera referencia familiar con nombre y telefono",
    };
  }
  if (!referenciaFamiliar2Nombre || !referenciaFamiliar2Telefono) {
    return {
      error:
        "Debes registrar la segunda referencia familiar con nombre y telefono",
    };
  }
  const errorDocumentoContactosFinanciera =
    validarDocumentoDiferenteDeContactos({
      documentoNumero,
      whatsapp,
      telefono,
      referenciaFamiliar1Telefono,
      referenciaFamiliar2Telefono,
    });

  if (errorDocumentoContactosFinanciera) {
    return { error: errorDocumentoContactosFinanciera };
  }
  if (!aceptaCondicionesCredito) {
    return { error: "Debes confirmar las condiciones de credito visibles del formato" };
  }
  if (
    !clienteSinCedulaFisica &&
    (!cedulaFrenteDataUrl || !cedulaReversoDataUrl)
  ) {
    return {
      error:
        "Debes adjuntar la foto de la cedula por ambos lados o marcar que el cliente no trae cedula",
    };
  }

  if (financierasDetalleResult.data.slice(2).some(item => monedaMayorQueCero(item.cuotaInicial))) {
    return { error: "Solo las dos primeras financieras admiten inicial. Revisa los cobros antes de continuar." };
  }
  const primeraFinanciera = financierasDetalleResult.data[0];
  const segundaFinanciera = financierasDetalleResult.data[1] ?? null;
  const divideInicial =
    Boolean(body.medioPago2Tipo) || Boolean(body.medioPago2Valor);
  const medioPago1ValorDividido = normalizarMoneda(body.medioPago1Valor);
  const medioPago2TipoDividido = normalizarTipoPagoRegistroVenta(body.medioPago2Tipo);
  const medioPago2ValorDividido = normalizarMoneda(body.medioPago2Valor);

  if (divideInicial) {
    if (!monedaMayorQueCero(medioPago1ValorDividido)) {
      return { error: "Registra el valor del primer ingreso de la inicial" };
    }

    if (!medioPago2TipoDividido) {
      return { error: "Selecciona el tipo del segundo ingreso de la inicial" };
    }

    if (!monedaMayorQueCero(medioPago2ValorDividido)) {
      return { error: "Registra el valor del segundo ingreso de la inicial" };
    }

    if (
      !monedasSumanIgual(
        medioPago1ValorDividido,
        medioPago2ValorDividido,
        primeraFinanciera.cuotaInicial
      )
    ) {
      return { error: "La suma de los ingresos debe ser igual a la inicial" };
    }

    if (monedaMayorQueCero(segundaFinanciera?.cuotaInicial ?? null)) {
      return {
        error:
          "Si divides la inicial en dos ingresos, la segunda financiera no puede tener inicial",
      };
    }
  }

  return {
    data: {
      ciudad,
      puntoVenta,
      clienteNombre,
      tipoDocumento,
      documentoNumero,
      plataformaCredito: primeraFinanciera.plataformaCredito,
      financierasDetalle: financierasDetalleResult.data,
      aceptaDeclaracionIntermediacion,
      aceptaPoliticaGarantia,
      aceptaCondicionesCredito,
      dobleCredito: financierasDetalleResult.data.length > 1,
      observacion,
      referenciaEquipo,
      almacenamiento,
      color,
      serialImei,
      tipoEquipo,
      tipoProducto,
      creditoAutorizado: primeraFinanciera.creditoAutorizado,
      cuotaInicial: primeraFinanciera.cuotaInicial,
      valorCuota: primeraFinanciera.valorCuota,
      numeroCuotas: primeraFinanciera.numeroCuotas,
      frecuenciaCuota: primeraFinanciera.frecuenciaCuota,
      correo,
      whatsapp,
      fechaNacimiento,
      fechaExpedicion,
      direccion,
      barrio,
      referenciaFamiliar1Nombre,
      referenciaFamiliar1Telefono,
      referenciaFamiliar2Nombre,
      referenciaFamiliar2Telefono,
      telefono,
      simCardRegistro1,
      simCardRegistro2,
      medioPago1Tipo: primeraFinanciera.tipoPagoInicial,
      medioPago1Valor: divideInicial
        ? medioPago1ValorDividido
        : primeraFinanciera.cuotaInicial,
      medioPago2Tipo: divideInicial
        ? medioPago2TipoDividido
        : segundaFinanciera?.tipoPagoInicial ?? null,
      medioPago2Valor: divideInicial
        ? medioPago2ValorDividido
        : segundaFinanciera?.cuotaInicial ?? null,
      asesorNombre,
      jaladorNombre,
      firmaClienteDataUrl,
      fotoEntregaDataUrl,
      facturaFotoDataUrl: null,
      cedulaFrenteDataUrl: clienteSinCedulaFisica ? null : cedulaFrenteDataUrl,
      cedulaReversoDataUrl: clienteSinCedulaFisica
        ? null
        : cedulaReversoDataUrl,
      clienteSinCedulaFisica,
      confirmacionCliente: true,
    },
  };
}

function validarPayloadBasicoConvertido(body: Record<string, unknown>) {
  const clienteNombre = normalizarTextoCorto(body.clienteNombre);
  const tipoDocumento = normalizarTipoDocumentoCliente(body.tipoDocumento);
  const documentoNumero = normalizarTextoCorto(body.documentoNumero);
  const observacion = normalizarTextoLargo(body.observacion);
  const correoTexto = normalizarTextoCorto(body.correo);
  const correo = normalizarCorreoRegistro(body.correo);
  const whatsappTexto = String(body.whatsapp || "").replace(/\D/g, "").trim();
  const whatsapp = normalizarWhatsappRegistro(body.whatsapp);
  const fechaNacimiento = normalizarFechaIso(body.fechaNacimiento);
  const fechaExpedicion = normalizarFechaIso(body.fechaExpedicion);
  const direccion = normalizarTextoLargo(body.direccion);
  const barrio = normalizarTextoCorto(body.barrio);
  const referenciaFamiliar1Nombre = normalizarTextoCorto(
    body.referenciaFamiliar1Nombre
  );
  const referenciaFamiliar1Telefono = normalizarTextoCorto(
    body.referenciaFamiliar1Telefono
  );
  const referenciaFamiliar2Nombre = normalizarTextoCorto(
    body.referenciaFamiliar2Nombre
  );
  const referenciaFamiliar2Telefono = normalizarTextoCorto(
    body.referenciaFamiliar2Telefono
  );
  const telefono = normalizarTextoCorto(body.telefono);
  const simCardRegistro1 = normalizarTextoCorto(body.simCardRegistro1);
  const simCardRegistro2 = normalizarTextoCorto(body.simCardRegistro2);

  if (!clienteNombre) return { error: "El nombre del cliente es obligatorio" };
  if (!tipoDocumento) return { error: "Debes seleccionar el tipo de documento" };
  if (!documentoNumero) return { error: "El documento del cliente es obligatorio" };
  if (!correoTexto) return { error: "El correo es obligatorio" };
  if (!correo) {
    return {
      error: obtenerErrorCorreoRegistro(body.correo) || "El correo no es valido",
    };
  }
  if (!whatsappTexto) return { error: "El WhatsApp es obligatorio" };
  if (!whatsapp) return { error: "El WhatsApp debe tener 10 digitos" };
  const errorDocumentoContacto = validarDocumentoDiferenteDeContactos({
    documentoNumero,
    whatsapp,
    telefono,
    referenciaFamiliar1Telefono,
    referenciaFamiliar2Telefono,
  });

  if (errorDocumentoContacto) {
    return { error: errorDocumentoContacto };
  }
  if (!direccion) return { error: "La direccion es obligatoria" };

  return {
    data: {
      clienteNombre,
      tipoDocumento,
      documentoNumero,
      observacion,
      correo,
      whatsapp,
      fechaNacimiento,
      fechaExpedicion,
      direccion,
      barrio,
      referenciaFamiliar1Nombre,
      referenciaFamiliar1Telefono,
      referenciaFamiliar2Nombre,
      referenciaFamiliar2Telefono,
      telefono,
      simCardRegistro1,
      simCardRegistro2,
    },
  };
}

async function validarEquipoExistenteParaRegistro(params: {
  serialImei: string;
  sedeId: number;
}) {
  const equipo = await buscarEquipoRegistroVentaPorImei(
    params.serialImei,
    params.sedeId
  );

  if (!equipo) {
    return {
      error: "El IMEI debe existir en una sede o en Bodega Principal",
    };
  }

  if (String(equipo.estadoActual || "").trim().toUpperCase() !== "BODEGA") {
    return {
      error: `El equipo no esta disponible para venta. Estado actual: ${
        equipo.estadoActual || "sin estado"
      }`,
    };
  }

  return { equipo };
}

async function validarDocumentoNoReportado(
  documentoNumero: string,
  plataformaCredito: string
) {
  if (esServicioContado(plataformaCredito)) {
    return null;
  }

  const registroListaNegra = await buscarDocumentoListaNegra(documentoNumero);

  if (!registroListaNegra) {
    return null;
  }

  return {
    error: LISTA_NEGRA_ERROR,
    listaNegra: registroListaNegra,
  };
}

async function validarCreditoPayJoy(payload: {
  serialImei: string;
  financierasDetalle: Array<{
    plataformaCredito: string;
    creditoAutorizado: string;
    valorCuota: string;
    numeroCuotas: number;
    frecuenciaCuota: string;
  }>;
}) {
  const financierasPayJoy = payload.financierasDetalle.filter((item) =>
    esPayJoy(item.plataformaCredito)
  );
  const validaPayJoySeleccionado = financierasPayJoy.length > 0;

  if (!validaPayJoySeleccionado && !isPayJoyRetailConfigured()) {
    return null;
  }

  try {
    const creditoOficial = await obtenerCreditoPayJoyPorImei(payload.serialImei);

    if (!creditoOficial) {
      return null;
    }

    if (!validaPayJoySeleccionado) {
      return `Este IMEI esta activo en PAYJOY con credito ${formatMoneyValidation(
        creditoOficial.creditoAutorizado
      )}. Debes registrar la venta con financiera PAYJOY.`;
    }

    const distinta = financierasPayJoy.find(
      (item) =>
        !monedaIgual(item.creditoAutorizado, creditoOficial.creditoAutorizado)
    );

    if (distinta) {
      return `El credito PAYJOY del IMEI ${payload.serialImei} debe ser ${formatMoneyValidation(
        creditoOficial.creditoAutorizado
      )}. No coincide con el valor digitado por el asesor.`;
    }

    const valorCuotaOficial = creditoOficial.valorCuota;
    const cuotaDistinta =
      valorCuotaOficial !== null &&
      financierasPayJoy.find(
        (item) => !monedaIgual(item.valorCuota, valorCuotaOficial)
      );

    if (cuotaDistinta) {
      return `La cuota PAYJOY del IMEI ${payload.serialImei} debe ser ${formatMoneyValidation(
        valorCuotaOficial
      )}.`;
    }

    const plazoDistinto =
      creditoOficial.numeroCuotas !== null &&
      financierasPayJoy.find(
        (item) => Number(item.numeroCuotas) !== creditoOficial.numeroCuotas
      );

    if (plazoDistinto) {
      return `El plazo PAYJOY del IMEI ${payload.serialImei} debe ser ${creditoOficial.numeroCuotas} cuotas.`;
    }

    const frecuenciaDistinta =
      creditoOficial.frecuenciaCuota !== null &&
      financierasPayJoy.find(
        (item) =>
          textoNormalizado(item.frecuenciaCuota) !==
          creditoOficial.frecuenciaCuota
      );

    if (frecuenciaDistinta) {
      return `La frecuencia PAYJOY del IMEI ${payload.serialImei} debe ser ${creditoOficial.frecuenciaCuota}.`;
    }

    return null;
  } catch (error) {
    if (!validaPayJoySeleccionado) {
      return null;
    }

    if (error instanceof PayJoyRetailConfigError) {
      return "No se puede validar PAYJOY porque falta configurar la clave API de PayJoy en el servidor.";
    }

    return error instanceof Error
      ? error.message
      : "No se pudo validar el credito PAYJOY del IMEI.";
  }
}

function esFinserpaySinCreditoVigente(error: unknown) {
  if (!(error instanceof FinserpayConsultaLookupError)) {
    return false;
  }

  const mensaje = error.message.toLowerCase();

  return (
    error.status === 404 ||
    mensaje.includes("estado 404") ||
    mensaje.includes("no hay credito activo") ||
    mensaje.includes("no hay credito vigente")
  );
}

async function validarCreditoFinserpay(payload: {
  serialImei: string;
  financierasDetalle: Array<{
    plataformaCredito: string;
    creditoAutorizado: string;
    valorCuota: string;
    numeroCuotas: number;
    frecuenciaCuota: string;
  }>;
}) {
  const financierasFinserpay = payload.financierasDetalle.filter((item) =>
    esFinserpay(item.plataformaCredito)
  );
  const validaFinserpaySeleccionado = financierasFinserpay.length > 0;

  if (!validaFinserpaySeleccionado && !isFinserpayConsultaConfigured()) {
    return null;
  }

  try {
    const creditoOficial = await obtenerCreditoFinserpayPorImei(
      payload.serialImei
    );

    if (!creditoOficial) {
      return null;
    }

    if (!validaFinserpaySeleccionado) {
      return `Este IMEI esta activo en FINSERPAY con credito ${formatMoneyValidation(
        creditoOficial.creditoAutorizado
      )}. Debes registrar la venta con financiera FINSERPAY.`;
    }

    const distinta = financierasFinserpay.find(
      (item) =>
        !monedaIgual(item.creditoAutorizado, creditoOficial.creditoAutorizado)
    );

    if (distinta) {
      return `El credito FINSERPAY del IMEI ${payload.serialImei} debe ser ${formatMoneyValidation(
        creditoOficial.creditoAutorizado
      )}. No coincide con el valor digitado por el asesor.`;
    }

    const valorCuotaOficial = creditoOficial.valorCuota;
    const cuotaDistinta =
      valorCuotaOficial !== null &&
      financierasFinserpay.find(
        (item) => !monedaIgual(item.valorCuota, valorCuotaOficial)
      );

    if (cuotaDistinta) {
      return `La cuota FINSERPAY del IMEI ${payload.serialImei} debe ser ${formatMoneyValidation(
        valorCuotaOficial
      )}.`;
    }

    const plazoDistinto =
      creditoOficial.numeroCuotas !== null &&
      financierasFinserpay.find(
        (item) => Number(item.numeroCuotas) !== creditoOficial.numeroCuotas
      );

    if (plazoDistinto) {
      return `El plazo FINSERPAY del IMEI ${payload.serialImei} debe ser ${creditoOficial.numeroCuotas} cuotas.`;
    }

    const frecuenciaDistinta =
      creditoOficial.frecuenciaCuota !== null &&
      financierasFinserpay.find(
        (item) =>
          textoNormalizado(item.frecuenciaCuota) !==
          creditoOficial.frecuenciaCuota
      );

    if (frecuenciaDistinta) {
      return `La frecuencia FINSERPAY del IMEI ${payload.serialImei} debe ser ${creditoOficial.frecuenciaCuota}.`;
    }

    return null;
  } catch (error) {
    if (!validaFinserpaySeleccionado) {
      return null;
    }

    if (error instanceof FinserpayConsultaConfigError) {
      return "No se puede validar FINSERPAY porque falta configurar FINSERPAYCONSULTA_URL y FINSERPAYCONSULTA_TOKEN en el servidor.";
    }

    if (esFinserpaySinCreditoVigente(error)) {
      return null;
    }

    return error instanceof Error
      ? error.message
      : "No se pudo validar el credito FINSERPAY del IMEI.";
  }
}

export async function GET(req: NextRequest) {
  try {
    const access = await requireVendor();

    if (!access.ok) {
      return access.response;
    }

    await ensureVendorProfilesSchema();

    const url = new URL(req.url);
    const id = Number(url.searchParams.get("id"));
    const buscar = normalizarTextoCorto(url.searchParams.get("buscar"));
    const scope = construirScopeRegistros(access.session);

    if ((Number.isInteger(id) && id > 0) || buscar) {
      if (!puedeGestionarRegistrosConsultados(access.session)) {
        return NextResponse.json(
          { error: "Solo supervisor o administrador pueden consultar registros guardados" },
          { status: 403 }
        );
      }
    }

    if (Number.isInteger(id) && id > 0) {
      const registro = await prisma.registroVendedorVenta.findFirst({
        where: {
          ...scope,
          id,
          eliminadoEn: null,
        },
        select: REGISTRO_DETALLE_SELECT,
      });

      if (!registro) {
        return NextResponse.json(
          { error: "Registro no encontrado" },
          { status: 404 }
        );
      }

      const [registroConCatalogo] = await enriquecerRegistrosConCatalogo([
        serializarRegistroDetalle(registro),
      ]);

      return NextResponse.json({
        ok: true,
        registro: registroConCatalogo,
      });
    }

    if (buscar) {
      const digits = buscar.replace(/\D/g, "");

      if (!digits) {
        return NextResponse.json(
          { error: "Debes buscar por IMEI o cedula" },
          { status: 400 }
        );
      }

      const resultados = await prisma.registroVendedorVenta.findMany({
        where: {
          ...scope,
          eliminadoEn: null,
          OR: [
            {
              documentoNumero: {
                contains: digits,
              },
            },
            {
              serialImei: {
                contains: digits,
              },
            },
          ],
        },
        select: REGISTRO_DETALLE_SELECT,
        orderBy: {
          createdAt: "desc",
        },
        take: 12,
      });

      const resultadosConCatalogo = await enriquecerRegistrosConCatalogo(
        resultados.map(serializarRegistroDetalle)
      );

      return NextResponse.json({
        ok: true,
        resultados: resultadosConCatalogo,
      });
    }

    const registros = await prisma.registroVendedorVenta.findMany({
      where: {
        ...scope,
        eliminadoEn: null,
      },
      select: REGISTRO_RESUMEN_SELECT,
      orderBy: {
        createdAt: "desc",
      },
      take: 12,
    });

    return NextResponse.json({
      ok: true,
      registros: registros.map(serializarRegistroResumen),
    });
  } catch (error) {
    console.error("ERROR GET REGISTROS VENDEDOR:", error);
    return NextResponse.json(
      { error: "Error cargando registros del vendedor" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const access = await requireVendor();

    if (!access.ok) {
      return access.response;
    }

    const administrador = esAdministradorCentral(access.session);
    const perfilOperativo = Boolean(access.session.perfilId &&
      (esPerfilRegistroVenta(access.session.perfilTipo) || esPerfilSupervisor(access.session.perfilTipo)));
    if (esRolAuditor(access.session.rolNombre) || esPerfilAuditor(access.session.perfilTipo) ||
        (!administrador && !perfilOperativo)) {
      return NextResponse.json(
        {
          error: "No tienes permiso para crear registros de venta con este perfil.",
        },
        { status: 403 }
      );
    }

    await ensureVendorProfilesSchema();

    const body = (await req.json()) as Record<string, unknown>;
    const modoManual = body.modoManual === true;
    const catalogo = await obtenerCatalogoPersonalVenta();
    const payload = validarPayload(
      body,
      catalogo.financieras.map((item) => item.nombre)
    );

    if ("error" in payload) {
      return NextResponse.json({ error: payload.error }, { status: 400 });
    }

    const esVendedor = esPerfilVendedor(access.session.perfilTipo);
    const jaladorClave = esVendedor ? claveNombrePersonalVenta(payload.data.jaladorNombre) : "";
    if (esVendedor && (await obtenerClavesJaladoresExcluidosParaVendedor()).has(jaladorClave)) {
      return NextResponse.json({ error: JALADOR_SOLO_INVENTARIO_ERROR }, { status: 403 });
    }

    const errorListaNegra = await validarDocumentoNoReportado(
      payload.data.documentoNumero,
      payload.data.plataformaCredito
    );

    if (errorListaNegra) {
      return NextResponse.json(errorListaNegra, { status: 400 });
    }

    const registroDuplicado = await buscarRegistroDuplicado({
      documentoNumero: payload.data.documentoNumero,
      serialImei: payload.data.serialImei,
    });

    if (registroDuplicado) {
      return responderRegistroDuplicado(registroDuplicado);
    }

    const sedeRegistro = await prisma.sede.findFirst({
      where: {
        nombre: {
          equals: payload.data.puntoVenta,
          mode: "insensitive",
        },
      },
      select: {
        id: true,
        nombre: true,
        soloInventarioPorCobrar: true,
      },
    });

    if (!sedeRegistro) {
      return NextResponse.json(
        { error: "Debes seleccionar un punto de venta valido" },
        { status: 400 }
      );
    }

    if (esVendedor && esSedeSoloInventarioParaVenta(sedeRegistro)) {
      return NextResponse.json({ error: PUNTO_VENTA_SOLO_INVENTARIO_ERROR }, { status: 403 });
    }

    const equipoValidado = await validarEquipoExistenteParaRegistro({
      serialImei: payload.data.serialImei,
      sedeId: sedeRegistro.id,
    });

    if ("error" in equipoValidado) {
      return NextResponse.json({ error: equipoValidado.error }, { status: 400 });
    }

    if (!modoManual) {
      const errorPayJoy = await validarCreditoPayJoy(payload.data);

      if (errorPayJoy) {
        return NextResponse.json({ error: errorPayJoy }, { status: 400 });
      }

      const errorFinserpay = await validarCreditoFinserpay(payload.data);

      if (errorFinserpay) {
        return NextResponse.json({ error: errorFinserpay }, { status: 400 });
      }
    }

    const perfilId = access.session.perfilId ?? null;
    const creado = await prisma.$transaction(async (tx) => {
      await validarSedesActivasOperacion(tx, [access.session.sedeId, sedeRegistro.id]);
      if (perfilId) await validarPerfilActivoOperacion(tx, perfilId);
      if (esVendedor) {
        const [sedeActual] = await tx.$queryRaw<Array<{ nombre: string; soloInventarioPorCobrar: boolean }>>`
          SELECT "nombre", "soloInventarioPorCobrar" FROM "Sede"
          WHERE "id" = ${sedeRegistro.id} FOR SHARE
        `;
        if (!sedeActual || esSedeSoloInventarioParaVenta(sedeActual)) return null;
        if ((await obtenerClavesJaladoresExcluidosParaVendedor(tx)).has(jaladorClave)) {
          return { error: JALADOR_SOLO_INVENTARIO_ERROR };
        }
      }
      return tx.registroVendedorVenta.create({
        data: {
          perfilVendedorId: perfilId,
          usuarioRegistroId: access.session.id,
          sedeId: sedeRegistro.id,
          ...payload.data,
          puntoVenta: sedeRegistro.nombre,
          referenciaEquipo: equipoValidado.equipo.referencia,
          tipoProducto: equipoValidado.equipo.tipoProducto,
          color: equipoValidado.equipo.color ?? payload.data.color ?? null,
          asesorNombre: administrador
            ? access.session.perfilNombre ?? access.session.nombre
            : payload.data.asesorNombre ??
            access.session.perfilNombre ??
            access.session.nombre,
        },
        select: {
          id: true,
        },
      });
    });

    if (!creado) {
      return NextResponse.json({ error: PUNTO_VENTA_SOLO_INVENTARIO_ERROR }, { status: 403 });
    }

    if ("error" in creado) {
      return NextResponse.json({ error: creado.error }, { status: 403 });
    }

    await syncVendorRewardSnapshotForSale(creado.id).catch((error) => {
      console.error("ERROR SYNC BOLSA GANANCIA:", error);
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Registro guardado correctamente",
    });
  } catch (error) {
    if (error instanceof EntidadOperativaInactivaError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("ERROR POST REGISTROS VENDEDOR:", error);
    return NextResponse.json(
      { error: "Error guardando el registro del vendedor" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const access = await requireVendor();

    if (!access.ok) {
      return access.response;
    }

    await ensureVendorProfilesSchema();

    const body = (await req.json()) as Record<string, unknown>;
    const id = Number(body.id);
    const modo = String(body.modo || "").trim().toUpperCase();

    if (!puedeGestionarRegistrosConsultados(access.session)) {
      return NextResponse.json(
        { error: "Solo supervisor o administrador pueden modificar o eliminar registros" },
        { status: 403 }
      );
    }

    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Registro invalido" }, { status: 400 });
    }

    if (modo !== "EDITAR" && modo !== "ELIMINAR") {
      return NextResponse.json(
        { error: "Accion no soportada en este modulo" },
        { status: 400 }
      );
    }

    const existente = await prisma.registroVendedorVenta.findFirst({
      where: {
        ...construirScopeRegistros(access.session),
        id,
        eliminadoEn: null,
      },
      select: {
        id: true,
        sedeId: true,
        jaladorNombre: true,
        asesorNombre: true,
        serialImei: true,
        estadoVentaRegistro: true,
        ventaIdRelacionada: true,
        siigoInvoiceAttempt: true,
        siigoInvoiceId: true,
        siigoCreditNoteId: true,
        numeroFactura: true,
        updatedAt: true,
      },
    });

    if (!existente) {
      return NextResponse.json(
        { error: "Registro no encontrado" },
        { status: 404 }
      );
    }

    if (["ANULADA", "ELIMINANDO"].includes(String(existente.estadoVentaRegistro).toUpperCase())) {
      return NextResponse.json({ error: "El registro conserva la eliminación de la venta y es de solo lectura." }, { status: 409 });
    }
    const registroConvertido =
      existente.ventaIdRelacionada ||
      String(existente.estadoVentaRegistro || "").trim().toUpperCase() ===
        "CONVERTIDO_EN_VENTA";

    if (existente.siigoInvoiceAttempt || existente.siigoInvoiceId || existente.siigoCreditNoteId || existente.numeroFactura) {
      return NextResponse.json({ error: "El registro ya tiene un documento o intento de emisión y es de solo lectura." }, { status: 409 });
    }
    const protegido = { id, updatedAt: existente.updatedAt, eliminadoEn: null, ventaIdRelacionada: existente.ventaIdRelacionada };
    if (modo === "ELIMINAR") {
      if (registroConvertido) {
        return NextResponse.json(
          {
            error:
              "Este registro ya fue convertido en venta y no se puede eliminar desde el registro del asesor",
          },
          { status: 400 }
        );
      }

      if (
        esRolAuditor(access.session.rolNombre) ||
        esPerfilAuditor(access.session.perfilTipo)
      ) {
        return NextResponse.json(
          { error: "El rol AUDITOR no puede eliminar registros" },
          { status: 403 }
        );
      }

      await prisma.registroVendedorVenta.update({
        where: protegido,
        data: {
          eliminadoEn: new Date(),
          eliminadoPor:
            access.session.perfilNombre ??
            access.session.nombre ??
            "Usuario desconocido",
        },
      });

      return NextResponse.json({
        ok: true,
        mensaje: "Registro eliminado correctamente",
      });
    }

    const puedeEditarConvertido =
      esRolAdministrativo(access.session.rolNombre) ||
      esPerfilAdministrativo(access.session.perfilTipo);

    if (registroConvertido) {
      if (!puedeEditarConvertido) {
        return NextResponse.json(
          {
            error:
              "Este registro ya fue convertido en venta y solo el administrador o auditor puede corregir datos basicos",
          },
          { status: 400 }
        );
      }

      const payloadBasico = validarPayloadBasicoConvertido(body);

      if ("error" in payloadBasico) {
        return NextResponse.json({ error: payloadBasico.error }, { status: 400 });
      }

      const registroDuplicado = await buscarRegistroDuplicado({
        documentoNumero: payloadBasico.data.documentoNumero,
        serialImei: existente.serialImei,
        excluirId: id,
      });

      if (registroDuplicado) {
        return responderRegistroDuplicado(registroDuplicado);
      }

      const actualizado = await prisma.$transaction(async tx => {
        const [fiscal] = await tx.$queryRaw<{ ventaId: number }[]>`
          SELECT "ventaId" FROM "VentaFiscal" WHERE "registroId" = ${id} AND "ventaId" = ${existente.ventaIdRelacionada}
        `;
        if (!fiscal) return null;
        const registro = await tx.registroVendedorVenta.update({
          where: protegido,
          data: payloadBasico.data,
          select: REGISTRO_DETALLE_SELECT,
        });
        await tx.$executeRaw`
          INSERT INTO "SiigoEventoFiscal" ("clave","autor","accion","detalle")
          VALUES (${"CONECTAMOSFVV" + fiscal.ventaId}, ${access.session.usuario}, 'CORRECCION_CLIENTE',
            jsonb_build_object('registroId', ${id}::int, 'origen', 'vendedor'))
        `;
        return registro;
      });
      if (!actualizado) return NextResponse.json({ error: "El registro histórico es de solo lectura." }, { status: 409 });

      return NextResponse.json({
        ok: true,
        mensaje: "Datos basicos del registro actualizados correctamente",
        registro: serializarRegistroDetalle(actualizado),
      });
    }

    const catalogo = await obtenerCatalogoPersonalVenta();
    const payload = validarPayload(
      body,
      catalogo.financieras.map((item) => item.nombre)
    );

    if ("error" in payload) {
      return NextResponse.json({ error: payload.error }, { status: 400 });
    }

    if (esPerfilVendedor(access.session.perfilTipo)) {
      const jaladorClave = claveNombrePersonalVenta(payload.data.jaladorNombre);
      if (jaladorClave !== claveNombrePersonalVenta(existente.jaladorNombre) &&
          (await obtenerClavesJaladoresExcluidosParaVendedor()).has(jaladorClave)) {
        return NextResponse.json({ error: JALADOR_SOLO_INVENTARIO_ERROR }, { status: 403 });
      }
    }

    const errorListaNegra = await validarDocumentoNoReportado(
      payload.data.documentoNumero,
      payload.data.plataformaCredito
    );

    if (errorListaNegra) {
      return NextResponse.json(errorListaNegra, { status: 400 });
    }

    const registroDuplicado = await buscarRegistroDuplicado({
      documentoNumero: payload.data.documentoNumero,
      serialImei: payload.data.serialImei,
      excluirId: id,
    });

    if (registroDuplicado) {
      return responderRegistroDuplicado(registroDuplicado);
    }

    const sedeRegistro = await prisma.sede.findFirst({
      where: {
        nombre: {
          equals: payload.data.puntoVenta,
          mode: "insensitive",
        },
      },
      select: {
        id: true,
        nombre: true,
        soloInventarioPorCobrar: true,
      },
    });

    if (!sedeRegistro) {
      return NextResponse.json(
        { error: "Debes seleccionar un punto de venta valido" },
        { status: 400 }
      );
    }

    if (esPerfilVendedor(access.session.perfilTipo) && sedeRegistro.id !== existente.sedeId && esSedeSoloInventarioParaVenta(sedeRegistro)) {
      return NextResponse.json({ error: PUNTO_VENTA_SOLO_INVENTARIO_ERROR }, { status: 403 });
    }

    const equipoValidado = await validarEquipoExistenteParaRegistro({
      serialImei: payload.data.serialImei,
      sedeId: sedeRegistro.id,
    });

    if ("error" in equipoValidado) {
      return NextResponse.json({ error: equipoValidado.error }, { status: 400 });
    }

    const errorPayJoy = await validarCreditoPayJoy(payload.data);

    if (errorPayJoy) {
      return NextResponse.json({ error: errorPayJoy }, { status: 400 });
    }

    const errorFinserpay = await validarCreditoFinserpay(payload.data);

    if (errorFinserpay) {
      return NextResponse.json({ error: errorFinserpay }, { status: 400 });
    }

    const actualizado = await prisma.registroVendedorVenta.update({
      where: protegido,
      data: {
        sedeId: sedeRegistro.id,
        ...payload.data,
        puntoVenta: sedeRegistro.nombre,
        referenciaEquipo: equipoValidado.equipo.referencia,
        tipoProducto: equipoValidado.equipo.tipoProducto,
        color: equipoValidado.equipo.color ?? payload.data.color ?? null,
        asesorNombre:
          payload.data.asesorNombre ??
          existente.asesorNombre ??
          access.session.perfilNombre ??
          access.session.nombre,
      },
      select: REGISTRO_DETALLE_SELECT,
    });

    await syncVendorRewardSnapshotForSale(id).catch((error) => {
      console.error("ERROR RESYNC BOLSA GANANCIA:", error);
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Registro actualizado correctamente",
      registro: serializarRegistroDetalle(actualizado),
    });
  } catch (error) {
    console.error("ERROR PATCH REGISTROS VENDEDOR:", error);
    return NextResponse.json(
      { error: "Error actualizando el registro del vendedor" },
      { status: 500 }
    );
  }
}
