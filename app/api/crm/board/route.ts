import { getCrmAccess, parseCrmFilters } from "@/lib/crm-core";
import { crmHttpError, crmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const actor = await getCrmAccess();
    return crmJson(await crmStore.board(actor, parseCrmFilters(new URL(request.url).searchParams)));
  } catch (error) { return crmHttpError(error); }
}
