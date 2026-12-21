import { NextResponse } from "next/server";
import { puedeGestionarBodegaIphone } from "@/lib/bodega-iphone-access";
import { obtenerTrasladoIphonePorInventario, obtenerTrasladosIphone } from "@/lib/bodega-iphone-data";
import { NOMBRE_BODEGA_IPHONE } from "@/lib/bodega-iphone-logistica";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { esRolBodega, puedeAccederModulosOperativos } from "@/lib/access-control";
import {
  ESTADO_INVENTARIO_PRESTAMO,
  ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR,
  esDeudaEntreSedes,
  esDeudaProveedor,
  esEstadoDeuda,
  esProveedorFinser,
  esEstadoInventarioPrestamo,
  esRegistroDestinoBloqueanteParaPrestamo,
  etiquetaSedeAcreedora,
  NOMBRE_SEDE_BODEGA,
} from "@/lib/prestamos";
import { esSedeVentas } from "@/lib/sedes";
import { EntidadOperativaInactivaError, validarSedesActivasOperacion } from "@/lib/active-operational-entities";

function parseSedeId(value: string | null) {
  const sedeId = Number(value);
  return Number.isInteger(sedeId) && sedeId > 0 ? sedeId : null;
}

function esPrestamoActivo(estado: string | null | undefined) {
  const normalizado = String(estado || "").trim().toUpperCase();
  return (
    normalizado === "APROBADO" ||
    normalizado === "PAGO_PENDIENTE_APROBACION" ||
    normalizado === "DEVOLUCION_PENDIENTE"
  );
}

function dividirEnLotes<T>(items: T[], tamanoLote: number) {
  const lotes: T[][] = [];

  for (let index = 0; index < items.length; index += tamanoLote) {
    lotes.push(items.slice(index, index + tamanoLote));
  }

  return lotes;
}

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no tiene acceso a prestamos" },
        { status: 403 }
      );
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());
    const requestUrl = new URL(req.url);
    const sedeIdFiltro = parseSedeId(requestUrl.searchParams.get("sedeId"));
    const sedeBodegaPrincipal = await prisma.sede.findFirst({
      where: {
        nombre: {
          equals: NOMBRE_SEDE_BODEGA,
          mode: "insensitive",
        },
      },
      select: {
        id: true,
        nombre: true,
      },
    });
    const sedeBodegaId = sedeBodegaPrincipal?.id ?? -1;

    const esBodega = esRolBodega(user.rolNombre);
    if (esBodega && sedeBodegaId <= 0) {
      return NextResponse.json({ error: "Bodega principal no configurada" }, { status: 403 });
    }
    const where = esBodega
      ? {
          AND: [
            { OR: [{ sedeOrigenId: sedeBodegaId }, { sedeDestinoId: sedeBodegaId }] },
            ...(sedeIdFiltro ? [{ OR: [{ sedeOrigenId: sedeIdFiltro }, { sedeDestinoId: sedeIdFiltro }] }] : []),
          ],
        }
      : esAdmin
      ? sedeIdFiltro
        ? {
            OR: [{ sedeOrigenId: sedeIdFiltro }, { sedeDestinoId: sedeIdFiltro }],
          }
        : {}
      : {
          OR: [{ sedeOrigenId: user.sedeId }, { sedeDestinoId: user.sedeId }],
        };

    const prestamosConsultados = await prisma.prestamoSede.findMany({
      where,
      orderBy: { id: "desc" },
    });
    const trasladosIphone = new Map((await obtenerTrasladosIphone(prisma, prestamosConsultados.map(prestamo => prestamo.id)))
      .map(traslado => [traslado.prestamoId, traslado]));
    const prestamosCrudos = prestamosConsultados.filter(prestamo => !trasladosIphone.has(prestamo.id) ||
      (!esBodega && (puedeGestionarBodegaIphone(user) || prestamo.sedeDestinoId === user.sedeId)));

    const imeisRelacionados = Array.from(
      new Set(prestamosCrudos.map((prestamo) => prestamo.imei).filter(Boolean))
    );
    const sedeIdsRelacionados = Array.from(
      new Set(
        prestamosCrudos
          .flatMap((prestamo) => [
            prestamo.sedeDestinoId,
            prestamo.sedeOrigenId,
          ])
          .filter((sedeId) => Number.isInteger(sedeId) && sedeId > 0)
      )
    );

    const inventarioRelacionado =
      imeisRelacionados.length > 0 && sedeIdsRelacionados.length > 0
        ? (
            await Promise.all(
              dividirEnLotes(imeisRelacionados, 800).map((imeisLote) =>
                prisma.inventarioSede.findMany({
                  where: {
                    imei: {
                      in: imeisLote,
                    },
                    sedeId: {
                      in: sedeIdsRelacionados,
                    },
                  },
                  select: {
                    id: true,
                    imei: true,
                    sedeId: true,
                    deboA: true,
                    estadoFinanciero: true,
                    estadoActual: true,
                    origen: true,
                    inventarioPrincipalId: true,
                  },
                })
              )
            )
          ).flat()
        : [];

    const inventarioPorSede = new Map(
      inventarioRelacionado.map((item) => [
        `${item.imei}:${item.sedeId}`,
        item,
      ])
    );

    const prestamosConContexto = prestamosCrudos.map((prestamo) => {
      const trasladoIphone = trasladosIphone.get(prestamo.id);
      const filaDestino = inventarioPorSede.get(
        `${prestamo.imei}:${prestamo.sedeDestinoId}`
      );
      const equipoDestino = trasladoIphone &&
        (trasladoIphone.estado !== "RECIBIDO" || trasladoIphone.inventarioSedeId !== filaDestino?.id)
        ? undefined : filaDestino;
      const equipoOrigen = inventarioPorSede.get(
        `${prestamo.imei}:${prestamo.sedeOrigenId}`
      );

      const destinoMarcadoComoPrincipal =
        String(equipoDestino?.origen || "").trim().toUpperCase() ===
        "PRINCIPAL";
      const destinoTieneDeudaDePrincipal =
        !!equipoDestino?.inventarioPrincipalId &&
        esEstadoDeuda(equipoDestino?.estadoFinanciero) &&
        esDeudaProveedor(equipoDestino?.deboA);
      const destinoVieneDePrincipal =
        destinoMarcadoComoPrincipal || destinoTieneDeudaDePrincipal;
      const origenTieneEquipoEnPrestamo =
        esEstadoInventarioPrestamo(equipoOrigen?.estadoActual);
      const origenEsProxyDePrincipal =
        origenTieneEquipoEnPrestamo &&
        String(equipoOrigen?.origen || "").trim().toUpperCase() ===
          "PRINCIPAL" &&
        esEstadoDeuda(equipoOrigen?.estadoFinanciero) &&
        esDeudaProveedor(equipoOrigen?.deboA);
      const origenRepresentaPrestamoEntreSedesReal =
        origenTieneEquipoEnPrestamo && !origenEsProxyDePrincipal;
      const prestamoDesdePrincipal =
        !trasladoIphone && (prestamo.sedeOrigenId === sedeBodegaId ||
        (esPrestamoActivo(prestamo.estado) &&
          destinoVieneDePrincipal &&
          !origenRepresentaPrestamoEntreSedesReal));

      return {
        ...prestamo,
        equipoDestino,
        equipoOrigen,
        prestamoDesdePrincipal,
      };
    });

    const prestamos = prestamosConContexto.filter((prestamo) => {
      if (!esPrestamoActivo(prestamo.estado)) {
        return true;
      }

      if (!prestamo.prestamoDesdePrincipal) {
        return true;
      }

      const existePrestamoIntermedioActivo = prestamosConContexto.some((otro) => {
        if (otro.id === prestamo.id) {
          return false;
        }

        return (
          esPrestamoActivo(otro.estado) &&
          otro.imei === prestamo.imei &&
          otro.sedeDestinoId === prestamo.sedeDestinoId &&
          !otro.prestamoDesdePrincipal &&
          esEstadoInventarioPrestamo(otro.equipoOrigen?.estadoActual)
        );
      });

      return !existePrestamoIntermedioActivo;
    });

    const sedeIds = Array.from(
      new Set(
        prestamos.flatMap((prestamo) => [
          prestamo.sedeOrigenId,
          prestamo.sedeDestinoId,
        ])
      )
    );

    const sedes =
      sedeIds.length > 0
        ? await prisma.sede.findMany({
            where: {
              id: {
                in: sedeIds,
              },
            },
            select: {
              id: true,
              nombre: true,
            },
          })
        : [];

    const nombresSede = new Map(sedes.map((sede) => [sede.id, sede.nombre]));

    const resultado = prestamos.map((prestamo) => {
      const { equipoDestino, ...prestamoBase } = prestamo;
      const trasladoIphone = trasladosIphone.get(prestamo.id);
      const deudaActiva = esEstadoDeuda(equipoDestino?.estadoFinanciero);
      const requiereAprobacionEntreSedes =
        deudaActiva && (trasladoIphone
          ? trasladoIphone.estado === "RECIBIDO" && trasladoIphone.inventarioSedeId === equipoDestino?.id
          : esDeudaEntreSedes(equipoDestino?.deboA));

      return {
        ...prestamoBase,
        prestamoIphone: Boolean(trasladoIphone),
        sedeOrigenNombre: trasladoIphone ? NOMBRE_BODEGA_IPHONE : prestamoBase.prestamoDesdePrincipal
          ? sedeBodegaPrincipal?.nombre || NOMBRE_SEDE_BODEGA
          : etiquetaSedeAcreedora(
              prestamoBase.sedeOrigenId,
              nombresSede.get(prestamoBase.sedeOrigenId)
            ),
        sedeDestinoNombre: etiquetaSedeAcreedora(
          prestamoBase.sedeDestinoId,
          nombresSede.get(prestamoBase.sedeDestinoId)
        ),
        deboAActual: equipoDestino?.deboA ?? null,
        estadoFinancieroActual: equipoDestino?.estadoFinanciero ?? null,
        estadoActualActual: equipoDestino?.estadoActual ?? null,
        requiereAprobacionEntreSedes,
      };
    });

    return NextResponse.json(resultado);
  } catch (error) {
    console.error("ERROR GET PRESTAMOS:", error);
    return NextResponse.json(
      { error: "Error cargando prestamos" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no puede crear prestamos" },
        { status: 403 }
      );
    }

    const data = await req.json();

    const imei = String(data.imei ?? "").replace(/\D/g, "").slice(0, 15);
    const referencia = String(data.referencia ?? "").trim();
    const color = String(data.color ?? "").trim();
    const costo = Number(data.costo ?? 0);
    const sedeOrigenId = Number(data.sedeOrigenId);
    const sedeDestinoId = Number(data.sedeDestinoId);

    if (!imei) {
      return NextResponse.json(
        { error: "El IMEI es obligatorio" },
        { status: 400 }
      );
    }

    if (!referencia) {
      return NextResponse.json(
        { error: "La referencia es obligatoria" },
        { status: 400 }
      );
    }

    if (!costo || costo <= 0) {
      return NextResponse.json(
        { error: "El costo debe ser mayor a 0" },
        { status: 400 }
      );
    }

    if (!sedeOrigenId || !sedeDestinoId) {
      return NextResponse.json(
        { error: "Debes seleccionar las sedes" },
        { status: 400 }
      );
    }

    if (sedeOrigenId === sedeDestinoId) {
      return NextResponse.json(
        { error: "La sede origen no puede ser igual a la sede destino" },
        { status: 400 }
      );
    }

    const esAdminPost = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());
    const esBodega = esRolBodega(user.rolNombre);

    if (esBodega) {
      const principal = await prisma.sede.findFirst({
        where: { nombre: { equals: NOMBRE_SEDE_BODEGA, mode: "insensitive" } },
        select: { id: true },
      });
      if (!principal || sedeOrigenId !== principal.id) {
        return NextResponse.json({ error: "BODEGA solo puede enviar desde bodega principal" }, { status: 403 });
      }
    }

    if (!esAdminPost && user.sedeId !== sedeOrigenId) {
      return NextResponse.json(
        { error: "No puedes crear prestamos desde otra sede origen" },
        { status: 403 }
      );
    }

    const sedesPrestamo = await prisma.sede.findMany({
      where: {
        id: {
          in: [sedeOrigenId, sedeDestinoId],
        },
      },
      select: {
        id: true,
        nombre: true,
      },
    });

    const sedeOrigen = sedesPrestamo.find((sede) => sede.id === sedeOrigenId);
    const sedeDestino = sedesPrestamo.find((sede) => sede.id === sedeDestinoId);

    if (!sedeOrigen || !sedeDestino) {
      return NextResponse.json(
        { error: "Hay una sede invalida en el prestamo" },
        { status: 400 }
      );
    }

    if (esSedeVentas(sedeOrigen.nombre) || esSedeVentas(sedeDestino.nombre)) {
      return NextResponse.json(
        {
          error:
            "La sede VENTAS es informativa y no puede enviar ni recibir equipos de inventario",
        },
        { status: 400 }
      );
    }

    const inventarioOrigen = await prisma.inventarioSede.findFirst({
      where: {
        imei,
        sedeId: sedeOrigenId,
      },
      select: {
        id: true,
        imei: true,
        referencia: true,
        color: true,
        costo: true,
        sedeId: true,
        estadoActual: true,
        estadoFinanciero: true,
        deboA: true,
        origen: true,
        inventarioPrincipalId: true,
      },
    });

    if (!inventarioOrigen) {
      return NextResponse.json(
        { error: "El IMEI no pertenece a la sede origen seleccionada" },
        { status: 404 }
      );
    }

    if (await obtenerTrasladoIphonePorInventario(prisma, inventarioOrigen.id)) {
      return NextResponse.json({ error: "Devuelve el equipo a Bodega iPhone antes de reasignarlo a otra sede." }, { status: 409 });
    }

    if (String(inventarioOrigen.estadoActual || "").toUpperCase() !== "BODEGA") {
      return NextResponse.json(
        {
          error: `Solo se pueden prestar equipos en BODEGA. Estado actual: ${inventarioOrigen.estadoActual}`,
        },
        { status: 400 }
      );
    }

    const existeEnDestino = await prisma.inventarioSede.findFirst({
      where: {
        imei,
        sedeId: sedeDestinoId,
      },
      select: {
        id: true,
        estadoActual: true,
      },
    });

    if (
      existeEnDestino &&
      esRegistroDestinoBloqueanteParaPrestamo(existeEnDestino.estadoActual)
    ) {
      return NextResponse.json(
        {
          error: `Ese IMEI ya existe activo en la sede destino. Estado actual: ${existeEnDestino.estadoActual || "SIN ESTADO"}`,
        },
        { status: 400 }
      );
    }

    const existe = await prisma.prestamoSede.findFirst({
      where: {
        imei,
        sedeOrigenId,
        estado: {
          in: ["PENDIENTE", "APROBADO", "PAGO_PENDIENTE_APROBACION"],
        },
      },
      select: { id: true },
    });

    if (existe) {
      return NextResponse.json(
        { error: "Ese IMEI ya tiene un prestamo activo desde la misma sede" },
        { status: 400 }
      );
    }

    const trasladaDeudaDePrincipal =
      esEstadoDeuda(inventarioOrigen.estadoFinanciero) &&
      esProveedorFinser(inventarioOrigen.deboA);

    const nuevo = await prisma.$transaction(async (tx) => {
      await validarSedesActivasOperacion(tx, [sedeOrigenId, sedeDestinoId]);
      const prestamo = await tx.prestamoSede.create({
        data: {
          imei: inventarioOrigen.imei,
          referencia: inventarioOrigen.referencia || referencia,
          color: inventarioOrigen.color || color || null,
          costo: esBodega ? inventarioOrigen.costo : inventarioOrigen.costo || costo,
          sedeOrigenId,
          sedeDestinoId,
          estado: "PENDIENTE",
        },
      });

      await tx.inventarioSede.update({
        where: { id: inventarioOrigen.id },
        data: {
          estadoAnterior: inventarioOrigen.estadoActual || null,
          estadoActual: ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR,
          fechaMovimiento: new Date(),
          observacion: trasladaDeudaDePrincipal
            ? `Solicitud enviada a ${sedeDestino.nombre}. La deuda FINSER solo se trasladara cuando la sede destino apruebe el prestamo.`
            : `Solicitud enviada a ${sedeDestino.nombre}. Pendiente por aprobacion en sede destino.`,
        },
      });

      await tx.movimientoInventario.create({
        data: {
          imei: inventarioOrigen.imei,
          tipoMovimiento: "PRESTAMO_ENTRE_SEDES",
          referencia: inventarioOrigen.referencia,
          color: inventarioOrigen.color || null,
          costo: inventarioOrigen.costo,
          sedeId: sedeOrigenId,
          deboA: inventarioOrigen.deboA,
          estadoFinanciero: inventarioOrigen.estadoFinanciero,
          origen: ESTADO_INVENTARIO_PRESTAMO,
          observacion: trasladaDeudaDePrincipal
            ? `Solicitud de prestamo enviada desde ${sedeOrigen.nombre} hacia ${sedeDestino.nombre}. La deuda FINSER se trasladara cuando el destino apruebe.`
            : `Solicitud de prestamo enviada desde ${sedeOrigen.nombre} hacia ${sedeDestino.nombre}. Pendiente por aprobacion.`,
        },
      });

      return prestamo;
    });

    return NextResponse.json({
      ok: true,
      mensaje: "Solicitud de prestamo creada correctamente",
      prestamo: nuevo,
    });
  } catch (error) {
    if (error instanceof EntidadOperativaInactivaError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("ERROR POST PRESTAMOS:", error);
    return NextResponse.json(
      { error: "Error al guardar prestamo" },
      { status: 500 }
    );
  }
}
