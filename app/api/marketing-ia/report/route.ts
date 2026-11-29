import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { crmJson } from "@/lib/crm-http";
import { getMarketingAccess, MarketingError } from "@/lib/marketing-access";
import { marketingRange, marketingReport } from "@/lib/marketing-store";
import type { MarketingMetaInsight, MarketingMetaSnapshot } from "@/lib/marketing-meta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const format = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const labels: Record<MarketingMetaInsight["level"], string> = { account: "Cuenta", campaign: "Campaña", adset: "Conjunto", ad: "Anuncio" };

function items(snapshot: MarketingMetaSnapshot) {
  return snapshot.insights.filter(row => row.since === snapshot.range.since && row.until === snapshot.range.until && !Object.keys(row.breakdowns).length);
}

async function xlsx(snapshot: MarketingMetaSnapshot) {
  const book = new ExcelJS.Workbook();
  const context = book.addWorksheet("Informe");
  context.columns = [{ width: 24 }, { width: 62 }];
  context.addRows([
    ["MARKETING IA", "CONECTAMOS"],
    ["Fuente", "Meta Ads Insights"],
    ["Cuenta", snapshot.account.name],
    ["Desde", snapshot.range.since],
    ["Hasta", snapshot.range.until],
    ["Última sincronización", snapshot.syncedAt],
    ["Moneda", "COP"],
    ["Cobertura comercial", "Ventas y rentabilidad atribuidas pendientes de conciliación"],
  ]);
  context.getRow(1).font = { bold: true };

  const sheet = book.addWorksheet("Métricas de Meta");
  sheet.columns = [15, 52, 20, 18, 16, 16, 14, 18, 20, 24].map(width => ({ width }));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.addRow(["Nivel", "Nombre", "ID", "Inversión COP", "Impresiones", "Alcance", "Clics", "Conversaciones", "Costo por chat COP", "Atribución de Meta"]);
  sheet.getRow(1).eachCell(cell => {
    cell.font = { color: { argb: "FFFFFFFF" }, bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF11161D" } };
  });
  for (const row of items(snapshot)) sheet.addRow([labels[row.level], row.name ?? (row.level === "account" ? snapshot.account.name : row.objectId),
    row.objectId, row.spendCop, row.impressions, row.reach, row.clicks, row.conversationsStarted, row.costPerConversationCop, row.attributionSetting]);
  sheet.autoFilter = "A1:J1";
  return new Uint8Array(await book.xlsx.writeBuffer());
}

async function pdf(snapshot: MarketingMetaSnapshot) {
  const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: "Informe de MARKETING IA", Author: "CONECTAMOS" } });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", chunk => chunks.push(Buffer.from(chunk)));
    doc.once("end", () => resolve(Buffer.concat(chunks)));
    doc.once("error", reject);
  });
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#E30613").text("CONECTAMOS");
  doc.moveDown(0.3).fillColor("#11161D").fontSize(24).text("Informe de MARKETING IA");
  doc.moveDown(0.5).font("Helvetica").fontSize(11).text(`${snapshot.account.name} · ${snapshot.range.since} a ${snapshot.range.until}`);
  doc.fillColor("#64748B").text(`Meta Ads Insights · Sincronizado ${snapshot.syncedAt}`);
  const rows = items(snapshot);
  const total = rows.find(row => row.level === "account");
  doc.moveDown(1).font("Helvetica-Bold").fillColor("#11161D").fontSize(16).text("Totales del periodo");
  doc.moveDown(0.3).font("Helvetica").fontSize(11);
  const line = (label: string, value: number | null | undefined, currency = false) =>
    doc.text(`${label}   ${typeof value === "number" ? (currency ? money : format).format(value) : "No disponible"}`);
  line("Inversión", total?.spendCop, true);
  line("Impresiones", total?.impressions);
  line("Alcance", total?.reach);
  line("Clics", total?.clicks);
  line("Conversaciones iniciadas", total?.conversationsStarted);
  line("Costo por conversación", total?.costPerConversationCop, true);
  doc.moveDown(0.8).fillColor("#64748B").text("Ventas y rentabilidad atribuidas pendientes de conciliación.");
  const campaigns = rows.filter(row => row.level === "campaign").sort((a, b) => (b.spendCop ?? 0) - (a.spendCop ?? 0));
  if (campaigns.length) {
    doc.moveDown(0.9).font("Helvetica-Bold").fontSize(15).fillColor("#11161D").text("Campañas por inversión");
    for (const row of campaigns.slice(0, 20)) {
      if (doc.y > 730) doc.addPage();
      doc.moveDown(0.6).font("Helvetica-Bold").fontSize(10).text(row.name ?? row.objectId, { lineGap: 3, height: 28, ellipsis: true });
      doc.font("Helvetica").fontSize(10);
      line("Inversión", row.spendCop, true);
      line("Conversaciones iniciadas", row.conversationsStarted);
    }
  }
  doc.end();
  return new Uint8Array(await result);
}

export async function GET(request: Request) {
  try {
    await getMarketingAccess();
    const query = new URL(request.url).searchParams;
    const type = query.get("format");
    if (query.size !== 3 || !query.has("since") || !query.has("until") || type !== "xlsx" && type !== "pdf") throw new MarketingError("Selecciona Excel o PDF y un periodo válido.");
    const range = marketingRange({ since: query.get("since"), until: query.get("until") });
    const snapshot = await marketingReport(range);
    const bytes = type === "xlsx" ? await xlsx(snapshot) : await pdf(snapshot);
    return new Response(bytes, { headers: {
      "Content-Type": type === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf",
      "Content-Disposition": `attachment; filename="conectamos-marketing-${range.since}-${range.until}.${type}"`,
      "Cache-Control": "private, no-store", Vary: "Cookie", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    if (error instanceof MarketingError) return crmJson({ error: error.message }, error.status);
    return crmJson({ error: "No se pudo generar el informe de Marketing." }, 500);
  }
}
