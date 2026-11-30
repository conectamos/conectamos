import type { NextResponse } from "next/server";
import { assertCrmOrigin, crmHttpError } from "@/lib/crm-http";
import { CRM_INTERNAL_MOBILE_PENDING_MAX_AGE, getSessionCookieOptions, PENDING_PIN_CHANGE_COOKIE_NAME, PENDING_PROFILE_COOKIE_NAME } from "@/lib/session";

export function pendingLoginCookies(chatOnly: boolean) {
  const options = getSessionCookieOptions();
  return chatOnly ? {
    profile: "crm_internal_pending_profile",
    pinChange: "crm_internal_pending_pin",
    options: { ...options, path: "/api/login/perfil", maxAge: CRM_INTERNAL_MOBILE_PENDING_MAX_AGE },
  } : { profile: PENDING_PROFILE_COOKIE_NAME, pinChange: PENDING_PIN_CHANGE_COOKIE_NAME, options };
}

export function clearPendingLoginCookies(response: NextResponse, chatOnly: boolean) {
  const { profile, pinChange, options } = pendingLoginCookies(chatOnly);
  const expired = { ...options, expires: new Date(0), maxAge: 0 };
  response.cookies.set(profile, "", expired);
  response.cookies.set(pinChange, "", expired);
}

export function crmInternalLoginOriginError(request: Request) {
  try {
    assertCrmOrigin(request);
    return null;
  } catch (error) {
    return crmHttpError(error);
  }
}
