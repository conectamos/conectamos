import { existsSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { puedeAccederModulosOperativos } from "@/lib/access-control";
import { valorCajaOperativa, whereCajaOperativa, whereCajaMovimientoOperativa, nombreCuentaCajaMovimiento } from "@/lib/cash-sede-policy";
import { puedeGestionarBodegaIphone } from "@/lib/bodega-iphone-access";
import {
  extraerFinancierasDetalle,
  type CatalogoFinanciera,
} from "@/lib/ventas-financieras";
import { obtenerCatalogoPersonalVenta } from "@/lib/ventas-personal";
import {
  cashMovementDate, cashMovementDetails, cashMovementExcelParts, cashMovementReference,
  drawCashMovementsTable, type CashMovementRow,
} from "@/lib/cierre-caja-movimientos";
import {
  getBogotaDayRangeFromInput,
  getBogotaMonthRangeFromInput,
  getTodayBogotaDateKey,
  getTodayBogotaRange,
} from "@/lib/ventas-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONCEPTO_GASTO_CARTERA = "GASTO CARTERA";
const windowsFontDir = path.join(process.env.WINDIR || "C:\\Windows", "Fonts");
const SYSTEM_FONT_REGULAR = path.join(windowsFontDir, "arial.ttf");
const SYSTEM_FONT_BOLD = path.join(windowsFontDir, "arialbd.ttf");
const BUNDLED_FONT_REGULAR = path.join(
  process.cwd(),
  "public",
  "pdf-fonts",
  "Geist-Regular.ttf"
);
const STANDALONE_FONT_REGULAR = path.join(
  process.cwd(),
  ".next",
  "standalone",
  "public",
  "pdf-fonts",
  "Geist-Regular.ttf"
);
const SERVER_DIR_FONT_REGULAR = path.join(
  path.dirname(process.argv[1] || process.cwd()),
  "public",
  "pdf-fonts",
  "Geist-Regular.ttf"
);
const BRAND_LOGO_PATHS = [
  path.join(process.cwd(), "public", "branding", "conectamos-logo.png"),
  path.join(process.cwd(), ".next", "standalone", "public", "branding", "conectamos-logo.png"),
  path.join(
    path.dirname(process.argv[1] || process.cwd()),
    "public",
    "branding",
    "conectamos-logo.png"
  ),
];
const FALLBACK_FINANCIERAS_CIERRE = [
  "ALCANOS",
  "PAYJOY",
  "SISTECREDITO",
  "ADDI",
  "SU+PAY",
  "CELYA",
  "BANCO BOGOTA",
  "ALO CREDIT",
  "ESMIO",
  "KAIOWA",
  "FINSER",
  "GORA",
];

type PdfFonts = {
  regular: string;
  bold: string;
};

type SaleDetailRow = {
  codigo: string;
  cliente: string;
  equipo: string;
  sede: string;
  ingresos: string;
  financieras: string;
};

type SaleTableRow = {
  venta: string;
  servicio: string;
  cedula: string;
  imei: string;
  jalador: string;
  ingresos: number;
  detalleIngresos: string;
  financieras: Record<string, number>;
  efectivo: number;
  transferencia: number;
  voucher: number;
  utilidad: number;
  vendedor: string;
  comision: number;
  salida: number;
  caja: number;
};

type CompactColumn = {
  key: string;
  title: string;
  width: number;
  align?: "left" | "right";
  tone?: "neutral" | "money" | "danger" | "financial";
};

type CompactTone = "income" | "expense";

function getPdfFonts(): PdfFonts {
  if (existsSync(SYSTEM_FONT_REGULAR) && existsSync(SYSTEM_FONT_BOLD)) {
    return {
      regular: SYSTEM_FONT_REGULAR,
      bold: SYSTEM_FONT_BOLD,
    };
  }

  const bundledFont = [
    BUNDLED_FONT_REGULAR,
    STANDALONE_FONT_REGULAR,
    SERVER_DIR_FONT_REGULAR,
  ].find((fontPath) => existsSync(fontPath));

  if (bundledFont) {
    return {
      regular: bundledFont,
      bold: bundledFont,
    };
  }

  return {
    regular: BUNDLED_FONT_REGULAR,
    bold: BUNDLED_FONT_REGULAR,
  };
}

function getBrandLogoPath() {
  return BRAND_LOGO_PATHS.find((logoPath) => existsSync(logoPath));
}

function toBuffer(doc: PDFKit.PDFDocument) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];

    doc.on("data", (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });

    doc.on("end", () => {
      resolve(Buffer.concat(chunks));
    });

    doc.on("error", reject);
  });
}

function n(value: unknown) {
  if (!value) return 0;

  if (typeof value === "object" && value !== null && "toNumber" in value) {
    return (value as { toNumber: () => number }).toNumber();
  }

  return Number(value || 0);
}

function formatoPesos(valor: number) {
  return `$ ${Number(valor || 0).toLocaleString("es-CO")}`;
}

function textoLimpio(value: unknown) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function joinParts(parts: Array<string | null | undefined>, fallback = "-") {
  const seen = new Set<string>();
  const valid = parts
    .map((part) => textoLimpio(part))
    .filter((part) => {
      if (!part || seen.has(part)) return false;
      seen.add(part);
      return true;
    });

  return valid.length ? valid.join(" | ") : fallback;
}

function financierasVentaTexto(source: Record<string, unknown>) {
  const detalle = extraerFinancierasDetalle(source);

  return joinParts(
    detalle.map((item) => `${item.nombre}: ${formatoPesos(item.valorBruto)}`)
  );
}

function financieraLabel(nombre: unknown) {
  const value = textoLimpio(nombre).toUpperCase();

  if (value === "SUMASPAY" || value === "SUMAS+") return "SU+PAY";
  if (value === "BOGOTA" || value === "BANCO BOGOTA") return "BANCO BOGOTA";
  if (value === "ALO-CREDIT" || value === "ALO CREDIT") return "ALO CREDIT";
  if (value === "FINSER PAY" || value === "FINSERPAY") return "FINSER";

  return value;
}

function normalizePaymentType(value: unknown) {
  const tipo = textoLimpio(value).toUpperCase();

  if (tipo === "TRANSFERENCIA") return "TRANSFERENCIA";
  if (tipo === "VOUCHER") return "VOUCHER";
  if (tipo === "EFECTIVO") return "EFECTIVO";

  return tipo;
}

function buildPaymentBreakdown(venta: Record<string, unknown>) {
  const primerValor = n(venta.primerValor);
  const segundoValor = n(venta.segundoValor);
  const hasSplitValues = primerValor > 0 || segundoValor > 0;
  const pagos = hasSplitValues
    ? [
        {
          tipo:
            normalizePaymentType(venta.ingreso1) ||
            normalizePaymentType(venta.tipoIngreso) ||
            "EFECTIVO",
          valor: primerValor,
        },
        {
          tipo: normalizePaymentType(venta.ingreso2),
          valor: segundoValor,
        },
      ]
    : [
        {
          tipo: normalizePaymentType(venta.tipoIngreso) || "EFECTIVO",
          valor: n(venta.ingreso),
        },
      ];

  return pagos.reduce(
    (acc, pago) => {
      if (pago.valor <= 0) return acc;

      if (pago.tipo === "TRANSFERENCIA") {
        acc.transferencia += pago.valor;
      } else if (pago.tipo === "VOUCHER") {
        acc.voucher += pago.valor;
      } else {
        acc.efectivo += pago.valor;
      }

      return acc;
    },
    { efectivo: 0, transferencia: 0, voucher: 0 }
  );
}

function buildFinancialColumns(catalogo?: CatalogoFinanciera[]) {
  const columnas = (catalogo || [])
    .map((item) => financieraLabel(item.nombre))
    .filter(Boolean);
  const baseColumns = columnas.length ? columnas : FALLBACK_FINANCIERAS_CIERRE;
  const seen = new Set<string>();

  return baseColumns.filter((nombre) => {
    if (seen.has(nombre)) return false;
    seen.add(nombre);
    return true;
  });
}

function financierasVentaDetalle(venta: Record<string, unknown>) {
  return extraerFinancierasDetalle(venta)
    .map((item) => ({
      nombre: financieraLabel(item.nombre),
      valor: n(item.valorBruto),
    }))
    .filter((item) => item.nombre && item.valor > 0);
}

function buildIngresoDetalle(label: string, neto: number, bruto?: number) {
  const tipo = normalizePaymentType(label) || "INGRESO";

  if (tipo === "VOUCHER") {
    if (bruto && Math.abs(bruto - neto) > 0.5) {
      return `VOUCHER bruto: ${formatoPesos(bruto)} | Neto caja: ${formatoPesos(neto)}`;
    }

    return `VOUCHER neto caja: ${formatoPesos(neto)}`;
  }

  return `${tipo}: ${formatoPesos(neto)}`;
}

function buildIngresosVenta(venta: Record<string, unknown>) {
  const primerIngresoNombre =
    textoLimpio(venta.ingreso1) || textoLimpio(venta.tipoIngreso) || "Ingreso";
  const segundoIngresoNombre = textoLimpio(venta.ingreso2) || "Ingreso 2";
  const pagosVenta = [
    {
      tipo: primerIngresoNombre,
      valor: n(venta.primerValor || venta.ingreso),
    },
    {
      tipo: segundoIngresoNombre,
      valor: n(venta.segundoValor),
    },
  ].filter((item) => item.tipo && item.valor > 0);
  const detalles = pagosVenta.map((pago) => {
    const tipo = normalizePaymentType(pago.tipo);
    const valorBruto =
      tipo === "VOUCHER"
        ? Math.round((pago.valor / 0.95) * 100) / 100
        : pago.valor;

    return buildIngresoDetalle(pago.tipo, pago.valor, valorBruto);
  });

  return joinParts(detalles, "NO HAY INGRESO");
}

function buildEquipoVenta(
  venta: Record<string, unknown>,
  registro?: Record<string, unknown>
) {
  return joinParts([
    textoLimpio(venta.servicio),
    textoLimpio(venta.descripcion) || textoLimpio(registro?.referenciaEquipo),
    textoLimpio(venta.serial || registro?.serialImei)
      ? `IMEI ${textoLimpio(venta.serial || registro?.serialImei)}`
      : null,
  ]);
}

function buildSaleTableRows(
  ventas: Array<Record<string, unknown> & { id: number }>,
  registrosPorVenta: Map<number, Record<string, unknown> | undefined>,
  catalogoFinancieras?: CatalogoFinanciera[]
) {
  const rows: SaleTableRow[] = ventas.map((venta) => {
    const registro = registrosPorVenta.get(venta.id);
    const pagos = buildPaymentBreakdown(venta);
    const financieras = financierasVentaDetalle(venta).reduce(
      (acc, item) => {
        acc[item.nombre] = (acc[item.nombre] || 0) + item.valor;
        return acc;
      },
      {} as Record<string, number>
    );

    return {
      venta: textoLimpio(venta.idVenta),
      servicio: textoLimpio(venta.servicio),
      cedula: textoLimpio(registro?.documentoNumero) || "-",
      imei: textoLimpio(venta.serial || registro?.serialImei),
      jalador: textoLimpio(venta.jalador || registro?.jaladorNombre),
      ingresos: n(venta.ingreso),
      detalleIngresos: buildIngresosVenta(venta),
      financieras,
      efectivo: pagos.efectivo,
      transferencia: pagos.transferencia,
      voucher: pagos.voucher,
      utilidad: n(venta.utilidad),
      vendedor: textoLimpio(venta.cerrador || registro?.asesorNombre),
      comision: n(venta.comision),
      salida: n(venta.salida),
      caja: valorCajaOperativa(n(venta.cajaOficina), (venta.sede as { soloInventarioPorCobrar?: boolean } | null)?.soloInventarioPorCobrar),
    };
  });

  const catalogColumns = buildFinancialColumns(catalogoFinancieras);
  const used = new Set<string>();
  const extras = new Set<string>();

  for (const row of rows) {
    Object.keys(row.financieras).forEach((nombre) => {
      if (Number(row.financieras[nombre] || 0) <= 0) return;
      used.add(nombre);
      if (!catalogColumns.includes(nombre)) extras.add(nombre);
    });
  }

  const financieras = [
    ...catalogColumns.filter((nombre) => used.has(nombre)),
    ...Array.from(extras).sort(),
  ];

  return { rows, financieras };
}

function moneyCell(value: number) {
  return Number(value || 0);
}

function detailIncomeCell(value: string) {
  const text = textoLimpio(value);
  return !text || text === "-" || text.toLowerCase() === "no hay ingreso"
    ? "NO HAY INGRESO"
    : text;
}

function buildTrialTotals(rows: SaleTableRow[], movimientos: CashMovementRow[]) {
  const totalFinancieras = rows.reduce(
    (acc, row) =>
      acc +
      Object.values(row.financieras).reduce(
        (finAcc, value) => finAcc + Number(value || 0),
        0
      ),
    0
  );
  const ingresosCaja = movimientos
    .filter((movimiento) => movimiento.tipo.toUpperCase() === "INGRESO")
    .reduce((acc, movimiento) => acc + Number(movimiento.valor || 0), 0);
  const egresosCaja = movimientos
    .filter((movimiento) => movimiento.tipo.toUpperCase() === "EGRESO")
    .reduce((acc, movimiento) => acc + Number(movimiento.valor || 0), 0);
  const ingresosVentas = rows.reduce(
    (acc, row) => acc + Number(row.ingresos || 0),
    0
  );

  return {
    ventas: rows.length,
    ingresosVentas,
    financieras: totalFinancieras,
    utilidad: rows.reduce((acc, row) => acc + Number(row.utilidad || 0), 0),
    comision: rows.reduce((acc, row) => acc + Number(row.comision || 0), 0),
    salida: rows.reduce((acc, row) => acc + Number(row.salida || 0), 0),
    caja: rows.reduce((acc, row) => acc + Number(row.caja || 0), 0),
    efectivo: rows.reduce((acc, row) => acc + Number(row.efectivo || 0), 0),
    transferencia: rows.reduce(
      (acc, row) => acc + Number(row.transferencia || 0),
      0
    ),
    voucher: rows.reduce((acc, row) => acc + Number(row.voucher || 0), 0),
    ingresosCaja,
    egresosCaja,
    cajaNeta: ingresosCaja - egresosCaja,
    ingresosAcumulados: ingresosVentas + ingresosCaja,
  };
}

function trialExcelColumnWidth(header: string, financieras: string[]) {
  if (financieras.includes(header)) return 19;
  if (header === "JALADOR") return 17;
  if (header === "CEDULA") return 16;
  if (header === "DETALLES DE INGRESO") return 32;
  if (header === "IMEI") return 19;
  if (header === "SERVICIO") return 22;

  return header.length < 9 ? 14 : 17;
}

async function buildExcelCierreTabla(params: {
  periodoKey: string;
  cobertura: string;
  rows: SaleTableRow[];
  financieras: string[];
  movimientos: CashMovementRow[];
  cajaAcumulada: number;
}) {
  const totals = buildTrialTotals(params.rows, params.movimientos);
  const headers = [
    "# VENTA",
    "SERVICIO",
    "CEDULA",
    "IMEI",
    "JALADOR",
    "INGRESOS",
    "DETALLES DE INGRESO",
    ...params.financieras,
    "UTILIDAD",
    "VENDEDOR",
    "COMISION",
    "SALIDA",
    "CAJA",
  ];

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CONECTAMOS.APP";
  workbook.created = new Date();
  workbook.modified = new Date();

  const worksheet = workbook.addWorksheet("Cierre del dia", {
    properties: {
      defaultRowHeight: 20,
    },
    views: [
      {
        state: "frozen",
        ySplit: 9,
        showGridLines: false,
      },
    ],
  });
  const totalColumns = headers.length;
  const moneyHeaders = new Set([
    "INGRESOS",
    ...params.financieras,
    "UTILIDAD",
    "COMISION",
    "SALIDA",
    "CAJA",
    "VALOR",
  ]);
  const logoPath = getBrandLogoPath();

  worksheet.columns = headers.map((header) => ({
    key: header,
    width: trialExcelColumnWidth(header, params.financieras),
  }));

  worksheet.mergeCells(1, 3, 1, totalColumns);
  worksheet.mergeCells(2, 3, 2, totalColumns);
  worksheet.mergeCells(3, 3, 3, totalColumns);
  worksheet.mergeCells(4, 3, 4, totalColumns);
  worksheet.getCell(1, 3).value = "CONECTAMOS FINAN SERVICES S.A.S";
  worksheet.getCell(2, 3).value = "CIERRE DEL DIA";
  worksheet.getCell(3, 3).value = `${params.periodoKey} | ${params.cobertura}`;
  worksheet.getCell(4, 3).value =
    "Cierre con ventas, financieras y caja. La utilidad corresponde a las ventas antes de notas crédito.";

  [1, 2, 3, 4].forEach((rowNumber) => {
    const row = worksheet.getRow(rowNumber);
    row.height = rowNumber === 2 ? 28 : 22;
    row.eachCell((cell) => {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: rowNumber === 2 ? "FF151923" : "FFF7F8FA" },
      };
      cell.font = {
        bold: rowNumber <= 2,
        color: { argb: rowNumber === 2 ? "FFFFFFFF" : "FF151923" },
        size: rowNumber === 2 ? 18 : 11,
      };
      cell.alignment = { vertical: "middle" };
    });
  });

  if (logoPath) {
    const logoId = workbook.addImage({
      filename: logoPath,
      extension: "png",
    });
    worksheet.addImage(logoId, {
      tl: { col: 0.15, row: 0.2 },
      ext: { width: 92, height: 92 },
    });
  }

  const metricRows = [
    {
      rowNumber: 6,
      items: [
        ["VENTAS", totals.ventas],
        ["INGRESOS", totals.ingresosAcumulados],
        ["COBROS DIRECTOS NETOS", totals.ingresosVentas],
        ["INGRESO CAJA", totals.ingresosCaja],
        ["CAJA ACUMULADA", params.cajaAcumulada],
      ],
    },
    {
      rowNumber: 7,
      items: [
        ["TRANSFERENCIA", totals.transferencia],
        ["VOUCHER", totals.voucher],
        ["FINANCIERAS", totals.financieras],
        ["CAJA NETA DIA", totals.cajaNeta],
      ],
    },
  ];

  metricRows.forEach(({ rowNumber, items }) => {
    const metricRow = worksheet.getRow(rowNumber);
    metricRow.height = 28;

    items.forEach(([label, value], index) => {
      const labelCell = worksheet.getCell(rowNumber, index * 2 + 1);
      const valueCell = worksheet.getCell(rowNumber, index * 2 + 2);
      const isMainIncome = label === "INGRESOS";

      labelCell.value = label;
      valueCell.value = value;
      labelCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: isMainIncome ? "FFEAF7F0" : "FFF1F3F7" },
      };
      valueCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFFEFEFE" },
      };
      labelCell.font = {
        bold: true,
        color: { argb: isMainIncome ? "FF1F6B4F" : "FF334155" },
        size: 9,
      };
      valueCell.font = {
        bold: true,
        color: { argb: isMainIncome ? "FF1F6B4F" : "FF151923" },
        size: 11,
      };
      valueCell.numFmt =
        label === "VENTAS" ? "0" : '"$"#,##0;[Red]-"$"#,##0';
      labelCell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
      valueCell.alignment = { horizontal: "center", vertical: "middle" };
      [labelCell, valueCell].forEach((cell) => {
        cell.border = {
          top: { style: "thin", color: { argb: "FFD7DCE5" } },
          left: { style: "thin", color: { argb: "FFD7DCE5" } },
          bottom: { style: "thin", color: { argb: "FFD7DCE5" } },
          right: { style: "thin", color: { argb: "FFD7DCE5" } },
        };
      });
    });
  });

  worksheet.addRow([]);
  const headerRow = worksheet.addRow(headers);
  headerRow.height = 25;
  headerRow.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF151923" },
    };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 9 };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = {
      top: { style: "thin", color: { argb: "FF151923" } },
      left: { style: "thin", color: { argb: "FF404A5F" } },
      bottom: { style: "thin", color: { argb: "FFB08A3A" } },
      right: { style: "thin", color: { argb: "FF404A5F" } },
    };
  });

  params.rows.forEach((saleRow, index) => {
    const row = worksheet.addRow([
      saleRow.venta,
      saleRow.servicio,
      saleRow.cedula,
      saleRow.imei,
      saleRow.jalador,
      moneyCell(saleRow.ingresos),
      detailIncomeCell(saleRow.detalleIngresos),
      ...params.financieras.map((nombre) =>
        moneyCell(saleRow.financieras[nombre] || 0)
      ),
      moneyCell(saleRow.utilidad),
      saleRow.vendedor,
      moneyCell(saleRow.comision),
      moneyCell(saleRow.salida),
      moneyCell(saleRow.caja),
    ]);
    row.height = 22;
    row.eachCell((cell, colNumber) => {
      const header = headers[colNumber - 1];
      const cajaTone =
        header === "CAJA" && saleRow.caja < 0
          ? "expense"
          : header === "CAJA" && saleRow.caja >= 0
            ? "income"
            : null;
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb:
            cajaTone === "expense"
              ? "FFFFF1F2"
              : cajaTone === "income"
                ? "FFECFDF5"
                : index % 2 === 0
                  ? "FFFFFFFF"
                  : "FFF7F8FA",
        },
      };
      cell.font = {
        color: {
          argb:
            cajaTone === "expense" || header === "SALIDA"
              ? "FF9F2737"
              : cajaTone === "income"
                ? "FF16694F"
                : "FF151923",
        },
        size: 9,
      };
      cell.alignment = {
        horizontal: moneyHeaders.has(header) ? "right" : "left",
        vertical: "middle",
        wrapText: header === "DETALLES DE INGRESO",
      };
      cell.border = {
        bottom: { style: "thin", color: { argb: "FFE2E5EA" } },
      };

      if (moneyHeaders.has(header)) {
        cell.numFmt = '"$"#,##0;[Red]-"$"#,##0';
      }
    });
  });

  const totalsRow = worksheet.addRow([
    "TOTALES",
    "",
    "",
    "",
    "",
    totals.ingresosAcumulados,
    `Cobros directos netos: ${formatoPesos(totals.ingresosVentas)} | Caja: ${formatoPesos(
      totals.ingresosCaja
    )} | Transferencia: ${formatoPesos(
      totals.transferencia
    )} | Voucher: ${formatoPesos(totals.voucher)}`,
    ...params.financieras.map((nombre) =>
      params.rows.reduce(
        (acc, row) => acc + Number(row.financieras[nombre] || 0),
        0
      )
    ),
    totals.utilidad,
    "",
    totals.comision,
    totals.salida,
    totals.caja,
  ]);
  totalsRow.height = 24;
  totalsRow.eachCell((cell, colNumber) => {
    const header = headers[colNumber - 1];
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFFF7E6" },
    };
    cell.font = { bold: true, color: { argb: "FF6E531F" }, size: 9 };
    cell.alignment = {
      horizontal: moneyHeaders.has(header) ? "right" : "left",
      vertical: "middle",
    };
    cell.border = {
      top: { style: "thin", color: { argb: "FFB08A3A" } },
      bottom: { style: "thin", color: { argb: "FFB08A3A" } },
    };
    if (moneyHeaders.has(header)) {
      cell.numFmt = '"$"#,##0;[Red]-"$"#,##0';
    }
  });

  worksheet.addRow([]);
  const cajaTitleRow = worksheet.addRow(["FLUJO DE CAJA DEL DIA"]);
  worksheet.mergeCells(cajaTitleRow.number, 1, cajaTitleRow.number, 6);
  cajaTitleRow.height = 24;
  cajaTitleRow.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF151923" },
    };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.alignment = { vertical: "middle" };
  });

  const cajaSummaryRow = worksheet.addRow([
    "INGRESOS CAJA",
    totals.ingresosCaja,
    "EGRESOS CAJA",
    totals.egresosCaja,
    "NETO CAJA DIA",
    totals.cajaNeta,
  ]);
  cajaSummaryRow.height = 25;
  cajaSummaryRow.eachCell((cell, colNumber) => {
    const isLabel = colNumber % 2 === 1;
    const value = Number(cell.value || 0);
    const isEgresoValue = !isLabel && colNumber === 4;
    const isIngresoValue = !isLabel && colNumber === 2;
    const isNegativeValue = !isLabel && value < 0;
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: {
        argb:
          isEgresoValue || isNegativeValue
            ? "FFFFF1F2"
            : isIngresoValue
              ? "FFECFDF5"
              : isLabel
                ? "FFF1F3F7"
                : "FFFFFFFF",
      },
    };
    cell.font = {
      bold: true,
      color: {
        argb:
          isEgresoValue || isNegativeValue
            ? "FF9F2737"
            : isIngresoValue
              ? "FF16694F"
              : isLabel
                ? "FF334155"
                : "FF151923",
      },
      size: 9,
    };
    cell.alignment = {
      horizontal: isLabel ? "center" : "right",
      vertical: "middle",
    };
    cell.border = {
      top: { style: "thin", color: { argb: "FFD7DCE5" } },
      left: { style: "thin", color: { argb: "FFD7DCE5" } },
      bottom: { style: "thin", color: { argb: "FFD7DCE5" } },
      right: { style: "thin", color: { argb: "FFD7DCE5" } },
    };
    if (!isLabel) {
      cell.numFmt = '"$"#,##0;[Red]-"$"#,##0';
    }
  });

  worksheet.addRow([]);
  const detailNotice = worksheet.addRow(["Detalle de movimientos: hoja Movimientos de caja"]);
  worksheet.mergeCells(detailNotice.number, 1, detailNotice.number, Math.min(6, totalColumns));
  detailNotice.height = 28;
  detailNotice.font = { bold: true, size: 11, color: { argb: "FF151923" } };
  detailNotice.alignment = { vertical: "middle", wrapText: true };
  worksheet.addRow([`${params.movimientos.length} movimientos registrados`]);

  const cashWorksheet = workbook.addWorksheet("Movimientos de caja", {
    views: [{ state: "frozen", ySplit: 5, showGridLines: false }],
    properties: { defaultRowHeight: 24 },
  });
  cashWorksheet.columns = [18, 25, 16, 85, 30, 22].map(width => ({ width }));
  cashWorksheet.mergeCells("A1:F1");
  cashWorksheet.getCell("A1").value = "CIERRE DEL DÍA · MOVIMIENTOS DE CAJA";
  cashWorksheet.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF151923" } };
  cashWorksheet.getRow(1).height = 28;
  cashWorksheet.mergeCells("A2:F2");
  cashWorksheet.getCell("A2").value = `${params.periodoKey} | ${params.cobertura} | ${params.movimientos.length} movimientos`;
  cashWorksheet.mergeCells("A3:F3");
  cashWorksheet.getCell("A3").value = "En las continuaciones del detalle, el valor aparece sólo en la primera fila del movimiento.";
  cashWorksheet.getCell("A3").font = { size: 10, color: { argb: "FF64748B" } };
  cashWorksheet.addRow([]);
  const cajaHeaderRow = cashWorksheet.addRow(["REFERENCIA", "FECHA Y HORA (BOGOTÁ)", "MOVIMIENTO", "CONCEPTO Y DETALLE", "SEDE", "VALOR"]);
  cajaHeaderRow.height = 30;
  cajaHeaderRow.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF2B3446" },
    };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.alignment = { horizontal: "left", vertical: "middle", wrapText: true };
    cell.border = {
      bottom: { style: "thin", color: { argb: "FFB08A3A" } },
    };
  });

  params.movimientos.forEach((movimiento, index) => {
    const parts = cashMovementExcelParts(cashMovementDetails(movimiento));
    parts.forEach((detail, partIndex) => {
    const row = cashWorksheet.addRow([
      `${cashMovementReference(movimiento)}${partIndex ? " (continuación)" : ""}`,
      partIndex ? "" : cashMovementDate(movimiento),
      movimiento.tipo,
      detail,
      movimiento.sedeNombre,
      partIndex ? null : moneyCell(movimiento.valor),
    ]);
    const detailLines = detail.split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(Array.from(line).length / 70)), 0);
    const siteLines = movimiento.sedeNombre.split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(Array.from(line).length / 25)), 0);
    row.height = Math.min(409, Math.max(48, Math.max(detailLines, siteLines) * 15 + 14));
    row.eachCell((cell, colNumber) => {
      const isEgreso = movimiento.tipo.toUpperCase() === "EGRESO";
      const isIngreso = movimiento.tipo.toUpperCase() === "INGRESO";
      cell.font = {
        color: {
          argb: isEgreso ? "FF9F2737" : isIngreso ? "FF16694F" : "FF151923",
        },
        size: 10,
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: isEgreso
            ? "FFFFF1F2"
            : isIngreso
              ? "FFECFDF5"
              : index % 2 === 0
                ? "FFFFFFFF"
                : "FFF7F8FA",
        },
      };
      cell.alignment = {
        horizontal: colNumber === 6 ? "right" : "left",
        vertical: "top",
        wrapText: true,
      };
      cell.border = {
        bottom: { style: "thin", color: { argb: "FFE2E5EA" } },
      };
      if (colNumber === 6) {
        cell.numFmt = '"$"#,##0;[Red]-"$"#,##0';
      }
    });
    });
  });
  cashWorksheet.autoFilter = { from: { row: cajaHeaderRow.number, column: 1 }, to: { row: cashWorksheet.rowCount, column: 6 } };
  cashWorksheet.pageSetup = { orientation: "landscape", paperSize: 5, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:5" };

  worksheet.autoFilter = {
    from: { row: headerRow.number, column: 1 },
    to: { row: headerRow.number, column: totalColumns },
  };
  worksheet.pageSetup = {
    orientation: "landscape",
    paperSize: 5,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
  };

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

function fitColumns(
  columns: CompactColumn[],
  availableWidth: number
) {
  const totalWidth = columns.reduce((acc, column) => acc + column.width, 0);
  const scale = totalWidth > availableWidth ? availableWidth / totalWidth : 1;

  return columns.map((column) => ({
    ...column,
    width: column.width * scale,
  }));
}

function drawCompactTableHeader(
  doc: PDFKit.PDFDocument,
  columns: CompactColumn[],
  y: number,
  x: number,
  fonts: PdfFonts
) {
  let cursorX = x;
  const headerHeight = 28;

  for (const column of columns) {
    const headerFontSize =
      column.tone === "financial"
        ? 5.6
        : column.title.length > 9
          ? 5.8
          : 6.1;
    const fillColor =
      column.tone === "financial"
        ? "#2b3446"
        : column.tone === "danger"
          ? "#7e2735"
          : column.tone === "money"
            ? "#1f6b4f"
            : "#151923";

    doc
      .rect(cursorX, y, column.width, headerHeight)
      .fillAndStroke(fillColor, "#334155");

    const title =
      column.tone === "financial"
        ? column.title.replace(/\s+/g, "\n")
        : column.title;

    doc
      .fillColor("#ffffff")
      .font(fonts.bold)
      .fontSize(headerFontSize)
      .text(title, cursorX + 2, y + 5, {
        width: Math.max(8, column.width - 4),
        height: headerHeight - 8,
        align: "center",
        ellipsis: true,
      });
    cursorX += column.width;
  }

  return y + headerHeight;
}

function drawCompactRow(
  doc: PDFKit.PDFDocument,
  columns: CompactColumn[],
  values: Record<string, string>,
  y: number,
  x: number,
  rowHeight: number,
  fonts: PdfFonts,
  options?: {
    index?: number;
    rowTone?: CompactTone;
    cellTones?: Record<string, CompactTone>;
  }
) {
  let cursorX = x;
  const rowFill =
    options?.rowTone === "expense"
      ? "#fff1f2"
      : options?.rowTone === "income"
        ? "#ecfdf5"
        : options?.index !== undefined && options.index % 2 === 1
      ? "#f8fafc"
      : "#ffffff";

  for (const column of columns) {
    const activeTone = options?.cellTones?.[column.key] ?? options?.rowTone;
    const cellFill =
      activeTone === "expense"
        ? "#fff1f2"
        : activeTone === "income"
          ? "#ecfdf5"
          : rowFill;
    const toneColor =
      activeTone === "expense"
        ? "#9f2737"
        : activeTone === "income"
          ? "#16694f"
          : column.tone === "danger"
        ? "#9f2737"
        : column.tone === "financial"
          ? "#2f4d75"
          : column.tone === "money"
            ? "#16694f"
            : "#151923";

    doc.rect(cursorX, y, column.width, rowHeight).fillAndStroke(cellFill, "#e5e7eb");
    doc
      .fillColor(toneColor)
      .font(column.tone ? fonts.bold : fonts.regular)
      .fontSize(column.key === "jalador" ? 5.9 : 6.2)
      .text(values[column.key] || "-", cursorX + 2, y + 4, {
        width: Math.max(8, column.width - 4),
        height: rowHeight - 8,
        align: column.align ?? "left",
        ellipsis: true,
      });
    cursorX += column.width;
  }

  return y + rowHeight;
}

function drawTrialMetricCard(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  label: string,
  value: string,
  fonts: PdfFonts,
  accent: string
) {
  const valueSize = value.length > 18 ? 11 : value.length > 14 ? 12 : 13.5;

  doc.roundedRect(x, y, width, 46, 10).fillAndStroke("#ffffff", "#d9dee8");
  doc.roundedRect(x + 10, y + 12, 4, 22, 2).fill(accent);
  doc
    .fillColor("#667085")
    .font(fonts.bold)
    .fontSize(6.8)
    .text(label.toUpperCase(), x + 22, y + 10, {
      width: width - 34,
      characterSpacing: 0.7,
      ellipsis: true,
    });
  doc
    .fillColor("#151923")
    .font(fonts.bold)
    .fontSize(valueSize)
    .text(value, x + 22, y + 25, {
      width: width - 34,
      ellipsis: true,
    });
}

function drawSalesComparisonChart(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  currentSales: number,
  previousSales: number,
  fonts: PdfFonts
) {
  const chartHeight = 66;
  const maxSales = Math.max(currentSales, previousSales, 1);
  const currentWidth =
    currentSales > 0 ? Math.max(8, ((width - 170) * currentSales) / maxSales) : 0;
  const previousWidth =
    previousSales > 0
      ? Math.max(8, ((width - 170) * previousSales) / maxSales)
      : 0;
  const diff = currentSales - previousSales;
  const diffText =
    previousSales === 0
      ? currentSales > 0
        ? "Sin ventas en el periodo anterior"
        : "Sin variacion"
      : `${diff >= 0 ? "+" : ""}${diff} ventas vs periodo anterior`;

  doc.roundedRect(x, y, width, chartHeight, 12).fillAndStroke("#ffffff", "#d9dee8");
  doc
    .fillColor("#151923")
    .font(fonts.bold)
    .fontSize(10)
    .text("Comparativo de ventas", x + 14, y + 11, { width: width - 28 });
  doc
    .fillColor(diff >= 0 ? "#1f6b4f" : "#9f2737")
    .font(fonts.bold)
    .fontSize(8)
    .text(diffText, x + width - 210, y + 12, {
      width: 190,
      align: "right",
      ellipsis: true,
    });

  const barX = x + 100;
  const barWidth = width - 170;
  const currentY = y + 34;
  const previousY = y + 49;

  doc
    .fillColor("#667085")
    .font(fonts.bold)
    .fontSize(7)
    .text("Periodo", x + 14, currentY - 1, { width: 70 })
    .text("Anterior", x + 14, previousY - 1, { width: 70 });
  doc.roundedRect(barX, currentY, barWidth, 8, 4).fill("#edf0f5");
  doc.roundedRect(barX, previousY, barWidth, 8, 4).fill("#edf0f5");
  if (currentWidth > 0) {
    doc.roundedRect(barX, currentY, currentWidth, 8, 4).fill("#1f6b4f");
  }
  if (previousWidth > 0) {
    doc.roundedRect(barX, previousY, previousWidth, 8, 4).fill("#7a8799");
  }
  doc
    .fillColor("#151923")
    .font(fonts.bold)
    .fontSize(8)
    .text(String(currentSales), barX + barWidth + 12, currentY - 1, {
      width: 44,
      align: "right",
    })
    .text(String(previousSales), barX + barWidth + 12, previousY - 1, {
      width: 44,
      align: "right",
    });
}

function drawCierreContinuationHeader(
  doc: PDFKit.PDFDocument,
  title: string,
  periodoLabel: string,
  cobertura: string,
  fonts: PdfFonts
) {
  doc.rect(0, 0, doc.page.width, doc.page.height).fill("#f5f6f8");
  doc.rect(22, 20, doc.page.width - 44, 4).fill("#e30613");
  doc
    .fillColor("#11161d")
    .font(fonts.bold)
    .fontSize(15)
    .text(title, 22, 34, { width: 520 });
  doc
    .fillColor("#64748b")
    .font(fonts.regular)
    .fontSize(7.5)
    .text(`${periodoLabel} | ${cobertura}`, 22, 54, { width: 520 });

  return 72;
}

function drawCierrePageFooters(
  doc: PDFKit.PDFDocument,
  periodoLabel: string,
  cobertura: string,
  fonts: PdfFonts
) {
  const range = doc.bufferedPageRange();
  const generatedAt = new Date().toLocaleString("es-CO", {
    timeZone: "America/Bogota",
  });

  for (let index = range.start; index < range.start + range.count; index += 1) {
    doc.switchToPage(index);
    const footerY = doc.page.height - 32;
    doc
      .moveTo(22, footerY - 8)
      .lineTo(doc.page.width - 22, footerY - 8)
      .lineWidth(0.6)
      .strokeColor("#d7dce3")
      .stroke();
    doc
      .fillColor("#7a8493")
      .font(fonts.regular)
      .fontSize(6.5)
      .text(
        `CONECTAMOS | ${periodoLabel} | ${cobertura} | Generado: ${generatedAt}`,
        22,
        footerY,
        { width: doc.page.width - 160, height: 8, lineBreak: false }
      );
    doc
      .fillColor("#11161d")
      .font(fonts.bold)
      .text(`Pagina ${index - range.start + 1} de ${range.count}`, doc.page.width - 118, footerY, {
        width: 96,
        align: "right",
        height: 8,
        lineBreak: false,
      });
  }
}

async function buildPdfCierreTabla(params: {
  periodoLabel: string;
  cobertura: string;
  rows: SaleTableRow[];
  financieras: string[];
  movimientos: CashMovementRow[];
  cajaAcumulada: number;
  previousSalesCount: number;
  fonts: PdfFonts;
}) {
  const doc = new PDFDocument({
    size: "A3",
    layout: "landscape",
    margin: 22,
    bufferPages: true,
    font: params.fonts.regular,
    info: {
      Title: "Cierre oficial",
      Author: "CONECTAMOS.APP",
    },
  });
  const bufferPromise = toBuffer(doc);
  const contentWidth = doc.page.width - 44;
  const tableX = 22;
  const logoPath = getBrandLogoPath();
  const totals = buildTrialTotals(params.rows, params.movimientos);

  const columns = fitColumns(
    [
      { key: "venta", title: "# VENTA", width: 56 },
      { key: "servicio", title: "SERVICIO", width: 70 },
      { key: "cedula", title: "CEDULA", width: 70 },
      { key: "imei", title: "IMEI", width: 86 },
      { key: "jalador", title: "JALADOR", width: 96 },
      { key: "ingresos", title: "INGRESOS", width: 72, align: "right", tone: "money" },
      { key: "detalleIngresos", title: "DETALLES DE INGRESO", width: 120 },
      ...params.financieras.map((nombre) => ({
        key: `fin_${nombre}`,
        title: nombre,
        width: 86,
        align: "right" as const,
        tone: "financial" as const,
      })),
      { key: "utilidad", title: "UTILIDAD", width: 84, align: "right", tone: "money" },
      { key: "vendedor", title: "VENDEDOR", width: 78 },
      { key: "comision", title: "COMISION", width: 66, align: "right", tone: "danger" },
      { key: "salida", title: "SALIDA", width: 66, align: "right", tone: "danger" },
      { key: "caja", title: "CAJA", width: 76, align: "right", tone: "money" },
    ],
    contentWidth
  );

  doc.rect(0, 0, doc.page.width, doc.page.height).fill("#f5f6f8");
  doc.roundedRect(tableX, 18, contentWidth, 86, 16).fill("#11161d");
  doc.roundedRect(tableX, 18, 8, 86, 4).fill("#e30613");

  doc.roundedRect(tableX + 22, 32, 58, 58, 14).fill("#ffffff");
  if (logoPath) {
    try {
      doc.image(logoPath, tableX + 27, 37, { fit: [48, 48], align: "center" });
    } catch {
      doc
        .fillColor("#ef3333")
        .font(params.fonts.bold)
        .fontSize(10)
        .text("C", tableX + 46, 53);
    }
  }

  doc
    .fillColor("#ffffff")
    .font(params.fonts.bold)
    .fontSize(21)
    .text("CIERRE DEL DIA", tableX + 98, 30, { width: 360 });
  doc
    .fillColor("#ffffff")
    .font(params.fonts.bold)
    .fontSize(8)
    .text("CONECTAMOS FINAN SERVICES S.A.S", tableX + 98, 58, {
      width: 270,
      characterSpacing: 0.8,
    });
  doc
    .fillColor("#b8c0cc")
    .font(params.fonts.regular)
    .fontSize(8)
    .text(`${params.periodoLabel} | ${params.cobertura}`, tableX + 98, 75, {
      width: 360,
    });

  doc.roundedRect(doc.page.width - 294, 32, 242, 58, 12).fill("#ffffff");
  doc
    .fillColor("#64748b")
    .font(params.fonts.bold)
    .fontSize(7)
    .text("CAJA ACUMULADA", doc.page.width - 278, 41, {
      width: 208,
      characterSpacing: 0.6,
    });
  doc
    .fillColor(params.cajaAcumulada < 0 ? "#9f2737" : "#1f6b4f")
    .font(params.fonts.bold)
    .fontSize(15)
    .text(formatoPesos(params.cajaAcumulada), doc.page.width - 278, 55, {
      width: 208,
      align: "left",
      ellipsis: true,
    });
  doc
    .fillColor("#64748b")
    .font(params.fonts.regular)
    .fontSize(6.4)
    .text("Ventas + movimientos de caja", doc.page.width - 278, 76, {
      width: 190,
    });

  const metricCards = [
    {
      label: "Ventas del dia",
      value: String(totals.ventas),
      color: "#e30613",
    },
    {
      label: "Cobros directos netos",
      value: formatoPesos(totals.ingresosVentas),
      color: "#1f6b4f",
    },
    {
      label: "Utilidad antes de notas crédito",
      value: formatoPesos(totals.utilidad),
      color: "#1f6b4f",
    },
    {
      label: "Caja de ventas",
      value: formatoPesos(totals.caja),
      color: totals.caja < 0 ? "#9f2737" : "#1f6b4f",
    },
    {
      label: "Efectivo",
      value: formatoPesos(totals.efectivo),
      color: "#374151",
    },
    {
      label: "Transferencias",
      value: formatoPesos(totals.transferencia),
      color: "#374151",
    },
    {
      label: "Voucher neto",
      value: formatoPesos(totals.voucher),
      color: "#b45309",
    },
    {
      label: "Financieras",
      value: formatoPesos(totals.financieras),
      color: "#374151",
    },
  ];
  const metricGap = 12;
  const cardsPerRow = 4;
  const metricWidth =
    (contentWidth - metricGap * (cardsPerRow - 1)) / cardsPerRow;

  metricCards.forEach((metric, index) => {
    const rowIndex = Math.floor(index / cardsPerRow);
    const columnIndex = index % cardsPerRow;
    const x = tableX + columnIndex * (metricWidth + metricGap);
    const cardY = 120 + rowIndex * 54;

    drawTrialMetricCard(
      doc,
      x,
      cardY,
      metricWidth,
      metric.label,
      metric.value,
      params.fonts,
      metric.color
    );
  });

  drawSalesComparisonChart(
    doc,
    tableX,
    231,
    contentWidth,
    totals.ventas,
    params.previousSalesCount,
    params.fonts
  );

  let y = 321;
  doc
    .fillColor("#0f172a")
    .font(params.fonts.bold)
    .fontSize(10.5)
    .text("DETALLE DE VENTAS Y FINANCIERAS", tableX, 307);
  y = drawCompactTableHeader(doc, columns, y, tableX, params.fonts);

  if (!params.rows.length) {
    doc
      .fillColor("#64748b")
      .font(params.fonts.regular)
      .fontSize(10)
      .text("No hay ventas registradas para este dia.", tableX, y + 18);
    y += 58;
  } else {
    for (const row of params.rows) {
      if (y + 25 > doc.page.height - 38) {
        doc.addPage();
        y = drawCierreContinuationHeader(
          doc,
          "DETALLE DE VENTAS - CONTINUACION",
          params.periodoLabel,
          params.cobertura,
          params.fonts
        );
        y = drawCompactTableHeader(doc, columns, y, tableX, params.fonts);
      }

      const values: Record<string, string> = {
        venta: row.venta,
        servicio: row.servicio,
        cedula: row.cedula,
        imei: row.imei,
        jalador: row.jalador,
        ingresos: formatoPesos(row.ingresos),
        detalleIngresos: detailIncomeCell(row.detalleIngresos),
        utilidad: formatoPesos(row.utilidad),
        vendedor: row.vendedor,
        comision: formatoPesos(row.comision),
        salida: formatoPesos(row.salida),
        caja: formatoPesos(row.caja),
      };

      params.financieras.forEach((nombre) => {
        values[`fin_${nombre}`] = formatoPesos(row.financieras[nombre] || 0);
      });

      y = drawCompactRow(doc, columns, values, y, tableX, 25, params.fonts, {
        index: params.rows.indexOf(row),
        cellTones:
          row.caja < 0
            ? { caja: "expense" }
            : row.caja >= 0
              ? { caja: "income" }
              : undefined,
      });
    }
  }

  doc.addPage();
  y = drawCierreContinuationHeader(
    doc,
    "CIERRE DEL DIA - FLUJO DE CAJA",
    params.periodoLabel,
    params.cobertura,
    params.fonts
  );

  doc
    .roundedRect(tableX, y, contentWidth, 108, 14)
    .fillAndStroke("#ffffff", "#d9dee8");
  doc
    .fillColor("#151923")
    .font(params.fonts.bold)
    .fontSize(12)
    .text("RESUMEN DE MOVIMIENTOS", tableX + 16, y + 13);
  doc
    .fillColor("#667085")
    .font(params.fonts.regular)
    .fontSize(8)
    .text(
      "Movimientos manuales y cartera incluidos en el cierre.",
      tableX + 16,
      y + 32,
      { width: 420 }
    );
  doc
    .roundedRect(tableX + contentWidth - 104, y + 12, 88, 24, 12)
    .fill("#f1f3f6");
  doc
    .fillColor("#475467")
    .font(params.fonts.bold)
    .fontSize(7)
    .text(`${params.movimientos.length} MOVIMIENTOS`, tableX + contentWidth - 96, y + 20, {
      width: 72,
      align: "center",
    });

  [
    {
      label: "Caja desde ventas",
      value: formatoPesos(totals.caja),
      color: totals.caja < 0 ? "#9f2737" : "#1f6b4f",
    },
    {
      label: "Ingresos manuales",
      value: formatoPesos(totals.ingresosCaja),
      color: "#1f6b4f",
    },
    {
      label: "Egresos manuales",
      value: formatoPesos(totals.egresosCaja),
      color: "#9f2737",
    },
    {
      label: "Balance movimientos",
      value: formatoPesos(totals.cajaNeta),
      color: totals.cajaNeta < 0 ? "#9f2737" : "#1f6b4f",
    },
  ].forEach((item, index) => {
    const gap = 12;
    const cardWidth = (contentWidth - 32 - gap * 3) / 4;
    const cardX = tableX + 16 + index * (cardWidth + gap);
    drawTrialMetricCard(
      doc,
      cardX,
      y + 50,
      cardWidth,
      item.label,
      item.value,
      params.fonts,
      item.color
    );
  });

  y += 128;
  doc
    .fillColor("#151923")
    .font(params.fonts.bold)
    .fontSize(10.5)
    .text("DETALLE DE MOVIMIENTOS", tableX, y);
  y += 18;

  y = drawCashMovementsTable(doc, params.movimientos, {
    x: tableX, y, width: contentWidth, bottomMargin: 38, fonts: params.fonts,
    formatAmount: formatoPesos,
    onPage: () => {
      doc.addPage();
      return drawCierreContinuationHeader(doc, "MOVIMIENTOS DE CAJA - CONTINUACION", params.periodoLabel, params.cobertura, params.fonts);
    },
  });

  if (!params.movimientos.length) {
    doc
      .fillColor("#64748b")
      .font(params.fonts.regular)
      .fontSize(9)
      .text("No hay ingresos o egresos registrados para este dia.", tableX, y + 16);
  }

  drawCierrePageFooters(
    doc,
    params.periodoLabel,
    params.cobertura,
    params.fonts
  );
  doc.end();
  return bufferPromise;
}

function drawMetric(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  label: string,
  value: string,
  fonts: PdfFonts,
  options?: { accent?: string }
) {
  doc
    .roundedRect(x, y, width, 74, 12)
    .fillAndStroke("#f8fafc", "#dbe3ef");

  doc
    .fillColor("#64748b")
    .font(fonts.bold)
    .fontSize(8)
    .text(label.toUpperCase(), x + 14, y + 13, {
      width: width - 28,
      characterSpacing: 0.7,
    });

  doc
    .fillColor(options?.accent || "#0f172a")
    .font(fonts.bold)
    .fontSize(16)
    .text(value, x + 14, y + 36, {
      width: width - 28,
      ellipsis: true,
    });
}

function drawSectionTitle(
  doc: PDFKit.PDFDocument,
  title: string,
  y: number,
  fonts: PdfFonts
) {
  doc
    .fillColor("#0f172a")
    .font(fonts.bold)
    .fontSize(13)
    .text(title, 36, y);

  return y + 22;
}

function ensureSpace(
  doc: PDFKit.PDFDocument,
  y: number,
  requiredHeight: number,
  fonts: PdfFonts,
  title: string
) {
  if (y + requiredHeight <= 716) {
    return y;
  }

  doc.addPage();
  return drawSectionTitle(doc, title, 44, fonts);
}

function drawSaleField(
  doc: PDFKit.PDFDocument,
  label: string,
  value: string,
  x: number,
  y: number,
  width: number,
  fonts: PdfFonts
) {
  doc
    .fillColor("#475569")
    .font(fonts.bold)
    .fontSize(7.5)
    .text(label.toUpperCase(), x, y, {
      width,
      characterSpacing: 0.4,
    });

  doc
    .fillColor("#0f172a")
    .font(fonts.regular)
    .fontSize(8.4)
    .text(value, x, y + 12, {
      width,
      height: 28,
      ellipsis: true,
      lineGap: 1.2,
    });
}

function drawSaleDetailCard(
  doc: PDFKit.PDFDocument,
  row: SaleDetailRow,
  y: number,
  contentWidth: number,
  fonts: PdfFonts
) {
  const cardHeight = 142;
  const leftX = 50;
  const rightX = 318;
  const columnWidth = 236;
  const fullWidth = contentWidth - 28;

  doc
    .roundedRect(36, y, contentWidth, cardHeight, 10)
    .fillAndStroke("#f8fafc", "#dbe3ef");

  doc
    .fillColor("#0f172a")
    .font(fonts.bold)
    .fontSize(10.5)
    .text(row.codigo, leftX, y + 13, {
      width: 260,
      ellipsis: true,
    });

  doc
    .fillColor("#64748b")
    .font(fonts.bold)
    .fontSize(8)
    .text(row.sede, rightX, y + 14, {
      width: columnWidth,
      align: "right",
      ellipsis: true,
    });

  doc
    .fillColor("#334155")
    .font(fonts.regular)
    .fontSize(9)
    .text(row.cliente, leftX, y + 31, {
      width: contentWidth - 28,
      ellipsis: true,
    });

  doc
    .moveTo(leftX, y + 50)
    .lineTo(36 + contentWidth - 14, y + 50)
    .strokeColor("#e2e8f0")
    .stroke();

  drawSaleField(doc, "Equipo", row.equipo, leftX, y + 62, columnWidth, fonts);
  drawSaleField(
    doc,
    "Financieras",
    row.financieras,
    rightX,
    y + 62,
    columnWidth,
    fonts
  );
  drawSaleField(
    doc,
    "Iniciales / ingresos",
    row.ingresos,
    leftX,
    y + 103,
    fullWidth,
    fonts
  );

  return y + cardHeight + 12;
}

function parseSedeId(value: string | null) {
  const sedeId = Number(value);
  return Number.isInteger(sedeId) && sedeId > 0 ? sedeId : null;
}

function buildPeriodoCierre(url: URL, esAdmin: boolean) {
  const fechaParam = url.searchParams.get("fecha") || getTodayBogotaDateKey();
  const fechaInicioParam = url.searchParams.get("fechaInicio");
  const fechaFinParam = url.searchParams.get("fechaFin");
  const mesParam = url.searchParams.get("mes");

  if (esAdmin && mesParam) {
    const mes = getBogotaMonthRangeFromInput(mesParam);
    if (mes) {
      return {
        ...mes,
        tipo: "mes",
      };
    }
  }

  if (esAdmin && fechaInicioParam && fechaFinParam) {
    const inicio = getBogotaDayRangeFromInput(fechaInicioParam);
    const fin = getBogotaDayRangeFromInput(fechaFinParam);

    if (inicio && fin) {
      const [startRange, endRange] =
        inicio.start <= fin.start ? [inicio, fin] : [fin, inicio];

      return {
        start: startRange.start,
        end: endRange.end,
        key: `${startRange.key}_a_${endRange.key}`,
        label:
          startRange.key === endRange.key
            ? startRange.label
            : `${startRange.label} - ${endRange.label}`,
        tipo: "rango",
      };
    }
  }

  return {
    ...(getBogotaDayRangeFromInput(fechaParam) || getTodayBogotaRange()),
    tipo: "dia",
  };
}

function buildPreviousPeriodo(periodo: { start: Date; end: Date; tipo?: string }) {
  const duration = periodo.end.getTime() - periodo.start.getTime();
  const previousEnd = new Date(periodo.start);
  const previousStart = new Date(periodo.start.getTime() - duration);

  return {
    start: previousStart,
    end: previousEnd,
  };
}

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no tiene acceso al cierre de caja" },
        { status: 403 }
      );
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase());
    const url = new URL(req.url);
    const vista = String(url.searchParams.get("vista") || "tabla").toLowerCase();
    const formato = String(url.searchParams.get("formato") || "pdf").toLowerCase();
    const periodo = buildPeriodoCierre(url, esAdmin);
    const previousPeriodo = buildPreviousPeriodo(periodo);
    const sedeIdFiltro = parseSedeId(url.searchParams.get("sedeId"));
    const sedeSeleccionada =
      esAdmin && sedeIdFiltro
        ? await prisma.sede.findUnique({
            where: { id: sedeIdFiltro },
            select: { nombre: true },
          })
        : null;
    const scope = esAdmin
      ? sedeIdFiltro
        ? { sedeId: sedeIdFiltro }
        : {}
      : { sedeId: user.sedeId };
    const cashScope = whereCajaOperativa(esAdmin ? sedeIdFiltro : user.sedeId);
    const cashMovementScope = whereCajaMovimientoOperativa(esAdmin ? sedeIdFiltro : user.sedeId, puedeGestionarBodegaIphone(user));
    const cobertura = esAdmin
      ? sedeSeleccionada?.nombre || "Todas las sedes"
      : user.sedeNombre;

    const [
      ventasDia,
      ventasDiaAnterior,
      movimientosDia,
      gastosCarteraDia,
      ventasDetalleDia,
      ventasCajaAcumulada,
      ingresosCajaAcumulados,
      egresosCajaAcumulados,
    ] = await Promise.all([
      prisma.venta.aggregate({
        where: {
          fecha: {
            gte: periodo.start,
            lt: periodo.end,
          },
          ...scope,
        },
        _count: {
          id: true,
        },
        _sum: {
          utilidad: true,
          comision: true,
          salida: true,
        },
      }),
      prisma.venta.count({
        where: {
          fecha: {
            gte: previousPeriodo.start,
            lt: previousPeriodo.end,
          },
          ...scope,
        },
      }),
      prisma.cajaMovimiento.findMany({
        where: {
          createdAt: {
            gte: periodo.start,
            lt: periodo.end,
          },
          ...cashMovementScope,
        },
        select: {
          id: true,
          createdAt: true,
          tipo: true,
          concepto: true,
          valor: true,
          descripcion: true,
          sede: {
            select: {
              nombre: true,
            },
          },
        },
        orderBy: {
          id: "desc",
        },
      }),
      prisma.gastoCartera.findMany({
        where: {
          createdAt: {
            gte: periodo.start,
            lt: periodo.end,
          },
          ...cashScope,
        },
        select: {
          id: true,
          createdAt: true,
          valor: true,
          observacion: true,
          sede: {
            select: {
              nombre: true,
            },
          },
        },
        orderBy: {
          id: "desc",
        },
      }),
      prisma.venta.findMany({
        where: {
          fecha: {
            gte: periodo.start,
            lt: periodo.end,
          },
          ...scope,
        },
        select: {
          id: true,
          idVenta: true,
          servicio: true,
          descripcion: true,
          serial: true,
          jalador: true,
          cerrador: true,
          ingreso: true,
          tipoIngreso: true,
          ingreso1: true,
          ingreso2: true,
          primerValor: true,
          segundoValor: true,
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
          sede: {
            select: {
              nombre: true,
              soloInventarioPorCobrar: true,
            },
          },
        },
        orderBy: {
          id: "desc",
        },
      }),
      prisma.venta.aggregate({
        where: cashScope,
        _sum: {
          cajaOficina: true,
        },
      }),
      prisma.cajaMovimiento.aggregate({
        where: {
          tipo: "INGRESO",
          NOT: {
            concepto: CONCEPTO_GASTO_CARTERA,
          },
          ...cashMovementScope,
        },
        _sum: {
          valor: true,
        },
      }),
      prisma.cajaMovimiento.aggregate({
        where: {
          tipo: "EGRESO",
          NOT: {
            concepto: CONCEPTO_GASTO_CARTERA,
          },
          ...cashMovementScope,
        },
        _sum: {
          valor: true,
        },
      }),
    ]);

    const ventaIds = ventasDetalleDia.map((venta) => venta.id);
    const ventaImeis = Array.from(
      new Set(
        ventasDetalleDia
          .map((venta) => textoLimpio(venta.serial))
          .filter(Boolean)
      )
    );
    const registrosVentas = ventasDetalleDia.length
      ? await prisma.registroVendedorVenta.findMany({
          where: {
            eliminadoEn: null,
            ...scope,
            OR: [
              {
                ventaIdRelacionada: {
                  in: ventaIds,
                },
              },
              ...(ventaImeis.length
                ? [
                    {
                      serialImei: {
                        in: ventaImeis,
                      },
                    },
                  ]
                : []),
            ],
          },
          select: {
            ventaIdRelacionada: true,
            clienteNombre: true,
            documentoNumero: true,
            asesorNombre: true,
            jaladorNombre: true,
            referenciaEquipo: true,
            serialImei: true,
          },
          orderBy: {
            id: "desc",
          },
        })
      : [];
    const registrosPorVentaId = new Map(
      registrosVentas
        .filter((registro) => registro.ventaIdRelacionada)
        .map((registro) => [registro.ventaIdRelacionada as number, registro])
    );
    const registrosPorImei = new Map<string, (typeof registrosVentas)[number]>();

    registrosVentas.forEach((registro) => {
      const imei = textoLimpio(registro.serialImei);
      if (imei && !registrosPorImei.has(imei)) {
        registrosPorImei.set(imei, registro);
      }
    });

    const registrosPorVenta = new Map(
      ventasDetalleDia.map((venta) => [
        venta.id,
        registrosPorVentaId.get(venta.id) ||
          registrosPorImei.get(textoLimpio(venta.serial)),
      ])
    );
    const ingresosCajaDia = movimientosDia
      .filter((movimiento) => String(movimiento.tipo || "").toUpperCase() === "INGRESO")
      .reduce((acc, movimiento) => acc + Number(movimiento.valor || 0), 0);
    const egresosCajaDia = movimientosDia
      .filter((movimiento) => String(movimiento.tipo || "").toUpperCase() === "EGRESO")
      .reduce((acc, movimiento) => acc + Number(movimiento.valor || 0), 0);
    const egresosCarteraDia = gastosCarteraDia.reduce(
      (acc, gasto) => acc + Number(gasto.valor || 0),
      0
    );
    const ingresosVentasDia = ventasDetalleDia.reduce(
      (acc, venta) => acc + n(venta.ingreso),
      0
    );
    const comisionesVentasDia = n(ventasDia._sum.comision);
    const salidasVentasTotal = n(ventasDia._sum.salida);
    const ingresosTotalesDia = ingresosCajaDia + ingresosVentasDia;
    const egresosTotalesDia =
      egresosCajaDia + egresosCarteraDia + salidasVentasTotal;
    const movimientosCierre: CashMovementRow[] = [
      ...movimientosDia.map((movimiento) => ({
        id: String(movimiento.id),
        createdAt: movimiento.createdAt,
        tipo: String(movimiento.tipo || "-"),
        concepto: String(movimiento.concepto || "-"),
        descripcion: movimiento.descripcion || "",
        sedeNombre: nombreCuentaCajaMovimiento(movimiento) || "-",
        valor: Number(movimiento.valor || 0),
      })),
      ...gastosCarteraDia.map((gasto) => ({
        id: `GC-${gasto.id}`,
        createdAt: gasto.createdAt,
        tipo: "EGRESO",
        concepto: CONCEPTO_GASTO_CARTERA,
        descripcion: gasto.observacion || "",
        sedeNombre: gasto.sede?.nombre || "-",
        valor: Number(gasto.valor || 0),
      })),
    ];
    const detallesVentasCierre: SaleDetailRow[] = ventasDetalleDia.map((venta) => {
      const ventaRecord = venta as unknown as Record<string, unknown>;
      const registro = registrosPorVenta.get(venta.id) as
        (Record<string, unknown> & { ventaIdRelacionada?: number | null }) | undefined;
      const financierasVenta = financierasVentaTexto(ventaRecord);

      return {
        codigo: textoLimpio(venta.idVenta),
        cliente: textoLimpio(registro?.clienteNombre) || "Venta sin registro vendedor vinculado",
        equipo: buildEquipoVenta(ventaRecord, registro),
        sede: venta.sede?.nombre || "-",
        ingresos: buildIngresosVenta(ventaRecord),
        financieras: financierasVenta,
      };
    });
    const catalogoPersonal =
      vista === "tabla" ? await obtenerCatalogoPersonalVenta() : null;
    const tablaCierre = buildSaleTableRows(
      ventasDetalleDia as unknown as Array<Record<string, unknown> & { id: number }>,
      registrosPorVenta as Map<number, Record<string, unknown> | undefined>,
      catalogoPersonal?.financieras
    );
    const cajaAcumulada =
      n(ventasCajaAcumulada._sum.cajaOficina) +
      n(ingresosCajaAcumulados._sum.valor) -
      n(egresosCajaAcumulados._sum.valor);

    const fonts = getPdfFonts();

    if (vista === "tabla") {
      const baseFileName = `cierre-${periodo.key}${
        sedeIdFiltro ? `-sede-${sedeIdFiltro}` : ""
      }`;

      if (formato === "excel" || formato === "xlsx") {
        const excelBuffer = await buildExcelCierreTabla({
          periodoKey: periodo.key,
          cobertura,
          rows: tablaCierre.rows,
          financieras: tablaCierre.financieras,
          movimientos: movimientosCierre,
          cajaAcumulada,
        });

        return new Response(Uint8Array.from(excelBuffer), {
          status: 200,
          headers: {
            "Content-Type":
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="${baseFileName}.xlsx"`,
            "Cache-Control": "no-store",
          },
        });
      }

      const pdfBuffer = await buildPdfCierreTabla({
        periodoLabel: periodo.label,
        cobertura,
        rows: tablaCierre.rows,
        financieras: tablaCierre.financieras,
        movimientos: movimientosCierre,
        cajaAcumulada,
        previousSalesCount: ventasDiaAnterior,
        fonts,
      });

      return new Response(Uint8Array.from(pdfBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${baseFileName}.pdf"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const doc = new PDFDocument({
      size: "LETTER",
      margin: 36,
      font: fonts.regular,
      info: {
        Title: "Cierre del dia",
        Author: "CONECTAMOS.APP",
      },
    });
    const bufferPromise = toBuffer(doc);
    const pageWidth = doc.page.width;
    const contentWidth = pageWidth - 72;
    const columnWidth = (contentWidth - 18) / 2;

    doc
      .rect(0, 0, pageWidth, 116)
      .fill("#0f172a");

    doc
      .fillColor("#ffffff")
      .font(fonts.bold)
      .fontSize(23)
      .text("CIERRE DEL DIA", 36, 34);

    doc
      .fillColor("#cbd5e1")
      .font(fonts.regular)
      .fontSize(10)
      .text(`CONECTAMOS.APP | ${periodo.label} | ${cobertura}`, 36, 66);

    doc
      .fillColor("#cbd5e1")
      .fontSize(9)
      .text(`Generado: ${new Date().toLocaleString("es-CO", { timeZone: "America/Bogota" })}`, 36, 84);

    let y = 142;

    drawMetric(doc, 36, y, columnWidth, "Ventas del dia", String(ventasDia._count.id || 0), fonts);
    drawMetric(doc, 36 + columnWidth + 18, y, columnWidth, "Utilidad antes de notas crédito", formatoPesos(n(ventasDia._sum.utilidad)), fonts, {
      accent: "#047857",
    });
    y += 92;

    drawMetric(doc, 36, y, columnWidth, "Ingresos del dia", formatoPesos(ingresosTotalesDia), fonts, {
      accent: "#0369a1",
    });
    drawMetric(doc, 36 + columnWidth + 18, y, columnWidth, "Salidas del dia", formatoPesos(egresosTotalesDia), fonts, {
      accent: "#be123c",
    });
    y += 92;

    drawMetric(doc, 36, y, columnWidth, "Comisiones del dia", formatoPesos(comisionesVentasDia), fonts, {
      accent: "#92400e",
    });
    drawMetric(doc, 36 + columnWidth + 18, y, columnWidth, "Dinero en caja - caja acumulada", formatoPesos(cajaAcumulada), fonts, {
      accent: "#0f172a",
    });
    y += 104;

    y = drawSectionTitle(doc, "Detalle de ventas", y, fonts);

    if (detallesVentasCierre.length === 0) {
      doc
        .roundedRect(36, y, contentWidth, 42, 10)
        .fillAndStroke("#f8fafc", "#dbe3ef");
      doc
        .fillColor("#64748b")
        .font(fonts.regular)
        .fontSize(10)
        .text("No hay ventas registradas para este dia.", 50, y + 15);
      y += 60;
    } else {
      for (const venta of detallesVentasCierre) {
        y = ensureSpace(doc, y, 154, fonts, "Detalle de ventas");
        y = drawSaleDetailCard(doc, venta, y, contentWidth, fonts);
      }
    }

    y += 18;

    // Keep the section title, table header and the first movement together.
    if (y + 120 > 716) {
      doc.addPage();
      y = 44;
    }

    y = drawSectionTitle(doc, "Detalles de caja", y, fonts);

    if (movimientosCierre.length === 0) {
      doc
        .roundedRect(36, y, contentWidth, 42, 10)
        .fillAndStroke("#f8fafc", "#dbe3ef");
      doc
        .fillColor("#64748b")
        .font(fonts.regular)
        .fontSize(10)
        .text("No hay ingresos o salidas de caja registrados para este dia.", 50, y + 15);
      y += 60;
    } else {
      y = drawCashMovementsTable(doc, movimientosCierre, {
        x: 36, y, width: contentWidth, bottomMargin: 76, fonts, formatAmount: formatoPesos,
        onPage: () => {
          doc.addPage();
          return drawSectionTitle(doc, "Detalles de caja · continuación", 44, fonts);
        },
      });
    }

    doc
      .font(fonts.regular)
      .fontSize(8)
      .fillColor("#94a3b8")
      .text("Este cierre usa ingresos de caja, ingresos de ventas, egresos de caja, salidas de ventas y comisiones registrados hasta el momento de generacion.", 36, 742, {
        width: contentWidth,
        align: "center",
      });

    doc.end();
    const buffer = await bufferPromise;
    const fileName = `cierre-del-dia-${periodo.key}${
      sedeIdFiltro ? `-sede-${sedeIdFiltro}` : ""
    }.pdf`;

    return new Response(Uint8Array.from(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("ERROR CIERRE DEL DIA:", error);
    return NextResponse.json(
      {
        error: "Error generando cierre del dia",
        detail: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}
