import assert from "node:assert/strict";
import test from "node:test";
import { compile, hookProbe } from "./helpers/crm-ui-harness.mjs";

const actor = { profileId: 4, name: "Supervisor", role: "supervisor" };
const timestamp = "2026-11-28T19:00:00Z";
const peers = [
  { id: 10, name: "Sandra", role: "seller", sites: ["Central"], unreadCount: 1, lastMessage: { text: "Informe", createdAt: timestamp } },
  { id: 11, name: "Mónica", role: "auditor", sites: ["Ibagué"], unreadCount: 0, lastMessage: null },
  { id: 12, name: "Daniel", role: "seller", sites: ["Espinal"], unreadCount: 0, lastMessage: null },
];

test("the bubble starts with chats, searches the directory separately and lists the chat after its first send", async () => {
  const probe = hookProbe("app/dashboard/crm/mensajes/private-workspace.tsx", { actor, compact: true }, { 0: peers },
    { document: { visibilityState: "visible" } }, [], "default", {
      "@/app/dashboard/_components/dashboard-icon": () => null,
      "@/lib/crm-internal-links": compile("lib/crm-internal-links.ts", {}),
      "@/lib/crm-internal-types": compile("lib/crm-internal-types.ts", {}),
      "../crm-ui": { Button: () => null },
      "./internal-composer": { EMPTY_INTERNAL_DRAFT: { text: "", requestId: null, attachment: null } },
      "./internal-message-search": () => null,
      "./thread-watermark": () => null,
    });
  const listed = () => probe.nodes(node => node.type === "li" && node.key !== null).map(node => Number(node.key));
  assert.deepEqual(listed(), [10]);
  await probe.click(" Nuevo chat");
  assert.deepEqual(listed(), [11, 12]);
  probe.nodes(node => node.props?.type === "search")[0].props.onChange({ target: { value: "ibague" } });
  assert.deepEqual(listed(), [11]);
  const [person] = probe.nodes(node => node.type === "li" && node.key === "11");
  person.props.children.props.onClick();
  const [thread] = probe.nodes(node => typeof node.props?.onSent === "function");
  thread.props.onSent({ text: "", attachment: { kind: "sticker" }, createdAt: "2026-11-28T19:01:00Z" });
  assert.deepEqual(listed(), [11, 10]);
  assert.equal(probe.nodes(node => node.type === "span" && node.props?.children === "Sticker").length, 1);
});
