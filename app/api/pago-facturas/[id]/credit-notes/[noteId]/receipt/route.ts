import { getSessionUser } from "@/lib/auth";
import {
  administrativeInvoiceId, assertInvoicePaymentsAccess, invoiceErrorResponse, readInvoiceCreditNoteReceipt,
} from "@/lib/invoice-payments";
import { invoiceReceiptDownloadResponse } from "@/lib/invoice-receipt-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string; noteId: string }> }) {
  try {
    const session = await getSessionUser();
    assertInvoicePaymentsAccess(session);
    const { id, noteId } = await context.params;
    const file = await readInvoiceCreditNoteReceipt(administrativeInvoiceId(id), administrativeInvoiceId(noteId), session);
    return invoiceReceiptDownloadResponse(file.name, file.bytes);
  } catch (error) {
    return invoiceErrorResponse(error);
  }
}
