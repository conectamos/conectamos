import { crmUuid, getCrmAccess } from "@/lib/crm-core";
import { crmHttpError } from "@/lib/crm-http";
import { crmMessaging } from "@/lib/crm-messaging";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;
export async function GET(request: Request, context: { params: Promise<{ id: string; messageId: string }> }) {
  try {
    const { id, messageId } = await context.params;
    const media = await crmMessaging.media(await getCrmAccess(), crmUuid(id), crmUuid(messageId), request.headers.get("range"));
    return new Response(new Uint8Array(media.bytes), { status: media.status ?? 200, headers: {
      "Content-Type": media.mimeType, "Content-Length": String(media.bytes.length),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(media.fileName || "archivo")}`,
      "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin",
      ...(media.contentRange ? { "Content-Range": media.contentRange } : {}),
    } });
  } catch (error) { return crmHttpError(error); }
}
