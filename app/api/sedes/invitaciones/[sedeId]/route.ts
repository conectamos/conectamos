import { assertCrmTeamManager, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson } from "@/lib/crm-http";
import { getCrmStoreInvitationProfile, parseCrmStoreInvitationSedeId, readCrmStoreInvitationForm, saveCrmStoreInvitationProfile } from "@/lib/crm-store-invitations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ sedeId: string }> };

export async function GET(_request: Request, context: Context) {
  try {
    const actor = await getCrmAccess();
    assertCrmTeamManager(actor);
    const sedeId = parseCrmStoreInvitationSedeId((await context.params).sedeId);
    return crmJson({ invitacion: await getCrmStoreInvitationProfile(actor, sedeId) });
  } catch (error) { return crmHttpError(error); }
}

export async function PUT(request: Request, context: Context) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess();
    assertCrmTeamManager(actor);
    const sedeId = parseCrmStoreInvitationSedeId((await context.params).sedeId);
    const input = await readCrmStoreInvitationForm(request);
    return crmJson({ invitacion: await saveCrmStoreInvitationProfile(actor, sedeId, input) });
  } catch (error) { return crmHttpError(error); }
}
