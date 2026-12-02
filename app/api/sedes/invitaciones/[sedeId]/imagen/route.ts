import { assertCrmTeamManager, getCrmAccess } from "@/lib/crm-core";
import { crmHttpError } from "@/lib/crm-http";
import { getCrmStoreInvitationImage, parseCrmStoreInvitationSedeId } from "@/lib/crm-store-invitations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ sedeId: string }> }) {
  try {
    const actor = await getCrmAccess();
    assertCrmTeamManager(actor);
    const sedeId = parseCrmStoreInvitationSedeId((await context.params).sedeId);
    const image = await getCrmStoreInvitationImage(actor, sedeId);
    return new Response(new Uint8Array(image.bytes), { headers: {
      "Content-Type": image.mimeType, "Content-Length": String(image.size),
      "Cache-Control": "private, no-store, max-age=0", "Vary": "Cookie", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin",
    } });
  } catch (error) { return crmHttpError(error); }
}
