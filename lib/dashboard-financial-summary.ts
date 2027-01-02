import prisma from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import type { inventoryAtClose } from "@/lib/monthly-inventory-history";
import { obtenerCobroIphoneParaBalance } from "@/lib/bodega-iphone-balance";
import { valorCajaOperativa, whereCajaOperativa, whereCajaMovimientoOperativa, whereMovimientoCajaBodegaIphone } from "@/lib/cash-sede-policy";
import {
  NOMBRE_SEDE_BODEGA,
  esDeudaEntreSedes,
  esDeudaProveedor,
  esEstadoDeuda,
  etiquetaSedeAcreedora,
} from "@/lib/prestamos";
import { extraerFinancierasDetalle } from "@/lib/ventas-financieras";
import { aplicarAbonosFinancieros } from "@/lib/abonos-financieros-saldos";

const CONCEPTO_GASTO_CARTERA = "GASTO CARTERA";
const MOVIMIENTOS_PAGO_FINANCIERO = [
  "PAGO_DEUDA_INVENTARIO",
  "PAGO_PRESTAMO_APROBADO",
  "PAGO_PRESTAMO_APROBADO_LOTE",
];

export type FinancialDashboardSummary = {
  cajaGeneralVentas: number;
  saldoCaja: number;
  cajaDisponible: number;
  transferenciasVentas: number;
  abonosTransferencia: number;
  saldoTransferencias: number;
  deudaEquipos: number;
  financieras: Record<string, number>;
  valorPendiente: number;
  valorGarantia: number;
  valorBodega: number;
  totalGastosCartera: number;
  prestamosPorCobrar: number;
  // Los cierres previos se leen sin atribuirles un saldo calculado después.
  ivaEstimadoPorPagar?: number;
  ivaSaldoAFavor?: number;
};

type FinancialSnapshotRow = {
  periodKey: string;
  sedeId: number | null;
  fechaCorte: Date | string;
  summary: unknown;
  capturedAt: Date | string;
};

type HistoricalFinancialSnapshotSeed = {
  periodKey: string;
  sedeNombre: string;
  fechaCorte: string;
  capturedAt: string;
  expectedTotals: {
    activos: number;
    pasivos: number;
    resultadoNeto: number;
  };
  summary: FinancialDashboardSummary;
};

// Cierres reconstruidos con los respaldos visuales tomados el 31/07/2026.
const HISTORICAL_FINANCIAL_SNAPSHOT_SEEDS: HistoricalFinancialSnapshotSeed[] = [
  {
    periodKey: "2026-07",
    sedeNombre: "SEDE 3",
    fechaCorte: "2026-08-01T05:00:00.000Z",
    capturedAt: "2026-08-01T04:50:31.000Z",
    expectedTotals: {
      activos: 1_146_028_750.4,
      pasivos: 817_976_552,
      resultadoNeto: 328_052_198.4,
    },
    summary: {
      cajaGeneralVentas: 100_182_332,
      saldoCaja: 0,
      cajaDisponible: 100_182_332,
      transferenciasVentas: 66_950_941,
      abonosTransferencia: 0,
      saldoTransferencias: 66_950_941,
      deudaEquipos: 538_660_000,
      financieras: { "TOTAL CIERRE JULIO 2026": 874_310_477.4 },
      valorPendiente: 4_390_000,
      valorGarantia: 1_335_000,
      valorBodega: 71_055_000,
      totalGastosCartera: 273_591_552,
      prestamosPorCobrar: 33_530_000,
    },
  },
  {
    periodKey: "2026-07",
    sedeNombre: "SEDE 6",
    fechaCorte: "2026-08-01T05:00:00.000Z",
    capturedAt: "2026-08-01T04:50:31.000Z",
    expectedTotals: {
      activos: 1_498_975_792.82,
      pasivos: 661_655_383,
      resultadoNeto: 837_320_409.82,
    },
    summary: {
      cajaGeneralVentas: 88_526_098,
      saldoCaja: 0,
      cajaDisponible: 88_526_098,
      transferenciasVentas: 82_123_300,
      abonosTransferencia: 0,
      saldoTransferencias: 82_123_300,
      deudaEquipos: 713_355_000,
      financieras: { "TOTAL CIERRE JULIO 2026": 1_234_296_394.82 },
      valorPendiente: 15_507_000,
      valorGarantia: 2_840_000,
      valorBodega: 64_255_000,
      totalGastosCartera: -70_046_617,
      prestamosPorCobrar: 29_775_000,
    },
  },
  {
    periodKey: "2026-07",
    sedeNombre: "SEDE 7",
    fechaCorte: "2026-08-01T05:00:00.000Z",
    capturedAt: "2026-08-01T04:50:31.000Z",
    expectedTotals: {
      activos: 835_280_661.06,
      pasivos: 366_169_970,
      resultadoNeto: 469_110_691.06,
    },
    summary: {
      cajaGeneralVentas: 73_475_514,
      saldoCaja: 0,
      cajaDisponible: 73_475_514,
      transferenciasVentas: 66_554_500,
      abonosTransferencia: 0,
      saldoTransferencias: 66_554_500,
      deudaEquipos: 358_760_000,
      financieras: { "TOTAL CIERRE JULIO 2026": 571_350_647.06 },
      valorPendiente: 900_000,
      valorGarantia: 330_000,
      valorBodega: 87_160_000,
      totalGastosCartera: 6_179_970,
      prestamosPorCobrar: 36_740_000,
    },
  },
];

let ensureFinancialMonthlySnapshotsPromise: Promise<void> | null = null;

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonColumn<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }

  if (!value) {
    return fallback;
  }

  return value as T;
}

export function normalizeFinancialSummary(value: unknown): FinancialDashboardSummary {
  const record = parseJsonColumn<Record<string, unknown>>(value, {});
  const financierasRecord = isRecord(record.financieras)
    ? record.financieras
    : {};
  const financieras: Record<string, number> = {};

  for (const [nombre, valor] of Object.entries(financierasRecord)) {
    financieras[nombre] = n(valor);
  }

  return {
    cajaGeneralVentas: n(record.cajaGeneralVentas),
    saldoCaja: n(record.saldoCaja),
    cajaDisponible: n(record.cajaDisponible),
    transferenciasVentas: n(record.transferenciasVentas),
    abonosTransferencia: n(record.abonosTransferencia),
    saldoTransferencias: n(record.saldoTransferencias),
    deudaEquipos: n(record.deudaEquipos),
    financieras,
    valorPendiente: n(record.valorPendiente),
    valorGarantia: n(record.valorGarantia),
    valorBodega: n(record.valorBodega),
    totalGastosCartera: n(record.totalGastosCartera),
    prestamosPorCobrar: n(record.prestamosPorCobrar),
    ...(record.ivaEstimadoPorPagar != null && { ivaEstimadoPorPagar: n(record.ivaEstimadoPorPagar) }),
    ...(record.ivaSaldoAFavor != null && { ivaSaldoAFavor: n(record.ivaSaldoAFavor) }),
  };
}

export function calcularTotalesFinancieros(summary: FinancialDashboardSummary) {
  const totalFinancieras = Object.values(summary.financieras || {}).reduce(
    (acc, valor) => acc + n(valor),
    0
  );
  const activos =
    summary.cajaDisponible +
    summary.saldoTransferencias +
    summary.prestamosPorCobrar +
    summary.valorBodega +
    totalFinancieras;
  const pasivos =
    summary.deudaEquipos +
    summary.valorPendiente +
    summary.valorGarantia +
    summary.totalGastosCartera +
    Math.max(0, n(summary.ivaEstimadoPorPagar));

  return {
    totalFinancieras,
    activos,
    pasivos,
    resultadoNeto: activos - pasivos,
  };
}

function financialAmountsMatch(actual: number, expected: number) {
  return Math.abs(actual - expected) < 0.005;
}

async function restoreHistoricalFinancialMonthlySnapshots() {
  for (const seed of HISTORICAL_FINANCIAL_SNAPSHOT_SEEDS) {
    const totals = calcularTotalesFinancieros(seed.summary);

    if (
      !financialAmountsMatch(totals.activos, seed.expectedTotals.activos) ||
      !financialAmountsMatch(totals.pasivos, seed.expectedTotals.pasivos) ||
      !financialAmountsMatch(
        totals.resultadoNeto,
        seed.expectedTotals.resultadoNeto
      )
    ) {
      throw new Error(
        `El cierre historico ${seed.periodKey} de ${seed.sedeNombre} no cuadra.`
      );
    }

    await prisma.$executeRawUnsafe(
      `
        INSERT INTO dashboard_financial_monthly_snapshots (
          period_key,
          sede_scope,
          sede_id,
          fecha_corte,
          summary_json,
          activos,
          pasivos,
          resultado_neto,
          captured_at
        )
        SELECT
          $1,
          sede.id,
          sede.id,
          $3::timestamptz,
          $4::jsonb,
          $5,
          $6,
          $7,
          $8::timestamptz
        FROM "Sede" AS sede
        WHERE UPPER(TRIM(sede.nombre)) = UPPER(TRIM($2))
        ON CONFLICT (period_key, sede_scope) DO NOTHING
      `,
      seed.periodKey,
      seed.sedeNombre,
      seed.fechaCorte,
      JSON.stringify(seed.summary),
      totals.activos,
      totals.pasivos,
      totals.resultadoNeto,
      seed.capturedAt
    );

  }
}

function getSnapshotScope(sedeId?: number | null) {
  return sedeId && sedeId > 0 ? sedeId : 0;
}

function isClosedFinancialPeriod(fechaCorte: Date | null) {
  return Boolean(fechaCorte && new Date().getTime() >= fechaCorte.getTime());
}

function mapFinancialSnapshotRow(row: FinancialSnapshotRow) {
  const stored = parseJsonColumn<Record<string, unknown>>(row.summary, {});
  return {
    periodKey: row.periodKey,
    sedeId: row.sedeId,
    fechaCorte:
      row.fechaCorte instanceof Date
        ? row.fechaCorte.toISOString()
        : new Date(row.fechaCorte).toISOString(),
    capturedAt:
      row.capturedAt instanceof Date
        ? row.capturedAt.toISOString()
        : new Date(row.capturedAt).toISOString(),
    summary: normalizeFinancialSummary(row.summary),
    cashExcludedSedeIds: stored.cashSedePolicyVersion === 1 && Array.isArray(stored.cashInventorySedeIds)
      && stored.cashInventorySedeIds.every(id => Number.isSafeInteger(id) && Number(id) > 0)
      ? stored.cashInventorySedeIds as number[] : null,
  };
}

async function ensureFinancialMonthlySnapshotsTable() {
  if (!ensureFinancialMonthlySnapshotsPromise) {
    ensureFinancialMonthlySnapshotsPromise = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS dashboard_financial_monthly_snapshots (
          id SERIAL PRIMARY KEY,
          period_key TEXT NOT NULL,
          sede_scope INTEGER NOT NULL DEFAULT 0,
          sede_id INTEGER,
          fecha_corte TIMESTAMPTZ NOT NULL,
          summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          activos DOUBLE PRECISION NOT NULL DEFAULT 0,
          pasivos DOUBLE PRECISION NOT NULL DEFAULT 0,
          resultado_neto DOUBLE PRECISION NOT NULL DEFAULT 0,
          captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await prisma.$executeRawUnsafe(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_dashboard_financial_monthly_snapshots_period_scope
        ON dashboard_financial_monthly_snapshots (period_key, sede_scope)
      `);

      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS idx_dashboard_financial_monthly_snapshots_captured_at
        ON dashboard_financial_monthly_snapshots (captured_at DESC)
      `);

      await restoreHistoricalFinancialMonthlySnapshots();
    })().catch((error) => {
      ensureFinancialMonthlySnapshotsPromise = null;
      throw error;
    });
  }

  await ensureFinancialMonthlySnapshotsPromise;
}

async function getFinancialMonthlySnapshot(periodKey: string, sedeId?: number | null) {
  await ensureFinancialMonthlySnapshotsTable();

  const rows = await prisma.$queryRawUnsafe<FinancialSnapshotRow[]>(
    `
      SELECT
        period_key AS "periodKey",
        sede_id AS "sedeId",
        fecha_corte AS "fechaCorte",
        summary_json AS "summary",
        captured_at AS "capturedAt"
      FROM dashboard_financial_monthly_snapshots
      WHERE period_key = $1 AND sede_scope = $2
      LIMIT 1
    `,
    periodKey,
    getSnapshotScope(sedeId)
  );

  return rows[0] ? mapFinancialSnapshotRow(rows[0]) : null;
}

async function saveFinancialMonthlySnapshot(input: {
  periodKey: string;
  sedeId?: number | null;
  fechaCorte: Date;
  summary: FinancialDashboardSummary;
}) {
  await ensureFinancialMonthlySnapshotsTable();

  const totals = calcularTotalesFinancieros(input.summary);
  const inventorySedes = await prisma.sede.findMany({ where: { soloInventarioPorCobrar: true }, select: { id: true } });
  const rows = await prisma.$queryRawUnsafe<FinancialSnapshotRow[]>(
    `
      INSERT INTO dashboard_financial_monthly_snapshots (
        period_key,
        sede_scope,
        sede_id,
        fecha_corte,
        summary_json,
        activos,
        pasivos,
        resultado_neto
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
      ON CONFLICT (period_key, sede_scope) DO NOTHING
      RETURNING
        period_key AS "periodKey",
        sede_id AS "sedeId",
        fecha_corte AS "fechaCorte",
        summary_json AS "summary",
        captured_at AS "capturedAt"
    `,
    input.periodKey,
    getSnapshotScope(input.sedeId),
    input.sedeId ?? null,
    input.fechaCorte,
    JSON.stringify({ ...input.summary, cashSedePolicyVersion: 1, cashInventorySedeIds: inventorySedes.map(sede => sede.id) }),
    totals.activos,
    totals.pasivos,
    totals.resultadoNeto
  );

  if (rows[0]) {
    return mapFinancialSnapshotRow(rows[0]);
  }

  return getFinancialMonthlySnapshot(input.periodKey, input.sedeId);
}

function estadoInventarioAlCorte(item: {
  estadoActual?: string | null;
  estadoAnterior?: string | null;
  fechaMovimiento?: Date | null;
}, fechaCorte: Date | null) {
  const cambioDespuesDelCorte =
    fechaCorte &&
    item.fechaMovimiento &&
    item.fechaMovimiento.getTime() >= fechaCorte.getTime();

  return String(
    cambioDespuesDelCorte && item.estadoAnterior
      ? item.estadoAnterior
      : item.estadoActual || ""
  )
    .trim()
    .toUpperCase();
}

function estadoFinancieroAlCorte(
  item: {
    imei?: string | null;
    sedeId?: number | null;
    estadoFinanciero?: string | null;
  },
  pagosDespuesDelCorte: Set<string>
) {
  const estadoActual = String(item.estadoFinanciero || "").trim().toUpperCase();

  if (
    estadoActual === "PAGO" &&
    item.imei &&
    item.sedeId &&
    pagosDespuesDelCorte.has(`${item.imei}:${item.sedeId}`)
  ) {
    return "DEUDA";
  }

  return estadoActual;
}

export async function getDashboardCashSummary(options?: {
  sedeId?: number | null;
  fechaCorte?: Date | null;
}) {
  return readCashSummary(options, false);
}

async function readCashSummary(options: {
  sedeId?: number | null;
  fechaCorte?: Date | null;
} | undefined, inventoryOnly: boolean | number[], db: Prisma.TransactionClient = prisma) {
  const fechaCorte = options?.fechaCorte ?? null;
  const whereSede = Array.isArray(inventoryOnly) ? { sedeId: { in: inventoryOnly } } : inventoryOnly
    ? { ...(options?.sedeId ? { sedeId: options.sedeId } : {}), sede: { soloInventarioPorCobrar: true } }
    : whereCajaOperativa(options?.sedeId);
  const whereMovimientos = inventoryOnly
    ? { ...whereSede, AND: [{ NOT: whereMovimientoCajaBodegaIphone() }] }
    : whereCajaMovimientoOperativa(options?.sedeId);
  const whereFechaVenta = fechaCorte
    ? { fecha: { lt: fechaCorte }, createdAt: { lt: fechaCorte } }
    : {};

  const [ventas, movimientosCaja] = await Promise.all([
    db.venta.aggregate({
      where: {
        ...whereSede,
        ...whereFechaVenta,
      },
      _sum: {
        cajaOficina: true,
      },
    }),
    db.cajaMovimiento.groupBy({
      by: ["tipo"],
      where: {
        ...whereMovimientos,
        ...(fechaCorte ? { createdAt: { lt: fechaCorte } } : {}),
        tipo: {
          in: ["INGRESO", "EGRESO"],
        },
        NOT: {
          concepto: CONCEPTO_GASTO_CARTERA,
        },
      },
      _sum: {
        valor: true,
      },
    }),
  ]);

  const valorMovimiento = (tipo: "INGRESO" | "EGRESO") =>
    n(
      movimientosCaja.find((movimiento) => movimiento.tipo === tipo)?._sum
        .valor
    );
  const cajaGeneralVentas = n(ventas._sum.cajaOficina);
  const saldoCaja =
    valorMovimiento("INGRESO") - valorMovimiento("EGRESO");

  return {
    cajaGeneralVentas,
    saldoCaja,
    cajaDisponible: cajaGeneralVentas + saldoCaja,
  };
}

// El límite mensual es exclusivo y corresponde a la medianoche de Bogotá.
// El saldo y la cartera se leen en una misma sentencia para no duplicar un
// pago si se confirma un abono mientras se consulta el mes abierto.
async function consultarBalanceIvaAlCorte(
  db: Prisma.TransactionClient,
  sedeId: number | null,
  fechaCorte: Date | null,
  bodega: { id: number; costo: number }[],
) {
  const [corte] = await db.$queryRaw<{
    totalGastosCartera: number;
    ivaEstimadoPorPagar: number;
    ivaSaldoAFavor: number;
    valorBodega: number;
  }[]>`
    WITH p AS (
      SELECT ${sedeId}::integer AS sede, least(
        (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date + 1,
        (${fechaCorte?.toISOString() ?? null}::timestamptz AT TIME ZONE 'America/Bogota')::date
      ) AS hasta
    ), reserva AS (
      SELECT coalesce(sum(m.valor),0) AS saldo
      FROM "IvaMovimientosReservaOperativa" m CROSS JOIN p
      WHERE m.fecha < p.hasta AND (p.sede IS NULL OR m."sedeId" = p.sede)
    ), cartera AS (
      SELECT coalesce(sum(g.valor::numeric),0) AS total
      FROM "GastoCartera" g CROSS JOIN p
      LEFT JOIN "IvaPagoCartera" d ON d."gastoId" = g.id
      LEFT JOIN "IvaPago" a ON a.id = d."pagoId"
      WHERE (p.sede IS NULL OR g."sedeId" = p.sede)
        AND coalesce(a.fecha, (g."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date) < p.hasta
    ), stock AS (
      -- Las existencias y su costo bruto proceden del corte, no del estado actual.
      -- Solo ajustar si se verifica la compra del mismo equipo y por el mismo costo.
      SELECT DISTINCT c.id AS compra, CASE WHEN c.id IS NULL THEN b.id END AS inventario,
             coalesce(c."costoContable", b.costo) AS costo
      FROM jsonb_to_recordset(${JSON.stringify(bodega)}::jsonb) AS b(id integer, costo numeric) CROSS JOIN p
      LEFT JOIN "InventarioSede" i ON i.id = b.id AND (p.sede IS NULL OR i."sedeId" = p.sede)
      LEFT JOIN "IvaCompra" c ON c.id = i."ivaCompraId" AND c.imei = i.imei AND c.total = b.costo
        AND c."ivaDescontable" > 0 AND c."fechaAdquisicion" < p.hasta
    )
    SELECT greatest(saldo,0)::float8 AS "ivaEstimadoPorPagar",
           greatest(-saldo,0)::float8 AS "ivaSaldoAFavor",
           cartera.total::float8 AS "totalGastosCartera",
           (SELECT coalesce(sum(costo),0)::float8 FROM stock) AS "valorBodega"
    FROM reserva CROSS JOIN cartera
  `;
  if (!corte) throw new Error("No se pudo consultar la reserva de IVA del reporte");
  return corte;
}

export async function getFinancialDashboardSummary(options?: {
  sedeId?: number | null;
  fechaCorte?: Date | null;
  capture?: Prisma.TransactionClient;
  history?: Awaited<ReturnType<typeof inventoryAtClose>>;
}): Promise<FinancialDashboardSummary> {
  const db = options?.capture ?? prisma;
  const fechaCorte = options?.fechaCorte ?? null;
  const conReservaIva = !fechaCorte || fechaCorte.getTime() > Date.parse("2027-01-01T00:00:00-05:00");
  const whereSede = options?.sedeId ? { sedeId: options.sedeId } : {};
  const whereFechaVenta = fechaCorte
    ? { fecha: { lt: fechaCorte }, createdAt: { lt: fechaCorte } }
    : {};
  const whereFechaCreacion = fechaCorte
    ? { createdAt: { lt: fechaCorte } }
    : {};
  const sedeCoberturaId = options?.sedeId ?? null;
  const sedeBodegaPrincipal = await db.sede.findFirst({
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

  const wherePrestamosPorCobrar = {
    ...(sedeCoberturaId ? { sedeOrigenId: sedeCoberturaId } : {}),
    estado: {
      in: fechaCorte
        ? ["APROBADO", "PAGO_PENDIENTE_APROBACION", "PAGADO"]
        : ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
    },
    ...(fechaCorte
      ? {
          createdAt: { lt: fechaCorte },
          OR: [
            { fechaAprobacionPago: null },
            { fechaAprobacionPago: { gte: fechaCorte } },
          ],
        }
      : {}),
  };

  const [
    ventas,
    movimientosCaja,
    inventarioSede,
    abonos,
    gastosCartera,
    prestamosActivosPorCobrar,
    movimientosPagoDespuesDelCorte,
  ] = await Promise.all([
    db.venta.findMany({
      where: {
        ...whereSede,
        ...whereFechaVenta,
      },
      select: {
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
    db.cajaMovimiento.findMany({
      where: {
        ...whereCajaMovimientoOperativa(options?.sedeId),
        ...whereFechaCreacion,
        NOT: {
          concepto: CONCEPTO_GASTO_CARTERA,
        },
      },
      select: {
        tipo: true,
        valor: true,
      },
    }),
    db.inventarioSede.findMany({
      where: {
        ...whereSede,
        ...whereFechaCreacion,
      },
      select: {
        id: true,
        imei: true,
        sedeId: true,
        costo: true,
        estadoActual: true,
        estadoAnterior: true,
        fechaMovimiento: true,
        estadoFinanciero: true,
      },
    }),
    db.abonoFinanciero.findMany({
      where: {
        ...whereSede,
        ...whereFechaCreacion,
      },
      select: {
        tipo: true,
        entidad: true,
        valor: true,
      },
    }),
    conReservaIva ? Promise.resolve([]) : db.gastoCartera.findMany({
      where: {
        ...whereSede,
        ...whereFechaCreacion,
      },
      select: {
        valor: true,
      },
    }),
    db.prestamoSede.findMany({
      where: wherePrestamosPorCobrar,
      select: {
        id: true,
        imei: true,
        costo: true,
        sedeOrigenId: true,
        sedeDestinoId: true,
      },
    }),
    fechaCorte
      ? db.movimientoInventario.findMany({
          where: {
            ...(options?.sedeId ? { sedeId: options.sedeId } : {}),
            createdAt: {
              gte: fechaCorte,
            },
            tipoMovimiento: {
              in: MOVIMIENTOS_PAGO_FINANCIERO,
            },
          },
          select: {
            imei: true,
            sedeId: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const cobroIphone = await obtenerCobroIphoneParaBalance(db, sedeCoberturaId, fechaCorte);
  const sedesOrigenPrestamos =
    !fechaCorte && prestamosActivosPorCobrar.length > 0
      ? await db.sede.findMany({
          where: {
            id: {
              in: Array.from(
                new Set(
                  prestamosActivosPorCobrar.map(
                    (prestamo) => prestamo.sedeOrigenId
                  )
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
    !fechaCorte && prestamosActivosPorCobrar.length > 0
      ? await db.inventarioSede.findMany({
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
    cajaGeneralVentas += valorCajaOperativa(n(venta.cajaOficina), venta.sede?.soloInventarioPorCobrar);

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
  const pagosDespuesDelCorte = new Set(
    movimientosPagoDespuesDelCorte
      .filter((item) => item.imei && item.sedeId)
      .map((item) => `${item.imei}:${item.sedeId}`)
  );
  let deudaEquipos = cobroIphone.porPagar;
  let valorPendiente = 0;
  let valorGarantia = 0;
  let valorBodega = 0;
  const bodega: { id: number; costo: number }[] = [];
  function incluir(state: string, financial: string, cost: number, interno = false, id?: number) {
    if (!interno && financial === "DEUDA") deudaEquipos += cost;
    if (state === "PENDIENTE") valorPendiente += cost;
    if (state === "GARANTIA") valorGarantia += cost;
    if (state === "BODEGA") {
      if (conReservaIva && id !== undefined) bodega.push({ id, costo: cost });
      else valorBodega += cost;
    }
  }
  for (const item of inventarioSede) {
    const atClose = options?.history?.changes.get(item.id);
    incluir(
      atClose?.state ?? estadoInventarioAlCorte(item, fechaCorte),
      atClose?.financial ?? estadoFinancieroAlCorte(item, pagosDespuesDelCorte),
      atClose?.cost ?? n(item.costo),
      cobroIphone.inventariosInternos.has(item.id),
      item.id
    );
  }
  for (const item of options?.history?.removed ?? []) {
    if (!sedeCoberturaId || sedeCoberturaId === item.sedeId) incluir(item.state, item.financial, item.cost);
  }
  const corteIva = conReservaIva
    ? await consultarBalanceIvaAlCorte(db, sedeCoberturaId, fechaCorte, bodega)
    : null;
  const totalGastosCartera = corteIva?.totalGastosCartera ?? gastosCartera.reduce(
    (acc, item) => acc + n(item.valor),
    0
  );

  const inventarioPrestadoPorDestino = new Map(
    inventarioDestinoPrestamos.map((item) => [`${item.imei}:${item.sedeId}`, item])
  );
  const sedesOrigenPorId = new Map(
    sedesOrigenPrestamos.map((sede) => [sede.id, sede.nombre])
  );

  const prestamosPorCobrarHistorico = prestamosActivosPorCobrar.reduce(
    (acc, item) => cobroIphone.prestamosInternos.has(item.id) ? acc : acc + n(item.costo),
    cobroIphone.porCobrar
  );

  const prestamosPorCobrar = fechaCorte
    ? prestamosPorCobrarHistorico
    : prestamosActivosPorCobrar.reduce((acc, item) => {
        if (cobroIphone.prestamosInternos.has(item.id)) return acc;
        const inventarioDestino = inventarioPrestadoPorDestino.get(
          `${item.imei}:${item.sedeDestinoId}`
        );

        if (
          !inventarioDestino ||
          !esEstadoDeuda(inventarioDestino.estadoFinanciero)
        ) {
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

  return {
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
    valorBodega: valorBodega + (corteIva?.valorBodega ?? 0),
    ...(corteIva && {
      ivaEstimadoPorPagar: corteIva.ivaEstimadoPorPagar,
      ivaSaldoAFavor: corteIva.ivaSaldoAFavor,
    }),
    totalGastosCartera,
    prestamosPorCobrar,
  };
}

async function normalizeSnapshotCash(snapshot: ReturnType<typeof mapFinancialSnapshotRow>, sedeId: number | null | undefined, fechaCorte: Date, db: Prisma.TransactionClient = prisma) {
  let summary = snapshot.summary;
  if (sedeId) {
    const sede = await db.sede.findUnique({ where: { id: sedeId }, select: { soloInventarioPorCobrar: true } });
    if (sede?.soloInventarioPorCobrar) {
      summary = { ...summary, cajaGeneralVentas: 0, saldoCaja: 0, cajaDisponible: 0 };
    }
  } else {
    // Remove only the old inventory-only contribution, preserving the frozen
    // amounts of ordinary branches and every non-cash field of the snapshot.
    const currentSedes = await db.sede.findMany({ where: { soloInventarioPorCobrar: true }, select: { id: true } });
    const currentIds = new Set(currentSedes.map(sede => sede.id));
    const savedIds = new Set(snapshot.cashExcludedSedeIds ?? []);
    const excludedIds = [...currentIds].filter(id => !savedIds.has(id));
    const restoredIds = [...savedIds].filter(id => !currentIds.has(id));
    const zero = { cajaGeneralVentas: 0, saldoCaja: 0, cajaDisponible: 0 };
    const [excluded, restored] = await Promise.all([
      excludedIds.length ? readCashSummary({ fechaCorte }, excludedIds, db) : zero,
      restoredIds.length ? readCashSummary({ fechaCorte }, restoredIds, db) : zero,
    ]);
    summary = {
      ...summary,
      cajaGeneralVentas: summary.cajaGeneralVentas - excluded.cajaGeneralVentas + restored.cajaGeneralVentas,
      saldoCaja: summary.saldoCaja - excluded.saldoCaja + restored.saldoCaja,
      cajaDisponible: summary.cajaDisponible - excluded.cajaDisponible + restored.cajaDisponible,
    };
  }
  return { ...snapshot, summary };
}

// Preserve exactly what Reports displayed under the inventory-only policy.
// Apply this once inside the freeze transaction, never on subsequent reads.
export async function displayedHistoricalBalance(db: Prisma.TransactionClient, row: FinancialSnapshotRow & { fechaCorte: Date }) {
  return (await normalizeSnapshotCash(mapFinancialSnapshotRow(row), row.sedeId, row.fechaCorte, db)).summary;
}

export async function getFinancialDashboardSummaryForMonthlyReport(options: {
  periodKey: string;
  sedeId?: number | null;
  fechaCorte?: Date | null;
}) {
  const fechaCorte = options.fechaCorte ?? null;

  if (!fechaCorte || !isClosedFinancialPeriod(fechaCorte)) {
    return {
      source: "live" as const,
      snapshot: null,
      summary: await getFinancialDashboardSummary({
        sedeId: options.sedeId,
        fechaCorte,
      }),
    };
  }

  const existingSnapshot = await getFinancialMonthlySnapshot(
    options.periodKey,
    options.sedeId
  );

  if (existingSnapshot) {
    const snapshot = await normalizeSnapshotCash(existingSnapshot, options.sedeId, fechaCorte);
    return {
      source: "snapshot" as const,
      snapshot,
      summary: snapshot.summary,
    };
  }

  const summary = await getFinancialDashboardSummary({
    sedeId: options.sedeId,
    fechaCorte,
  });
  const storedSnapshot = await saveFinancialMonthlySnapshot({
    periodKey: options.periodKey,
    sedeId: options.sedeId,
    fechaCorte,
    summary,
  });
  const snapshot = storedSnapshot ? await normalizeSnapshotCash(storedSnapshot, options.sedeId, fechaCorte) : null;

  return {
    source: "snapshot" as const,
    snapshot,
    summary: snapshot?.summary ?? summary,
  };
}
