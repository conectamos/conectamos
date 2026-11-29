import test from "node:test";
import assert from "node:assert/strict";
import { modules } from "./invoice-payments-test-helpers.mjs";
const load = () => modules({}, { mocks: { "server-only": {}, pg: {} } });
const id = "11111111-1111-4111-8111-111111111111";
const actor = { userId: 1, profileId: 2, key: "profile:2", central: false, sedeId: 1, sessionKey: "private" };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test("broker CRM usa una conexión compartida y solo acepta notificaciones con contrato válido", async () => {
  const { createCrmRealtimeBroker, CRM_REALTIME_CHANNEL } = load().load("lib/crm-realtime.ts");
  const handlers = {}, queries = []; let connections = 0, ended = 0;
  const client = { connect: async () => { connections++; }, query: async sql => { queries.push(sql); }, end: async () => { ended++; }, on: (name, fn) => { handlers[name] = fn; } };
  const broker = createCrmRealtimeBroker({ createClient: () => client });
  const a = [], b = []; const offA = broker.subscribe(e => a.push(e)), offB = broker.subscribe(e => b.push(e));
  await delay(10); assert.equal(connections, 1); assert.deepEqual(queries, [`LISTEN ${CRM_REALTIME_CHANNEL}`]);
  handlers.notification({ channel: CRM_REALTIME_CHANNEL, payload: JSON.stringify({ conversationId: id, previousProfileId: null, currentProfileId: 2, text: "private" }) });
  handlers.notification({ channel: CRM_REALTIME_CHANNEL, payload: JSON.stringify({ conversationId: "invalid", previousProfileId: null, currentProfileId: 2 }) });
  handlers.notification({ channel: CRM_REALTIME_CHANNEL, payload: JSON.stringify({ kind: "groups", text: "private" }) });
  handlers.notification({ channel: CRM_REALTIME_CHANNEL, payload: JSON.stringify({ kind: "groups" }) });
  assert.equal(a.filter(e => e.kind === "change").length, 1); assert.equal(b.filter(e => e.kind === "change").length, 1);
  assert.equal(a.filter(e => e.kind === "groups").length, 1); assert.equal(b.filter(e => e.kind === "groups").length, 1);
  assert.equal(JSON.stringify(a).includes("private"), false);
  offA(); offB(); broker.close(); await delay(1); assert.equal(ended, 1);
});
test("SSE ignora otros asesores y notifica al anterior responsable cuando pierde una conversación", async () => {
  const { createCrmRealtimeStream } = load().load("lib/crm-realtime.ts");
  let emit, authCalls = 0;
  const broker = { connected: () => true, subscribe: fn => { emit = fn; return () => {}; } };
  const controller = new AbortController();
  const reader = createCrmRealtimeStream({ actor, signal: controller.signal, broker, authorize: async () => { authCalls++; }, heartbeatMs: 5000 }).getReader();
  await reader.read();
  emit({ kind: "change", change: { conversationId: id, previousProfileId: 7, currentProfileId: 8 } });
  await delay(70); assert.equal(authCalls, 1);
  emit({ kind: "change", change: { conversationId: id, previousProfileId: 2, currentProfileId: 8 } });
  const frame = new TextDecoder().decode((await reader.read()).value);
  assert.match(frame, /event: invalidate/); assert.doesNotMatch(frame, /11111111|profile|sessionKey/);
  controller.abort(); await reader.cancel();
});
test("SSE vuelve a autorizar antes de cada frame y cierra tras revocación", async () => {
  const loader = load(), { createCrmRealtimeStream } = loader.load("lib/crm-realtime.ts"), { CrmError } = loader.load("lib/crm-core.ts");
  let emit, removed = false;
  const broker = { connected: () => true, subscribe: fn => { emit = fn; return () => { removed = true; }; } };
  const reader = createCrmRealtimeStream({ actor, signal: new AbortController().signal, broker, authorize: async () => { throw new CrmError("Revocado", 403); } }).getReader();
  await reader.read(); emit({ kind: "connected" });
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: unauthorized/);
  assert.equal((await reader.read()).done, true); assert.equal(removed, true);
});

test("SSE manda invalidaciones de grupos solo al equipo autorizado y refresca tras cambios de membresía", async () => {
  const { createCrmRealtimeStream } = load().load("lib/crm-realtime.ts");
  let emit, enabled = false, groupChecks = 0;
  const broker = { connected: () => true, subscribe: callback => { emit = callback; return () => {}; } };
  const signal = new AbortController();
  const reader = createCrmRealtimeStream({
    actor, signal: signal.signal, broker, authorize: async () => {},
    authorizeGroups: async () => { groupChecks++; if (!enabled) throw new Error("No pertenece al equipo"); },
    heartbeatMs: 5000,
  }).getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  await read();
  emit({ kind: "groups" });
  await delay(65);
  assert.equal(groupChecks, 1);
  emit({ kind: "connected" });
  assert.match(await read(), /^event: ready/);
  assert.match(await read(), /^event: invalidate/);
  enabled = true;
  emit({ kind: "groups" });
  assert.equal(await read(), "event: groups\ndata: {}\n\n");
  assert.equal(groupChecks, 2);
  enabled = false;
  emit({ kind: "team" });
  assert.equal(await read(), "event: groups\ndata: {}\n\n");
  assert.equal(groupChecks, 2);
  signal.abort(); await reader.cancel();
});
