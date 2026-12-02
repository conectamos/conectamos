import { getSessionUser } from "@/lib/auth";
import { assertInvoiceWriteRequest, invoiceErrorResponse, invoiceJson } from "@/lib/invoice-payments";
import { readInvoicePaymentRequest } from "@/lib/invoice-receipt-files";
import { assertMonthlyObligationsAccess, createMonthlyObligation, listMonthlyObligations, listMonthlyObligationCategories } from "@/lib/monthly-obligations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await getSessionUser();
    const month = new URL(request.url).searchParams.get("month");
    const [items, categories] = await Promise.all([
      listMonthlyObligations(month, session),
      listMonthlyObligationCategories(session),
    ]);
    return invoiceJson({ items, categories });
  } catch (error) { return invoiceErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const session = await getSessionUser();
    assertMonthlyObligationsAccess(session);
    assertInvoiceWriteRequest(request);
    const { payload } = await readInvoicePaymentRequest(request);
    const result = await createMonthlyObligation(payload, session);
    return invoiceJson({ item: result.item }, result.replayed ? 200 : 201);
  } catch (error) { return invoiceErrorResponse(error); }
}
