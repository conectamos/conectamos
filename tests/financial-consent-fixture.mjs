import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {createJiti} from 'jiti';
import {PGlite} from '@electric-sql/pglite';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
export const financialConsentModule=await jiti.import('../lib/crm-financial-consent.ts');
export const financialConsentLinkModule=await jiti.import('../lib/crm-financial-consent-link.ts');
export const fakeMetaEnv={CRM_WHATSAPP_APP_SECRET:'isolated-financial-consent-test-secret',CRM_WHATSAPP_PHONE_NUMBER_ID:'10001',
  CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:'20001',CRM_WHATSAPP_DISPLAY_PHONE:'+12025550100'};
export const LAB_POLICY_TEXT='LAB: Simulación de una decisión informada sobre evaluación financiera. No autoriza ninguna consulta real.';

export async function createFinancialConsentDb(){
  const db=new PGlite();
  await db.exec('CREATE TABLE public."CrmConversation" (id uuid PRIMARY KEY)');
  await db.exec(await readFile(new URL('../scripts/apply-crm-financial-consent.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../scripts/apply-crm-financial-consent-link.sql',import.meta.url),'utf8'));
  const sql={$queryRawUnsafe:async(query,...params)=>(await db.query(query,params)).rows};
  return {db,sql};
}

/** Synthetic fixtures, with no actual credentials, identities or network calls. */
export async function createFinancialConsentFixture(database,overrides={}){
  const {db,sql}=database;
  const scope={phoneNumberId:fakeMetaEnv.CRM_WHATSAPP_PHONE_NUMBER_ID,wabaId:fakeMetaEnv.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID};
  const guard={caseRef:'MFIN-'+randomBytes(16).toString('hex'),conversationId:randomUUID(),recipient:'12025550199',scope,
    authorizedBy:'lab-only-authorized-actor',caseVersion:1,sourceVersion:7,commercialConsentGranted:true,reviewAuthorized:true,canReply:true,
    authorizedUntil:'2026-12-26T03:00:00.000Z',windowExpiresAt:'2026-12-26T04:00:00.000Z',...overrides.guard};
  await db.query('INSERT INTO public."CrmConversation"(id) VALUES($1::uuid) ON CONFLICT DO NOTHING',[guard.conversationId]);
  let now=Date.parse('2026-12-26T01:00:00.500Z');
  const policyText=overrides.policyText??LAB_POLICY_TEXT;
  const options={enabled:true,referenceKey:'a'.repeat(64),caseRef:guard.caseRef,conversationId:guard.conversationId,
    policyText,approvedPolicyDigest:financialConsentModule.financialConsentPolicyDigest(policyText),metaEnv:fakeMetaEnv,now:()=>now,...overrides.options};
  const gate=financialConsentModule.createFinancialConsentGate(options);
  const prepare=()=>gate.prepare(sql,guard);
  const bind=(prepared,originalWamid,extra={})=>gate.bindDispatch(sql,guard,{consentRef:prepared.consentRef,payloadDigest:prepared.payloadDigest,
    originalWamid,recipient:guard.recipient,acceptedAt:new Date(now).toISOString(),...extra});
  const sign=body=>{const raw=Buffer.from(JSON.stringify(body));return [raw,`sha256=${createHmac('sha256',fakeMetaEnv.CRM_WHATSAPP_APP_SECRET).update(raw).digest('hex')}`];};
  function webhook(prepared,originalWamid,choice='yes',changes={}){
    const button=prepared.interactive.action.buttons[choice==='yes'?0:1].reply;
    const {message:messageChanges={},scope:scopeChanges={},field='messages',...rest}=changes;
    const event={object:'whatsapp_business_account',entry:[{id:scopeChanges.wabaId??guard.scope.wabaId,changes:[{field,value:{
      messaging_product:'whatsapp',metadata:{phone_number_id:scopeChanges.phoneNumberId??guard.scope.phoneNumberId},messages:[{
        from:guard.recipient,id:'wamid.LABIN_'+randomBytes(8).toString('hex'),timestamp:String(Math.floor(now/1000)),type:'interactive',
        interactive:{type:'button_reply',button_reply:{...button}},context:{id:originalWamid},recipient_type:'individual',...messageChanges
      }]}}]}],...rest};
    return sign(event);
  }
  const record=(event,guardChanges={})=>gate.recordDecision(sql,{...guard,sourceVersion:guard.sourceVersion+1,...guardChanges},event);
  return {gate,guard,options,prepare,bind,sign,webhook,record,sql,db,setNow:value=>{now=typeof value==='string'?Date.parse(value):value;}};
}
