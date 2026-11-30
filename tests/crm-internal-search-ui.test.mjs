import assert from "node:assert/strict";
import test from "node:test";
import { compile, hookProbe } from "./helpers/crm-ui-harness.mjs";

const path = "app/dashboard/crm/mensajes/";
const types = compile("lib/crm-internal-types.ts", {});
const links = compile("lib/crm-internal-links.ts", {});
const Composer = () => null;
const Search = () => null;
const Button = () => null;
const shared = {
  "@/app/dashboard/_components/dashboard-icon": () => null,
  "@/lib/crm-internal-types": types,
  "../crm-ui": { Button },
};
const old = {
  id: "30175f24-aa22-472f-b87f-6ee636b4889d", text: "Revisión del documento", senderId: 30,
  createdAt: "2026-10-25T13:44:00.000Z", readAt: "2026-10-25T13:45:00.000Z",
};
const recent = {
  id: "5f34f7e3-70b5-4139-85cf-1fb735a910a7", text: "Un mensaje nuevo", senderId: 30,
  createdAt: "2026-11-30T21:00:00.000Z", readAt: null,
};

test("el buscador envía la frase al confirmar, añade páginas y abre un resultado", async () => {
  const queries = [], selected = [];
  const probe = hookProbe(`${path}internal-message-search.tsx`, {
    id: "q", viewer: { id: 12, name: "Asesora" }, peer: "Supervisor", visible: true,
    async onSearch(search, before) {
      queries.push({ search, before });
      return before
        ? { messages: [{ ...old, id: "older", text: "Segunda revisión" }], nextCursor: null }
        : { messages: [old], nextCursor: old.id };
    },
    async onOpen(id) { selected.push(id); },
  }, {}, {}, [], "default", shared);

  probe.nodes(node => node.props?.type === "search")[0].props.onChange({ target: { value: "  revision  " } });
  assert.deepEqual(queries, []);
  probe.nodes(node => node.type === "form")[0].props.onSubmit({ preventDefault() {} });
  await probe.flush();
  assert.deepEqual(queries, [{ search: "revision", before: null }]);
  await probe.click("Mostrar más resultados");
  assert.deepEqual(queries[1], { search: "revision", before: old.id });
  const hits = probe.nodes(node => node.type === "button" && typeof node.props?.onClick === "function");
  assert.equal(hits.length, 2);
  hits[1].props.onClick();
  await probe.flush();
  assert.deepEqual(selected, ["older"]);
});

test("un resultado histórico conserva el borrador y pausa el acuse de mensajes recientes", async () => {
  const requests = [];
  const draft = { text: "Borrador de prueba", requestId: null, attachment: null };
  const response = (url, init) => {
    requests.push({ url, method: init.method, body: init.body, headers: init.headers });
    if (url.includes("around=")) return Response.json({ messages: [old], nextCursor: null, newerCursor: old.id });
    if (url.includes("after=")) return Response.json({ messages: [recent], nextCursor: null, newerCursor: null });
    if (init.method === "POST") return Response.json({ messages: [old], nextCursor: null });
    return Response.json({ ok: true });
  };
  const probe = hookProbe(`${path}private-workspace.tsx`, {
    actor: { profileId: 8, name: "Asesora", role: "seller" },
    peer: { id: 30, name: "Supervisor", role: "supervisor", sites: [] },
    draft, visible: true, revision: 0, changeDraft() {}, loseAccess() {}, losePeer() {}, refreshDirectory() {}, onSent() {}, onBack() {},
  }, { 0: { messages: [recent], nextCursor: null } }, {
    window: { setTimeout, clearTimeout, location: { pathname: links.CRM_INTERNAL_MOBILE_PATH } },
    document: { visibilityState: "visible" },
    fetch: async (...args) => response(...args),
  }, [{ current: { scrollTop: 10, getClientRects: () => ["visible"] } }], "PrivateThread", {
    ...shared,
    "@/lib/crm-internal-links": links,
    "./internal-message-search": Search,
    "./internal-composer": { __esModule: true, default: Composer, InternalMessageBody: () => null },
    "./thread-watermark": () => null,
  });

  const checkReceipts = async () => {
    probe.tree();
    const effect = probe.effects.find(({ deps }) => deps.includes(recent.id) && deps.includes(8));
    assert.ok(effect);
    effect.callback();
    await probe.flush();
  };

  probe.nodes(node => node.props?.["aria-label"] === "Buscar mensajes")[0].props.onClick();
  const search = probe.nodes(node => node.type === Search)[0];
  assert.equal(probe.nodes(node => node.props?.["aria-label"] === "Historial de mensajes")[0].props.hidden, true);
  const signal = new AbortController().signal;
  await search.props.onSearch("revision", null, signal);
  assert.equal(requests[0].url, "/api/crm/internos");
  assert.deepEqual(JSON.parse(requests[0].body), { peerId: 30, search: "revision" });
  assert.equal(requests[0].headers["X-CRM-Internal-Scope"], "mobile");
  await checkReceipts();
  await search.props.onOpen(old.id, signal);
  assert.equal(probe.nodes(node => node.props?.["data-search-hit"] === true)[0].props["data-message-id"], old.id);
  await probe.click("Cargar mensajes posteriores");
  assert.ok(probe.nodes(node => node.props?.["data-message-id"] === recent.id)[0]);
  await checkReceipts();
  assert.equal(requests.filter(request => request.method === "PATCH").length, 0);
  assert.equal(probe.nodes(node => node.type === Composer)[0].props.draft, draft);
  await probe.click("Volver a recientes");
  await checkReceipts();
  assert.deepEqual(JSON.parse(requests.at(-1).body), { peerId: 30, throughId: recent.id });
});
