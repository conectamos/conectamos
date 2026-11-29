import { CrmError, crmUuid, getCrmAccess } from "@/lib/crm-core";
import { crmHttpError } from "@/lib/crm-http";
import { configuredCrmGroup } from "@/lib/crm-groups-http";
import { crmGroupsStore } from "@/lib/crm-groups-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: {params: Promise<{id:string}>}) {
  try {
    const actor = await getCrmAccess(), id = crmUuid((await context.params).id), params = new URL(request.url).searchParams;
    if (params.size !== 1 || params.getAll("groupId").length !== 1) throw new CrmError("Consulta de archivo inválida.");
    const config = await configuredCrmGroup(actor,params.get("groupId")), file = await crmGroupsStore.media(actor,config.scope,id);
    let start = 0, end = file.bytes.byteLength-1, status = 200;
    const range = request.headers.get("range");
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || !match[1] && !match[2]) throw new CrmError("Rango de archivo inválido.",416);
      if (match[1]) { start=Number(match[1]); end=match[2]?Number(match[2]):end; }
      else start=Math.max(0,file.bytes.byteLength-Number(match[2]));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<start || start>=file.bytes.byteLength || !match[1] && Number(match[2])<=0) throw new CrmError("Rango de archivo inválido.",416);
      end=Math.min(end,file.bytes.byteLength-1);status=206;
    }
    const headers: Record<string,string> = {"Content-Type":file.mimeType,"Content-Length":String(end-start+1),"Cache-Control":"private, no-store, max-age=0",Vary:"Cookie","X-Content-Type-Options":"nosniff","Accept-Ranges":"bytes"};
    if (file.fileName) headers["Content-Disposition"]=`inline; filename*=UTF-8''${encodeURIComponent(file.fileName).replace(/['()*]/g,char=>`%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;
    if (status===206) headers["Content-Range"]=`bytes ${start}-${end}/${file.bytes.byteLength}`;
    return new Response(new Uint8Array(file.bytes.slice(start,end+1)),{status,headers});
  } catch (error) { return crmHttpError(error); }
}
