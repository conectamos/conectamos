import {createHash,createPublicKey} from 'node:crypto'
export type EncryptionState={keyPresent:boolean;signatureValid:boolean;spkiSha256:string|null}
export type EncryptionRegistrationInput={publicKeyPem:string;spkiSha256:string;registrationApprovalDigest:string}
export interface EncryptionRegistrationStore {
 reserve(scope:{caseRef:string;phoneDigest:string;flowDigest:string;approvalDigest:string;spkiSha256:string}):Promise<boolean>
 finish(caseRef:string,phoneDigest:string,state:'verified'|'uncertain'|'existing-blocked'):Promise<void>
}
const hex=/^[a-f0-9]{64}$/
const pin=(value:unknown)=>typeof value==='string'&&hex.test(value)
export function validateEncryptionRegistrationPublicKey(raw:unknown,expected:{spkiSha256:string;registrationApprovalDigest:string}){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3)throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_BLOCKED')
 const v=raw as EncryptionRegistrationInput
 if(!pin(v.spkiSha256)||v.spkiSha256!==expected.spkiSha256||!pin(v.registrationApprovalDigest)||v.registrationApprovalDigest!==expected.registrationApprovalDigest||
    typeof v.publicKeyPem!=='string'||v.publicKeyPem.length>4096||!/^-----BEGIN PUBLIC KEY-----[\r\n][A-Za-z0-9+\/=\r\n]+-----END PUBLIC KEY-----[\r\n]*$/.test(v.publicKeyPem))
   throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_BLOCKED')
 const key=createPublicKey(v.publicKeyPem)
 const spki=key.export({format:'der',type:'spki'})
 if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength!==2048||createHash('sha256').update(spki).digest('hex')!==v.spkiSha256)
   throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_BLOCKED')
 return {publicKeyPem:key.export({format:'pem',type:'spki'}).toString(),spkiSha256:v.spkiSha256,registrationApprovalDigest:v.registrationApprovalDigest}
}
export function registrationScope(env:Record<string,string|undefined>){
 if(env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_ENABLED!=='true'||env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_APPROVED!=='true'||
    env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_EXCLUSIVE_APPROVED!=='true'||
    env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_ENABLED!=='true'||env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_APPROVED!=='true')
   throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_BLOCKED')
 const caseRef=env.CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF??'',waba=env.CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_WABA_ID??'',
   phone=env.CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_PHONE_NUMBER_ID??'',flow=env.CRM_WHATSAPP_FLOW_FIXTURE_FLOW_ID??'',
   approvedFlow=env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_FLOW_ID??'',
   spkiSha256=env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_SPKI_SHA256??'',registrationApprovalDigest=env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_REGISTER_APPROVAL_DIGEST??''
 if(!/^LAB-WF-[A-F0-9]{12}$/.test(caseRef)||![waba,phone,flow].every(v=>/^[1-9][0-9]{5,39}$/.test(v))||
    env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID!==waba||env.CRM_WHATSAPP_PHONE_NUMBER_ID!==phone||
    env.CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_PHONE_NUMBER_ID!==phone||flow!==approvedFlow||!pin(spkiSha256)||!pin(registrationApprovalDigest))
  throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_BLOCKED')
 return {caseRef,waba,phone,flow,spkiSha256,registrationApprovalDigest}
}
export function createEncryptionRegistrationService(options:{
 env:Record<string,string|undefined>;store:EncryptionRegistrationStore;
 read:()=>Promise<EncryptionState>;register:(input:EncryptionRegistrationInput,beforePost:()=>Promise<void>)=>Promise<EncryptionState>
}){
 return {
  async register(input:unknown){
   const scope=registrationScope(options.env),key=validateEncryptionRegistrationPublicKey(input,scope)
   const initial=await options.read()
   // Some providers may return an invalid or ambiguous row; only a proven empty array
   // becomes this exact three-field absent state.
   if(initial.keyPresent!==false||initial.signatureValid!==false||initial.spkiSha256!==null)
     return {status:'existing-blocked',keyPresent:initial.keyPresent,signatureValid:initial.signatureValid,spkiSha256:initial.spkiSha256}
   const phoneDigest=createHash('sha256').update('fixture-registered-meta-phone-v1\n'+scope.waba+'\n'+scope.phone).digest('hex')
   const flowDigest=createHash('sha256').update('fixture-registered-meta-flow-v1\n'+scope.waba+'\n'+scope.flow).digest('hex')
   if(!await options.store.reserve({caseRef:scope.caseRef,phoneDigest,flowDigest,approvalDigest:scope.registrationApprovalDigest,spkiSha256:scope.spkiSha256}))
     return {status:'already-reserved'}
   try{
    let called=false
    const result=await options.register(key,async()=>{
      if(called)throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_UNCERTAIN')
      // Confirm the current independent authorization hasn't changed.
      const current=registrationScope(options.env)
      if(current.registrationApprovalDigest!==scope.registrationApprovalDigest||current.phone!==scope.phone||current.flow!==scope.flow||current.spkiSha256!==scope.spkiSha256)
        throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_UNCERTAIN')
      called=true
    })
    if(!called||!result.keyPresent||!result.signatureValid||result.spkiSha256!==scope.spkiSha256)
      throw new Error('FLOW_FIXTURE_ENCRYPTION_REGISTRATION_UNCERTAIN')
    await options.store.finish(scope.caseRef,phoneDigest,'verified')
    return {status:'verified',keyPresent:true,signatureValid:true,spkiSha256:result.spkiSha256}
   }catch{
    // A reserve is consumed even if POST was never confirmed. No retry.
    await options.store.finish(scope.caseRef,phoneDigest,'uncertain')
    return {status:'uncertain'}
   }
  }
 }
}
