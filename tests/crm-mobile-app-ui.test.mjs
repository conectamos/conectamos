import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import React from "react";
import jsx from "react/jsx-runtime";
import { compile, hookProbe, ROOT } from "./helpers/crm-ui-harness.mjs";

const app = "app/mensajes-internos/";
const links = compile("lib/crm-internal-links.ts", {});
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
  assert.equal(manifest.start_url, links.CRM_INTERNAL_MOBILE_PATH);
  assert.equal(manifest.scope, links.CRM_INTERNAL_MOBILE_PATH);
  assert.equal(manifest.display, "standalone");
  assert.equal(metadata.manifest, `${manifest.scope}/app.webmanifest`);
  assert.equal(metadata.appleWebApp.capable, true);
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
  for (const icon of manifest.icons) {
    const png = readFileSync(join(ROOT, "public", icon.src));
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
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
  }, [], "default", { "@/app/dashboard/_components/dashboard-icon": Icon, "@/lib/crm-internal-links": links });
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
