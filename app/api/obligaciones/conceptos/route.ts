import { getSessionUser } from "@/lib/auth";
import { assertInvoiceWriteRequest, invoiceErrorResponse, invoiceJson } from "@/lib/invoice-payments";
import { readInvoicePaymentRequest } from "@/lib/invoice-receipt-files";
import { assertMonthlyObligationsAccess, createMonthlyObligationCategory, updateMonthlyObligationCategory } from "@/lib/monthly-obligations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const session = await getSessionUser();
    assertMonthlyObligationsAccess(session);
    assertInvoiceWriteRequest(request);
    const { payload } = await readInvoicePaymentRequest(request);
    const { category, replayed } = await createMonthlyObligationCategory(payload, session);
    return invoiceJson({ category }, replayed ? 200 : 201);
  } catch (error) { return invoiceErrorResponse(error); }
}

export async function PATCH(request: Request) {
  try {
    const session = await getSessionUser();
    assertMonthlyObligationsAccess(session);
    assertInvoiceWriteRequest(request);
    const { payload } = await readInvoicePaymentRequest(request);
    const category = await updateMonthlyObligationCategory(payload, session);
    return invoiceJson({ category });
  } catch (error) { return invoiceErrorResponse(error); }
}
