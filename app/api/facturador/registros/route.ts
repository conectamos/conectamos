import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import {
  esRolAuditor,
  esRolAdministrativo,
  esPerfilAdministrativo,
  puedeAccederPanelFacturador,
} from "@/lib/access-control";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import { buscarEquipoRegistroVentaPorImei } from "@/lib/vendor-sale-inventory";
import { obtenerCatalogoPersonalVenta } from "@/lib/ventas-personal";
import {
  financieraRequiereInicial,
  normalizarCorreoRegistro,
  normalizarImei,
  normalizarMoneda,
  normalizarPlataformaCredito,
  normalizarTextoCorto,
  normalizarTextoLargo,
  normalizarTipoDocumentoCliente,
  normalizarWhatsappRegistro,
  obtenerErrorCorreoRegistro,
} from "@/lib/vendor-sale-records";

const ESTADOS_FACTURACION = [
  "PENDIENTE",
  "FACTURADO",
  "NOTA_CREDITO",
] as const;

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

function normalizarEstadoFacturacion(valor: unknown) {
  const estado = String(valor || "").trim().toUpperCase();

  return ESTADOS_FACTURACION.includes(
    estado as (typeof ESTADOS_FACTURACION)[number]
  )
    ? estado
    : null;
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

function normalizarFinancierasEdicion(
  valor: unknown,
  plataformasPermitidas: string[]
) {
  if (!Array.isArray(valor) || valor.length === 0) {
    return { error: "Debes conservar al menos una financiera" as const };
  }

  if (plataformasPermitidas.length === 0) {
    return {
      error: "No hay financieras creadas en el catalogo comercial" as const,
    };
  }

  const financieras: Array<{
    plataformaCredito: string;
    creditoAutorizado: string;
    cuotaInicial: string | null;
  }> = [];

  for (let index = 0; index < valor.length; index += 1) {
    const item = valor[index];

    if (!item || typeof item !== "object") {
      continue;
    }

    const row = item as Record<string, unknown>;
    const plataformaCredito = normalizarPlataformaCredito(
      row.plataformaCredito,
      plataformasPermitidas
    );
    const creditoAutorizado = normalizarMoneda(row.creditoAutorizado);
    const cuotaInicial = normalizarMoneda(row.cuotaInicial);

    if (!plataformaCredito) {
      return { error: "Selecciona una financiera valida" as const };
    }

    if (!creditoAutorizado) {
      return { error: "Debes registrar el credito autorizado" as const };
    }

    const requiereInicial =
      financieraRequiereInicial(index) || cuotaInicial !== null;

    if (requiereInicial && cuotaInicial === null) {
      return { error: "Debes registrar la inicial" as const };
    }

    financieras.push({
      plataformaCredito,
      creditoAutorizado,
      cuotaInicial,
    });
  }

  if (financieras.length === 0) {
    return { error: "Debes conservar al menos una financiera" as const };
  }

  return {
    data: financieras,
  };
}

export async function GET() {
  try {
    const access = await requireFacturador();

    if (!access.ok) {
      return access.response;
    }

    await ensureVendorProfilesSchema();

    const registros = await prisma.registroVendedorVenta.findMany({
      where: {
        eliminadoEn: null,
      },
      select: {
        id: true,
        createdAt: true,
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
        estadoVentaRegistro: true,
        ventaIdRelacionada: true,
        financierasDetalle: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return NextResponse.json({
      ok: true,
      registros: registros.map(serializarRegistro),
    });
  } catch (error) {
    console.error("ERROR GET REGISTROS FACTURADOR:", error);
    return NextResponse.json(
      { error: "Error cargando registros para facturacion" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const access = await requireFacturador();

    if (!access.ok) {
      return access.response;
    }

    await ensureVendorProfilesSchema();

    const body = (await req.json()) as Record<string, unknown>;
    const id = Number(body.id);
    const modo = String(body.modo ?? "").trim().toUpperCase();
    const numeroFactura =
      Object.prototype.hasOwnProperty.call(body, "numeroFactura")
        ? normalizarTextoCorto(body.numeroFactura)
        : undefined;

    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Registro invalido" }, { status: 400 });
    }

    if (
      modo !== "EDITAR" &&
      modo !== "ELIMINAR" &&
      modo !== "LIBERAR_SIIGO" &&
      modo !== "QUITAR_FACTURA_BORRADA" &&
      !numeroFactura
    ) {
      return NextResponse.json(
        { error: "Debes ingresar el numero de factura" },
        { status: 400 }
      );
    }

    const existente = await prisma.registroVendedorVenta.findFirst({
      where: {
        id,
        eliminadoEn: null,
      },
      select: {
        id: true,
        sedeId: true,
        tipoDocumento: true,
        estadoVentaRegistro: true,
        ventaIdRelacionada: true,
        financierasDetalle: true,
        siigoInvoiceId: true,
        siigoCreditNoteId: true,
      },
    });

    if (!existente) {
      return NextResponse.json(
        { error: "Registro no encontrado" },
        { status: 404 }
      );
    }

    const registroConvertido = esRegistroConvertidoParaFacturar(existente);

    if (modo === "ELIMINAR") {
      if (esRolAuditor(access.session.rolNombre)) {
        return NextResponse.json(
          { error: "El rol AUDITOR no puede eliminar registros" },
          { status: 403 }
        );
      }

      const puedeEliminarSoloDelPanel =
        registroConvertido &&
        Boolean(existente.siigoCreditNoteId) &&
        !existente.siigoInvoiceId;

      if (registroConvertido && !puedeEliminarSoloDelPanel) {
        return NextResponse.json(
          {
            error:
              "Este registro ya fue convertido en venta. Elimina la venta para generar la nota credito cuando corresponda.",
          },
          { status: 400 }
        );
      }

      await prisma.registroVendedorVenta.update({
        where: { id },
        data: {
          eliminadoEn: new Date(),
          eliminadoPor: access.session.perfilNombre ?? access.session.nombre,
        },
      });

      return NextResponse.json({
        ok: true,
        mensaje: puedeEliminarSoloDelPanel
          ? "Registro quitado del panel sin afectar la venta"
          : "Registro eliminado correctamente",
      });
    }

    if (modo === "LIBERAR_SIIGO" || modo === "QUITAR_FACTURA_BORRADA") {
      const puedeLiberar =
        esRolAdministrativo(access.session.rolNombre) ||
        esPerfilAdministrativo(access.session.perfilTipo);

      if (!puedeLiberar) {
        return NextResponse.json(
          {
            error:
              "Solo un administrador puede liberar una factura Siigo borrada",
          },
          { status: 403 }
        );
      }

      if (!registroConvertido) {
        return NextResponse.json(
          {
            error:
              "Solo se puede liberar Siigo en registros convertidos en venta",
          },
          { status: 400 }
        );
      }

      if (!existente.siigoInvoiceId) {
        return NextResponse.json(
          { error: "Este registro no tiene factura Siigo para liberar" },
          { status: 400 }
        );
      }

      if (existente.siigoCreditNoteId) {
        return NextResponse.json(
          {
            error:
              "Este registro ya tiene nota credito en Siigo y no se puede liberar",
          },
          { status: 400 }
        );
      }

      const actualizado = await prisma.registroVendedorVenta.update({
        where: { id },
        data: {
          numeroFactura: null,
          estadoFacturacion: "PENDIENTE",
          siigoInvoiceId: null,
          siigoInvoiceName: null,
          siigoInvoiceStatus: null,
          siigoInvoiceUrl: null,
          siigoInvoiceError: null,
          siigoInvoiceCreatedAt: null,
          siigoInvoiceAttempt: {
            increment: 1,
          },
          siigoCreditNoteError: null,
        },
        select: {
          id: true,
          createdAt: true,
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
          estadoVentaRegistro: true,
          ventaIdRelacionada: true,
          financierasDetalle: true,
        },
      });

      return NextResponse.json({
        ok: true,
        mensaje: "Factura borrada quitada de Conectamos",
        registro: serializarRegistro(actualizado),
      });
    }

    if (modo !== "EDITAR" && !registroConvertido) {
      return NextResponse.json(
        {
          error:
            "Este registro aun no esta convertido en venta. No se puede facturar antes de convertirlo.",
        },
        { status: 400 }
      );
    }

    if (modo === "EDITAR") {
      const puedeEditarConvertido =
        esRolAdministrativo(access.session.rolNombre) ||
        esPerfilAdministrativo(access.session.perfilTipo);

      if (registroConvertido && !puedeEditarConvertido) {
        return NextResponse.json(
          {
            error:
              "Este registro ya fue convertido en venta y no se puede editar desde facturacion",
          },
          { status: 400 }
        );
      }

      const tipoDocumento =
        normalizarTipoDocumentoCliente(body.tipoDocumento) ||
        normalizarTipoDocumentoCliente(existente.tipoDocumento);
      const documentoNumero = normalizarTextoCorto(body.documentoNumero);
      const clienteNombre = normalizarTextoCorto(body.clienteNombre);
      const correoTexto = normalizarTextoCorto(body.correo);
      const correo = normalizarCorreoRegistro(body.correo);
      const whatsappTexto = String(body.whatsapp || "").replace(/\D/g, "").trim();
      const whatsapp = normalizarWhatsappRegistro(body.whatsapp);
      const direccion = normalizarTextoLargo(body.direccion);
      const barrio = normalizarTextoCorto(body.barrio);
      const estadoFacturacion = normalizarEstadoFacturacion(body.estadoFacturacion);

      if (!tipoDocumento) {
        return NextResponse.json(
          { error: "Debes seleccionar un tipo de identificacion valido" },
          { status: 400 }
        );
      }

      if (!documentoNumero) {
        return NextResponse.json(
          { error: "Debes ingresar el numero de cedula" },
          { status: 400 }
        );
      }

      if (!clienteNombre) {
        return NextResponse.json(
          { error: "Debes ingresar el nombre completo" },
          { status: 400 }
        );
      }

      if (!correoTexto) {
        return NextResponse.json(
          { error: "Debes ingresar el correo electronico" },
          { status: 400 }
        );
      }

      if (!correo) {
        return NextResponse.json(
          {
            error:
              obtenerErrorCorreoRegistro(body.correo) ||
              "El correo no es valido",
          },
          { status: 400 }
        );
      }

      if (!whatsappTexto) {
        return NextResponse.json(
          { error: "Debes ingresar el WhatsApp" },
          { status: 400 }
        );
      }

      if (!whatsapp) {
        return NextResponse.json(
          { error: "El WhatsApp debe tener 10 digitos" },
          { status: 400 }
        );
      }

      if (!direccion) {
        return NextResponse.json(
          { error: "Debes ingresar la direccion" },
          { status: 400 }
        );
      }

      if (!barrio) {
        return NextResponse.json(
          { error: "Debes ingresar el barrio" },
          { status: 400 }
        );
      }

      if (!estadoFacturacion) {
        return NextResponse.json(
          { error: "Debes seleccionar un estado valido" },
          { status: 400 }
        );
      }

      if (
        (estadoFacturacion === "FACTURADO" ||
          estadoFacturacion === "NOTA_CREDITO") &&
        !numeroFactura
      ) {
        return NextResponse.json(
          { error: "Debes conservar el numero de factura para ese estado" },
          { status: 400 }
        );
      }

      if (
        !registroConvertido &&
        (numeroFactura ||
          estadoFacturacion === "FACTURADO" ||
          estadoFacturacion === "NOTA_CREDITO")
      ) {
        return NextResponse.json(
          {
            error:
              "Este registro aun no esta convertido en venta. No se puede facturar antes de convertirlo.",
          },
          { status: 400 }
        );
      }

      if (registroConvertido) {
        const actualizado = await prisma.registroVendedorVenta.update({
          where: { id },
          data: {
            tipoDocumento,
            documentoNumero,
            clienteNombre,
            correo,
            whatsapp,
            direccion,
            barrio,
            numeroFactura: numeroFactura ?? null,
            estadoFacturacion,
            siigoInvoiceError: numeroFactura ? null : undefined,
            siigoCreditNoteError: numeroFactura ? null : undefined,
          },
          select: {
            id: true,
            createdAt: true,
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
            siigoInvoiceId: true,
            siigoInvoiceName: true,
            siigoInvoiceStatus: true,
            siigoInvoiceUrl: true,
            siigoInvoiceError: true,
            siigoInvoiceCreatedAt: true,
            siigoOmitidaPorPausa: true,
            siigoCreditNoteId: true,
            siigoCreditNoteName: true,
            siigoCreditNoteStatus: true,
            siigoCreditNoteUrl: true,
            siigoCreditNoteError: true,
            siigoCreditNoteCreatedAt: true,
            estadoVentaRegistro: true,
            ventaIdRelacionada: true,
            financierasDetalle: true,
          },
        });

        return NextResponse.json({
          ok: true,
          mensaje: "Datos basicos actualizados correctamente",
          registro: serializarRegistro(actualizado),
        });
      }

      const catalogo = await obtenerCatalogoPersonalVenta();
      const referenciaEquipo = normalizarTextoCorto(body.referenciaEquipo);
      const serialImei = normalizarImei(body.serialImei);
      const financierasDetalle = normalizarFinancierasEdicion(
        body.financierasDetalle,
        catalogo.financieras.map((item) => item.nombre)
      );

      if (!referenciaEquipo) {
        return NextResponse.json(
          { error: "Debes ingresar la referencia" },
          { status: 400 }
        );
      }

      if (!serialImei) {
        return NextResponse.json(
          { error: "El IMEI debe tener 15 digitos" },
          { status: 400 }
        );
      }

      if ("error" in financierasDetalle) {
        return NextResponse.json(
          { error: financierasDetalle.error },
          { status: 400 }
        );
      }

      const equipo = await buscarEquipoRegistroVentaPorImei(
        serialImei,
        existente.sedeId
      );

      if (!equipo) {
        return NextResponse.json(
          {
            error:
              "El IMEI debe existir en una sede o en Bodega Principal",
          },
          { status: 400 }
        );
      }

      const financierasPrevias = Array.isArray(existente.financierasDetalle)
        ? existente.financierasDetalle
        : [];
      const financierasActualizadas = financierasDetalle.data.map((item, index) => {
        const previa =
          typeof financierasPrevias[index] === "object" && financierasPrevias[index]
            ? (financierasPrevias[index] as Record<string, unknown>)
            : {};

        return {
          ...previa,
          plataformaCredito: item.plataformaCredito,
          creditoAutorizado: item.creditoAutorizado,
          cuotaInicial: item.cuotaInicial,
        };
      });
      const primeraFinanciera = financierasActualizadas[0];
      const segundaFinanciera = financierasActualizadas[1] ?? null;

      const actualizado = await prisma.registroVendedorVenta.update({
        where: { id },
        data: {
          tipoDocumento,
          documentoNumero,
          clienteNombre,
          correo,
          whatsapp,
          direccion,
          barrio,
          referenciaEquipo,
          serialImei,
          tipoProducto: equipo.tipoProducto,
          numeroFactura: numeroFactura ?? null,
          estadoFacturacion,
          siigoInvoiceError: numeroFactura ? null : undefined,
          siigoCreditNoteError: numeroFactura ? null : undefined,
          financierasDetalle: financierasActualizadas,
          plataformaCredito: String(primeraFinanciera?.plataformaCredito ?? ""),
          creditoAutorizado: String(primeraFinanciera?.creditoAutorizado ?? "0"),
          cuotaInicial: String(primeraFinanciera?.cuotaInicial ?? "0"),
          medioPago1Valor: String(primeraFinanciera?.cuotaInicial ?? "0"),
          medioPago2Valor: segundaFinanciera?.cuotaInicial
            ? String(segundaFinanciera.cuotaInicial)
            : null,
        },
        select: {
          id: true,
          createdAt: true,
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
          siigoInvoiceId: true,
          siigoInvoiceName: true,
          siigoInvoiceStatus: true,
          siigoInvoiceUrl: true,
          siigoInvoiceError: true,
          siigoInvoiceCreatedAt: true,
          siigoOmitidaPorPausa: true,
          siigoCreditNoteId: true,
          siigoCreditNoteName: true,
          siigoCreditNoteStatus: true,
          siigoCreditNoteUrl: true,
          siigoCreditNoteError: true,
          siigoCreditNoteCreatedAt: true,
          estadoVentaRegistro: true,
          ventaIdRelacionada: true,
          financierasDetalle: true,
        },
      });

      return NextResponse.json({
        ok: true,
        mensaje: "Registro actualizado correctamente",
        registro: serializarRegistro(actualizado),
      });
    }

    const actualizado = await prisma.registroVendedorVenta.update({
      where: { id },
      data: {
        numeroFactura,
        estadoFacturacion: "FACTURADO",
        siigoInvoiceError: null,
      },
      select: {
        id: true,
        createdAt: true,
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
        siigoInvoiceId: true,
        siigoInvoiceName: true,
        siigoInvoiceStatus: true,
        siigoInvoiceUrl: true,
        siigoInvoiceError: true,
        siigoInvoiceCreatedAt: true,
        siigoOmitidaPorPausa: true,
        siigoCreditNoteId: true,
        siigoCreditNoteName: true,
        siigoCreditNoteStatus: true,
        siigoCreditNoteUrl: true,
        siigoCreditNoteError: true,
        siigoCreditNoteCreatedAt: true,
        estadoVentaRegistro: true,
        ventaIdRelacionada: true,
        financierasDetalle: true,
      },
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Numero de factura actualizado",
      registro: serializarRegistro(actualizado),
    });
  } catch (error) {
    console.error("ERROR PATCH REGISTROS FACTURADOR:", error);
    return NextResponse.json(
      { error: "Error actualizando numero de factura" },
      { status: 500 }
    );
  }
}
