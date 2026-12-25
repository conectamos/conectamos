import test from "node:test";
import assert from "node:assert/strict";
import { handleMateoTest, selectMateoTest, opaqueMateoReference } from "../lib/mateo-test-receiver.ts";

const id = "00000000-0000-0000-0000-000000000001";
const incomingId = "00000000-0000-0000-0000-000000000099";
const exclusions = [2, 3, 4, 5, 6].map(n => id.slice(0, -1) + n);
const key = "a".repeat(64);
const token = "b".repeat(64);
const sofiaToken = "c".repeat(64);
const currentTime = Date.parse("2026-12-25T21:15:00Z");
const baseline = {
  MOVIL_MATEO_TEST_ENABLED: "true",
  MOVIL_MATEO_TEST_CONSENT_GRANTED: "true",
  MOVIL_MATEO_TEST_PAUSED: "false",
  MOVIL_MATEO_TEST_TOKEN: token,
  MOVIL_PILOT_SERVICE_TOKEN: sofiaToken,
  MOVIL_MATEO_TEST_REFERENCE_KEY: key,
  MOVIL_MATEO_TEST_CONVERSATION_ID: id,
  MOVIL_PILOT_CONVERSATIONS: exclusions.join(","),
  MOVIL_MATEO_TEST_START_AT: "2026-12-25T21:00:00Z",
  MOVIL_MATEO_TEST_EXPIRES_AT: "2026-12-25T22:00:00Z",
  MOVIL_MATEO_TEST_CONSENT_EXPIRES_AT: "2026-12-25T22:00:00Z",
  MOVIL_MATEO_TEST_CONSENT_EVIDENCE_REF: "LAB-TEST-CONSENT-01",
};
const baseRow = {
  id, version: 2, status: "open", lastInboundAt: "2026-12-25T21:02:00Z",
  inboundId: incomingId, inboundAt: "2026-12-25T21:02:00Z",
  inboundCreatedAt: "2026-12-25T21:02:01Z", inboundText: "PRUEBA MATEO V3", uniqueMarker: true,
  hasProviderMessage: true, hasAttachment: false, humanOrOtherOutbound: false, withdrawn: false,
  needsHuman: false, name: "FORBIDDEN", phone: "FORBIDDEN", wamid: "FORBIDDEN",
};
const route = "https://conectamos.app/api/movil-ai-mateo-test";

async function run({ env = {}, rows = [baseRow], authorization = "Bearer " + token, method = "GET",
  url = route, headers = {}, afterRead = null, clock = () => currentTime, scope = { phoneNumberId: "10000", wabaId: "20000" } } = {}) {
  let reads = 0;
  const settings = { ...baseline, ...env };
  const response = await handleMateoTest(new Request(url, { method, headers: { authorization, ...headers } }), {
    env: settings, scope, now: clock,
    db: { async $queryRawUnsafe(sql, ...params) {
      reads++;
      assert.equal(sql, selectMateoTest);
      assert.equal(params[0], id);
      assert.equal(params[1], "2026-12-25T21:00:00.000Z");
      assert.equal(params[2], "10000");
      assert.equal(params[3], "20000");
      assert.equal(params[6], "PRUEBA MATEO V3");
      assert.equal(params[7], settings.MOVIL_MATEO_TEST_INBOUND_ID?.toLowerCase() ?? null);
      if (afterRead) afterRead(settings);
      return rows;
    } },
  });
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("vary"), "Authorization");
  return { status: response.status, body: await response.json(), reads };
}

test("projection matches exact contract, keeps stable opaque source IDs and no private fields", async () => {
  const r = await run();
  assert.equal(r.status, 200);
  assert.equal(r.reads, 1);
  assert.deepEqual(r.body, { event: {
    schemaVersion: 1, source: "CONECTAMOS CRM", purpose: "campaign-financing-test", campaignRef: "FINANCIACION-V3",
    eventId: opaqueMateoReference("E", incomingId, key), conversationRef: opaqueMateoReference("C", id, key),
    inboundMessageId: opaqueMateoReference("M", incomingId, key), sourceVersion: 2, channel: "whatsapp", direction: "inbound",
    receivedAt: "2026-12-25T21:02:00.000Z", text: baseRow.inboundText,
    consent: {state:"granted",evidenceRef:"LAB-TEST-CONSENT-01",expiresAt:"2026-12-25T22:00:00.000Z"},
    messaging: {canReply:true,windowExpiresAt:"2026-12-26T21:02:00.000Z"},
    attribution: {sourceType:"test",adId:null},
  } });
  assert.match(r.body.event.eventId, /^MATEO-TEST-E-[a-f0-9]{32}$/);
  assert.doesNotMatch(JSON.stringify(r.body), /FORBIDDEN|00000000-/);
  assert.equal((await run()).body.event.eventId, r.body.event.eventId);
});

test("only the independent credential works, method/query/origin are fixed", async () => {
  for (const [options, status] of [
    [{authorization:"Bearer " + sofiaToken},401], [{authorization:"Bearer invalid"},401],
    [{method:"POST"},405], [{url:route+"?id="+id},403], [{url:"http://conectamos.app/api/movil-ai-mateo-test"},403],
    [{url:"http://internal/api/movil-ai-mateo-test",headers:{"host":"other.example","x-forwarded-proto":"https"}},403],
    [{url:"https://other.example/api/movil-ai-mateo-test",headers:{"x-forwarded-host":"conectamos.app"}},403],
    [{env:{MOVIL_MATEO_TEST_TOKEN:sofiaToken},authorization:"Bearer "+sofiaToken},503],
  ]) {
    const r = await run(options);
    assert.deepEqual(r, {status,body:{event:null},reads:0});
  }
  const viaProxy=await run({url:"http://internal/api/movil-ai-mateo-test",headers:{host:"conectamos.app","x-forwarded-proto":"https"}});
  assert.equal(viaProxy.status,200);
  assert.equal(viaProxy.reads,1);
});

test("scope must be one valid authorized UUID outside all five, with explicit finite dates and consent", async () => {
  for (const env of [
    {MOVIL_MATEO_TEST_CONVERSATION_ID:exclusions[0]}, {MOVIL_PILOT_CONVERSATIONS:""},
    {MOVIL_MATEO_TEST_CONVERSATION_ID:id+","+exclusions[0]}, {MOVIL_MATEO_TEST_EXPIRES_AT:""},
    {MOVIL_MATEO_TEST_CONSENT_EVIDENCE_REF:"55555555555"}, {MOVIL_MATEO_TEST_INBOUND_ID:"invalid"},
  ]) assert.deepEqual(await run({env}),{status:503,body:{event:null},reads:0});
  for (const env of [
    {MOVIL_MATEO_TEST_ENABLED:"false"}, {MOVIL_MATEO_TEST_PAUSED:"true"}, {MOVIL_MATEO_TEST_CONSENT_GRANTED:"false"},
    {MOVIL_MATEO_TEST_EXPIRES_AT:"2026-12-25T21:10:00Z"}, {MOVIL_MATEO_TEST_CONSENT_EXPIRES_AT:"2026-12-25T21:10:00Z"},
  ]) assert.deepEqual(await run({env}),{status:200,body:{event:null},reads:0});
});

test("no event from older, future, attached, overlong, revoked, non-provider or mismatched projection", async () => {
  const deviations = [
    {id:exclusions[0]}, {inboundAt:"2026-12-25T20:59:00Z"}, {inboundCreatedAt:"2026-12-25T20:59:00Z"},
    {inboundAt:"2026-12-25T21:16:00Z"}, {hasAttachment:true}, {inboundText:"x".repeat(1001)},
    {inboundText:""}, {inboundText:"prueba mateo v3"}, {inboundText:"PRUEBA MATEO V3 "},
    {uniqueMarker:false}, {withdrawn:true}, {hasProviderMessage:false}, {version:0},
  ];
  for (const change of deviations) assert.deepEqual((await run({rows:[{...baseRow,...change}]})).body,{event:null});
  assert.deepEqual((await run({rows:[]})).body,{event:null});
});

test("a configured inbound UUID must match the unique marker exactly", async () => {
  const env={MOVIL_MATEO_TEST_INBOUND_ID:incomingId};
  const match=await run({env});
  assert.equal(match.body.event.text,"PRUEBA MATEO V3");
  assert.deepEqual((await run({env:{MOVIL_MATEO_TEST_INBOUND_ID:exclusions[0]}})).body,{event:null});
  assert.deepEqual((await run({env,afterRead:settings=>{settings.MOVIL_MATEO_TEST_INBOUND_ID=exclusions[0]}})).body,{event:null});
});

test("a human/other reply, request for human or closed conversation withholds the event", async () => {
  for (const change of [{humanOrOtherOutbound:true},{needsHuman:true},{status:"closed"}]) {
    const r = await run({rows:[{...baseRow,...change}]});
    assert.deepEqual(r.body,{event:null});
  }
});

test("pause, withdrawal or expiry while read in progress blocks response", async () => {
  const r = await run({afterRead: env => {env.MOVIL_MATEO_TEST_PAUSED="true"}});
  assert.deepEqual(r.body,{event:null});
  const r2 = await run({afterRead: env => {env.MOVIL_MATEO_TEST_CONSENT_GRANTED="false"}});
  assert.deepEqual(r2.body,{event:null});
  let calls = 0;
  const r3 = await run({clock: () => calls++ === 0 ? currentTime : Date.parse(baseline.MOVIL_MATEO_TEST_EXPIRES_AT)});
  assert.deepEqual(r3.body,{event:null});
});

test("SQL is a scoped single SELECT with bound parameters and no DML or global list", () => {
  assert.match(selectMateoTest,/^SELECT /);
  assert.match(selectMateoTest,/WHERE c\.id=\$1::uuid/);
  assert.match(selectMateoTest,/c\."phoneNumberId"=\$3 AND c\."wabaId"=\$4/);
  assert.match(selectMateoTest,/m\.direction='inbound'/);
  assert.match(selectMateoTest,/i\."sentAt">=\$2::timestamptz/);
  assert.match(selectMateoTest,/i\."createdAt">=\$2::timestamptz/);
  assert.match(selectMateoTest,/i\.text=\$7::text/);
  assert.match(selectMateoTest,/\$8::uuid IS NULL OR i\.id=\$8::uuid/);
  assert.match(selectMateoTest,/count\(\*\)=1/);
  assert.doesNotMatch(selectMateoTest,/\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|CREATE)\b/i);
  assert.doesNotMatch(selectMateoTest,/SELECT\s+\*/i);
});
