import { createPublicKey,verify } from 'node:crypto'
import type { AuthorizedTestWindow,FixtureConfiguration } from './flow-fixture'

type SourcePayload = AuthorizedTestWindow & {version:1;purpose:'fixture-source';caseRef:string;requestRef:string;recipientRef:string;issuedAt:string;expiresAt:string}
type Envelope={keyId:string;payload:SourcePayload;signature:string}
const keys=['approvalDigest','caseRef','expiresAt','held','issuedAt','latestInboundAt','latestInboundId','outsidePilot','purpose','recipientRef','requestRef','testRecipient','testTargetVerified','version','windowExpiresAt']
const exact=(value:unknown,expected:string[])=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===expected.length&&expected.every(key=>Object.hasOwn(value,key))
const iso=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value?Date.parse(value):NaN
export function fixtureSourceSigningBytes(payload:SourcePayload){
  return Buffer.from('conectamos-flow-fixture-source-v1\n'+JSON.stringify(Object.fromEntries([...keys].sort().map(key=>[key,payload[key as keyof SourcePayload]]))))
}
export function createSignedFixtureSourceReader(options:{config:FixtureConfiguration;issuerId:string;publicKeyDer:string;readProof:()=>Promise<unknown>;clock:()=>number}){
  const publicKey=createPublicKey({key:Buffer.from(options.publicKeyDer,'base64'),format:'der',type:'spki'})
  if(publicKey.asymmetricKeyType!=='ed25519'||!/^[A-Za-z0-9_-]{1,64}$/.test(options.issuerId))throw new Error('FLOW_FIXTURE_SOURCE_CONFIG')
  return async():Promise<AuthorizedTestWindow>=>{
    const raw=await options.readProof()
    if(!exact(raw,['keyId','payload','signature']))throw new Error('FLOW_FIXTURE_SOURCE_UNVERIFIED')
    const envelope=raw as Envelope,p=envelope.payload,now=options.clock(),c=options.config
    if(!exact(p,keys)||envelope.keyId!==options.issuerId||!(/^[A-Za-z0-9_-]{86}$/.test(envelope.signature))||
      p.version!==1||p.purpose!=='fixture-source'||p.caseRef!==c.caseRef||p.requestRef!==c.requestRef||p.recipientRef!==c.recipientRef||
      p.testRecipient!==c.testRecipient||p.approvalDigest!==c.ownerApprovalDigest||p.testTargetVerified!==true||p.outsidePilot!==true||p.held!==false||
      !(iso(p.issuedAt)<=now&&now<iso(p.expiresAt)&&iso(p.expiresAt)-iso(p.issuedAt)<=30_000)||
      !verify(null,fixtureSourceSigningBytes(p),publicKey,Buffer.from(envelope.signature,'base64url')))throw new Error('FLOW_FIXTURE_SOURCE_UNVERIFIED')
    return {testRecipient:p.testRecipient,latestInboundId:p.latestInboundId,latestInboundAt:p.latestInboundAt,
      testTargetVerified:true,outsidePilot:true,held:false,windowExpiresAt:p.windowExpiresAt,approvalDigest:p.approvalDigest}
  }
}
