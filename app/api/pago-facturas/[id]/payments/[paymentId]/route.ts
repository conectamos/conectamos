import { getSessionUser } from "@/lib/auth";
import { administrativeInvoiceId, assertInvoicePaymentsAccess, assertInvoiceWriteRequest,
  editAdministrativeInvoicePayment, invoiceErrorResponse, invoiceJson, readInvoiceJson } from "@/lib/invoice-payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string; paymentId: string }> }) {
  try {
    const session = await getSessionUser();
    assertInvoicePaymentsAccess(session);
    assertInvoiceWriteRequest(request);
    const params = await context.params;
    const result = await editAdministrativeInvoicePayment(administrativeInvoiceId(params.id),
      administrativeInvoiceId(params.paymentId), await readInvoiceJson(request), session);
    return invoiceJson({ invoice: result.invoice });
  } catch (error) { return invoiceErrorResponse(error); }
}
