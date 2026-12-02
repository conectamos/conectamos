import { getSessionUser } from "@/lib/auth";
import { assertInvoiceWriteRequest, invoiceErrorResponse, invoiceJson } from "@/lib/invoice-payments";
import { readInvoicePaymentRequest } from "@/lib/invoice-receipt-files";
import { assertMonthlyObligationsAccess, renameMonthlyObligationCategory } from "@/lib/monthly-obligations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  try {
    const session = await getSessionUser();
    assertMonthlyObligationsAccess(session);
    assertInvoiceWriteRequest(request);
    const { payload } = await readInvoicePaymentRequest(request);
    const category = await renameMonthlyObligationCategory(payload, session);
    return invoiceJson({ category });
  } catch (error) { return invoiceErrorResponse(error); }
}
