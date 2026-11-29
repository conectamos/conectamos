import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url),{parseMarketingDraft,previewMarketingRules}=await jiti.import('../lib/marketing-domain.ts'),{IPHONE_TOLIMA_DRAFT,MARKETING_DEFAULT_RULES}=await jiti.import('../lib/marketing-types.ts');
const now=new Date('2026-11-28T15:00:00Z'),syncedAt=now.toISOString();
const row=(patch={})=>({level:'ad',objectId:'99000000000001',adId:'99000000000001',campaignId:'77000000000001',adsetId:'88000000000001',name:'Anuncio QA',since:'2026-11-26',until:'2026-11-28',currency:'COP',breakdowns:{},spendCop:60000,impressions:10000,reach:5000,clicks:80,frequency:2,cpcCop:750,cpmCop:6000,cppCop:12000,ctr:0.8,conversationsStarted:15,newMessagingContacts:8,costPerConversationCop:4000,attributionSetting:'7d_click,1d_view',...patch});
const preview=(rows,rules=MARKETING_DEFAULT_RULES,date=syncedAt)=>previewMarketingRules(rows,rules,date,now);

test('the initial iPhone draft is local, normalized and budget-bounded without accepting publication, credentials or alternate destinations',()=>{
  assert.deepEqual(parseMarketingDraft(IPHONE_TOLIMA_DRAFT),IPHONE_TOLIMA_DRAFT);assert.equal(parseMarketingDraft({...IPHONE_TOLIMA_DRAFT,city:'  Ibague\u0301  '}).city,'Ibagué');
  for(const patch of [{dailyBudgetCop:50001},{dailyBudgetCop:'50000'},{dailyBudgetCop:NaN},{dailyBudgetCop:0},{dailyBudgetCop:1.1},{days:0},{days:91},{days:'7'},{name:''},{headline:'x'.repeat(161)},{city:'Ibagué\nOtra'},{mainText:'Texto\u0000oculto'},{status:'ACTIVE'},{accessToken:'private'},{whatsapp:'+570000000000'}])assert.throws(()=>parseMarketingDraft({...IPHONE_TOLIMA_DRAFT,...patch}),error=>error.status===400);
  assert.throws(()=>parseMarketingDraft(IPHONE_TOLIMA_DRAFT,40000),{code:'MARKETING_BUDGET_LIMIT'});assert.equal(parseMarketingDraft({...IPHONE_TOLIMA_DRAFT,dailyBudgetCop:40000},40000).dailyBudgetCop,40000);
});

test('three-day sufficient samples propose only a local pause above the configured maximum; reference cost bands stay deterministic',()=>{
  for(const [cost,outcome]of [[799,'within_limit'],[800,'within_limit'],[1500,'within_limit'],[1501,'review'],[2000,'review'],[2001,'review'],[3000,'review'],[3001,'would_pause']]){
    const [decision]=preview([row({spendCop:cost*100,conversationsStarted:100})]);assert.equal(decision.outcome,outcome);assert.equal(decision.costPerConversationCop,cost);
  }
  assert.equal(preview([row({spendCop:120000,conversationsStarted:100})],{...MARKETING_DEFAULT_RULES,maxCostPerConversationCop:1000})[0].outcome,'would_pause');
});

test('missing data never becomes zero; sample/spend gates apply and explicit zero can justify a proposal only with the full window',()=>{
  for(const patch of [{spendCop:null},{conversationsStarted:null},{conversationsStarted:9},{spendCop:49999},{since:'2026-11-27'},{currency:'USD'}])assert.equal(preview([row(patch)])[0].outcome,'insufficient');
  const [zero]=preview([row({conversationsStarted:0})]);assert.equal(zero.outcome,'would_pause');assert.equal(zero.conversations,0);assert.equal(zero.costPerConversationCop,null);
  assert.equal(preview([row({conversationsStarted:0,spendCop:0})])[0].outcome,'insufficient');
});

test('stale, future, historical or incomplete windows cannot recommend an automatic pause',()=>{
  for(const date of ['invalid','2026-11-28T12:59:00Z','2026-11-28T15:10:00Z'])assert.equal(preview([row()],MARKETING_DEFAULT_RULES,date)[0].outcome,'stale');
  assert.equal(preview([row({since:'2026-10-01',until:'2026-10-03'})])[0].outcome,'insufficient');assert.equal(preview([row({since:'2026-11-27',until:'2026-11-29'})])[0].outcome,'insufficient');
});

test('recent rule windows follow the Bogotá civil day when UTC has already crossed midnight',()=>{
  const nearMidnight=new Date('2026-11-29T02:00:00Z'),lastCompleted=row({since:'2026-11-25',until:'2026-11-27'});
  assert.equal(previewMarketingRules([lastCompleted],MARKETING_DEFAULT_RULES,nearMidnight.toISOString(),nearMidnight)[0].outcome,'would_pause');
  const afterBogotaMidnight=new Date('2026-11-29T05:00:00Z');assert.equal(previewMarketingRules([lastCompleted],MARKETING_DEFAULT_RULES,afterBogotaMidnight.toISOString(),afterBogotaMidnight)[0].outcome,'insufficient');
});

test('contiguous daily rows aggregate additive spend and conversations; overlapping totals, gaps and incompatible attribution never double count',()=>{
  const daily=['2026-11-26','2026-11-27','2026-11-28'].map(day=>row({since:day,until:day,spendCop:20000,conversationsStarted:5}));
  const [decision]=preview(daily);assert.equal(decision.outcome,'would_pause');assert.equal(decision.spendCop,60000);assert.equal(decision.conversations,15);assert.equal(decision.costPerConversationCop,4000);
  assert.deepEqual(preview([daily[0],...daily]),preview(daily));assert.equal(preview([row(),...daily])[0].outcome,'review');assert.equal(preview([daily[0],daily[2]])[0].outcome,'insufficient');
  assert.equal(preview([daily[0],{...daily[1],attributionSetting:'1d_click'},daily[2]])[0].outcome,'review');
});

test('only ad rows are evaluated; platform breakdowns cannot inflate counts or hide an insufficient base report',()=>{
  assert.deepEqual(preview([row({level:'account'}),row({level:'campaign'}),row({level:'adset'})]),[]);
  const platform=row({breakdowns:{publisher_platform:'instagram'}});assert.equal(preview([platform])[0].outcome,'insufficient');assert.deepEqual(preview([row(),platform]),preview([row()]));
  assert.equal(preview([row({spendCop:null}),platform])[0].outcome,'insufficient');
});

test('preview is pure, sorts independently by ad ID and rejects unsafe rule settings',()=>{
  const rows=[row({adId:'99000000000002',objectId:'99000000000002'}),row()],copy=structuredClone(rows),rules={...MARKETING_DEFAULT_RULES};
  assert.deepEqual(preview(rows).map(decision=>decision.adId),['99000000000001','99000000000002']);assert.deepEqual(rows,copy);assert.deepEqual(rules,MARKETING_DEFAULT_RULES);
  for(const patch of [{windowDays:0},{windowDays:91},{minSpendCop:NaN},{minConversations:0},{maxDataAgeMinutes:0},{maxCostPerConversationCop:-1}])assert.throws(()=>preview(rows,{...rules,...patch}),error=>error.status===400);
});
