import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { modules } from "./invoice-payments-test-helpers.mjs";
import { adapter, admin, advisor, fixture, other, scope as directScope } from "./crm-test-helpers.mjs";

test("dos asesores responden con firmas propias y la entrega que llega antes del ACK conserva su estado", async t => {
  const f = await fixture(t);
  await f.store.setAdvisor(admin, { profileId: advisor.profileId, enabled: true });
  await f.store.setAdvisor(admin, { profileId: other.profileId, enabled: true });
  const now = new Date();
  await f.db.query('UPDATE "Usuario" SET "activeSessionLastSeenAt"=$1', [now]);
  await f.db.query('UPDATE "PerfilVendedor" SET "activeSessionLastSeenAt"=$1', [now]);

  const group = { wabaId: "33000000000002", phoneNumberId: "22000000000002", groupId: "test_group_A=", name: "Grupo de prueba" };
  const env = {
    CRM_WHATSAPP_BUSINESS_ACCOUNT_ID: directScope.wabaId, CRM_WHATSAPP_PHONE_NUMBER_ID: directScope.phoneNumberId,
    CRM_WHATSAPP_APP_SECRET: "signed-groups-integration-fixture", CRM_WHATSAPP_DISPLAY_PHONE: "+12025550100",
    CRM_WHATSAPP_GROUPS_WABA_ID: group.wabaId, CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID: group.phoneNumberId,
    CRM_WHATSAPP_GROUPS_GROUP_ID: group.groupId, CRM_WHATSAPP_GROUPS_NAME: group.name,
    CRM_WHATSAPP_GROUPS_ACCESS_TOKEN: "offline-groups-test-token", CRM_WHATSAPP_GRAPH_API_VERSION: "v27.0",
    CRM_WHATSAPP_GROUPS_SEND_ENABLED: "false",
  };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const loader = actor => modules(adapter(f.db), {
    session: { id: actor.userId, sedeId: actor.sedeId, perfilId: actor.profileId, perfilTipo: "VENDEDOR",
      rolNombre: "ADMIN", activo: true, perfilNombre: actor.name, sessionKey: actor.sessionKey },
    mocks: { "server-only": {} },
  });
  const first = loader(advisor), second = loader(other);
  const routes = [first, second].map(entry => entry.load("app/api/crm/groups/route.ts"));
  const webhook = first.load("app/api/integraciones/crm/whatsapp/route.ts");
  const endpoint = "https://conectamos.test/api/crm/groups";
  const timestamp = () => String(Math.floor(Date.now() / 1000));
  async function event(fields) {
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: group.wabaId, changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { phone_number_id: group.phoneNumberId }, ...fields,
    } }] }] });
    const request = new Request("https://conectamos.test/api/integraciones/crm/whatsapp", {
      method: "POST", body: raw, headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", env.CRM_WHATSAPP_APP_SECRET).update(raw).digest("hex")}` },
    });
    assert.equal((await webhook.POST(request)).status, 200);
  }
  await event({ contacts: [{ profile: { name: "Participante" }, wa_id: "12025550101" }], messages: [
    { group_id: group.groupId, id: "wamid.test_group_in", from: "12025550101", timestamp: timestamp(), type: "text", text: { body: "Hola equipo" } },
  ] });
  const inbox = await (await routes[0].GET(new Request(endpoint))).json();
  assert.equal(inbox.group.canSend, false);
  assert.deepEqual(inbox.messages.map(message => [message.author, message.text]), [["Participante", "Hola equipo"]]);

  const outbound = [];
  globalThis.fetch = async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, "https://graph.facebook.com");
    assert.equal(options.headers.Authorization, `Bearer ${env.CRM_WHATSAPP_GROUPS_ACCESS_TOKEN}`);
    const path = decodeURIComponent(target.pathname);
    if (path === `/v27.0/${group.phoneNumberId}`) return Response.json({ id: group.phoneNumberId, status: "CONNECTED" });
    if (path === `/v27.0/${group.wabaId}/phone_numbers`) return Response.json({ data: [{ id: group.phoneNumberId }] });
    if (path === `/v27.0/${group.phoneNumberId}/groups`) return Response.json({ data: { groups: [{ id: group.groupId }] } });
    if (path === `/v27.0/${group.groupId}`) return Response.json({ id: group.groupId, messaging_product: "whatsapp", suspended: false, total_participant_count: 5 });
    assert.equal(path, `/v27.0/${group.phoneNumberId}/messages`);
    const message = JSON.parse(options.body), providerId = `wamid.test_group_out_${outbound.length}`;
    assert.equal(message.recipient_type, "group");
    assert.equal(message.to, group.groupId);
    outbound.push(message);
    await event({ statuses: [{ id: providerId, recipient_type: "group", recipient_id: group.groupId, status: "delivered", timestamp: timestamp(),
      biz_opaque_callback_data: message.biz_opaque_callback_data }] });
    return Response.json({ messaging_product: "whatsapp", messages: [{ id: providerId, group_id: group.groupId }] });
  };

  process.env.CRM_WHATSAPP_GROUPS_SEND_ENABLED = "true";
  const attempts = [randomUUID(), randomUUID()];
  const post = index => routes[index].POST(new Request(endpoint, { method: "POST", headers: { origin: "https://conectamos.test", "content-type": "application/json" },
    body: JSON.stringify({ groupId: group.groupId, requestId: attempts[index], text: "Hola, puedo ayudarte" }) }));
  for (const [index, actor] of [advisor, other].entries()) {
    const response = await post(index);
    assert.equal(response.status, 200);
    const { message } = await response.json();
    assert.equal(message.author, actor.name);
    assert.equal(message.text, `${actor.name}:\nHola, puedo ayudarte`);
    assert.equal(message.deliveryStatus, "delivered");
    assert.equal(outbound[index].text.body, message.text);
    assert.equal(outbound[index].biz_opaque_callback_data, message.id);
    assert.deepEqual((await (await post(index)).json()).message, message);
  }
  assert.equal(outbound.length, 2);
  const query = new URLSearchParams({ groupId: group.groupId, requestId: attempts[0] });
  assert.equal((await (await routes[1].GET(new Request(`${endpoint}?${query}`))).json()).message, null);
  assert.equal((await f.store.inbox(admin, { search: "", filter: "all", page: 1 })).total, 0);
});
