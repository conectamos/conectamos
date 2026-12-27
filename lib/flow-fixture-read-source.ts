import {createHash,createHmac,createPrivateKey,createPublicKey,sign} from 'node:crypto'
import type {FixtureConfiguration,FlowRecord,NativeCompletionCustody} from './flow-fixture'
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const wamid=/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/
const instant=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v?Date.parse(v):NaN
export interface SourceFacts {
 conversationId:string;crmVersion:number;crmInboundId:string;initialWamid:string;initialAt:string
 sourceOrigin:'conectamos-authenticated-meta-inbound';recipientMatch:true;newerInbound:false;outboundAfter:false;held:false
}
export function canonicalSourceRead(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(canonicalSourceRead).join(',')+']'
 if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalSourceRead((value as Record<string,unknown>)[key])).join(',')+'}'
 if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value)
 throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
}
export function signFixtureSourceRead(options:{
 config:FixtureConfiguration;facts:SourceFacts;ledger:FlowRecord|null;marker:string;conversationId:string;authorizedAt:string;
 readerIssuerId:string;readerPrivateKey:string;controlPublicKey:string;sourceAuthorityPublicKey:string;nativeCompletion?:NativeCompletionCustody|null;now:number
}){
 const {config:c,facts:f,ledger,marker,conversationId,authorizedAt,readerIssuerId,readerPrivateKey,controlPublicKey,sourceAuthorityPublicKey,now}=options
 if(!uuid.test(conversationId)||f.conversationId!==conversationId||!Number.isSafeInteger(f.crmVersion)||f.crmVersion<1||!uuid.test(f.crmInboundId)||!wamid.test(f.initialWamid)||
    !(instant(authorizedAt)<=instant(f.initialAt)&&instant(f.initialAt)<=now&&now-instant(f.initialAt)<86_400_000)||
    f.sourceOrigin!=='conectamos-authenticated-meta-inbound'||f.recipientMatch!==true||f.newerInbound!==false||f.outboundAfter!==false||f.held!==false||
    !(/^[A-Za-z0-9_-]{1,64}$/.test(readerIssuerId))||typeof marker!=='string'||marker.length<10||marker.length>100||
    (ledger&&(ledger.caseRef!==c.caseRef||ledger.requestRef!==c.requestRef||ledger.recipientRef!==c.recipientRef)))throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
 const privateKey=createPrivateKey({key:Buffer.from(readerPrivateKey,'base64'),format:'der',type:'pkcs8'})
 const controlKey=createPublicKey({key:Buffer.from(controlPublicKey,'base64'),format:'der',type:'spki'})
 const sourceKey=createPublicKey({key:Buffer.from(sourceAuthorityPublicKey,'base64'),format:'der',type:'spki'})
 if(privateKey.asymmetricKeyType!=='ed25519'||controlKey.asymmetricKeyType!=='ed25519'||sourceKey.asymmetricKeyType!=='ed25519'||
   createPublicKey(privateKey).export({type:'spki',format:'der'}).equals(sourceKey.export({type:'spki',format:'der'}))||
   createPublicKey(privateKey).export({type:'spki',format:'der'}).equals(controlKey.export({type:'spki',format:'der'})))throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
 const native=options.nativeCompletion??null
 if(native&&(!ledger||ledger.status!=='received'||!wamid.test(native.wamid)||native.sourceStatus!=='received'||
   native.occurredAt!==ledger.completionAt||native.eventDigest!==ledger.eventDigest||native.completionSourceDigest!==ledger.completionSourceDigest||
   native.tokenDigest!==ledger.tokenDigest||native.outboundDigest!==ledger.outboundDigest||
   createHmac('sha256',c.senderDigestKey).update('conectamos-flow-fixture-v1\ncompletion-source\n'+native.wamid).digest('hex')!==native.completionSourceDigest||
   now-instant(native.occurredAt)>=20*60_000||instant(native.occurredAt)>now))throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
 const payload={version:1,purpose:'fixture-authoritative-source-read',caseRef:c.caseRef,requestRef:c.requestRef,recipientRef:c.recipientRef,
    approvalDigest:c.ownerApprovalDigest,conversationId:f.conversationId,recipientMatch:true,wabaId:c.wabaId,phoneNumberId:c.phoneNumberId,
    crmVersion:f.crmVersion,crmInboundId:f.crmInboundId,initialWamid:f.initialWamid,initialAt:f.initialAt,held:false,ledger,
    markerDigest:createHash('sha256').update(marker,'utf8').digest('hex'),sourceOrigin:f.sourceOrigin,newerInbound:false,outboundAfter:false,
    nativeCompletion:native,observedAt:new Date(now).toISOString(),expiresAt:new Date(now+30_000).toISOString()}
 const signature=sign(null,Buffer.from('conectamos-flow-fixture-authoritative-read-v1\n'+canonicalSourceRead(payload)),privateKey).toString('base64url')
 return {keyId:readerIssuerId,payload,signature}
}
