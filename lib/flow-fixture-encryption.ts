import {createHash,createPublicKey} from 'node:crypto'
export function parseFixtureEncryptionState(raw:unknown){
 const value=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as {data?:unknown}:null
 if(!value||!Array.isArray(value.data)||value.data.length>1)throw new Error('FLOW_FIXTURE_ENCRYPTION_UNVERIFIED')
 if(value.data.length===0)return {keyPresent:false,signatureValid:false,spkiSha256:null}
 const row=value.data[0]
 if(!row||Object.getPrototypeOf(row)!==Object.prototype||typeof row.business_public_key!=='string'||
   row.business_public_key.length>16_000||!/^-----BEGIN PUBLIC KEY-----[\r\n][A-Za-z0-9+\/=\r\n]+-----END PUBLIC KEY-----[\r\n]*$/.test(row.business_public_key)||
   typeof row.business_public_key_signature_status!=='string')throw new Error('FLOW_FIXTURE_ENCRYPTION_UNVERIFIED')
 const publicKey=createPublicKey(row.business_public_key)
 if(publicKey.asymmetricKeyType!=='rsa')throw new Error('FLOW_FIXTURE_ENCRYPTION_UNVERIFIED')
 const spki=publicKey.export({format:'der',type:'spki'})
 return {keyPresent:true,signatureValid:row.business_public_key_signature_status==='VALID',spkiSha256:createHash('sha256').update(spki).digest('hex')}
}
