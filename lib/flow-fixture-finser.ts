import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import type {FixtureProvider,FixtureProvision,FixtureStatus,FixtureScope} from './flow-fixture'
type Key={channel:string,id:string,key:Buffer}
type Pair={request:Key,response:Key}
type Keys={provision:Pair,status:Pair}
const ORIGIN='https://finserpay.com'
const PROVISION='/api/mfin/flow-fixture/provision'
const STATUS='/api/mfin/flow-fixture/status'
const keyId=/^[A-Za-z0-9_-]{1,64}$/
const noncePattern=/^[A-Za-z0-9_-]{22}$/

function sign(raw:Uint8Array,path:string,k:Key,clock:()=>number){
  const timestamp=new Date(clock()).toISOString(), nonce=randomBytes(16).toString('base64url')
  const signature=createHmac('sha256',k.key).update(signingBytes(raw,path,k,timestamp,nonce)).digest('base64url')
  return new Headers({'content-type':'application/json','x-mfin-channel':k.channel,'x-mfin-key-id':k.id,
    'x-mfin-timestamp':timestamp,'x-mfin-nonce':nonce,'x-mfin-signature':signature})
}
function signingBytes(raw:Uint8Array,path:string,k:Key,timestamp:string,nonce:string){
  return ['mfin-delivery-v1','POST',path,k.channel,k.id,timestamp,nonce,createHash('sha256').update(raw).digest('hex')].join('\n')
}
function verify(raw:Uint8Array,path:string,k:Key,headers:Headers,clock:()=>number){
  if(headers.get('content-type')!=='application/json')return false
  const timestamp=headers.get('x-mfin-timestamp'), nonce=headers.get('x-mfin-nonce'), signature=headers.get('x-mfin-signature')
  if(headers.get('x-mfin-channel')!==k.channel||headers.get('x-mfin-key-id')!==k.id||
    !timestamp||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(timestamp)||!Number.isFinite(Date.parse(timestamp))||new Date(timestamp).toISOString()!==timestamp||Math.abs(clock()-Date.parse(timestamp))>300_000||
    !nonce||!noncePattern.test(nonce)||Buffer.from(nonce,'base64url').toString('base64url')!==nonce||
    !signature||!/^[A-Za-z0-9_-]{43}$/.test(signature)||Buffer.from(signature,'base64url').toString('base64url')!==signature)return false
  const expected=createHmac('sha256',k.key).update(signingBytes(raw,path,k,timestamp,nonce)).digest('base64url')
  return timingSafeEqual(Buffer.from(expected),Buffer.from(signature))
}

export function readFixtureFinserKeys(env:Record<string,string|undefined>):Keys{
  function key(channel:string,base:string):Key{
    const id=env[base+'_KEY_ID'],secret=env[base+'_KEY']
    if(!id||!keyId.test(id)||!secret||!/^[A-Za-z0-9_-]{43}$/.test(secret))throw new Error('FLOW_FIXTURE_KEY_INVALID')
    const k=Buffer.from(secret,'base64url')
    if(k.length!==32||k.toString('base64url')!==secret)throw new Error('FLOW_FIXTURE_KEY_INVALID')
    return {channel,id,key:k}
  }
  const result={
    provision:{request:key('lab-flow-fixture-provision-to-finser','CRM_WHATSAPP_FLOW_FIXTURE_PROVISION_REQUEST'),
      response:key('finser-flow-fixture-provision-to-conectamos','CRM_WHATSAPP_FLOW_FIXTURE_PROVISION_RESPONSE')},
    status:{request:key('lab-flow-fixture-status-to-finser','CRM_WHATSAPP_FLOW_FIXTURE_STATUS_REQUEST'),
      response:key('finser-flow-fixture-status-to-conectamos','CRM_WHATSAPP_FLOW_FIXTURE_STATUS_RESPONSE')}
  }
  const keys=[result.provision.request,result.provision.response,result.status.request,result.status.response]
  if(new Set(keys.map(k=>k.key.toString('hex'))).size!==keys.length)throw new Error('FLOW_FIXTURE_KEYS_REUSED')
  return result
}

export function createFixtureFinserProvider(options:{keys:Keys;clock:()=>number;fetchImpl?:typeof fetch}):FixtureProvider {
  async function request(path:string,pair:Pair,scope:FixtureScope&{expiresAt?:string}){
    const raw=Buffer.from(JSON.stringify({version:1,fixtureOnly:true,caseRef:scope.caseRef,requestRef:scope.requestRef,
      recipientRef:scope.recipientRef,...(scope.expiresAt?{expiresAt:scope.expiresAt}:{})}))
    const headers=sign(raw,path,pair.request,options.clock)
    const response=await (options.fetchImpl??fetch)(ORIGIN+path,{method:'POST',body:raw,headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10_000)})
    if(!response.ok)throw new Error('FLOW_FIXTURE_FINSER_UNAVAILABLE')
    if(!response.body)throw new Error('FLOW_FIXTURE_FINSER_INVALID')
    const reader=response.body.getReader(), chunks:Uint8Array[]=[]
    let length=0
    try{
      while(true){
        const {done,value}=await reader.read()
        if(done)break
        length+=value.length
        if(length>32_000)throw new Error('FLOW_FIXTURE_FINSER_INVALID')
        chunks.push(value)
      }
    }finally{await reader.cancel().catch(()=>undefined)}
    const received=Buffer.concat(chunks)
    if(!verify(received,path,pair.response,response.headers,options.clock))throw new Error('FLOW_FIXTURE_FINSER_UNVERIFIED')
    const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(received))
    return data
  }
  return {
    async provision(scope){return await request(PROVISION,options.keys.provision,scope) as FixtureProvision},
    async status(scope){return await request(STATUS,options.keys.status,scope) as FixtureStatus},
  }
}
