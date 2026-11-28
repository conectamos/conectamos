import { CrmError, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    assertCrmOrigin(request); const actor = await getCrmAccess(), body = await readCrmJson(request);
    if (Object.keys(body).some(k => k !== "available") || typeof body.available !== "boolean") throw new CrmError("Disponibilidad inválida.");
    return crmJson(await crmStore.presence(actor, { available: body.available }));
  } catch (error) { return crmHttpError(error); }
}
