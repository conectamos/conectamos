import { NextResponse } from "next/server";
import { requireFinancialAccess } from "@/lib/financial-access";
import { esAdministradorCentral } from "@/lib/access-control";
import { obtenerCobroIphoneParaBalance } from "@/lib/bodega-iphone-balance";
import prisma from "@/lib/prisma";
import {
  NOMBRE_SEDE_BODEGA,
  esDeudaEntreSedes,
  esDeudaProveedor,
  esEstadoDeuda,
  etiquetaSedeAcreedora,
} from "@/lib/prestamos";
import { extraerFinancierasDetalle } from "@/lib/ventas-financieras";
import { valorCajaOperativa, whereCajaMovimientoOperativa } from "@/lib/cash-sede-policy";
import { puedeGestionarBodegaIphone } from "@/lib/bodega-iphone-access";
import { aplicarAbonosFinancieros } from "@/lib/abonos-financieros-saldos";

const CONCEPTO_GASTO_CARTERA = "GASTO CARTERA";

// Corte vivo acumulado. El IVA se causa en la venta, incluso si la emisión
// está pausada. La bolsa de documentos Siigo y los cobros no son otra venta.
// Cartera y saldo de IVA se consultan en la misma instantánea: un abono
// concurrente no puede aparecer como dos compromisos o faltar en ambos.
async function consultarIvaYBodega(sedeId: number | null, puedeAbonar: boolean) {
  const [corte] = await prisma.$queryRaw<{
    ivaEstimadoPorPagar: number;
    ivaSaldoAFavor: number;
    ivaDisponibleParaAbono: number;
    valorBodega: number;
    totalGastosCartera: number;
  }[]>`
    WITH p AS (
      SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date AS hoy,
             ${sedeId}::integer AS sede
    ), saldos AS (
      SELECT coalesce(sum(s.saldo) FILTER (WHERE p.sede IS NULL OR s."sedeId" = p.sede), 0) AS cobertura,
             coalesce(sum(s.saldo), 0) AS consolidado
      FROM "IvaSaldoAcumulado" s CROSS JOIN p
      WHERE ${puedeAbonar}::boolean OR p.sede IS NULL OR s."sedeId" = p.sede
    ), cartera AS (
      SELECT coalesce(sum(g.valor::numeric), 0) AS total
      FROM "GastoCartera" g CROSS JOIN p WHERE p.sede IS NULL OR g."sedeId" = p.sede
    ), stock AS (
      -- El activo sigue la ubicación actual. Un traslado no crea otra compra.
      -- Sin un vínculo verificado se mantiene el costo histórico de cada fila.
      SELECT DISTINCT c.id AS compra, CASE WHEN c.id IS NULL THEN i.id END AS inventario,
             coalesce(c."costoContable", i.costo::numeric) AS costo
      FROM "InventarioSede" i CROSS JOIN p
      LEFT JOIN "IvaCompra" c ON c.id = i."ivaCompraId" AND c.imei = i.imei
        AND c.total = i.costo::numeric AND c."ivaDescontable" > 0 AND c."fechaAdquisicion" <= p.hoy
      WHERE upper(trim(i."estadoActual")) = 'BODEGA' AND (p.sede IS NULL OR i."sedeId" = p.sede)
    )
    SELECT greatest(cobertura, 0)::float8 AS "ivaEstimadoPorPagar",
           greatest(-cobertura, 0)::float8 AS "ivaSaldoAFavor",
           greatest(least(cobertura, consolidado), 0)::float8 AS "ivaDisponibleParaAbono",
           cartera.total::float8 AS "totalGastosCartera",
           (SELECT coalesce(sum(costo), 0)::float8 FROM stock) AS "valorBodega"
    FROM saldos CROSS JOIN cartera
  `;
  if (!corte) throw new Error("No se pudo consultar el IVA y el inventario del corte financiero");
  return corte;
}

function n(v: unknown) {
  if (!v) return 0;

  if (typeof v === "object" && v !== null && "toNumber" in v) {
    return (v as { toNumber: () => number }).toNumber();
  }

  return Number(v || 0);
}

function agregarFinancieraNeta(
  mapa: Record<string, number>,
  nombre: string,
  valor: number
) {
  const valorNumero = n(valor);
  if (!valorNumero) return;

  if (!mapa[nombre]) {
    mapa[nombre] = 0;
  }

  mapa[nombre] += valorNumero;
}

export async function GET(req: Request) {
  try {
    const access = await requireFinancialAccess();

    if (!access.ok) {
      return access.response;
    }

    const { user, esAdmin } = access;
    const puedeAbonar = esAdmin && esAdministradorCentral(user);

    const url = new URL(req.url);
    const sedeParam = url.searchParams.get("sedeId");

    let whereSede: { sedeId?: number } = {};

    if (esAdmin) {
      if (sedeParam && Number(sedeParam) > 0) {
        whereSede = { sedeId: Number(sedeParam) };
      }
    } else {
      whereSede = { sedeId: user.sedeId };
    }

    const sedeCoberturaId =
      esAdmin && sedeParam && Number(sedeParam) > 0
        ? Number(sedeParam)
        : esAdmin
          ? null
          : user.sedeId;
    const sedeBodegaPrincipal = await prisma.sede.findFirst({
      where: {
        nombre: {
          equals: NOMBRE_SEDE_BODEGA,
          mode: "insensitive",
        },
      },
      select: {
        id: true,
      },
    });
    const sedeBodegaId = sedeBodegaPrincipal?.id ?? -1;

    const wherePrestamosPorCobrar = sedeCoberturaId
      ? {
          sedeOrigenId: sedeCoberturaId,
          estado: {
            in: ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
          },
        }
      : {
          estado: {
            in: ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
          },
        };

    const [
      ventas,
      movimientosCaja,
      inventarioSede,
      abonos,
      prestamosActivosPorCobrar,
      corteIva,
    ] =
      await Promise.all([
        prisma.venta.findMany({
          where: whereSede,
          select: {
            id: true,
            sedeId: true,
            cajaOficina: true,
            sede: { select: { soloInventarioPorCobrar: true } },
            ingreso1: true,
            ingreso2: true,
            primerValor: true,
            segundoValor: true,
            financierasDetalle: true,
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
          },
        }),
        prisma.cajaMovimiento.findMany({
          where: {
            ...whereCajaMovimientoOperativa(sedeCoberturaId, puedeGestionarBodegaIphone(user)),
            NOT: {
              concepto: CONCEPTO_GASTO_CARTERA,
            },
          },
          select: {
            id: true,
            tipo: true,
            valor: true,
            sedeId: true,
          },
        }),
        prisma.inventarioSede.findMany({
          where: whereSede,
          select: {
            id: true,
            sedeId: true,
            costo: true,
            estadoActual: true,
            estadoFinanciero: true,
          },
        }),
        prisma.abonoFinanciero.findMany({
          where: whereSede,
          select: {
            tipo: true,
            entidad: true,
            valor: true,
          },
        }),
        prisma.prestamoSede.findMany({
          where: wherePrestamosPorCobrar,
          select: {
            id: true,
            imei: true,
            costo: true,
            sedeOrigenId: true,
            sedeDestinoId: true,
          },
        }),
        consultarIvaYBodega(sedeCoberturaId, puedeAbonar),
      ]);

    const cobroIphone = await obtenerCobroIphoneParaBalance(prisma, sedeCoberturaId);
    const sedesOrigenPrestamos =
      prestamosActivosPorCobrar.length > 0
        ? await prisma.sede.findMany({
            where: {
              id: {
                in: Array.from(
                  new Set(
                    prestamosActivosPorCobrar.map((prestamo) => prestamo.sedeOrigenId)
                  )
                ),
              },
            },
            select: {
              id: true,
              nombre: true,
            },
          })
        : [];

    const inventarioDestinoPrestamos =
      prestamosActivosPorCobrar.length > 0
        ? await prisma.inventarioSede.findMany({
            where: {
              OR: prestamosActivosPorCobrar.map((prestamo) => ({
                imei: prestamo.imei,
                sedeId: prestamo.sedeDestinoId,
              })),
            },
            select: {
              imei: true,
              sedeId: true,
              deboA: true,
              estadoFinanciero: true,
              origen: true,
              inventarioPrincipalId: true,
            },
          })
        : [];

    let cajaGeneralVentas = 0;
    let transferenciasVentas = 0;

    const financierasVentas: Record<string, number> = {};

    for (const venta of ventas) {
      cajaGeneralVentas += valorCajaOperativa(n(venta.cajaOficina), venta.sede.soloInventarioPorCobrar);

      const ingreso1 = String(venta.ingreso1 || "").trim().toUpperCase();
      const ingreso2 = String(venta.ingreso2 || "").trim().toUpperCase();

      if (ingreso1 === "TRANSFERENCIA") {
        transferenciasVentas += n(venta.primerValor);
      }
      if (ingreso2 === "TRANSFERENCIA") {
        transferenciasVentas += n(venta.segundoValor);
      }

      const detalleFinancieras = extraerFinancierasDetalle(
        venta as Record<string, unknown>
      );

      for (const financiera of detalleFinancieras) {
        agregarFinancieraNeta(
          financierasVentas,
          String(financiera.nombre || "").trim().toUpperCase(),
          n(financiera.valorNeto)
        );
      }
    }

    const { financieras, abonosTransferencia, saldoTransferencias } =
      aplicarAbonosFinancieros(financierasVentas, transferenciasVentas, abonos);

    const ingresosCaja = movimientosCaja
      .filter((m) => String(m.tipo || "").trim().toUpperCase() === "INGRESO")
      .reduce((acc, m) => acc + n(m.valor), 0);

    const egresosCaja = movimientosCaja
      .filter((m) => String(m.tipo || "").trim().toUpperCase() === "EGRESO")
      .reduce((acc, m) => acc + n(m.valor), 0);

    const saldoCaja = ingresosCaja - egresosCaja;

    const deudaEquipos = inventarioSede
      .filter((i) => !cobroIphone.inventariosInternos.has(i.id) && esEstadoDeuda(i.estadoFinanciero))
      .reduce((acc, i) => acc + n(i.costo), cobroIphone.porPagar);

    const valorPendiente = inventarioSede
      .filter((i) => String(i.estadoActual || "").trim().toUpperCase() === "PENDIENTE")
      .reduce((acc, i) => acc + n(i.costo), 0);

    const valorGarantia = inventarioSede
      .filter((i) => String(i.estadoActual || "").trim().toUpperCase() === "GARANTIA")
      .reduce((acc, i) => acc + n(i.costo), 0);

    const inventarioPrestadoPorDestino = new Map(
      inventarioDestinoPrestamos.map((item) => [
        `${item.imei}:${item.sedeId}`,
        item,
      ])
    );
    const sedesOrigenPorId = new Map(
      sedesOrigenPrestamos.map((sede) => [sede.id, sede.nombre])
    );

    const prestamosPorCobrar = prestamosActivosPorCobrar.reduce((acc, item) => {
      if (cobroIphone.prestamosInternos.has(item.id)) return acc;
      const inventarioDestino = inventarioPrestadoPorDestino.get(
        `${item.imei}:${item.sedeDestinoId}`
      );

      if (!inventarioDestino || !esEstadoDeuda(inventarioDestino.estadoFinanciero)) {
        return acc;
      }

      const prestamoDesdePrincipal =
        item.sedeOrigenId === sedeBodegaId &&
        ((String(inventarioDestino.origen || "").trim().toUpperCase() ===
          "PRINCIPAL" ||
          !!inventarioDestino.inventarioPrincipalId) &&
          esDeudaProveedor(inventarioDestino.deboA));

      if (prestamoDesdePrincipal) {
        return esDeudaProveedor(inventarioDestino.deboA)
          ? acc + n(item.costo)
          : acc;
      }

      if (
        esDeudaEntreSedes(inventarioDestino.deboA) &&
        String(inventarioDestino.deboA || "").trim().toUpperCase() ===
          etiquetaSedeAcreedora(
            item.sedeOrigenId,
            sedesOrigenPorId.get(item.sedeOrigenId)
          )
            .trim()
            .toUpperCase()
      ) {
        return acc + n(item.costo);
      }

      return acc;
    }, cobroIphone.porCobrar);

    return NextResponse.json({
      ok: true,
      resumen: {
        cajaGeneralVentas,
        saldoCaja,
        cajaDisponible: cajaGeneralVentas + saldoCaja,
        transferenciasVentas,
        abonosTransferencia,
        saldoTransferencias,
        deudaEquipos,
        financieras,
        valorPendiente,
        valorGarantia,
        valorBodega: corteIva.valorBodega,
        ivaEstimadoPorPagar: corteIva.ivaEstimadoPorPagar,
        ivaSaldoAFavor: corteIva.ivaSaldoAFavor,
        ...(puedeAbonar && { ivaDisponibleParaAbono: corteIva.ivaDisponibleParaAbono }),
        totalGastosCartera: corteIva.totalGastosCartera,
        prestamosPorCobrar,
      },
    });
  } catch (error) {
    console.error("ERROR PANEL FINANCIERO:", error);
    return NextResponse.json(
      { error: "Error interno cargando panel financiero" },
      { status: 500 }
    );
  }
}
