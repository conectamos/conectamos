import "server-only";
import { createHash } from "node:crypto";
import { CrmError, crmUuid } from "./crm-core";
import { crmGroupsStore, type CrmGroupOutbound } from "./crm-groups-storage";
import { sendCrmGroupText, sendCrmGroupMedia, uploadCrmGroupMedia, type CrmGroupsConfig } from "./crm-groups-meta";
import { validateMetaAttentionMedia } from "./crm-meta";
import type { CrmActor } from "./crm-types";
import type { CrmGroupAttachmentInput, CrmGroupAttempt } from "./crm-groups-types";

type Store=typeof crmGroupsStore;
type Provider={sendText:typeof sendCrmGroupText;sendMedia:typeof sendCrmGroupMedia;upload:typeof uploadCrmGroupMedia};
const accepted=(row:CrmGroupOutbound)=>['accepted','sent','delivered','read'].includes(row.deliveryStatus);
/** Every part is persisted before provider I/O. POST authorization is consumed
 * once in storage, including auxiliary headers and explicit resume attempts. */
export function createCrmGroupsMessaging(store:Store=crmGroupsStore,provider:Provider={sendText:sendCrmGroupText,sendMedia:sendCrmGroupMedia,upload:uploadCrmGroupMedia}){
  async function sendPart(actor:CrmActor,config:CrmGroupsConfig,initial:CrmGroupOutbound){
    let row=initial,posting=false;
    try{
      if(row.attachment){
        const bytes=new Uint8Array(row.attachmentBytes||[]),hash=createHash('sha256').update(bytes).digest('hex');
        if(hash!==row.attachment.sha256||bytes.byteLength!==row.attachment.size)throw new CrmError('El archivo persistido no coincide con su huella.',409,'GROUP_MEDIA_INTEGRITY');
        validateMetaAttentionMedia({bytes,mimeType:row.attachment.mimeType,kind:row.attachment.kind,...(row.attachment.fileName?{fileName:row.attachment.fileName}:{})});
        if(!row.uploadedMediaId){
          const receipt=await provider.upload(config,{...row.attachment,bytes},{beforePost:()=>store.beforeUpload(actor,config.scope,row.id)});
          row=await store.uploaded(actor,config.scope,row.id,receipt.mediaId);
        }
      }
      const options={beforePost:async()=>{await store.beforeSend(actor,config.scope,row.id);posting=true;}};
      const result=row.attachment?await provider.sendMedia(config,{id:row.id,text:row.text,media:{...row.attachment,mediaId:row.uploadedMediaId!}},options):await provider.sendText(config,{id:row.id,text:row.text},options);
      await store.finishSend(config.scope,row.id,result);
    }catch(error){
      await store.finishSend(config.scope,row.id,{status:posting?'uncertain':'failed'});
      if(error instanceof CrmError&&[401,403,404,409].includes(error.status))throw error;
    }
  }
  async function dispatch(actor:CrmActor,config:CrmGroupsConfig,messageId:string,initial:boolean){
    let row=await store.outbound(actor,config.scope,messageId);
    if(accepted(row)||row.postStartedAt||row.deliveryStatus==='uncertain')return;
    if(row.signatureMessageId){
      let header=await store.outbound(actor,config.scope,row.signatureMessageId);
      if(!accepted(header)){
        if(header.postStartedAt||header.deliveryStatus==='uncertain'){
          if(header.deliveryStatus==='failed')await store.finishSend(config.scope,row.id,{status:'failed'});
          return;
        }
        if(!initial){const claimed=await store.claimPart(actor,config.scope,header.id,config.sendEnabled);if(!claimed.claimed)return;header=claimed.row;}
        await sendPart(actor,config,header);
        header=await store.outbound(actor,config.scope,header.id);
        if(!accepted(header)){
          if(header.deliveryStatus==='failed'&&header.postStartedAt)await store.finishSend(config.scope,row.id,{status:'failed'});
          return;
        }
      }
      const claimed=await store.claimPart(actor,config.scope,row.id,config.sendEnabled);if(!claimed.claimed)return;row=claimed.row;
    }else if(!initial){const claimed=await store.claimPart(actor,config.scope,row.id,config.sendEnabled);if(!claimed.claimed)return;row=claimed.row;}
    await sendPart(actor,config,row);
  }
  return {
    async send(actor:CrmActor,config:CrmGroupsConfig,input:{requestId:string;text:string;attachment?:CrmGroupAttachmentInput}):Promise<CrmGroupAttempt>{
      const requestId=crmUuid(input.requestId),attempt=await store.startSend(actor,config.scope,requestId,input.text,config.sendEnabled,input.attachment);
      if(attempt.shouldSend)await dispatch(actor,config,attempt.message.id,true);
      return store.state(actor,config.scope,requestId,config.sendEnabled);
    },
    async resume(actor:CrmActor,config:CrmGroupsConfig,requestId:string):Promise<CrmGroupAttempt>{
      const request=crmUuid(requestId),state=await store.state(actor,config.scope,request,config.sendEnabled);
      if(!state.message)throw new CrmError('Intento de grupo no encontrado.',404,'NOT_FOUND');
      if(state.canResume)await dispatch(actor,config,state.message.id,false);
      return store.state(actor,config.scope,request,config.sendEnabled);
    },
  };
}
export const crmGroupsMessaging=createCrmGroupsMessaging();
