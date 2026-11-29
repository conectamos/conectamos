import { CrmError, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function POST(request:Request,context:Context) {
  try {
    assertCrmOrigin(request);
    const actor=await getCrmAccess(),id=crmUuid((await context.params).id),body=await readCrmJson(request);
    if(Object.keys(body).length!==1||!Object.hasOwn(body,'readThrough'))throw new CrmError("Indica únicamente el último mensaje entrante mostrado.");
    return crmJson(await crmStore.markRead(actor,id,crmUuid(body.readThrough)));
  } catch(error) {return crmHttpError(error);}
}
