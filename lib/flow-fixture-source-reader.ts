import 'server-only'
import {readFixtureSourceConfiguration} from './flow-fixture'
import {configuredFixtureSourceLedger,verifiedNativeCustody} from './flow-fixture-server-runtime'
import {signFixtureSourceRead} from './flow-fixture-read-source'
import {readCurrentFixtureFacts} from './flow-fixture-source-facts'
export async function readAuthoritativeFixtureSource(env=process.env){
 if(env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_ENABLED!=='true'||env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_APPROVED!=='true')throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
 const config=readFixtureSourceConfiguration(env),runtime=configuredFixtureSourceLedger(env)
 const readerIssuerId=env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_ISSUER_ID
 const readerPrivateKey=env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_PRIVATE_KEY
 const controlPublicKey=env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_PUBLIC_KEY
 const sourceAuthorityPublicKey=env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_PUBLIC_KEY
 if(!config||!runtime||!readerIssuerId||!readerPrivateKey||!controlPublicKey||!sourceAuthorityPublicKey)throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
 const {facts,conversationId,marker,authorizedAt}=await readCurrentFixtureFacts(config,env)
 const ledger=await runtime.authorityLedger()
 return signFixtureSourceRead({config,facts,ledger,nativeCompletion:verifiedNativeCustody(config,ledger),marker,conversationId,authorizedAt,
  readerIssuerId,readerPrivateKey,controlPublicKey,sourceAuthorityPublicKey,now:Date.now()})
}
