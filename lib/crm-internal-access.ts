import "server-only";
import { normalizarPerfilTipo } from "@/lib/access-control";
import { getSessionUser } from "@/lib/auth";
import { CrmError } from "./crm-core";
import type { CrmInternalActor, CrmInternalRole } from "./crm-internal-types";

const profileRoles = {
  ADMINISTRADOR: "admin",
  AUDITOR: "auditor",
  BODEGA: "warehouse",
  FACTURADOR: "billing",
  SUPERVISOR_TIENDA: "supervisor",
  VENDEDOR: "seller",
  APOYO_OPERATIVO: "support",
} as const satisfies Record<string, CrmInternalRole>;

export function crmInternalRole(profileType: unknown): CrmInternalRole | undefined {
  const type = normalizarPerfilTipo(profileType);
  return Object.hasOwn(profileRoles, type) ? profileRoles[type as keyof typeof profileRoles] : undefined;
}

type Session = {
  id?: number;
  activo?: boolean;
  perfilId?: number | null;
  perfilNombre?: string | null;
  perfilTipo?: unknown;
  sedeId?: number;
  sessionKey?: string | null;
};

export type CrmInternalSession = CrmInternalActor & { userId: number; sedeId: number; sessionKey: string; mobile?: true };

export function canAccessCrmInternal(session: Session | null | undefined): boolean {
  return Boolean(session && validIdentity(session) && crmInternalRole(session.perfilTipo));
}

function validIdentity(session: Session): session is Session & { id: number; perfilId: number; sedeId: number; sessionKey: string } {
  return session.activo !== false && Boolean(session.sessionKey)
    && [session.id, session.perfilId, session.sedeId].every(id => Number.isSafeInteger(id) && Number(id) > 0);
}

export function crmInternalSession(session: Session | null | undefined): CrmInternalSession {
  if (!session) throw new CrmError("No autenticado.", 401, "UNAUTHENTICATED");
  const role = crmInternalRole(session.perfilTipo);
  if (!role || !validIdentity(session)) {
    throw new CrmError("Este perfil no tiene acceso a mensajes internos.", 403, "FORBIDDEN");
  }
  return {
    profileId: session.perfilId, name: session.perfilNombre || "Usuario", role,
    userId: session.id, sedeId: session.sedeId, sessionKey: session.sessionKey,
  };
}

export async function getCrmInternalMobileSession(): Promise<CrmInternalSession> {
  const { getCrmInternalMobileIdentity } = await import("./crm-internal-mobile-session");
  return { ...crmInternalSession(await getCrmInternalMobileIdentity()), mobile: true };
}

export async function getCrmInternalSession(): Promise<CrmInternalSession> {
  return crmInternalSession(await getSessionUser());
}

export function publicCrmInternalActor(session: Session | null | undefined): CrmInternalActor {
  const { profileId, name, role } = crmInternalSession(session);
  return { profileId, name, role };
}

export async function getCrmInternalActor(): Promise<CrmInternalActor> {
  return publicCrmInternalActor(await getSessionUser());
}
