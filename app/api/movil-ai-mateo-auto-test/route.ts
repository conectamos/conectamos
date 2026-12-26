import prisma from "@/lib/prisma";
import {createMetaAttentionAdapter,getMetaAttentionScope} from "@/lib/crm-meta";
import {handleMateoAuto} from "@/lib/mateo-auto-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export function GET(request:Request){
  return handleMateoAuto(request,{db:prisma,env:process.env,scope:getMetaAttentionScope(),provider:createMetaAttentionAdapter()});
}
export {GET as POST,GET as PUT,GET as PATCH,GET as DELETE,GET as HEAD,GET as OPTIONS};
