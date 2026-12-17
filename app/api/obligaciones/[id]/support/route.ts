import { getSessionUser } from "@/lib/auth";
import { assertInvoiceWriteRequest, invoiceErrorResponse, invoiceJson } from "@/lib/invoice-payments";
import { readMonthlyObligationSupportRequest } from "@/lib/invoice-receipt-files";
import { assertMonthlyObligationsAccess, attachMonthlyObligationSupport, monthlyObligationId, readMonthlyObligationSupport } from "@/lib/monthly-obligations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const session = await getSessionUser();
    assertMonthlyObligationsAccess(session);
    assertInvoiceWriteRequest(request, { allowMultipart: true });
    const id = monthlyObligationId((await context.params).id);
    const { payload, receipts } = await readMonthlyObligationSupportRequest(request);
    const result = await attachMonthlyObligationSupport(id, payload, receipts, session);
    return invoiceJson({ item: result.item }, result.replayed ? 200 : 201);
  } catch (error) { return invoiceErrorResponse(error); }
}

export async function GET(request: Request, context: Context) {
  try {
    const session = await getSessionUser();
    const receiptId = new URL(request.url).searchParams.get("receiptId");
    const file = await readMonthlyObligationSupport((await context.params).id, session, receiptId);
    const asciiName = file.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    const encodedName = encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return new Response(Uint8Array.from(file.bytes), { headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(file.size),
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    } });
  } catch (error) { return invoiceErrorResponse(error); }
}
