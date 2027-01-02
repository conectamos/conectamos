import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { auditarSiigo } from "@/lib/siigo-fiscal";
import { motivoPausaVenta, type LineaFiscal, type VentaFiscal } from "@/lib/iva";
import { completarIphoneVentasPendientes } from "@/lib/iva-pausa-emision";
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

    const fiscales = await prisma.$queryRaw<(Pick<VentaFiscal, "ventaId" | "registroId" | "pausaFacturacion" | "contado" | "total" | "facturacion" | "esIphone"> &
      { lineas: LineaFiscal[]; plataformaCredito: string | null })[]>`
      SELECT f."ventaId", f."registroId", (f."detalle"->>'esIphone')::boolean AS "esIphone",
             f."detalle"->'lineas' AS "lineas", f."detalle"->'facturacion' AS "facturacion",
             r."plataformaCredito", f.total::float8, (f."detalle"->>'contado')::boolean AS contado,
             f."detalle"->>'pausaFacturacion' AS "pausaFacturacion" FROM "VentaFiscal" f
      JOIN "RegistroVendedorVenta" r ON r."id" = f."registroId" AND f."ventaId" = r."ventaIdRelacionada"
      WHERE r."eliminadoEn" IS NULL
    `;
    const idsPendientes = new Set(registros.filter(r => !r.numeroFactura && !r.siigoInvoiceId && !r.siigoCreditNoteId).map(r => r.id));
    const pendientes = await completarIphoneVentasPendientes(prisma, fiscales.filter(fila => idsPendientes.has(fila.registroId)));
    const porVenta = new Map(pendientes.map(fila => [fila.ventaId, fila]));
    const porRegistro = new Map(fiscales.map(original => {
      const fila = porVenta.get(original.ventaId) ?? original;
      return [
      fila.registroId, {
        pausaFacturacion: motivoPausaVenta(fila, fila.plataformaCredito),
        facturacion: fila.facturacion ? {
          totalVenta: fila.total, totalFactura: fila.facturacion.total,
          inicialPendiente: fila.facturacion.pendienteInicial,
        } : null,
        fiscal: (fila.facturacion?.lineas ?? fila.lineas).map(({ regla, descripcion, base, iva, total, descuento }) => ({
          porcentaje: regla.porcentaje, tratamiento: regla.tratamiento, descripcion, base, iva, total, descuento,
        })),
      },
      ] as const;
    }));
    return NextResponse.json({
      ok: true,
      registros: registros.map((r) => {
        const detalle = porRegistro.get(r.id);
        return {
          ...serializarRegistro(r), fiscal: detalle?.fiscal ?? null,
          facturacion: detalle?.facturacion ?? null,
          pausaFacturacion: r.numeroFactura || r.siigoInvoiceId || r.siigoCreditNoteId
            ? null : detalle?.pausaFacturacion ?? null,
        };
      }),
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
        plataformaCredito: true,
        estadoVentaRegistro: true,
        ventaIdRelacionada: true,
        financierasDetalle: true,
        siigoInvoiceId: true,
        siigoCreditNoteId: true,
        siigoInvoiceAttempt: true,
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

    const registroConvertido = esRegistroConvertidoParaFacturar(existente);
    if (["ANULADA", "ELIMINANDO"].includes(String(existente.estadoVentaRegistro).toUpperCase())) {
      return NextResponse.json({ error: "El registro conserva la eliminación de la venta y es de solo lectura." }, { status: 409 });
    }

    if (modo === "LIBERAR_SIIGO" || modo === "QUITAR_FACTURA_BORRADA" ||
        existente.siigoInvoiceId || existente.numeroFactura || existente.siigoCreditNoteId ||
        (registroConvertido && (modo === "ELIMINAR" || existente.siigoInvoiceAttempt > 0))) {
      return NextResponse.json({ error: "Los documentos e intentos de emisión se conservan para conciliación." }, { status: 409 });
    }
    const fiscal = registroConvertido
      ? (await prisma.$queryRaw<Pick<VentaFiscal, "ventaId" | "pausaFacturacion" | "contado" | "total" | "esIphone">[]>`
          SELECT "ventaId", "total"::float8, ("detalle"->>'contado')::boolean AS contado,
                 ("detalle"->>'esIphone')::boolean AS "esIphone",
                 "detalle"->>'pausaFacturacion' AS "pausaFacturacion"
          FROM "VentaFiscal" WHERE "registroId" = ${id} AND "ventaId" = ${existente.ventaIdRelacionada}
        `)[0]
      : null;
    if (registroConvertido && !fiscal) {
      return NextResponse.json({ error: "El registro histórico es de solo lectura." }, { status: 409 });
    }
    const [pendiente] = fiscal ? await completarIphoneVentasPendientes(prisma, [fiscal]) : [];
    const motivo = pendiente && motivoPausaVenta(pendiente, existente.plataformaCredito);
    if (numeroFactura && motivo) {
      return NextResponse.json({ error: "Factura en pausa. " + motivo + "." }, { status: 409 });
    }
    const protegido = { id, updatedAt: existente.updatedAt, numeroFactura: null, siigoInvoiceId: null, siigoCreditNoteId: null };

    if (modo === "ELIMINAR") {
      if (esRolAuditor(access.session.rolNombre)) {
        return NextResponse.json(
          { error: "El rol AUDITOR no puede eliminar registros" },
          { status: 403 }
        );
      }

      await prisma.registroVendedorVenta.update({
        where: protegido,
        data: {
          eliminadoEn: new Date(),
          eliminadoPor: access.session.perfilNombre ?? access.session.nombre,
        },
      });

      return NextResponse.json({
        ok: true,
        mensaje: "Registro eliminado correctamente",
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
        if (numeroFactura || estadoFacturacion !== "PENDIENTE") {
          return NextResponse.json({ error: "Este formulario solo permite corregir datos de cliente." }, { status: 409 });
        }
        const actualizado = await prisma.$transaction(async tx => {
          const registro = await tx.registroVendedorVenta.update({
            where: protegido,
            data: {
              tipoDocumento,
              documentoNumero,
              clienteNombre,
              correo,
              whatsapp,
              direccion,
              barrio,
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
          await auditarSiigo(tx, "CONECTAMOSFVV" + existente.ventaIdRelacionada, access.session.usuario,
            "CORRECCION_CLIENTE", { registroId: id, origen: "facturador" });
          return registro;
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
        where: protegido,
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

    const actualizado = await prisma.$transaction(async (tx) => {
      const registro = await tx.registroVendedorVenta.update({
        where: protegido,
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
      await auditarSiigo(tx, `CONECTAMOSFVV${existente.ventaIdRelacionada}`, access.session.usuario,
        "FACTURA_MANUAL", { registroId: id, ventaId: existente.ventaIdRelacionada, numeroFactura });
      return registro;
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
