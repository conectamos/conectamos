import {createHash,createPublicKey} from 'node:crypto'

function isBlankMetaPublicKey(value:unknown):boolean{
 return typeof value==='string'&&value.length<=64&&!/[^ \t\r\n]/.test(value)
}

export function parseFixtureEncryptionState(raw:unknown){
 const value=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as {data?:unknown}:null
 if(!value||!Array.isArray(value.data)||value.data.length>1)throw new Error('FLOW_FIXTURE_ENCRYPTION_UNVERIFIED')
 if(value.data.length===0)return {keyPresent:false,signatureValid:false,spkiSha256:null}
 const row=value.data[0]
 if(!row||Object.getPrototypeOf(row)!==Object.prototype)throw new Error('FLOW_FIXTURE_ENCRYPTION_UNVERIFIED')
 // The authenticated Meta response for this line contained a blank key with MISMATCH.
 // Accept bounded ASCII formatting whitespace only, never a placeholder or malformed key.
 if(Object.hasOwn(row,'business_public_key')&&Object.hasOwn(row,'business_public_key_signature_status')&&
   isBlankMetaPublicKey(row.business_public_key)&&row.business_public_key_signature_status==='MISMATCH')
   return {keyPresent:false,signatureValid:false,spkiSha256:null}
 if(typeof row.business_public_key!=='string'||
   row.business_public_key.length>16_000||!/^-----BEGIN PUBLIC KEY-----[\r\n][A-Za-z0-9+\/=\r\n]+-----END PUBLIC KEY-----[\r\n]*$/.test(row.business_public_key)||
   typeof row.business_public_key_signature_status!=='string')throw new Error('FLOW_FIXTURE_ENCRYPTION_UNVERIFIED')
 const publicKey=createPublicKey(row.business_public_key)
 if(publicKey.asymmetricKeyType!=='rsa')throw new Error('FLOW_FIXTURE_ENCRYPTION_UNVERIFIED')
 const spki=publicKey.export({format:'der',type:'spki'})
 return {keyPresent:true,signatureValid:row.business_public_key_signature_status==='VALID',spkiSha256:createHash('sha256').update(spki).digest('hex')}
}


export type EncryptionReadStage='config'|'scope'|'verify'|'graph'|'parse'
export type EncryptionReadDiagnostic={
 stage:EncryptionReadStage
 errorClass:'AttentionMetaError'|'OtherError'
 metaCode?:string
 metaHttpStatus?:number
 retryable?:boolean
 scope?:{readEnabled:boolean;readApproved:boolean;encryptionPhoneMatches:boolean;wabaMatches:boolean;phoneMatches:boolean}
 responseShape?:ReturnType<typeof describeFixtureEncryptionShape>
}
export function describeFixtureEncryptionShape(raw:unknown){
 const value=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:null
 if(!value||!Object.hasOwn(value,'data'))return {data:'missing'} as const
 if(!Array.isArray(value.data))return {data:'non-array'} as const
 if(value.data.length!==1)return {data:'array',rows:value.data.length===0?'zero':'multiple'} as const
 const row=value.data[0]
 if(!row||typeof row!=='object'||Array.isArray(row))return {data:'array',rows:'one',row:'non-object'} as const
 const key=row.business_public_key
 const keyShape=!Object.hasOwn(row,'business_public_key')?'missing':key===null?'null':typeof key!=='string'?'non-string':
  key===''?'empty':isBlankMetaPublicKey(key)?'blank-whitespace':key.startsWith('-----BEGIN PUBLIC KEY-----')?'public-pem-like':'other-string'
 const signature=row.business_public_key_signature_status
 const signatureShape=!Object.hasOwn(row,'business_public_key_signature_status')?'missing':signature===null?'null':typeof signature!=='string'?'non-string':
  signature==='VALID'?'VALID':signature==='MISMATCH'?'MISMATCH':signature.trim()===''?'empty':'other-string'
 return {data:'array',rows:'one',row:'object',keyShape,signatureShape} as const
}
export class FixtureEncryptionReadError extends Error{
 readonly diagnostic:EncryptionReadDiagnostic
 constructor(diagnostic:EncryptionReadDiagnostic){super('FLOW_FIXTURE_ENCRYPTION_READ_HELD');this.name='FixtureEncryptionReadError';this.diagnostic=diagnostic}
}
