import { toDataURL } from "qrcode";
import { CrmError, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmPhotoCapture, parseCrmPhotoTarget } from "@/lib/crm-photo-capture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const actor = await getCrmAccess();
    const params = new URL(request.url).searchParams;
    if (params.size !== 2 || !params.has("kind") || !params.has("targetId")) throw new CrmError("Consulta de fotos inválida.");
    return crmJson({ photos: await crmPhotoCapture.list(actor, parseCrmPhotoTarget(params.get("kind"), params.get("targetId"))) });
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess();
    const body = await readCrmJson(request);
    if (Object.keys(body).length !== 2) throw new CrmError("Indica el chat donde quedarán las fotos.");
    const link = await crmPhotoCapture.create(actor, parseCrmPhotoTarget(body.kind, body.targetId));
    const url = new URL("/crm-captura", request.headers.get("origin")!);
    url.hash = link.token;
    const qrImage = await toDataURL(url.toString(), { errorCorrectionLevel: "M", margin: 4, width: 256 });
    return crmJson({ qrImage, uploadUntil: link.uploadUntil });
  } catch (error) {
    return crmHttpError(error);
  }
}
