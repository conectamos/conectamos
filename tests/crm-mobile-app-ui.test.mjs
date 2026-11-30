import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import React from "react";
import jsx from "react/jsx-runtime";
import { compile, hookProbe, ROOT } from "./helpers/crm-ui-harness.mjs";

const app = "app/mensajes-internos/";
const links = compile("lib/crm-internal-links.ts", {});
const installMode = compile("lib/crm-internal-install.ts", {});
const Icon = () => null;
const Push = () => null;
const Workspace = () => null;
const Bubble = () => null;
const Controls = () => null;
const Install = () => null;
const LoginLink = () => null;

function nodes(element, predicate) {
  if (Array.isArray(element)) return element.flatMap(item => nodes(item, predicate));
  if (!React.isValidElement(element)) return [];
  return [...(predicate(element) ? [element] : []), ...nodes(element.props.children, predicate)];
}

test("la app instalable usa manifiesto e iconos de su propio ámbito", () => {
  const manifestFile = join(ROOT, "public/mensajes-internos/app.webmanifest");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  const { metadata } = compile(`${app}layout.tsx`, { "@/lib/crm-internal-links": links });
  assert.equal(manifest.id, links.CRM_INTERNAL_MOBILE_PATH);
  assert.equal(manifest.start_url, links.CRM_INTERNAL_MOBILE_PATH);
  assert.equal(manifest.scope, links.CRM_INTERNAL_MOBILE_PATH);
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.name, "CONECTAMOS");
  assert.equal(manifest.short_name, "CONECTAMOS");
  assert.equal(metadata.manifest, `${manifest.scope}/app.webmanifest`);
  assert.equal(metadata.appleWebApp.capable, true);
  assert.equal(metadata.appleWebApp.title, "CONECTAMOS");
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
  const [appleIcon] = metadata.icons.apple;
  assert.equal(appleIcon.sizes, "180x180");
  for (const { url, sizes } of [...manifest.icons.map(({ src, sizes }) => ({ url: src, sizes })), appleIcon]) {
    const { pathname } = new URL(url, "https://example.test");
    const png = readFileSync(join(ROOT, "public", pathname));
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes);
  }
});

test("el acceso móvil anónimo muestra ingreso e instalación, y una sesión válida solo expone el perfil público", async () => {
  class CrmError extends Error { constructor(status) { super(); this.status = status; } }
  const actor = { profileId: 52, name: "Vendedora de prueba", role: "seller" };
  let session;
  const { default: Page } = compile(`${app}page.tsx`, {
    "react/jsx-runtime": jsx, "next/link": LoginLink,
    "@/app/dashboard/_components/dashboard-icon": Icon,
    "@/app/dashboard/crm/mensajes/chat-bubble": Bubble,
    "@/app/dashboard/crm/mensajes/internal-chat-push-control": { InternalChatPushControl: Push },
    "@/app/dashboard/crm/mensajes/private-workspace": Workspace,
    "@/lib/crm-core": { CrmError },
    "@/lib/crm-internal-access": { getCrmInternalMobileSession: async () => { if (!session) throw new CrmError(401); return session; } },
    "@/lib/crm-internal-links": links,
    "./mobile-chat-controls": { __esModule: true, default: Controls, MobileInstallControl: Install },
  });
  const anonymous = await Page();
  assert.equal(nodes(anonymous, node => node.type === Workspace).length, 0);
  assert.equal(nodes(anonymous, node => node.type === Push).length, 0);
  assert.equal(nodes(anonymous, node => node.type === LoginLink)[0].props.href, links.CRM_INTERNAL_MOBILE_LOGIN);
  assert.equal(nodes(anonymous, node => node.type === Install)[0].props.registerWorker, true);

  session = { ...actor, userId: 12, sessionKey: "clave-reservada-de-prueba", sedeId: 14, mobile: true };
  const authenticated = await Page();
  for (const Component of [Workspace, Bubble]) {
    const component = nodes(authenticated, node => node.type === Component)[0];
    assert.deepEqual(component.props, { actor, standalone: true });
  }
  assert.deepEqual(nodes(authenticated, node => node.type === Push)[0].props, { profileId: actor.profileId });
});

test("la app móvil usa una sola vista de chat cuando el espacio disponible es angosto", () => {
  const frame = readFileSync(join(ROOT, app, "mobile-chat.module.css"), "utf8");
  const workspace = readFileSync(join(ROOT, "app/dashboard/crm/mensajes/private-workspace.module.css"), "utf8");
  const compact = "@container (max-width: 700px)";
  assert.match(frame, /container-type:\s*inline-size/);
  assert.match(frame, /padding-inline:\s*env\(safe-area-inset-left\) env\(safe-area-inset-right\)/);
  assert.match(frame.slice(frame.indexOf(compact)), /:has\(> \[data-standalone="true"\] \[data-selected="true"\]\) > \.header \{ display: none/);
  assert.match(frame.slice(frame.indexOf(compact)), /env\(safe-area-inset-top\) - var\(--internal-chat-visual-top, 0px\)/);
  assert.match(workspace.slice(workspace.indexOf(compact)), /grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(workspace.slice(workspace.indexOf(compact)), /\.threadHeader \.mobileBack \{ display: inline-flex/);
});

test("renueva y cierra únicamente la sesión móvil, esperando una renovación pendiente", async () => {
  const calls = [], navigation = [];
  let confirmRenewal;
  const renewal = new Promise(resolve => { confirmRenewal = resolve; });
  const probe = hookProbe(`${app}mobile-chat-controls.tsx`, {}, {}, {
    window: { setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, location: { replace: path => navigation.push(path) } },
    document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    fetch: (path, request) => {
      calls.push({ path, method: request.method });
      return request.method === "POST" ? renewal : Promise.resolve(new Response(null, { status: 204 }));
    },
  }, [], "default", { "@/app/dashboard/_components/dashboard-icon": Icon, "@/lib/crm-internal-links": links, "@/lib/crm-internal-install": installMode });
  const button = probe.nodes(node => node.type === "button")[0];
  const cleanup = probe.effects[0].callback();
  button.props.onClick();
  assert.deepEqual(calls, [{ path: "/api/crm/internos/mobile", method: "POST" }]);
  confirmRenewal(new Response(null, { status: 204 }));
  await probe.flush();
  cleanup();
  assert.deepEqual(calls.map(call => call.method), ["POST", "DELETE"]);
  assert.ok(calls.every(call => call.path === "/api/crm/internos/mobile"));
  assert.deepEqual(navigation, [links.CRM_INTERNAL_MOBILE_LOGIN]);
});

test("el teclado de iPhone ajusta altura y desplazamiento en un solo frame y restaura el área segura al cerrar", () => {
  const frames = new Map(), styles = new Map(), attributes = new Set();
  const viewport = Object.assign(new EventTarget(), { height: 780, offsetTop: 0, scale: 1 });
  const input = { matches: () => true };
  const frame = {
    style: { setProperty: (name, value) => styles.set(name, value), removeProperty: name => styles.delete(name) },
    contains: item => item === input,
    hasAttribute: name => attributes.has(name),
    toggleAttribute: (name, enabled) => enabled ? attributes.add(name) : attributes.delete(name),
    removeAttribute: name => attributes.delete(name),
  };
  let frameId = 0;
  const window = Object.assign(new EventTarget(), {
    visualViewport: viewport, innerHeight: 780,
    requestAnimationFrame: run => { frames.set(++frameId, run); return frameId; },
    cancelAnimationFrame: id => frames.delete(id),
  });
  const document = Object.assign(new EventTarget(), { documentElement: { clientHeight: 780 }, activeElement: null });
  const runFrame = () => {
    assert.equal(frames.size, 1);
    const [id, callback] = frames.entries().next().value;
    frames.delete(id);
    callback();
  };
  const probe = hookProbe(`${app}mobile-chat-controls.tsx`, {}, {}, { window, document },
    [{ current: { closest: () => frame } }], "default",
    { "@/app/dashboard/_components/dashboard-icon": Icon, "@/lib/crm-internal-links": links, "@/lib/crm-internal-install": installMode });
  probe.tree();
  const cleanup = probe.effects[1].callback();
  assert.equal(styles.get("--internal-chat-visual-height"), "780px");

  document.activeElement = input;
  viewport.height = 456;
  viewport.offsetTop = 96;
  viewport.dispatchEvent(new Event("resize"));
  viewport.dispatchEvent(new Event("scroll"));
  runFrame();
  assert.equal(styles.get("--internal-chat-visual-height"), "456px");
  assert.equal(styles.get("--internal-chat-visual-top"), "96px");
  assert.ok(attributes.has("data-keyboard-open"));

  viewport.height = 320;
  viewport.scale = 1.25;
  viewport.dispatchEvent(new Event("resize"));
  runFrame();
  assert.equal(styles.get("--internal-chat-visual-height"), "456px");

  document.activeElement = null;
  Object.assign(viewport, { height: 780, offsetTop: 0, scale: 1 });
  viewport.dispatchEvent(new Event("resize"));
  runFrame();
  assert.equal(styles.get("--internal-chat-visual-height"), "780px");
  assert.equal(styles.get("--internal-chat-visual-top"), "0px");
  assert.ok(!attributes.has("data-keyboard-open"));

  viewport.dispatchEvent(new Event("scroll"));
  cleanup();
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(frames.size, 0);
  assert.equal(styles.size, 0);
});
