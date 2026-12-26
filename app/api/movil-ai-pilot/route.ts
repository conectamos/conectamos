import { CrmError } from "@/lib/crm-core";
import { crmHttpError, readCrmJson } from "@/lib/crm-http";
import { createMetaAttentionAdapter } from "@/lib/crm-meta";
import { createCrmMessaging } from "@/lib/crm-messaging";
import { authorizePilot, createPilotActor, pilotIntent } from "@/lib/crm-pilot-auth";
import { readPilotSlots } from "@/lib/crm-pilot-inbound";
import { createCrmStore } from "@/lib/crm-storage";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=90;
const headers={"Cache-Control":"private, no-store, max-age=0",Vary:"Authorization","X-Content-Type-Options":"nosniff"};

function checkedRequest(request:Request){
  const config=authorizePilot(request);
  if(new URL(request.url).searchParams.size!==0)throw new CrmError("Parámetros no permitidos.");
  return config;
}
function errorResponse(error:unknown){
  const response=crmHttpError(error);response.headers.set("Vary","Authorization");return response;
}

export async function GET(request:Request){
  try{
    const config=checkedRequest(request);
    return Response.json({slots:await readPilotSlots(config)},{headers});
  }catch(error){return errorResponse(error);}
}

export async function POST(request:Request){
  try{
    const config=checkedRequest(request);
    const intent=pilotIntent(await readCrmJson(request),config),actor=createPilotActor(config,intent);
    // The dedicated store rejects every human actor and every non-pilot operation.
    // The existing CRM outbox and Meta adapter own delivery, idempotency and ACKs.
    const messaging=createCrmMessaging(createCrmStore(undefined,{pilotOnly:true}),createMetaAttentionAdapter());
    const result=await messaging.send(actor,intent.conversationId,{requestId:intent.requestId,version:intent.version,text:intent.text,replyToMessageId:intent.inboundMessageId});
    return Response.json({status:result.message.deliveryStatus,messageId:result.message.id,sentAt:result.message.sentAt},{headers,status:result.uncertain?202:200});
  }catch(error){return errorResponse(error);}
}
