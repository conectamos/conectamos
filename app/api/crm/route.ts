import { getCrmAccess, parseCrmFilters } from "@/lib/crm-core";
import { crmHttpError, crmIntegration, crmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try { return crmJson({ ...await crmStore.inbox(await getCrmAccess(), parseCrmFilters(new URL(request.url).searchParams)), integration: crmIntegration() }); }
  catch (error) { return crmHttpError(error); }
}
