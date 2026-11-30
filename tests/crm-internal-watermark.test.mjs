import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { hookProbe, ROOT } from "./helpers/crm-ui-harness.mjs";

const workspace = "app/dashboard/crm/mensajes";

test("la marca muestra el perfil del visor y cambia de fecha a medianoche en Bogotá", () => {
  let instant = "2026-11-30T04:59:59Z";
  class FrozenDate extends Date {
    constructor() { super(instant); }
  }
  const probe = hookProbe(`${workspace}/thread-watermark.tsx`, {
    profileName: "Perfil de prueba",
    active: true,
  }, {}, { Date: FrozenDate });
  const current = () => probe.tree().props.children[0].props.children.map(label => label.props.children);
  assert.deepEqual(current(), ["Perfil de prueba", "29/11/2026"]);
  assert.equal(probe.tree().props["aria-hidden"], "true");
  instant = "2026-11-30T05:00:00Z";
  assert.deepEqual(current(), ["Perfil de prueba", "30/11/2026"]);
  probe.updateProps({ profileName: "Otra sesión", active: false });
  assert.deepEqual(current(), ["Otra sesión", "30/11/2026"]);
});

test("la superposición cubre el historial sin interceptar controles", () => {
  const css = readFileSync(join(ROOT, workspace, "thread-watermark.module.css"), "utf8");
  const thread = readFileSync(join(ROOT, workspace, "private-workspace.tsx"), "utf8");
  assert.match(css, /pointer-events:\s*none/);
  assert.match(css, /user-select:\s*none/);
  assert.match(thread, /<ThreadWatermark profileName=\{actor\.name\}/);
});
