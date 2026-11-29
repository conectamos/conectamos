import { getCrmAccess } from "@/lib/crm-core";
import { crmHttpError } from "@/lib/crm-http";
import { crmPhotoCapture } from "@/lib/crm-photo-capture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getCrmAccess();
    const photo = await crmPhotoCapture.photo(actor, (await context.params).id);
    return new Response(new Uint8Array(photo.bytes), { headers: {
      "Content-Type": photo.mimeType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", Vary: "Cookie",
    } });
  } catch (error) {
    return crmHttpError(error);
  }
}
