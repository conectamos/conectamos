import assert from "node:assert/strict";
import test from "node:test";
import { hookProbe, workspaceConversationProbe, workspaceSectionProbe } from "./helpers/crm-ui-harness.mjs";

const chatId = "11111111-1111-4111-8111-111111111111";
const originalDraft = {
  text: "Texto para continuar después", file: new File(["image"], "foto.png", { type: "image/png" }),
  quote: { id: "44444444-4444-4444-8444-444444444444", text: "Mensaje anterior" },
  requestId: null, version: null, locked: false, outcome: null, error: "", canResume: false, canCancel: false,
};
const invitationControl = probe => probe.nodes(node => typeof node.props?.onInvite === "function")[0].props;

test("invitation dropdown loads on demand and sends once when choosing a configured branch", async () => {
  let loads = 0;
  const selected = [];
  const probe = hookProbe("app/dashboard/crm/store-invitation.tsx", {
    unavailableReason: null,
    loadChoices: async () => { loads++; return [{ id: 2, nombre: "Sede Centro" }, { id: 7, nombre: "Sede Norte" }, { id: 9, nombre: "Sede Sur" }]; },
    onInvite: id => selected.push(id),
  });
  const triggers = () => probe.nodes(node => node.props?.["aria-label"] === "Invitar a tienda");
  const menus = () => probe.nodes(node => node.props?.["aria-label"] === "Seleccionar sede");
  assert.equal(triggers().length, 1);
  assert.equal(menus().length, 0);
  assert.equal(loads, 0);
  await probe.click("INVITAR A TIENDA");
  assert.equal(loads, 1);
  assert.equal(triggers().length, 1);
  assert.equal(menus().length, 1);
  assert.deepEqual(probe.nodes(node => node.type === "li").map(node => node.key), ["2", "7", "9"]);
  assert.deepEqual(selected, []);
  await probe.click("Sede Norte");
  assert.deepEqual(selected, [7]);
  assert.equal(triggers().length, 1);
  assert.equal(menus().length, 0);
});

test("chat switches keep a single invitation control and give its siblings distinct React keys", async t => {
  const probe = workspaceConversationProbe();
  t.after(() => probe.dispose());
  await probe.advance(250);
  const invitations = () => probe.nodes(node => typeof node.props?.onInvite === "function");
  assert.equal(invitations().length, 0);

  let previousKeys;
  for (const detail of [probe.first, probe.second, probe.third, probe.first]) {
    probe.select(detail);
    await probe.advance();
    const currentInvitations = invitations();
    assert.equal(currentInvitations.length, 1);
    const [actions] = probe.nodes(node => node.props?.["aria-label"] === "Acciones del chat");
    const keys = actions.props.children.map(child => child?.key).filter(key => key != null);
    assert.equal(new Set(keys).size, keys.length, "the invitation and adjacent chat actions must reconcile independently");
    const invitationKey = currentInvitations[0].key;
    const moreActionsKey = actions.props.children.find(child => child?.type === "details").key;
    assert.ok(invitationKey);
    assert.ok(moreActionsKey);
    if (previousKeys) {
      assert.notEqual(invitationKey, previousKeys.invitationKey);
      assert.notEqual(moreActionsKey, previousKeys.moreActionsKey);
    }
    previousKeys = { invitationKey, moreActionsKey };
  }
});

test("store invitation sends the selected ID to the active chat and preserves its original draft", async () => {
  const probe = workspaceSectionProbe({
    seeds: { 16: { [chatId]: originalDraft } },
    respond(request, body) {
      return request.method === "POST" ? { message: { deliveryStatus: "accepted" } } : body;
    },
  });
  const { onInvite, unavailableReason } = invitationControl(probe);
  assert.equal(unavailableReason, null);
  onInvite(2);
  onInvite(7);
  await probe.flush();
  const posts = probe.calls.filter(request => request.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, `/api/crm/${chatId}/messages`);
  const payload = JSON.parse(posts[0].body);
  assert.match(payload.requestId, /^[\da-f-]{36}$/i);
  assert.deepEqual(payload, { action: "invite-store", sedeId: 2, version: 4, requestId: payload.requestId });
  const remaining = probe.states.get(16)[chatId];
  assert.equal(remaining.text, originalDraft.text);
  assert.equal(remaining.file, originalDraft.file);
  assert.equal(remaining.quote, originalDraft.quote);
  assert.equal(remaining.locked, false);
  assert.equal(remaining.storeInvitationSedeId, undefined);
  assert.match(probe.html(), /aceptó la invitación a tienda/);
});

test("an invitation is bound to its chat and an unconfirmed retry reuses the exact request", async () => {
  let sends = 0;
  const probe = workspaceSectionProbe({
    respond(request, body) {
      if (request.method === "POST") {
        if (++sends === 1) throw new Error("Conexión interrumpida");
        return { message: { deliveryStatus: "accepted" } };
      }
      return request.url.includes("/messages?requestId=") ? { message: null, canCancel: true } : body;
    },
  });
  const invite = invitationControl(probe).onInvite;
  probe.refs[0].current = probe.otherId;
  invite(2);
  assert.equal(sends, 0);
  probe.refs[0].current = chatId;
  invite(2);
  await probe.flush();
  await probe.click("Consultar envío");
  await probe.click("Reintentar mismo envío");
  const payloads = probe.calls.filter(request => request.method === "POST").map(request => request.body);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1], payloads[0]);
  assert.equal(probe.states.get(16)[chatId].locked, false);
});
