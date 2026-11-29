import { toDataURL } from "qrcode";
import { CrmError, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmPhotoCapture, parseCrmPhotoTarget } from "@/lib/crm-photo-capture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const actor = await getCrmAccess();
    const params = new URL(request.url).searchParams;
    if (![2,3].includes(params.size) || !params.has("kind") || !params.has("targetId") || [...params.keys()].some(key=>!["kind","targetId","captureId"].includes(key)||params.getAll(key).length!==1)) throw new CrmError("Consulta de fotos inválida.");
    const captureId=params.has("captureId")?crmUuid(params.get("captureId")):undefined;
    return crmJson({ photos: await crmPhotoCapture.list(actor, parseCrmPhotoTarget(params.get("kind"), params.get("targetId")),captureId) });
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
    return crmJson({ captureId:link.captureId, qrImage, uploadUntil: link.uploadUntil });
  } catch (error) {
    return crmHttpError(error);
  }
}
