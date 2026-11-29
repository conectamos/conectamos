import { CrmError, crmUuid } from "@/lib/crm-core";
import { assertCrmOrigin, crmJson, readCrmBody } from "@/lib/crm-http";
import { assertMarketingCapability, getMarketingAccess, MarketingError } from "@/lib/marketing-access";
import { readMarketingMedia, saveMarketingMedia } from "@/lib/marketing-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BYTES = 5 * 1024 * 1024;

function failure(error: unknown) {
  if (error instanceof MarketingError || error instanceof CrmError) return crmJson({ error: error.message }, error.status);
  return crmJson({ error: "No se pudo completar la operación con la pieza publicitaria." }, 500);
}

function mediaType(bytes: Buffer) {
  if (bytes.length < 24) return null;
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function GET(request: Request) {
  try {
    const actor = await getMarketingAccess();
    const query = new URL(request.url).searchParams;
    if (query.size !== 1) throw new MarketingError("Selecciona una pieza publicitaria válida.");
    const media = await readMarketingMedia(actor, crmUuid(query.get("id")));
    return new Response(Buffer.from(media.bytes), { headers: {
      "Content-Type": media.mime, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'; sandbox",
    } });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getMarketingAccess();
    assertMarketingCapability(actor, "canDraft");
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^multipart\/form-data\s*;/i.test(contentType) || contentType.length > 250) throw new MarketingError("Adjunta la pieza como una imagen.", 415);
    const bytes = await readCrmBody(request, MAX_BYTES + 16_384);
    let form;
    try {
      form = await new Response(Buffer.from(bytes), { headers: { "Content-Type": contentType } }).formData();
    } catch {
      throw new MarketingError("No se pudo leer la imagen.");
    }
    const keys = [...form.keys()];
    if (keys.length !== 2 || !keys.includes("image") || !keys.includes("requestId")) throw new MarketingError("El formulario de imagen es inválido.");
    crmUuid(form.get("requestId"));
    const file = form.get("image");
    if (!file || typeof file === "string" || file.size > MAX_BYTES) throw new MarketingError("La imagen debe pesar máximo 5 MB.", 413);
    const image = Buffer.from(await file.arrayBuffer());
    const mime = mediaType(image);
    if (!mime || file.type !== mime) throw new MarketingError("Selecciona una imagen JPG, PNG o WEBP válida.", 415);
    return crmJson({ ok: true, mediaId: await saveMarketingMedia(actor, mime, image) });
  } catch (error) {
    return failure(error);
  }
}
