import { getCrmAccess } from "@/lib/crm-core";
import { crmHttpError, crmJson } from "@/lib/crm-http";
import { listCrmStoreInvitations } from "@/lib/crm-store-invitations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return crmJson({ sedes: await listCrmStoreInvitations(await getCrmAccess()) }); }
  catch (error) { return crmHttpError(error); }
}
