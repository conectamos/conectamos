import { CrmError, crmUuid } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmBody } from "@/lib/crm-http";
import { captureToken, crmPhotoCapture } from "@/lib/crm-photo-capture";
import { CRM_CAPTURE_MAX_BYTES } from "@/lib/crm-photo-capture-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const token = captureToken(request.headers.get("authorization"));
    await crmPhotoCapture.authorizeUpload(token);
    const type = request.headers.get("content-type") || "";
    if (type.length > 250 || !/^multipart\/form-data\s*;/i.test(type)) throw new CrmError("Envía una foto desde la cámara.", 415);
    const bytes = await readCrmBody(request, CRM_CAPTURE_MAX_BYTES + 32_768);
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(bytes), { headers: { "Content-Type": type } }).formData();
    } catch {
      throw new CrmError("No fue posible leer la foto.");
    }
    const file = form.get("file");
    if (Array.from(form.keys()).length !== 2 || !(file instanceof File)) throw new CrmError("Carga una sola foto por vez.");
    const requestId = crmUuid(form.get("requestId"));
    if (file.size > CRM_CAPTURE_MAX_BYTES) throw new CrmError("La foto admite hasta 5 MB.", 413);
    const result = await crmPhotoCapture.upload(token, requestId, { mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
    return crmJson({ ok: true, count: result.count });
  } catch (error) {
    return crmHttpError(error);
  }
}
