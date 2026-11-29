import { assertCrmAdministrator, getCrmAccess, parseCrmAssignmentPolicy } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getCrmAccess();
    assertCrmAdministrator(actor);
    return crmJson(await crmStore.setAssignmentPolicy(actor, parseCrmAssignmentPolicy(await readCrmJson(request))));
  } catch (error) { return crmHttpError(error); }
}
