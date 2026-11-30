import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import jsx from "react/jsx-runtime";
import { compile, hookProbe } from "./helpers/crm-ui-harness.mjs";

const fullPage = "/dashboard/crm/mensajes";
const actor = { profileId: 12, name: "Operaciones de prueba", role: "support" };
const PrivateWorkspace = () => null;
const DashboardIcon = () => null;

function bubbleProbe({ standalone = false, unread = 2, notice = null } = {}) {
  let pathname = "/dashboard";
  const acknowledged = [];
  const probe = hookProbe("app/dashboard/crm/mensajes/chat-bubble.tsx", { actor, standalone }, {}, {
    window: { visualViewport: null },
  }, [], "default", {
    "next/dynamic": () => PrivateWorkspace,
    "next/navigation": { usePathname: () => pathname },
    "@/app/dashboard/_components/dashboard-icon": DashboardIcon,
    "./mobile-chat-qr": () => null,
    "./use-internal-notifications": { useInternalNotifications(profileId) {
      assert.equal(profileId, actor.profileId);
      return { unread, notice, enableDesktopAlerts: () => acknowledged.push("desktop"), dismissNotice: () => acknowledged.push("dismiss") };
    } },
  });
  return {
    ...probe,
    launcher: () => probe.nodes(node => node.type === "button" && node.props["aria-haspopup"] === "dialog")[0],
    panel: () => probe.nodes(node => node.props?.role === "dialog")[0],
    workspace: () => probe.nodes(node => node.type === PrivateWorkspace)[0],
    badge: () => probe.nodes(node => node.type === "span" && node.props.id?.endsWith("-unread"))[0],
    acknowledged,
    navigate(next) { pathname = next; },
  };
}

test("la burbuja monta el chat al abrirlo y conserva su panel al minimizarlo y volver a abrirlo", () => {
  const probe = bubbleProbe();
  const firstLauncher = probe.launcher();
  const focus = [];
  firstLauncher.props.ref.current = { focus: () => focus.push("launcher") };
  assert.equal(firstLauncher.props["aria-expanded"], false);
  assert.equal(probe.workspace(), undefined);
  assert.equal(probe.badge().props["aria-label"], "2 mensajes sin leer");

  firstLauncher.props.onClick();
  const openedPanel = probe.panel();
  const openedWorkspace = probe.workspace();
  const minimize = probe.nodes(node => node.type === "button" && node.props["aria-label"] === "Minimizar mensajes internos" && !node.props["aria-haspopup"])[0];
  minimize.props.ref.current = { focus: () => focus.push("minimize") };
  for (const effect of probe.effects) effect.callback();
  assert.deepEqual(focus, ["minimize"]);
  assert.equal(probe.launcher().props["aria-expanded"], true);
  assert.equal(probe.launcher().props["aria-controls"], openedPanel.props.id);
  assert.equal(openedPanel.props.hidden, false);
  assert.deepEqual(openedWorkspace.props, { actor, compact: true, active: true });
  assert.equal(probe.nodes(node => node.props?.href === fullPage).length, 1);

  const escape = { key: "Escape", defaultPrevented: false, nativeEvent: { isComposing: false }, stopPropagation() { focus.push("escape"); } };
  openedPanel.props.onKeyDown({ ...escape, nativeEvent: { isComposing: true } });
  assert.equal(probe.panel().props.hidden, false);
  openedPanel.props.onKeyDown(escape);
  assert.deepEqual(focus, ["minimize", "escape", "launcher"]);
  assert.equal(probe.launcher().props["aria-expanded"], false);
  assert.equal(probe.panel().props.hidden, true);
  assert.equal(probe.panel().props.id, openedPanel.props.id);
  const minimizedWorkspace = probe.workspace();
  assert.equal(minimizedWorkspace.type, openedWorkspace.type);
  assert.equal(minimizedWorkspace.key, openedWorkspace.key);
  assert.equal(minimizedWorkspace.props.active, false);

  probe.launcher().props.onClick();
  assert.equal(probe.panel().props.hidden, false);
  assert.equal(probe.panel().props.id, openedPanel.props.id);
  assert.equal(probe.workspace().props.active, true);
});

test("la pantalla completa oculta la burbuja y suspende la actividad del panel flotante", () => {
  const probe = bubbleProbe();
  probe.launcher().props.onClick();
  probe.navigate(fullPage);
  assert.equal(probe.launcher().props.hidden, true);
  assert.equal(probe.panel().props.hidden, true);
  assert.equal(probe.workspace().props.active, false);
  probe.navigate("/dashboard/crm");
  assert.equal(probe.launcher().props.hidden, false);
  assert.equal(probe.workspace().props.active, true);
  assert.equal(probe.badge().props.hidden, false);
});

test("el aviso visual permanece disponible en la app de chat sin mostrar una segunda burbuja", () => {
  const probe = bubbleProbe({ standalone: true, unread: 1, notice: { id: 1, text: "Nuevo mensaje interno" } });
  assert.equal(probe.launcher().props.hidden, true);
  assert.equal(probe.nodes(node => node.props.role === "alert")[0].props.children, "Nuevo mensaje interno");
  assert.equal(probe.nodes(node => node.type === "button" && node.props.children === "Abrir").length, 0);
  probe.nodes(node => node.props["aria-label"] === "Cerrar aviso")[0].props.onClick();
  assert.deepEqual(probe.acknowledged, ["dismiss"]);
});

test("dashboard monta una sola burbuja para cada perfil elegible y expone únicamente su identidad pública", async () => {
  let session;
  const auth = { getSessionUser: async () => session };
  const access = compile("lib/crm-internal-access.ts", {
    "server-only": {}, "@/lib/auth": auth, "@/lib/access-control": compile("lib/access-control.ts", {}), "./crm-core": { CrmError: Error },
  });
  const Bubble = () => null;
  const Layout = compile("app/dashboard/layout.tsx", {
    react: React, "react/jsx-runtime": jsx, "@/lib/auth": auth, "@/lib/crm-internal-access": access, "./crm/mensajes/chat-bubble": Bubble,
  }).default;
  const children = React.createElement("main");
  const layout = Layout({ children });
  assert.equal(layout.props.children.length, 2);
  assert.equal(layout.props.children[0], children);
  const mount = layout.props.children[1].props.children.type;
  const identity = { id: 6, perfilId: 46, perfilNombre: "Usuario QA", sedeId: 19, activo: true, sessionKey: "private-qa-key" };

  for (const [perfilTipo, role] of [
    ["ADMINISTRADOR", "admin"], ["AUDITOR", "auditor"], ["BODEGA", "warehouse"], ["FACTURADOR", "billing"],
    ["SUPERVISOR_TIENDA", "supervisor"], ["VENDEDOR", "seller"], ["APOYO_OPERATIVO", "support"],
  ]) {
    session = { ...identity, perfilTipo };
    const bubble = await mount();
    assert.equal(bubble.type, Bubble);
    assert.equal(bubble.key, String(identity.perfilId));
    assert.deepEqual(bubble.props, { actor: { profileId: identity.perfilId, name: identity.perfilNombre, role } });
  }

  for (const denied of [null, ...[
    { activo: false }, { perfilId: null }, { sessionKey: null }, { perfilTipo: "INVITADO" }, { sedeId: 0 },
  ].map(changes => ({ ...identity, perfilTipo: "VENDEDOR", ...changes }))]) {
    session = denied;
    assert.equal(await mount(), null);
  }
});
