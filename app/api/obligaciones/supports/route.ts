import { getSessionUser } from "@/lib/auth";
import { InvoicePaymentsError, invoiceErrorResponse } from "@/lib/invoice-payments";
import { monthlyObligationSupportsZip } from "@/lib/monthly-obligation-supports-zip";
import {
  assertMonthlyObligationsAccess, listMonthlyObligationCategories, listMonthlyObligations, readMonthlyObligationSupport,
} from "@/lib/monthly-obligations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await getSessionUser();
    assertMonthlyObligationsAccess(session);
    const params = new URL(request.url).searchParams;
    const [month] = params.getAll("month");
    const category = params.get("category");
    if (!month || params.getAll("month").length !== 1) {
      throw new InvoicePaymentsError("Selecciona un mes para descargar los soportes.");
    }
    if (params.getAll("category").length > 1 || (category !== null && !/^[a-z0-9-]{1,160}$/i.test(category))) {
      throw new InvoicePaymentsError("Selecciona un concepto válido para la descarga.");
    }
    if ([...params.keys()].some((key) => key !== "month" && key !== "category")) {
      throw new InvoicePaymentsError("La descarga contiene filtros no permitidos.");
    }

    const items = await listMonthlyObligations(month, session);
    const visible = category === null ? items : items.filter((item) => item.category === (category === "otro" ? null : category));
    const categories = await listMonthlyObligationCategories(session);
    const { body, filename } = monthlyObligationSupportsZip(month, visible, categories,
      (id, receiptId) => readMonthlyObligationSupport(id, session, receiptId), request.signal);
    return new Response(body, { headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    } });
  } catch (error) {
    return invoiceErrorResponse(error);
  }
}
