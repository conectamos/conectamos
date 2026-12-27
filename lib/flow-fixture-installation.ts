import {createFixtureService,readFixtureConfiguration, type FixtureSender,type AuthorizedTestWindow} from './flow-fixture'
import {createFixtureFinserProvider,readFixtureFinserKeys} from './flow-fixture-finser'
import {createPgFlowFixtureStore,type FlowFixtureDb} from './flow-fixture-pg'
import {randomUUID} from 'node:crypto'

/** Deliberately explicit candidate binding; no global worker, route or default pool. */
export function createConectamosFlowFixtureInstallation(ports:{
  env:Record<string,string|undefined>
  db:FlowFixtureDb
  sender:FixtureSender
  readVerifiedTestSource:()=>Promise<AuthorizedTestWindow>
  clock?:()=>number
  fetchImpl?:typeof fetch
}){
  const config=readFixtureConfiguration(ports.env)
  if(!config)return null
  const clock=ports.clock??Date.now
  const keys=readFixtureFinserKeys(ports.env)
  const reference=Buffer.from(config.senderDigestKey).toString('hex')
  if([keys.provision.request,keys.provision.response,keys.status.request,keys.status.response].some(k=>k.key.toString('hex')===reference))throw new Error('FLOW_FIXTURE_KEYS_REUSED')
  return createFixtureService({
    config,store:createPgFlowFixtureStore(ports.db),
    sender:ports.sender,verifyTestWindow:ports.readVerifiedTestSource,now:clock,newAttemptId:randomUUID,
    provider:createFixtureFinserProvider({keys,clock,fetchImpl:ports.fetchImpl}),
  })
}

/** Invoke after the existing raw-signature verification and ordinary parsing/ingestion.
 *  Never log or render raw events. The current service validates raw bytes independently.
 */
export async function ingestConectamosFlowFixture(installation:ReturnType<typeof createConectamosFlowFixtureInstallation>,raw:Uint8Array,signature:string|null){
  if(!installation)return {registered:0,duplicate:0,blocked:0}
  return installation.ingest(raw,signature)
}
