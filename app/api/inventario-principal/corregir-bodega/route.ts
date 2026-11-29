import { getSessionUser } from "@/lib/auth";
import {
  assertWarehouseCorrectionAccess, correctWarehousePrincipalToStock, parseWarehouseCorrectionId,
  readWarehousePrincipalCorrection, WarehouseCorrectionError,
} from "@/lib/warehouse-principal-correction";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store, private", "Vary": "Cookie" };
function response(value: unknown, status = 200) { return Response.json(value, { status, headers }); }
function failure(error: unknown) {
  if (error instanceof WarehouseCorrectionError) {
    return response({ error: error.message, code: error.code, ...(error.bloqueos ? { bloqueos: error.bloqueos } : {}) }, error.status);
  }
  return response({ error: "No fue posible revisar o corregir el equipo. Revisa su estado antes de intentarlo nuevamente." }, 500);
}

export async function GET(request: Request) {
  try {
    const session = await getSessionUser();
    assertWarehouseCorrectionAccess(session);
    const params = new URL(request.url).searchParams;
    if (params.getAll("id").length !== 1 || [...params.keys()].some(key => key !== "id")) {
      throw new WarehouseCorrectionError(400, "INVALID_ID", "Indica un solo ID de equipo");
    }
    return response(await readWarehousePrincipalCorrection(parseWarehouseCorrectionId(params.get("id"), true), session));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    const session = await getSessionUser();
    assertWarehouseCorrectionAccess(session);
    const origin = request.headers.get("origin");
    if ((origin !== null && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
      throw new WarehouseCorrectionError(403, "INVALID_ORIGIN", "Origen de solicitud no autorizado");
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
      throw new WarehouseCorrectionError(415, "INVALID_CONTENT_TYPE", "Envía la solicitud en JSON");
    }
    const contentLength = request.headers.get("content-length");
    if (contentLength && Number(contentLength) > 8192) throw new WarehouseCorrectionError(413, "TOO_LARGE", "Solicitud demasiado grande");
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 8192) throw new WarehouseCorrectionError(413, "TOO_LARGE", "Solicitud demasiado grande");
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new WarehouseCorrectionError(400, "INVALID_JSON", "JSON inválido"); }
    return response(await correctWarehousePrincipalToStock(body, session));
  } catch (error) { return failure(error); }
}
