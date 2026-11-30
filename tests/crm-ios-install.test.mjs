import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "./helpers/crm-ui-harness.mjs";

const { isStandaloneChat, requiresAppleHomeScreen } = compile("lib/crm-internal-install.ts", {});

test("Safari and Chrome on iPhone both expect the standalone app for push", () => {
  for (const browser of ["Safari/604.1", "CriOS/129.0.0 Mobile/15E148 Safari/604.1"]) {
    const iphone = { userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ${browser}`, maxTouchPoints: 5 };
    assert.equal(requiresAppleHomeScreen(iphone, false), true);
    assert.equal(requiresAppleHomeScreen(iphone, true), false);
    assert.equal(requiresAppleHomeScreen({ ...iphone, standalone: true }, false), false);
  }
});

test("standalone mode does not mistake desktop and Android tabs for iOS", () => {
  const mac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 };
  const android = { userAgent: "Mozilla/5.0 (Linux; Android 14)", maxTouchPoints: 5 };
  assert.equal(isStandaloneChat(mac, true), true);
  assert.equal(requiresAppleHomeScreen(mac, false), false);
  assert.equal(requiresAppleHomeScreen({ ...mac, maxTouchPoints: 5 }, false), true);
  assert.equal(requiresAppleHomeScreen(android, false), false);
});
