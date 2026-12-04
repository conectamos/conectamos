import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createJiti} from 'jiti';
const root=path.resolve(import.meta.dirname,'..'),jiti=createJiti(import.meta.url,{alias:{'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createMarketingMetaAdapter,marketingCampaignStateConfigured,readMarketingMetaConfig,MARKETING_CONVERSATION_ACTION,MARKETING_NEW_CONTACT_ACTION}=await jiti.import('../lib/marketing-meta.ts');
const env={MARKETING_META_BUSINESS_ID:'55000000000001',MARKETING_META_AD_ACCOUNT_ID:'66000000000001',MARKETING_META_ACCESS_TOKEN:'isolated-marketing-test-token',MARKETING_META_GRAPH_API_VERSION:'v27.0'};
const range={since:'2026-11-26',until:'2026-11-28'},campaign='77000000000001',adset='88000000000001',ad='99000000000001';
const account=()=>({id:`act_${env.MARKETING_META_AD_ACCOUNT_ID}`,account_id:env.MARKETING_META_AD_ACCOUNT_ID,business:{id:env.MARKETING_META_BUSINESS_ID},name:'Cuenta aislada QA',currency:'COP',timezone_name:'America/Bogota',account_status:1});
const insight=(level='ad',extra={})=>({account_id:env.MARKETING_META_AD_ACCOUNT_ID,account_currency:'COP',date_start:range.since,date_stop:range.until,
  ...(level!=='account'?{campaign_id:campaign,campaign_name:'Campaña QA'}:{}),...(['adset','ad'].includes(level)?{adset_id:adset,adset_name:'Conjunto QA'}:{}),...(level==='ad'?{ad_id:ad,ad_name:'Anuncio QA'}:{}),
  spend:'50000',impressions:'10000',reach:level==='account'?'6234':'5000',clicks:'300',frequency:'1.604107',cpc:'166.666667',cpm:'5000',cpp:'8020.532563',ctr:'3',
  actions:[{action_type:MARKETING_CONVERSATION_ACTION,value:'40'},{action_type:MARKETING_NEW_CONTACT_ACTION,value:'25'}],cost_per_action_type:[{action_type:MARKETING_CONVERSATION_ACTION,value:'1250'}],attribution_setting:'7d_click,1d_view',...extra});
function wire(override=()=>undefined,patch={}){
  const calls=[],settings={...env,...patch};
  const fetch=async(input,init)=>{
    const url=new URL(input),call={url,init};calls.push(call);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');assert.equal(init.credentials,'omit');assert.equal(url.origin,'https://graph.facebook.com');assert.equal(url.searchParams.has('access_token'),false);assert.equal(init.headers.Authorization,`Bearer ${settings.MARKETING_META_ACCESS_TOKEN}`);
    const custom=await override(call,calls);if(custom!==undefined)return custom instanceof Response?custom:Response.json(custom);
    if(url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`))return Response.json(account());
    if(url.pathname.endsWith('/insights'))return Response.json({data:[insight(url.searchParams.get('level'))]});
    const resource=url.pathname.split('/').at(-1),level=resource==='campaigns'?'campaign':resource==='adsets'?'adset':'ad';
    return Response.json({data:[{id:level==='campaign'?campaign:level==='adset'?adset:ad,account_id:env.MARKETING_META_AD_ACCOUNT_ID,name:`Objeto ${level}`,status:'PAUSED',effective_status:'PAUSED',...(level!=='campaign'?{campaign_id:campaign}:{}),...(level==='ad'?{adset_id:adset}:{}),...(level!=='ad'?{daily_budget:'50000',lifetime_budget:'0'}:{})}]});
  };
  return {calls,settings,adapter:createMarketingMetaAdapter({env:settings,fetch,now:()=>Date.parse('2026-11-28T15:00:00Z')}),fetch};
}

test('marketing requires its own explicit token, account, business and Graph version without WhatsApp fallbacks',async()=>{
  assert.equal(readMarketingMetaConfig({CRM_WHATSAPP_ACCESS_TOKEN:'whatsapp-private-fixture'}),null);
  for(const key of Object.keys(env)){const settings={...env,[key]:undefined},calls=[];assert.equal(readMarketingMetaConfig(settings),null);await assert.rejects(createMarketingMetaAdapter({env:settings,fetch:async()=>{calls.push(1);}}).verifyAccount(),{code:'MARKETING_META_NOT_CONFIGURED'});assert.equal(calls.length,0);}
  for(const patch of [{MARKETING_META_AD_ACCOUNT_ID:'https://foreign.invalid'},{MARKETING_META_BUSINESS_ID:'../private'},{MARKETING_META_ACCESS_TOKEN:'token with space'},{MARKETING_META_GRAPH_API_VERSION:'latest'},{MARKETING_META_PAGE_ID:'unverified'}])assert.equal(readMarketingMetaConfig({...env,...patch}),null);
  assert.equal(readMarketingMetaConfig({...env,MARKETING_META_AD_ACCOUNT_ID:`act_${env.MARKETING_META_AD_ACCOUNT_ID}`}).adAccountId,env.MARKETING_META_AD_ACCOUNT_ID);
});

test('the exact account and owning business, COP and real timezone are verified before any catalogue or insights read',async()=>{
  for(const patch of [{id:'act_66000000000999'},{account_id:'66000000000999'},{business:{id:'55000000000999'}},{currency:'USD'},{timezone_name:'Fake/Timezone'}]){
    const w=wire(call=>call.url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`)?{...account(),...patch}:undefined);
    await assert.rejects(w.adapter.snapshot(range));assert.equal(w.calls.length,1);
  }
  const w=wire();assert.deepEqual(await w.adapter.verifyAccount(),{id:account().id,accountId:env.MARKETING_META_AD_ACCOUNT_ID,businessId:env.MARKETING_META_BUSINESS_ID,name:account().name,currency:'COP',timezoneName:'America/Bogota',accountStatus:1});
});

test('WhatsApp ad referrals are checked against their verified active campaign and schedule', async () => {
  const adAccount = env.MARKETING_META_AD_ACCOUNT_ID;
  const otherAccount = '66000000000999';
  const activeCampaign = {id:campaign, account_id:adAccount, effective_status:'ACTIVE',
    start_time:'2026-11-28T09:00:00-0500', stop_time:'2026-12-01T23:59:59-0500'};
  const adId = index => String(BigInt(ad) + BigInt(index));
  const ads = [
    {effective_status:'PAUSED'},
    {campaign:{...activeCampaign, effective_status:'PAUSED'}},
    {campaign:{...activeCampaign, start_time:'2026-11-29T00:00:00-0500'}},
    {campaign:{...activeCampaign, stop_time:'2026-11-28T09:00:00-0500'}},
    {campaign:{...activeCampaign, stop_time:'unknown'}},
    {account_id:otherAccount},
    {campaign:{...activeCampaign, account_id:otherAccount}},
    {campaign_id:'77000000000999'},
    {id:adId(99)},
    {campaign:null},
    {campaign:{id:campaign,account_id:adAccount,effective_status:'ACTIVE'}},
  ];
  const w = wire(({url}) => {
    const id = url.pathname.split('/').at(-1);
    if (id.startsWith('act_')) return undefined;
    const index = Number(BigInt(id) - BigInt(ad));
    assert.match(url.searchParams.get('fields'), /campaign\{id,account_id,effective_status,start_time,stop_time\}/);
    return {id, account_id:adAccount, campaign_id:campaign, campaign:activeCampaign, ...ads[index]};
  });
  const result = await w.adapter.activeCampaignAdIds([...ads.map((_, index) => adId(index)), ad, '../invalid']);
  assert.deepEqual(result, new Set([ad, adId(10)]));
  assert.equal(w.calls.length, ads.length + 1);
  assert.match(w.calls[0].url.pathname, /\/act_/);
});

test('ad lookups isolate per-ad failures, retry transient reads and surface a broken account', async () => {
  const retryAd = '99000000000002', unavailableAd = '99000000000003', noAccessAd = '99000000000004';
  const adAccount = env.MARKETING_META_AD_ACCOUNT_ID;
  const response = id => ({id, account_id:adAccount, campaign_id:campaign,
    campaign:{id:campaign, account_id:adAccount, effective_status:'ACTIVE'}});
  const attempts = new Map();
  const w = wire(({url}) => {
    const id = url.pathname.split('/').at(-1);
    const attempt = (attempts.get(id) ?? 0) + 1;
    attempts.set(id, attempt);
    if (id === `act_${adAccount}` && attempt > 1) return undefined;
    if (id === noAccessAd) return Response.json({error:{code:100}}, {status:400});
    if (id === unavailableAd || attempt === 1) return Response.json({error:{code:2}}, {status:503});
    return response(id);
  });
  const active = await w.adapter.activeCampaignAdIds([retryAd, unavailableAd, noAccessAd]);
  assert.deepEqual(active, new Set([retryAd]));
  assert.equal(attempts.get(`act_${adAccount}`), 2);
  assert.equal(attempts.get(retryAd), 2);
  assert.equal(attempts.get(unavailableAd), 2);
  assert.equal(attempts.get(noAccessAd), 1);
  await assert.rejects(w.adapter.activeCampaignAdIds([retryAd, unavailableAd], true), {code:'META_READ_FAILED'});

  const wrongAccount = wire(() => ({...account(), account_id:'66000000000999'}));
  await assert.rejects(wrongAccount.adapter.activeCampaignAdIds([ad]), {code:'META_ACCOUNT_SCOPE_MISMATCH'});
  assert.equal(wrongAccount.calls.length, 1);

  const unconfigured = createMarketingMetaAdapter({env:{}});
  assert.deepEqual(await unconfigured.activeCampaignAdIds([]), new Set());
  await assert.rejects(unconfigured.activeCampaignAdIds([ad]), {code:'MARKETING_META_NOT_CONFIGURED'});
});

test('a stalled ad lookup does not discard another verified active campaign', async () => {
  const stalledAd = '99000000000002';
  const nativeFetch = wire(({url}) => {
    if (url.pathname.endsWith(`/${stalledAd}`)) return new Promise(() => {});
    if (url.pathname.endsWith(`/${ad}`)) {
      const account_id = env.MARKETING_META_AD_ACCOUNT_ID;
      return {id:ad, account_id, campaign_id:campaign, campaign:{id:campaign, account_id, effective_status:'ACTIVE'}};
    }
  }).fetch;
  const adapter = createMarketingMetaAdapter({env, fetch:nativeFetch, timeoutMs:30});
  assert.deepEqual(await adapter.activeCampaignAdIds([ad, stalledAd]), new Set([ad]));
});

const verifiedScope=`${env.MARKETING_META_BUSINESS_ID}:${env.MARKETING_META_AD_ACCOUNT_ID}`;
function accountWithoutBusiness(){const row=account();delete row.business;return row;}

test('an explicit verified account binding must match both configured IDs exactly and never falls back when malformed',async()=>{
  assert.equal(readMarketingMetaConfig(env).verifiedAccountScope,null);
  assert.equal(readMarketingMetaConfig({...env,MARKETING_META_VERIFIED_ACCOUNT_SCOPE:verifiedScope}).verifiedAccountScope,verifiedScope);
  assert.equal(readMarketingMetaConfig({...env,MARKETING_META_AD_ACCOUNT_ID:`act_${env.MARKETING_META_AD_ACCOUNT_ID}`,MARKETING_META_VERIFIED_ACCOUNT_SCOPE:verifiedScope}).adAccountId,env.MARKETING_META_AD_ACCOUNT_ID);
  for(const value of ['', 'true',env.MARKETING_META_AD_ACCOUNT_ID,`55000000000999:${env.MARKETING_META_AD_ACCOUNT_ID}`,`${env.MARKETING_META_BUSINESS_ID}:66000000000999`,`${env.MARKETING_META_BUSINESS_ID}:act_${env.MARKETING_META_AD_ACCOUNT_ID}`,` ${verifiedScope}`,`${verifiedScope}\n`,`${verifiedScope}:extra`]){
    const settings={...env,MARKETING_META_VERIFIED_ACCOUNT_SCOPE:value},calls=[];
    assert.equal(readMarketingMetaConfig(settings),null);
    await assert.rejects(createMarketingMetaAdapter({env:settings,fetch:async()=>{calls.push(1);}}).verifyAccount(),{code:'MARKETING_META_NOT_CONFIGURED'});
    assert.equal(calls.length,0);
  }
});

test('a verified server binding omits only restricted business fields and accepts real zero metrics with empty ad results',async()=>{
  const w=wire(call=>{
    if(call.url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`)){
      assert.equal(call.url.searchParams.get('fields'),'id,account_id,name,currency,timezone_name,account_status');
      return accountWithoutBusiness();
    }
    if(call.url.pathname.endsWith('/insights')&&call.url.searchParams.get('level')==='account')return {data:[insight('account',{spend:'0',impressions:'0',reach:'0',clicks:'0',actions:[],cost_per_action_type:[]})]};
    return {data:[]};
  },{MARKETING_META_VERIFIED_ACCOUNT_SCOPE:verifiedScope});
  const snapshot=await w.adapter.snapshot(range);
  assert.equal(w.calls.length,8);assert.equal(snapshot.account.businessId,env.MARKETING_META_BUSINESS_ID);
  assert.equal(snapshot.account.accountId,env.MARKETING_META_AD_ACCOUNT_ID);assert.equal(snapshot.account.currency,'COP');assert.equal(snapshot.account.timezoneName,'America/Bogota');
  assert.deepEqual(snapshot.objects,[]);assert.equal(snapshot.insights.length,1);assert.equal(snapshot.insights[0].spendCop,0);
  assert.equal(snapshot.insights[0].conversationsStarted,null);assert.equal(Object.hasOwn(snapshot.account,'verifiedAccountScope'),false);
  for(const call of w.calls)assert.ok(call.url.pathname.startsWith(`/v27.0/act_${env.MARKETING_META_AD_ACCOUNT_ID}`));
});

test('without a verified binding missing or restricted business ownership remains an error with no permission fallback',async()=>{
  for(const business of [undefined,null,{}, {id:'55000000000999'}]){
    const w=wire(call=>call.url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`)?{...account(),business}:undefined);
    await assert.rejects(w.adapter.verifyAccount(),{code:'META_ACCOUNT_SCOPE_MISMATCH'});
    assert.match(w.calls[0].url.searchParams.get('fields'),/business\{id\}/);assert.equal(w.calls.length,1);
  }
  for(const code of [100,200]){
    const w=wire(()=>Response.json({error:{code,message:'Restricted business field'}},{status:400}));
    await assert.rejects(w.adapter.verifyAccount(),{code:code===200?'META_PERMISSION_REQUIRED':'META_READ_FAILED'});
    assert.equal(w.calls.length,1);assert.match(w.calls[0].url.searchParams.get('fields'),/business\{id\}/);
  }
});

test('a verified binding still rejects mismatched IDs, currency, timezone and contradictory returned ownership',async()=>{
  for(const patch of [{id:'act_66000000000999'},{account_id:'66000000000999'},{currency:'USD'},{timezone_name:'Fake/Timezone'},{timezone_name:null},{name:''},{business:{id:'55000000000999'}},{business:{}}]){
    const w=wire(call=>call.url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`)?{...accountWithoutBusiness(),...patch}:undefined,{MARKETING_META_VERIFIED_ACCOUNT_SCOPE:verifiedScope});
    await assert.rejects(w.adapter.snapshot(range));assert.equal(w.calls.length,1);
  }
  for(const resource of ['campaigns','insights']){
    const w=wire(call=>{
      if(call.url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`))return accountWithoutBusiness();
      if(call.url.pathname.endsWith(`/${resource}`))return {data:resource==='insights'?[insight('ad',{account_id:'66000000000999'})]:[{id:campaign,name:'Foreign account fixture',account_id:'66000000000999'}]};
    },{MARKETING_META_VERIFIED_ACCOUNT_SCOPE:verifiedScope});
    await assert.rejects(resource==='campaigns'?w.adapter.campaigns():w.adapter.insights({...range,level:'ad'}),{code:'META_INVALID_RESPONSE'});
  }
});

test('changing, adding or retiring the verified binding invalidates an in-flight read',async()=>{
  for(const transition of ['remove','add','rotate-business']){
    const w=wire(call=>{
      if(!call.url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`))return;
      if(transition==='remove')delete w.settings.MARKETING_META_VERIFIED_ACCOUNT_SCOPE;
      else if(transition==='add')w.settings.MARKETING_META_VERIFIED_ACCOUNT_SCOPE=verifiedScope;
      else {w.settings.MARKETING_META_BUSINESS_ID='55000000000999';w.settings.MARKETING_META_VERIFIED_ACCOUNT_SCOPE=`55000000000999:${env.MARKETING_META_AD_ACCOUNT_ID}`;}
      return transition==='add'?account():accountWithoutBusiness();
    },transition==='add'?{}:{MARKETING_META_VERIFIED_ACCOUNT_SCOPE:verifiedScope});
    await assert.rejects(w.adapter.snapshot(range),{code:'META_SCOPE_CHANGED'});assert.equal(w.calls.length,1);
  }
});

test('a read-only snapshot keeps true account reach separate from child rows and normalizes official messaging actions, not link clicks',async()=>{
  const w=wire(),snapshot=await w.adapter.snapshot(range);assert.equal(w.calls.length,8);assert.equal(snapshot.syncedAt,'2026-11-28T15:00:00.000Z');assert.deepEqual(snapshot.range,range);assert.equal(snapshot.objects.length,3);assert.equal(snapshot.objects[0].dailyBudgetCop,50000,'COP offset is 1, never divided by 100');
  const total=snapshot.insights.find(row=>row.level==='account'),one=snapshot.insights.find(row=>row.level==='ad');assert.equal(total.reach,6234);assert.equal(one.reach,5000);assert.equal(one.conversationsStarted,40);assert.equal(one.newMessagingContacts,25);assert.equal(one.costPerConversationCop,1250);assert.equal(one.cppCop,8020.532563);assert.equal(one.clicks,300);
  for(const call of w.calls.filter(call=>call.url.pathname.endsWith('/insights'))){assert.deepEqual(JSON.parse(call.url.searchParams.get('time_range')),range);assert.equal(call.url.searchParams.get('time_increment'),'all_days');assert.equal(call.url.searchParams.get('use_unified_attribution_setting'),'true');assert.equal(call.url.searchParams.get('action_report_time'),'conversion');}
  assert.equal(JSON.stringify(snapshot).includes(env.MARKETING_META_ACCESS_TOKEN),false);assert.equal(Object.hasOwn(w.adapter,'publish'),false);
});

test('missing, redacted, invalid or ambiguous metrics stay null; explicit zero is kept and first replies never substitute conversations started',async()=>{
  const w=wire(call=>call.url.pathname.endsWith('/insights')?{data:[insight('ad',{spend:'',impressions:'NaN',reach:-1,clicks:null,frequency:undefined,cpc:'Infinity',cpm:undefined,cpp:undefined,ctr:undefined,actions:[{action_type:MARKETING_NEW_CONTACT_ACTION,value:'12'}],cost_per_action_type:[]})]}:undefined);
  const [row]=await w.adapter.insights({...range,level:'ad'});for(const key of ['spendCop','impressions','reach','clicks','frequency','cpcCop','cpmCop','cppCop','ctr','conversationsStarted','costPerConversationCop'])assert.equal(row[key],null,key);assert.equal(row.newMessagingContacts,12);
  const zero=wire(call=>call.url.pathname.endsWith('/insights')?{data:[insight('ad',{spend:'0',actions:[{action_type:MARKETING_CONVERSATION_ACTION,value:'0'}],cost_per_action_type:[]})]}:undefined);
  assert.equal((await zero.adapter.insights({...range,level:'ad'}))[0].conversationsStarted,0);assert.equal((await zero.adapter.insights({...range,level:'ad'}))[0].costPerConversationCop,null);
  const ambiguous=wire(call=>call.url.pathname.endsWith('/insights')?{data:[insight('ad',{actions:[{action_type:MARKETING_CONVERSATION_ACTION,value:'10'},{action_type:MARKETING_CONVERSATION_ACTION,value:'20'}],cost_per_action_type:[]})]}:undefined);
  assert.equal((await ambiguous.adapter.insights({...range,level:'ad'}))[0].conversationsStarted,null);
});

test('conversation cost is derived only from actual same-row spend and started conversations when Meta omits the reported cost',async()=>{
  const w=wire(call=>call.url.pathname.endsWith('/insights')?{data:[insight('ad',{cost_per_action_type:[]})]}:undefined);assert.equal((await w.adapter.insights({...range,level:'ad'}))[0].costPerConversationCop,1250);
});

test('cursor pagination rebuilds only the authorized endpoint and handles empty intermediate pages without following provider URLs',async()=>{
  const w=wire(call=>{if(!call.url.pathname.endsWith('/campaigns'))return undefined;if(!call.url.searchParams.has('after'))return {data:[],paging:{cursors:{after:'cursor_1='},next:`https://graph.facebook.com/v27.0/act_${env.MARKETING_META_AD_ACCOUNT_ID}/campaigns?after=cursor_1%3D&access_token=untrusted-token&fields=private_field`}};assert.equal(call.url.searchParams.get('after'),'cursor_1=');assert.notEqual(call.url.searchParams.get('fields'),'private_field');return {data:[{id:campaign,account_id:env.MARKETING_META_AD_ACCOUNT_ID,name:'Página dos'}]};});
  assert.equal((await w.adapter.campaigns()).length,1);assert.equal(w.calls.length,3);
});

test('foreign hosts, paths, duplicated/cyclic cursors and page limits cannot produce a partial successful catalogue',async()=>{
  for(const next of ['https://foreign.invalid/steal?after=x',`https://graph.facebook.com/v27.0/act_123456789/campaigns?after=x`,`https://graph.facebook.com/v27.0/act_${env.MARKETING_META_AD_ACCOUNT_ID}/campaigns?after=x&after=y`,`https://graph.facebook.com/v27.0/act_${env.MARKETING_META_AD_ACCOUNT_ID}/campaigns?after=x&injected=query`]){
    const w=wire(call=>call.url.pathname.endsWith('/campaigns')?{data:[],paging:{next}}:undefined);await assert.rejects(w.adapter.campaigns(),{code:'META_INVALID_RESPONSE'});assert.equal(w.calls.length,2);
  }
  const cycle=wire(call=>call.url.pathname.endsWith('/campaigns')?{data:[],paging:{next:`https://graph.facebook.com/v27.0/act_${env.MARKETING_META_AD_ACCOUNT_ID}/campaigns?after=x`}}:undefined);await assert.rejects(cycle.adapter.campaigns(),{code:'META_INVALID_RESPONSE'});assert.equal(cycle.calls.length,3);
  const limit=wire(call=>call.url.pathname.endsWith('/campaigns')?{data:[],paging:{next:`https://graph.facebook.com/v27.0/act_${env.MARKETING_META_AD_ACCOUNT_ID}/campaigns?after=x`}}:undefined);await assert.rejects(createMarketingMetaAdapter({env,fetch:limit.fetch,maxPages:1}).campaigns(),{code:'META_PAGE_LIMIT'});
});

test('foreign-account rows, out-of-range dates and conflicting duplicate buckets fail closed',async()=>{
  for(const patch of [{account_id:'66000000000999'},{account_currency:'USD'},{date_start:'2026-11-25'},{date_stop:'2026-12-01'},{ad_id:'unverified'}]){const w=wire(call=>call.url.pathname.endsWith('/insights')?{data:[insight('ad',patch)]}:undefined);await assert.rejects(w.adapter.insights({...range,level:'ad'}),{code:'META_INVALID_RESPONSE'});}
  const w=wire(call=>call.url.pathname.endsWith('/insights')?{data:[insight(),insight('ad',{spend:'70000'})]}:undefined);await assert.rejects(w.adapter.insights({...range,level:'ad'}),{code:'META_INVALID_RESPONSE'});
});

test('invalid date/breakdown queries fail before HTTP; allowed breakdowns retain exact dates and dimension values',async()=>{
  const w=wire();for(const patch of [{since:'2026-02-30'},{until:'2026-11-01'},{since:'2025-01-01'},{level:'customer'},{breakdowns:['email']},{breakdowns:['country','country']},{timeIncrement:7}])await assert.rejects(w.adapter.insights({...range,level:'ad',...patch}),error=>error.status===400);assert.equal(w.calls.length,0);
  const breakdown=wire(call=>call.url.pathname.endsWith('/insights')?{data:[insight('ad',{publisher_platform:'instagram'})]}:undefined),[row]=await breakdown.adapter.insights({...range,level:'ad',breakdowns:['publisher_platform']});assert.deepEqual(row.breakdowns,{publisher_platform:'instagram'});assert.equal(row.since,range.since);assert.equal(row.until,range.until);
});

test('provider permissions and rate limits use bounded sanitized errors and never disclose token or provider body',async()=>{
  for(const [status,code,expected,retryable]of [[400,190,'META_PERMISSION_REQUIRED',false],[403,200,'META_PERMISSION_REQUIRED',false],[429,4,'META_RATE_LIMIT',true],[503,2,'META_READ_FAILED',true]]){
    const w=wire(()=>Response.json({error:{code,message:`private ${env.MARKETING_META_ACCESS_TOKEN}`}},{status,headers:{'retry-after':'999999'}}));
    await assert.rejects(w.adapter.verifyAccount(),error=>{assert.equal(error.code,expected);assert.equal(error.retryable,retryable);assert.equal(error.retryAfterMs,3600000);assert.equal(error.message.includes('private'),false);assert.equal(error.message.includes(env.MARKETING_META_ACCESS_TOKEN),false);return true;});assert.equal(w.calls.length,1);
  }
});

test('fetch and response-body deadlines are bounded, and changing the selected account invalidates an in-flight snapshot',async()=>{
  let calls=0;await assert.rejects(createMarketingMetaAdapter({env,timeoutMs:10,fetch:async()=>{calls++;return new Promise(()=>{});}}).verifyAccount(),{code:'META_TIMEOUT'});assert.equal(calls,1);
  await assert.rejects(createMarketingMetaAdapter({env,timeoutMs:10,fetch:async()=>new Response(new ReadableStream({start(){}}))}).verifyAccount(),{code:'META_TIMEOUT'});
  const w=wire(call=>{if(call.url.pathname.endsWith(`/act_${env.MARKETING_META_AD_ACCOUNT_ID}`)){w.settings.MARKETING_META_AD_ACCOUNT_ID='66000000000999';return account();}});await assert.rejects(w.adapter.snapshot(range),{code:'META_SCOPE_CHANGED'});assert.equal(w.calls.length,1);
});

const campaignToken='isolated-campaign-writer-token';
const target={accountId:env.MARKETING_META_AD_ACCOUNT_ID,campaignId:campaign};

function campaignTransport({start='ACTIVE',campaignFields={},accountFields={},write=(next,apply)=>{apply(next);return {success:true};},token=campaignToken}={}){
  const settings={...env,MARKETING_META_CAMPAIGN_ACCESS_TOKEN:token},calls=[];
  let status=start;
  const apply=next=>{status=next;};
  const transport=async(input,init)=>{
    const url=new URL(input),atAccount=url.pathname===`/v27.0/act_${target.accountId}`;
    assert.equal(url.origin,'https://graph.facebook.com');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.equal(init.credentials,'omit');
    assert.equal(url.searchParams.has('access_token'),false);
    assert.ok(atAccount||url.pathname===`/v27.0/${campaign}`);
    calls.push({url,init});
    if(init.method==='POST') {
      assert.equal(init.headers.Authorization,`Bearer ${campaignToken}`);
      assert.ok(!url.search);
      assert.deepEqual([...init.body.keys()],['status']);
      const result=await write(init.body.get('status'),apply);
      return result instanceof Response?result:Response.json(result);
    }
    assert.equal(init.method,'GET');
    if(atAccount)return Response.json({...account(),...accountFields});
    assert.equal(init.headers.Authorization,`Bearer ${env.MARKETING_META_ACCESS_TOKEN}`);
    return Response.json({id:campaign,account_id:target.accountId,objective:'OUTCOME_ENGAGEMENT',status,effective_status:status,...campaignFields});
  };
  return {calls,settings,apply,adapter:createMarketingMetaAdapter({env:settings,fetch:transport,now:()=>Date.parse('2026-12-03T17:00:00Z')})};
}

test('only a private campaign writer can pause or reactivate a verified Meta campaign', async()=>{
  const w=campaignTransport();
  assert.equal(marketingCampaignStateConfigured(w.settings),true);
  assert.equal(marketingCampaignStateConfigured(env),false);
  for(const [expectedStatus,status] of [['ACTIVE','PAUSED'],['PAUSED','ACTIVE']]){
    const result=await w.adapter.changeCampaignState({...target,expectedStatus,status});
    assert.deepEqual(result,{outcome:'confirmed',campaign:{id:campaign,status,effectiveStatus:status,observedAt:'2026-12-03T17:00:00.000Z'}});
    const [,before,update,after]=w.calls.slice(-4);
    assert.equal(before.init.method,'GET');
    assert.equal(update.init.body.get('status'),status);
    assert.equal(after.init.method,'GET');
    assert.equal(JSON.stringify(result).includes(campaignToken),false);
  }
  assert.equal(w.calls[0].init.headers.Authorization,`Bearer ${campaignToken}`);
  const reader=campaignTransport({token:undefined});
  delete reader.settings.MARKETING_META_CAMPAIGN_ACCESS_TOKEN;
  await assert.rejects(reader.adapter.changeCampaignState({...target,expectedStatus:'ACTIVE',status:'PAUSED'}),{code:'META_CAMPAIGN_NOT_CONFIGURED'});
  assert.equal(reader.calls.length,0);
  assert.equal((await reader.adapter.campaignState(target)).status,'ACTIVE');
  assert.equal(reader.calls[0].init.headers.Authorization,`Bearer ${env.MARKETING_META_ACCESS_TOKEN}`);
});

test('foreign objects, lost ownership, expired campaigns and unsupported states never reach a write',async()=>{
  for(const [fixture,code] of [
    [{campaignFields:{account_id:'66000000000999'}},'META_CAMPAIGN_SCOPE_MISMATCH'],
    [{campaignFields:{id:ad}},'META_CAMPAIGN_SCOPE_MISMATCH'],
    [{campaignFields:{objective:null}},'META_CAMPAIGN_SCOPE_MISMATCH'],
    [{accountFields:{business:{id:'55000000000999'}}},'META_ACCOUNT_SCOPE_MISMATCH'],
    [{start:'PAUSED',campaignFields:{stop_time:'2026-12-02T21:00:00-0500'}},'META_CAMPAIGN_CANNOT_ACTIVATE'],
    [{start:'PAUSED',accountFields:{account_status:2}},'META_CAMPAIGN_CANNOT_ACTIVATE'],
  ]){
    const w=campaignTransport(fixture);
    const expectedStatus=fixture.start||'ACTIVE';
    await assert.rejects(w.adapter.changeCampaignState({...target,expectedStatus,status:expectedStatus==='ACTIVE'?'PAUSED':'ACTIVE'}),{code});
    assert.ok(w.calls.every(call=>call.init.method==='GET'));
  }
  const archived=campaignTransport({start:'ARCHIVED'});
  const result=await archived.adapter.changeCampaignState({...target,expectedStatus:'ACTIVE',status:'PAUSED'});
  assert.equal(result.outcome,'conflict');
  assert.equal(result.campaign.status,'ARCHIVED');
  assert.ok(archived.calls.every(call=>call.init.method==='GET'));
});

test('provider acceptance alone cannot move the badge and a lost response is reconciled by reading, never by writing twice',async()=>{
  const status={...target,expectedStatus:'ACTIVE',status:'PAUSED'};
  const delayed=campaignTransport({write:()=>({success:true})});
  assert.deepEqual(await delayed.adapter.changeCampaignState(status),{outcome:'pending'});
  delayed.apply('PAUSED');
  assert.equal((await delayed.adapter.campaignState(target)).status,'PAUSED');
  assert.equal(delayed.calls.filter(call=>call.init.method==='POST').length,1);
  const lost=campaignTransport({write:(next,apply)=>{apply(next);throw new Error('timeout after processing');}});
  assert.equal((await lost.adapter.changeCampaignState(status)).outcome,'confirmed');
  assert.equal(lost.calls.filter(call=>call.init.method==='POST').length,1);
  const forbidden=campaignTransport({write:()=>Response.json({error:{code:200,message:campaignToken}},{status:403})});
  await assert.rejects(forbidden.adapter.changeCampaignState(status),error=>error.code==='META_CAMPAIGN_PERMISSION_REQUIRED'&&!error.message.includes(campaignToken));
  assert.equal(forbidden.calls.filter(call=>call.init.method==='POST').length,1);
});
