import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "session";
export const PENDING_PROFILE_COOKIE_NAME = "pending_profile_session";
export const PENDING_PIN_CHANGE_COOKIE_NAME = "pending_profile_pin_change";
export const CRM_INTERNAL_MOBILE_COOKIE_NAME = "crm_internal_mobile";
export const CRM_INTERNAL_MOBILE_MAX_AGE = 60 * 60 * 24 * 365;
export const CRM_INTERNAL_MOBILE_PENDING_MAX_AGE = 15 * 60;
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
export const SESSION_IDLE_TIMEOUT_SECONDS = 60 * 60;

type SessionPayload = {
  exp: number;
  profileId?: number;
  sessionKey?: string;
  userId: number;
};

type PendingProfilePayload = {
  exp: number;
  userId: number;
  chatOnly?: true;
};

type PendingPinChangePayload = {
  exp: number;
  profileId: number;
  userId: number;
  chatOnly?: true;
};

type CrmInternalMobilePayload = {
  scope: "crm-internal-mobile";
  exp: number;
  profileId: number;
  userId: number;
  sessionKey: string;
};

type SignedPayload = SessionPayload | PendingProfilePayload | PendingPinChangePayload | CrmInternalMobilePayload;

function getSessionSecret() {
  const secret =
    process.env.SESSION_SECRET ??
    process.env.AUTH_SECRET ??
    process.env.NEXTAUTH_SECRET ??
    (process.env.NODE_ENV !== "production" ? process.env.DATABASE_URL : undefined);

  if (!secret) {
    throw new Error("SESSION_SECRET no configurado");
  }

  return secret;
}

function base64UrlEncode(value: string) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function base64UrlDecode(value: string) {
  return Buffer.from(value, "base64url").toString("utf8");
}

function sign(value: string) {
  return createHmac("sha256", getSessionSecret()).update(value).digest("base64url");
}

function createSignedToken(
  payload: SignedPayload
) {
  const serializedPayload = JSON.stringify(payload);
  const encodedPayload = base64UrlEncode(serializedPayload);

  return `${encodedPayload}.${sign(encodedPayload)}`;
}

export function createOpaqueSessionKey() {
  return randomUUID();
}

export function createSessionToken(
  userId: number,
  profileId?: number | null,
  sessionKey?: string | null
) {
  const payload: SessionPayload = {
    userId,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS,
    ...(profileId ? { profileId } : {}),
    ...(sessionKey ? { sessionKey } : {}),
  };

  return createSignedToken(payload);
}

export function createPendingProfileToken(userId: number, chatOnly = false) {
  const payload: PendingProfilePayload = {
    userId,
    exp: Math.floor(Date.now() / 1000) + (chatOnly ? CRM_INTERNAL_MOBILE_PENDING_MAX_AGE : SESSION_MAX_AGE_SECONDS),
    ...(chatOnly ? { chatOnly: true } : {}),
  };

  return createSignedToken(payload);
}

export function createPendingPinChangeToken(userId: number, profileId: number, chatOnly = false) {
  const payload: PendingPinChangePayload = {
    userId,
    profileId,
    exp: Math.floor(Date.now() / 1000) + (chatOnly ? CRM_INTERNAL_MOBILE_PENDING_MAX_AGE : SESSION_MAX_AGE_SECONDS),
    ...(chatOnly ? { chatOnly: true } : {}),
  };

  return createSignedToken(payload);
}

function verifySignedToken(token?: string | null) {
  if (!token) {
    return null;
  }

  const [encodedPayload, signature] = token.split(".");

  if (!encodedPayload || !signature) {
    return null;
  }

  const expectedSignature = sign(encodedPayload);
  const expectedBuffer = Buffer.from(expectedSignature, "utf8");
  const signatureBuffer = Buffer.from(signature, "utf8");

  if (expectedBuffer.length !== signatureBuffer.length) {
    return null;
  }

  if (!timingSafeEqual(expectedBuffer, signatureBuffer)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload)) as SignedPayload;

    if (!payload?.userId || !payload?.exp) {
      return null;
    }

    if (payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

export function verifySessionToken(token?: string | null) {
  const payload = verifySignedToken(token);

  if (!payload || "scope" in payload || "chatOnly" in payload) {
    return null;
  }

  return payload as SessionPayload;
}

export function verifyPendingProfileToken(token?: string | null) {
  const payload = verifySignedToken(token);

  if (!payload || "scope" in payload || "profileId" in payload || "sessionKey" in payload) {
    return null;
  }

  return payload as PendingProfilePayload;
}

export function verifyPendingPinChangeToken(token?: string | null) {
  const payload = verifySignedToken(token);

  if (!payload || "scope" in payload || !("profileId" in payload) || "sessionKey" in payload) {
    return null;
  }

  return payload as PendingPinChangePayload;
}

export function createCrmInternalMobileToken(userId: number, profileId: number, sessionKey: string, expiresAt: Date) {
  return createSignedToken({ scope: "crm-internal-mobile", userId, profileId, sessionKey, exp: Math.floor(expiresAt.getTime() / 1000) });
}

export function verifyCrmInternalMobileToken(token?: string | null): CrmInternalMobilePayload | null {
  const payload = verifySignedToken(token);
  if (!payload || !("scope" in payload) || payload.scope !== "crm-internal-mobile"
    || !("profileId" in payload) || typeof payload.profileId !== "number" || !Number.isSafeInteger(payload.profileId) || payload.profileId < 1
    || !("sessionKey" in payload) || typeof payload.sessionKey !== "string"
    || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(payload.sessionKey)) return null;
  const { exp, userId, profileId, sessionKey } = payload;
  return { scope: "crm-internal-mobile", exp, userId, profileId, sessionKey };
}

export function getCrmInternalMobileCookieOptions() {
  return { ...getSessionCookieOptions(), maxAge: CRM_INTERNAL_MOBILE_MAX_AGE };
}

export function getSessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}
