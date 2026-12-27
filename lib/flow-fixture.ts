import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const TOKEN = /^[A-Za-z0-9_-]{43}$/
const WAMID = /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/
const META_ID = /^[1-9][0-9]{5,39}$/
const PHONE = /^[1-9][0-9]{7,14}$/
const FIXTURE = /^LAB-WF-[A-F0-9]{12}$/
const REQUEST = /^LAB-FLOW-REQ-[a-f0-9]{32}$/
const RECIPIENT = /^LAB-RECIPIENT-[a-f0-9]{32}$/
const HEX = /^[a-f0-9]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_BODY = 1024 * 1024
const MAX_WINDOW_MS = 24 * 60 * 60_000
const MAX_INVITE_MS = 20 * 60_000
const NOW_DRIFT_MS = 5 * 60_000
const LINK_PREFIX = 'Completa los datos que faltan en este formulario protegido de FINSER PAY para continuar con tu solicitud ficticia:\nhttps://finserpay.com/precalificacion/movil-ai/flow-fixture#'
const BODY = 'Hola, soy Nicol\u00e1s, asesor de financiaci\u00f3n de CONECTAMOS. Completa los datos b\u00e1sicos de esta prueba para continuar con tu solicitud ficticia.'

export type FlowStatus = 'received' | 'held'
type State = 'reserved' | 'accepted' | 'uncertain' | 'received' | 'held'
type Dict = Record<string, unknown>
const dict = (v: unknown): Dict => v && typeof v === 'object' && !Array.isArray(v) ? v as Dict : {}
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : []
const exact = (v: unknown, keys: string[]) => !!v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key))
const matches = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v)
const iso = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ? Date.parse(value) : NaN
const equal = (left: string, right: string) => left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right))
const digest = (key: Uint8Array, kind: string, value: string) => createHmac('sha256',key).update('conectamos-flow-fixture-v1\n'+kind+'\n'+value).digest('hex')
export const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')

export interface FixtureScope {
  caseRef: string
  requestRef: string
  recipientRef: string
}
export interface FixtureConfiguration extends FixtureScope {
  enabled: true; approved: true
  syntheticOnly: true
  flowId: string; wabaId: string; phoneNumberId: string
  testRecipient: string
  ownerApprovalDigest: string
  senderDigestKey: Uint8Array
  metaAppSecret: string
}
export interface FixtureProvision extends FixtureScope {
  version: 1; fixtureOnly: true
  flowToken: string; expiresAt: string
  quote: { id: 'LAB-COT-001'; device: string; initial: number; installments: number; paymentPerInstallment: number }
}
export interface FixtureStatus extends FixtureScope {
  version: 1; fixtureOnly: true
  status: 'flow-waiting' | 'protected-pending' | 'ready-for-review' | 'held'
  receivedCount: number; remainingCount: number; requiredCount: number
  observedAt: string; secureToken?: string
  creditChecks: 0; customerMessages: 0; identityVerified: false; creditApproved: false; saleClosed: false
}
export interface AuthorizedTestWindow {
  testRecipient: string
  latestInboundId: string
  latestInboundAt: string
  testTargetVerified: true
  outsidePilot: true
  held: false
  windowExpiresAt: string
  approvalDigest: string
}
export interface FlowRecord extends FixtureScope {
  scopeDigest: string
  tokenDigest: string
  sourceDigest: string
  outboundDigest: string | null
  eventDigest: string | null
  completionSourceDigest: string | null; completionAt: string | null
  linkState:'none'|'reserved'|'accepted'|'uncertain'
  linkAttemptId:string|null; linkOutboundDigest:string|null
  status: State
  attemptId: string
  createdAt: string
  expiresAt: string
  receivedCount: number | null; remainingCount: number | null; requiredCount: number | null
}
export interface FlowStore {
  reserve(record: FlowRecord): Promise<boolean>
  current(caseRef: string): Promise<FlowRecord | null>
  accept(caseRef: string, scopeDigest: string, outboundDigest: string): Promise<boolean>
  uncertain(caseRef: string, scopeDigest: string): Promise<void>
  finish(caseRef: string, scopeDigest: string, eventDigest: string, completionSourceDigest:string,completionAt:string,result: FlowStatus, counts: {receivedCount:number;remainingCount:number;requiredCount:number}): Promise<'registered' | 'duplicate' | 'blocked'>
  reserveLink(caseRef:string,scopeDigest:string,attemptId:string):Promise<boolean>
  acceptLink(caseRef:string,scopeDigest:string,outboundDigest:string):Promise<boolean>
  uncertainLink(caseRef:string,scopeDigest:string):Promise<void>
}
export interface FixtureProvider {
  // Implementations are responsible for authenticating both request and receipt.
  provision(scope: FixtureScope & { expiresAt:string }): Promise<FixtureProvision>
  status(scope: FixtureScope): Promise<FixtureStatus>
}
export interface FixtureSender {
  // Wrap the existing CRM Meta adapter. The sole Meta POST occurs after beforeSend.
  send(input: {recipient:string;lastInboundAt:string;attemptId:string;replyToId:string;cutoverConfirmed:true;interactive:ReturnType<typeof buildInteractiveFlow>}, beforeSend:()=>Promise<void>):Promise<{messageId:string}>
  sendLink(input:{recipient:string;lastInboundAt:string;attemptId:string;replyToId:string;cutoverConfirmed:true;text:string},beforeSend:()=>Promise<void>):Promise<{messageId:string}>
}

export function readFixtureConfiguration(env: Record<string,string|undefined>): FixtureConfiguration | null {
  if (env.CRM_WHATSAPP_FLOW_FIXTURE_ENABLED !== 'true' || env.CRM_WHATSAPP_FLOW_FIXTURE_APPROVED !== 'true') return null
  const scope = {
    caseRef: env.CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF, requestRef: env.CRM_WHATSAPP_FLOW_FIXTURE_REQUEST_REF,
    recipientRef: env.CRM_WHATSAPP_FLOW_FIXTURE_RECIPIENT_REF,
    flowId: env.CRM_WHATSAPP_FLOW_FIXTURE_FLOW_ID, wabaId: env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID,
    phoneNumberId: env.CRM_WHATSAPP_PHONE_NUMBER_ID, testRecipient: env.CRM_WHATSAPP_FLOW_FIXTURE_TEST_RECIPIENT,
    ownerApprovalDigest: env.CRM_WHATSAPP_FLOW_FIXTURE_OWNER_APPROVAL_DIGEST,
    metaAppSecret: env.CRM_WHATSAPP_APP_SECRET,
  }
  const key = env.CRM_WHATSAPP_FLOW_FIXTURE_REFERENCE_KEY
  if (!matches(scope.caseRef,FIXTURE) || !matches(scope.requestRef,REQUEST) || !matches(scope.recipientRef,RECIPIENT) ||
      !matches(scope.flowId,META_ID) || !matches(scope.wabaId,META_ID) || scope.wabaId!==env.CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_WABA_ID || !matches(scope.phoneNumberId,META_ID) || scope.phoneNumberId!==env.CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_PHONE_NUMBER_ID ||
      !matches(scope.testRecipient,PHONE) || !matches(scope.ownerApprovalDigest,HEX) || !matches(key,TOKEN) ||
      typeof scope.metaAppSecret !== 'string' || scope.metaAppSecret.length < 16) throw new Error('FLOW_FIXTURE_CONFIG_INVALID')
  const senderDigestKey = Buffer.from(key,'base64url')
  if (senderDigestKey.length !== 32 || senderDigestKey.toString('base64url') !== key) throw new Error('FLOW_FIXTURE_CONFIG_INVALID')
  return { ...scope as Omit<FixtureConfiguration,'enabled'|'approved'|'syntheticOnly'|'senderDigestKey'>, enabled:true,approved:true,syntheticOnly:true,senderDigestKey }
}

/** Source read is separately approved and cannot construct a sender or enable the ordinary fixture runtime. */
export function readFixtureSourceConfiguration(env:Record<string,string|undefined>):FixtureConfiguration|null{
  if(env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_ENABLED!=='true'||env.CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_APPROVED!=='true')return null
  return readFixtureConfiguration({...env,CRM_WHATSAPP_FLOW_FIXTURE_ENABLED:'true',CRM_WHATSAPP_FLOW_FIXTURE_APPROVED:'true'})
}

export function buildInteractiveFlow(flowId: string, flowToken: string) {
  if(!matches(flowId,META_ID) || !matches(flowToken,TOKEN)) throw new Error('FLOW_FIXTURE_INVALID_PAYLOAD')
  return {type:'flow',body:{text:BODY},action:{name:'flow',parameters:{
    flow_message_version:'3',flow_token:flowToken,flow_id:flowId,flow_cta:'Continuar compra',flow_action:'data_exchange',mode:'draft',
  }}} as const
}
export function validateInteractiveFlow(input: unknown, config: FixtureConfiguration) {
  const i=dict(input), body=dict(i.body), action=dict(i.action), p=dict(action.parameters)
  if(!exact(i,['type','body','action']) || !exact(body,['text']) || !exact(action,['name','parameters']) ||
    !exact(p,['flow_message_version','flow_token','flow_id','flow_cta','flow_action','mode']) ||
    i.type!=='flow'||body.text!==BODY||action.name!=='flow'||p.flow_message_version!=='3'||p.flow_id!==config.flowId||
    p.flow_cta!=='Continuar compra'||p.flow_action!=='data_exchange'||p.mode!=='draft'||!matches(p.flow_token,TOKEN)) throw new Error('FLOW_FIXTURE_INVALID_PAYLOAD')
  return buildInteractiveFlow(config.flowId,p.flow_token)
}
export function validateProtectedLinkText(value:unknown){
  if(typeof value!=='string'||!value.startsWith(LINK_PREFIX)||!matches(value.slice(LINK_PREFIX.length),TOKEN))
    throw new Error('FLOW_FIXTURE_PROTECTED_LINK_INVALID')
  return value
}
export function redactFixtureLink(value:string){
  return value.replace(/https:\/\/finserpay\.com\/precalificacion\/movil-ai\/flow-fixture#[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,'[Formulario protegido de prueba]')
}
const scopeOf = (c:FixtureScope) => ({caseRef:c.caseRef,requestRef:c.requestRef,recipientRef:c.recipientRef})
const sameScope = (a:FixtureScope,b:FixtureScope) => a.caseRef===b.caseRef&&a.requestRef===b.requestRef&&a.recipientRef===b.recipientRef
function currentScope(c:FixtureConfiguration) {
  return digest(c.senderDigestKey,'scope',JSON.stringify([c.caseRef,c.requestRef,c.recipientRef,c.wabaId,c.phoneNumberId,c.flowId,c.testRecipient,c.ownerApprovalDigest]))
}
export async function readFixtureAuthorityLedger(c:FixtureConfiguration,store:Pick<FlowStore,'current'>){
  const record=await store.current(c.caseRef)
  if(record&&(!sameScope(c,record)||record.scopeDigest!==currentScope(c)))throw new Error('FLOW_FIXTURE_STATUS_UNVERIFIED')
  return record
}
function validWindow(c:FixtureConfiguration, w:AuthorizedTestWindow, now:number) {
  return w?.testTargetVerified===true&&w.outsidePilot===true&&w.held===false&&w.testRecipient===c.testRecipient&&
    matches(w.latestInboundId,WAMID)&&w.approvalDigest===c.ownerApprovalDigest&&
    iso(w.latestInboundAt)<=now&&now-iso(w.latestInboundAt)<MAX_WINDOW_MS&&iso(w.windowExpiresAt)>now&&
    iso(w.windowExpiresAt)<=iso(w.latestInboundAt)+MAX_WINDOW_MS
}
function validProvision(c:FixtureConfiguration,p:FixtureProvision,expiresAt:string,now:number) {
  return exact(p,['version','fixtureOnly','caseRef','requestRef','recipientRef','flowToken','expiresAt','quote'])&&
    exact(p.quote,['id','device','initial','installments','paymentPerInstallment'])&&
    p.version===1&&p.fixtureOnly===true&&sameScope(c,p)&&matches(p.flowToken,TOKEN)&&p.expiresAt===expiresAt&&
    iso(p.expiresAt)>now&&iso(p.expiresAt)<=now+MAX_INVITE_MS&&p.quote?.id==='LAB-COT-001'&&
    p.quote.device==='iPhone 13 128GB (cat\u00e1logo ficticio)'&&p.quote.initial===500000&&p.quote.installments===24&&p.quote.paymentPerInstallment===98500
}
function parseCompletion(value:unknown):{token:string;status:FlowStatus}|null {
  // Exact two unescaped, non-repeated keys in either documented JSON key order.
  if (typeof value!=='string'||value.length>200) return null
  const tokenFirst = /^\s*\{\s*"flow_token"\s*:\s*"([A-Za-z0-9_-]{43})"\s*,\s*"status"\s*:\s*"(received|held)"\s*\}\s*$/.exec(value)
  const statusFirst = /^\s*\{\s*"status"\s*:\s*"(received|held)"\s*,\s*"flow_token"\s*:\s*"([A-Za-z0-9_-]{43})"\s*\}\s*$/.exec(value)
  return tokenFirst?{token:tokenFirst[1],status:tokenFirst[2] as FlowStatus}:statusFirst?{token:statusFirst[2],status:statusFirst[1] as FlowStatus}:null
}
interface Completion {
  tokenDigest:string; outboundDigest:string; eventDigest:string; completionSourceDigest:string; sourceStatus:FlowStatus; timestamp:number
}
export type NativeCompletionCustody={wamid:string;occurredAt:string;tokenDigest:string;outboundDigest:string;eventDigest:string;completionSourceDigest:string;sourceStatus:'received'}
export function parseAuthenticatedCompletions(raw:Uint8Array, signature:string|null,c:FixtureConfiguration,now:number,
  custody?:(result:NativeCompletionCustody)=>void): Completion[] {
  if (!(raw instanceof Uint8Array)||raw.length===0||raw.length>MAX_BODY||!matches(signature,/^sha256=[a-f0-9]{64}$/)) throw new Error('FLOW_FIXTURE_WEBHOOK_AUTH')
  const expected=createHmac('sha256',c.metaAppSecret).update(raw).digest('hex')
  if (!equal(signature.slice(7),expected)) throw new Error('FLOW_FIXTURE_WEBHOOK_AUTH')
  const parsed=dict(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)))
  if (parsed.object!=='whatsapp_business_account') return []
  const results:Completion[]=[]
  for(const entry of list(parsed.entry).map(dict)){
    if(entry.id!==c.wabaId) continue
    for(const change of list(entry.changes).map(dict)){
      const value=dict(change.value)
      if(change.field!=='messages'||value.messaging_product!=='whatsapp'||dict(value.metadata).phone_number_id!==c.phoneNumberId||value.group_id!==undefined)continue
      for(const message of list(value.messages).map(dict)){
        const i=dict(message.interactive)
        const context=dict(message.context), native=dict(i.nfm_reply)
        if(message.type!=='interactive'||i.type!=='nfm_reply'||message.group_id!==undefined||message.from!==c.testRecipient||
          (message.from_user_id!==undefined&&!matches(message.from_user_id,/^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/))||(context.type!==undefined&&context.type!=='interactive')||
          (native.name!==undefined&&native.name!=='flow')||(native.body!==undefined&&native.body!=='Sent')||(message.recipient_type!==undefined&&message.recipient_type!=='individual')||
          !matches(message.id,WAMID)||!matches(context.id,WAMID)||message.id===context.id||!matches(message.timestamp,/^[0-9]{10}$/))continue
        const timestamp=Number(message.timestamp)*1000
        if(timestamp>now+NOW_DRIFT_MS || now-timestamp>MAX_WINDOW_MS) continue
        const completion=parseCompletion(native.response_json)
        if(!completion)continue
        const tokenDigest=digest(c.senderDigestKey,'token',completion.token)
        const outboundDigest=digest(c.senderDigestKey,'outbound',context.id)
        const eventDigest=digest(c.senderDigestKey,'event',JSON.stringify([message.id,context.id,message.from,completion.token,completion.status,message.timestamp]))
        const completionSourceDigest=digest(c.senderDigestKey,'completion-source',message.id)
        results.push({tokenDigest,outboundDigest,eventDigest,completionSourceDigest,sourceStatus:completion.status,timestamp})
        if(custody&&completion.status==='received')custody({wamid:message.id,occurredAt:new Date(timestamp).toISOString(),tokenDigest,outboundDigest,eventDigest,
          completionSourceDigest,sourceStatus:'received'})
      }
    }
  }
  return results
}
function validStatus(c:FixtureConfiguration,p:FixtureStatus,sourceStatus:FlowStatus,now:number,record:FlowRecord) {
  const expected=['version','fixtureOnly','caseRef','requestRef','recipientRef','status','receivedCount','remainingCount','requiredCount',
    'observedAt','creditChecks','customerMessages','identityVerified','creditApproved','saleClosed']
  if(p&&Object.hasOwn(p,'secureToken'))expected.push('secureToken')
  if(!exact(p,expected)||p.version!==1||p.fixtureOnly!==true||!sameScope(c,p)||p.creditChecks!==0||p.customerMessages!==0||
      p.identityVerified!==false||p.creditApproved!==false||p.saleClosed!==false||
      !Number.isFinite(iso(p.observedAt))||iso(p.observedAt)<iso(record.createdAt)||Math.abs(now-iso(p.observedAt))>NOW_DRIFT_MS||
      ![p.receivedCount,p.remainingCount,p.requiredCount].every(n=>Number.isSafeInteger(n)&&n>=0)||
      p.requiredCount!==14||p.receivedCount+p.remainingCount!==p.requiredCount) return false
  if(sourceStatus==='held') return p.status==='held'&&p.secureToken===undefined
  return p.status==='protected-pending'?matches(p.secureToken,TOKEN)&&p.remainingCount>0:
    p.status==='ready-for-review'&&p.remainingCount===0&&p.secureToken===undefined
}

export function createFixtureService(options:{config:FixtureConfiguration;store:FlowStore;provider:FixtureProvider;sender:FixtureSender;verifyTestWindow:()=>Promise<AuthorizedTestWindow>;now:()=>number;newAttemptId:()=>string}){
  const {config:c,store,provider,sender,verifyTestWindow,now,newAttemptId}=options
  if(c.enabled!==true||c.approved!==true||c.syntheticOnly!==true)throw new Error('FLOW_FIXTURE_DISABLED')
  const scopeDigest=currentScope(c)
  async function issue(){
    const window=await verifyTestWindow(), issuedAt=now()
    if(!validWindow(c,window,issuedAt))throw new Error('FLOW_FIXTURE_WINDOW_BLOCKED')
    const expiresAt=new Date(Math.min(issuedAt+MAX_INVITE_MS,iso(window.windowExpiresAt))).toISOString()
    const attemptId=newAttemptId()
    if(!matches(attemptId,UUID))throw new Error('FLOW_FIXTURE_ATTEMPT_INVALID')
    if(await store.current(c.caseRef))return {status:'already-reserved'} as const
    const provision=await provider.provision({...scopeOf(c),expiresAt})
    if(!validProvision(c,provision,expiresAt,now()))throw new Error('FLOW_FIXTURE_PROVISION_UNVERIFIED')
    const record:FlowRecord={...scopeOf(c),scopeDigest,attemptId,createdAt:new Date(issuedAt).toISOString(),expiresAt,
      tokenDigest:digest(c.senderDigestKey,'token',provision.flowToken),
      sourceDigest:digest(c.senderDigestKey,'source',JSON.stringify([window.latestInboundId,window.latestInboundAt])),
      outboundDigest:null,eventDigest:null,completionSourceDigest:null,completionAt:null,linkState:'none',linkAttemptId:null,linkOutboundDigest:null,status:'reserved',receivedCount:null,remainingCount:null,requiredCount:null}
    if(!await store.reserve(record))return {status:'already-reserved'} as const
    let called=false
    try{
      const result=await sender.send({recipient:c.testRecipient,lastInboundAt:window.latestInboundAt,replyToId:window.latestInboundId,
        attemptId,cutoverConfirmed:true,interactive:buildInteractiveFlow(c.flowId,provision.flowToken)},async()=>{
        if(called)throw new Error('FLOW_FIXTURE_ALREADY_CLAIMED')
        const latest=await verifyTestWindow()
        if(!validWindow(c,latest,now())||now()>=iso(expiresAt)||
          latest.latestInboundId!==window.latestInboundId||latest.latestInboundAt!==window.latestInboundAt||
          (await store.current(c.caseRef))?.status!=='reserved')throw new Error('FLOW_FIXTURE_STALE')
        called=true
      })
      if(!called||!matches(result?.messageId,WAMID)||!await store.accept(c.caseRef,scopeDigest,digest(c.senderDigestKey,'outbound',result.messageId)))
        throw new Error('FLOW_FIXTURE_NOT_CONFIRMED')
      return {status:'accepted'} as const
    }catch{
      // Even a transport error can follow Meta acceptance. Never retry implicitly.
      await store.uncertain(c.caseRef,scopeDigest)
      return {status:'uncertain'} as const
    }
  }
  async function ingest(raw:Uint8Array,signature:string|null){
    const completions=parseAuthenticatedCompletions(raw,signature,c,now())
    const summary={registered:0,duplicate:0,blocked:0}
    for(const completion of completions){
      const record=await store.current(c.caseRef)
      if(!record||record.scopeDigest!==scopeDigest||!sameScope(c,record)||
        !record.outboundDigest||!equal(record.outboundDigest,completion.outboundDigest)||
        !equal(record.tokenDigest,completion.tokenDigest)||completion.timestamp+1000<iso(record.createdAt)||
        completion.timestamp>=iso(record.expiresAt)){
        summary.blocked++;continue
      }
      if(record.eventDigest){
        if(equal(record.eventDigest,completion.eventDigest))summary.duplicate++
        else summary.blocked++
        continue
      }
      // Never derive customer/draft state from completion JSON alone.
      if(record.status!=='accepted'){summary.blocked++;continue}
      let status:FixtureStatus
      try{status=await provider.status(scopeOf(c))}catch{throw new Error('FLOW_FIXTURE_PROVIDER_UNAVAILABLE')}
      if(!validStatus(c,status,completion.sourceStatus,now(),record)) {summary.blocked++;continue}
      const result=await store.finish(c.caseRef,scopeDigest,completion.eventDigest,completion.completionSourceDigest,new Date(completion.timestamp).toISOString(),completion.sourceStatus,{
        receivedCount:status.receivedCount,remainingCount:status.remainingCount,requiredCount:status.requiredCount,
      })
      summary[result]++
    }
    return summary
  }
  async function sendProtectedLink(){
    const record=await store.current(c.caseRef)
    if(!record||record.scopeDigest!==scopeDigest||record.status!=='received'||!record.completionSourceDigest||!record.completionAt)
      throw new Error('FLOW_FIXTURE_COMPLETION_REQUIRED')
    if(record.linkState!=='none')return {status:'already-reserved'} as const
    const window=await verifyTestWindow()
    const linkDeadline=iso(record.completionAt)+MAX_INVITE_MS
    const exactCurrent=(source:AuthorizedTestWindow)=>validWindow(c,source,now())&&now()<linkDeadline&&
      equal(digest(c.senderDigestKey,'completion-source',source.latestInboundId),record.completionSourceDigest!)&&
      Math.abs(iso(source.latestInboundAt)-iso(record.completionAt!))<=1000
    if(!exactCurrent(window))throw new Error('FLOW_FIXTURE_LINK_SOURCE_BLOCKED')
    const status=await provider.status(scopeOf(c))
    if(!validStatus(c,status,'received',now(),record)||status.status!=='protected-pending'||!matches(status.secureToken,TOKEN))
      throw new Error('FLOW_FIXTURE_PROTECTED_LINK_UNAVAILABLE')
    const protectedToken=status.secureToken
    const attemptId=newAttemptId()
    if(!matches(attemptId,UUID)||attemptId===record.attemptId)throw new Error('FLOW_FIXTURE_ATTEMPT_INVALID')
    if(!await store.reserveLink(c.caseRef,scopeDigest,attemptId))return {status:'already-reserved'} as const
    let called=false
    try{
      const result=await sender.sendLink({recipient:c.testRecipient,lastInboundAt:window.latestInboundAt,replyToId:window.latestInboundId,
        attemptId,cutoverConfirmed:true,text:LINK_PREFIX+protectedToken},async()=>{
        if(called)throw new Error('FLOW_FIXTURE_ALREADY_CLAIMED')
        const latest=await verifyTestWindow(), proof=await provider.status(scopeOf(c)), current=await store.current(c.caseRef)
        if(!exactCurrent(latest)||!validStatus(c,proof,'received',now(),record)||proof.status!=='protected-pending'||
          !matches(proof.secureToken,TOKEN)||!equal(proof.secureToken,protectedToken)||
          current?.linkState!=='reserved'||current.linkAttemptId!==attemptId)throw new Error('FLOW_FIXTURE_LINK_STALE')
        called=true
      })
      if(!called||!matches(result?.messageId,WAMID)||!await store.acceptLink(c.caseRef,scopeDigest,digest(c.senderDigestKey,'link-outbound',result.messageId)))
        throw new Error('FLOW_FIXTURE_NOT_CONFIRMED')
      return {status:'accepted'} as const
    }catch{
      // Unknown or interrupted transport remains reserved/uncertain, never retry.
      await store.uncertainLink(c.caseRef,scopeDigest)
      return {status:'uncertain'} as const
    }
  }
  async function refreshProtectedStatus(){
    const record=await store.current(c.caseRef)
    if(!record||record.scopeDigest!==scopeDigest||record.status!=='received'||record.linkState!=='accepted')
      throw new Error('FLOW_FIXTURE_LINK_CONFIRMATION_REQUIRED')
    const status=await provider.status(scopeOf(c))
    if(!validStatus(c,status,'received',now(),record)||status.receivedCount<(record.receivedCount??0)||
      status.remainingCount>(record.remainingCount??14))throw new Error('FLOW_FIXTURE_STATUS_UNVERIFIED')
    // Authenticated read-only CRM evidence, with no token or holder data.
    return {status:status.status,receivedCount:status.receivedCount,remainingCount:status.remainingCount,
      requiredCount:status.requiredCount,observedAt:status.observedAt,creditChecks:0,
      customerMessages:0,identityVerified:false,creditApproved:false,saleClosed:false}
  }
  async function projection(){
    const record=await store.current(c.caseRef)
    if(!record)return {status:'ready',linkState:'none',creditChecks:0,identityVerified:false,creditApproved:false,saleClosed:false}
    if(record.scopeDigest!==scopeDigest)throw new Error('FLOW_FIXTURE_STATUS_UNVERIFIED')
    if(record.linkState==='accepted')return {...await refreshProtectedStatus(),linkState:record.linkState}
    return {status:record.status,linkState:record.linkState,receivedCount:record.receivedCount,
      remainingCount:record.remainingCount,requiredCount:record.requiredCount,creditChecks:0,identityVerified:false,creditApproved:false,saleClosed:false}
  }
  async function authorityLedger(){
    return readFixtureAuthorityLedger(c,store)
  }
  return {issue,ingest,sendProtectedLink,refreshProtectedStatus,projection,authorityLedger}
}
