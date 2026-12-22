import { getSessionUser } from "@/lib/auth";
import { assertInvoiceWriteRequest, invoiceErrorResponse, invoiceJson } from "@/lib/invoice-payments";
import { readInvoicePaymentRequest } from "@/lib/invoice-receipt-files";
import { assertMonthlyObligationsAccess, editMonthlyObligationPaymentDate } from "@/lib/monthly-obligations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSessionUser();
    assertMonthlyObligationsAccess(session);
    assertInvoiceWriteRequest(request);
    const { id } = await context.params;
    const { payload } = await readInvoicePaymentRequest(request);
    const item = await editMonthlyObligationPaymentDate(id, payload, session);
    return invoiceJson({ item });
  } catch (error) { return invoiceErrorResponse(error); }
}
