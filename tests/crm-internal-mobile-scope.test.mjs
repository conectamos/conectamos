import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import test from "node:test";
import { compile } from "./helpers/crm-ui-harness.mjs";

const session = compile("lib/session.ts", { "node:crypto": crypto }, {
  process: { env: { SESSION_SECRET: "fixture-secret", NODE_ENV: "production" } },
});

test("the mobile chat cookie cannot pass standard or pending login validation", () => {
  const sessionKey = crypto.randomUUID();
  const expiration = new Date(Date.now() + session.CRM_INTERNAL_MOBILE_MAX_AGE * 1000);
  const token = session.createCrmInternalMobileToken(2, 10, sessionKey, expiration);
  assert.deepEqual(session.verifyCrmInternalMobileToken(token), {
    scope: "crm-internal-mobile", userId: 2, profileId: 10, sessionKey, exp: Math.floor(expiration.getTime() / 1000),
  });
  for (const validate of [session.verifySessionToken, session.verifyPendingProfileToken, session.verifyPendingPinChangeToken]) {
    assert.equal(validate(token), null);
  }
  assert.equal(session.verifyCrmInternalMobileToken(session.createSessionToken(2, 10, sessionKey)), null);
  assert.equal(session.verifyCrmInternalMobileToken(session.createPendingProfileToken(2, true)), null);
  assert.equal(session.verifyCrmInternalMobileToken(session.createCrmInternalMobileToken(2, 10, sessionKey, new Date(0))), null);
  assert.deepEqual(session.getCrmInternalMobileCookieOptions(), {
    httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 31_536_000,
  });
});
