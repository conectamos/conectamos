import {verifyFixtureControl} from '@/lib/flow-fixture-control'
import {configuredFlowFixtureRuntime,configuredFixtureEncryptionRegistration} from '@/lib/flow-fixture-server-runtime'
import {createMetaAttentionAdapter} from '@/lib/crm-meta'
import {FixtureEncryptionReadError} from '@/lib/flow-fixture-encryption'
import {readAuthoritativeFixtureSource} from '@/lib/flow-fixture-source-reader'
export const runtime='nodejs'
export const dynamic='force-dynamic'
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
const unavailable=()=>reply({code:'FLOW_FIXTURE_CONTROL_UNAVAILABLE'},404)
export async function POST(request:Request){
 if(process.env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ENABLED!=='true'||process.env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_APPROVED!=='true')return unavailable()
 const url=new URL(request.url)
 if((url.hostname!=='conectamos.app'&&request.headers.get('host')!=='conectamos.app')||
   (url.protocol!=='https:'&&request.headers.get('x-forwarded-proto')!=='https')||request.headers.get('content-type')!=='application/json')return unavailable()
 if(!request.body)return unavailable()
 const reader=request.body.getReader(),parts:Uint8Array[]=[]
 let size=0
 try{
   while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>4096)return unavailable();parts.push(part.value)}
 }finally{await reader.cancel().catch(()=>undefined)}
 const operation=verifyFixtureControl(Buffer.concat(parts),request.headers,process.env)
 if(!operation)return unavailable()
 try{
   if(operation.operation==='read-encryption'){
     try{return reply(await createMetaAttentionAdapter().readFixtureEncryptionStatus())}
     catch(error){
       // Only the already-authenticated, explicitly authorized read receives this enum-only diagnostic.
       if(error instanceof FixtureEncryptionReadError)return reply({code:'FLOW_FIXTURE_OPERATION_HELD',diagnostic:error.diagnostic},409)
       return reply({code:'FLOW_FIXTURE_OPERATION_HELD'},409)
     }
   }
   if(operation.operation==='register-encryption')return reply(await configuredFixtureEncryptionRegistration().register(operation.encryptionRegistration))
   if(operation.operation==='read-source')return reply(await readAuthoritativeFixtureSource())
   const fixture=configuredFlowFixtureRuntime(process.env,operation.sourceProof,operation.operation==='issue'?'initial':operation.operation==='issue-protected-link'?'protected-link':undefined)
   if(!fixture)return unavailable()
   if(operation.operation==='issue')return reply(await fixture.issue())
   if(operation.operation==='issue-protected-link')return reply(await fixture.sendProtectedLink())
   return reply(await fixture.projection())
 }catch{return reply({code:'FLOW_FIXTURE_OPERATION_HELD'},409)}
}
