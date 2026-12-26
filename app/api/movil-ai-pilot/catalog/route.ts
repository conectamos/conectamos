import { CrmError } from "@/lib/crm-core";
import { crmHttpError } from "@/lib/crm-http";
import { authorizePilot } from "@/lib/crm-pilot-auth";
import { readPilotCatalog } from "@/lib/crm-pilot-catalog";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store, max-age=0",Vary:"Authorization","X-Content-Type-Options":"nosniff"};

export async function GET(request:Request){
  try{
    const config=authorizePilot(request),params=new URL(request.url).searchParams;
    if(config.paused.length===config.ids.length)throw new CrmError("El piloto está pausado.",503,"PILOT_DISABLED");
    if(params.size!==1||params.getAll("query").length!==1)throw new CrmError("Consulta de referencia comercial inválida.",400,"PILOT_CATALOG_QUERY");
    return Response.json(await readPilotCatalog(params.get("query")),{headers});
  }catch(error){
    const response=crmHttpError(error);response.headers.set("Vary","Authorization");return response;
  }
}
