import {createPublicKey,verify} from 'node:crypto'

export type FixtureControlRequest={
 version:1;operation:'read-encryption'|'register-encryption'|'read-source'|'issue'|'issue-protected-link'|'status';caseRef:string;requestRef:string;recipientRef:string;
 ownerApprovalDigest:string;nonce:string;issuedAt:string;expiresAt:string;sourceProof?:unknown;encryptionRegistration?:unknown
}
const names=['caseRef','expiresAt','issuedAt','nonce','operation','ownerApprovalDigest','recipientRef','requestRef','version']
const used=new Map<string,number>()
const time=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v?Date.parse(v):NaN
function canonical(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
 if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}'
 if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value)
 throw new Error('FLOW_FIXTURE_CONTROL_INVALID')
}
export function fixtureControlSigningBytes(body:FixtureControlRequest){
 return Buffer.from('conectamos-flow-fixture-control-v1\n'+canonical(body))
}
export function verifyFixtureControl(raw:Uint8Array,headers:Headers,env:Record<string,string|undefined>,now=Date.now()):FixtureControlRequest|null{
 if(env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ENABLED!=='true'||env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_APPROVED!=='true'||raw.length<2||raw.length>4096)return null
 const keyId=headers.get('x-flow-fixture-key-id'),signature=headers.get('x-flow-fixture-signature'),pub=env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_PUBLIC_KEY
 if(keyId!==env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ISSUER_ID||!keyId||!(/^[A-Za-z0-9_-]{1,64}$/.test(keyId))||!pub||!signature||
   !(/^[A-Za-z0-9_-]{86}$/.test(signature))||Buffer.from(signature,'base64url').toString('base64url')!==signature)return null
 try{
  const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw))
  if(!body||typeof body!=='object'||Array.isArray(body)||names.some(key=>!Object.hasOwn(body,key))||
    body.version!==1||!['read-encryption','register-encryption','read-source','issue','issue-protected-link','status'].includes(body.operation)||!/^LAB-WF-[A-F0-9]{12}$/.test(body.caseRef)||
    !/^LAB-FLOW-REQ-[a-f0-9]{32}$/.test(body.requestRef)||!/^LAB-RECIPIENT-[a-f0-9]{32}$/.test(body.recipientRef)||
    !/^[a-f0-9]{64}$/.test(body.ownerApprovalDigest)||!(/^[A-Za-z0-9_-]{22}$/.test(body.nonce))||
    Buffer.from(body.nonce,'base64url').toString('base64url')!==body.nonce||
    body.caseRef!==env.CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF||body.requestRef!==env.CRM_WHATSAPP_FLOW_FIXTURE_REQUEST_REF||
    body.recipientRef!==env.CRM_WHATSAPP_FLOW_FIXTURE_RECIPIENT_REF||body.ownerApprovalDigest!==env.CRM_WHATSAPP_FLOW_FIXTURE_OWNER_APPROVAL_DIGEST||
    !(time(body.issuedAt)<=now&&now<time(body.expiresAt)&&time(body.expiresAt)-time(body.issuedAt)<=30_000))return null
  const needsProof=body.operation==='issue'||body.operation==='issue-protected-link'
  const needsRegistration=body.operation==='register-encryption'
  if(Object.keys(body).length!==names.length+(needsProof?1:0)+(needsRegistration?1:0)||needsProof!==Object.hasOwn(body,'sourceProof')||needsRegistration!==Object.hasOwn(body,'encryptionRegistration'))return null
  if(needsRegistration){
    const registration=body.encryptionRegistration
    if(!registration||typeof registration!=='object'||Array.isArray(registration)||Object.keys(registration).length!==3||
      !['publicKeyPem','spkiSha256','registrationApprovalDigest'].every(key=>Object.hasOwn(registration,key))||typeof registration.publicKeyPem!=='string'||
       !/^[a-f0-9]{64}$/.test(registration.spkiSha256)||!(/^[a-f0-9]{64}$/.test(registration.registrationApprovalDigest)))return null
  }
  if(needsProof){
    const source=body.sourceProof
    if(!source||typeof source!=='object'||Array.isArray(source)||Object.keys(source).length!==3||
      !['keyId','payload','signature'].every(key=>Object.hasOwn(source,key))||typeof source.keyId!=='string'||typeof source.signature!=='string'||!source.payload)return null
  }
  const key=createPublicKey({key:Buffer.from(pub,'base64'),format:'der',type:'spki'})
  if(key.asymmetricKeyType!=='ed25519'||!verify(null,fixtureControlSigningBytes(body),key,Buffer.from(signature,'base64url')))return null
  // Process-local envelope replay protection within the short TTL. A repeated
  // issue across worker restarts is additionally bounded by the durable one-case CAS.
  for(const [nonce,expiry] of used)if(expiry<=now)used.delete(nonce)
  const nonceKey=keyId+':'+body.nonce
  if(used.has(nonceKey)||used.size>=1024)return null
  used.set(nonceKey,time(body.expiresAt))
  return body
 }catch{return null}
}
