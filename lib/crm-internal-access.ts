import "server-only";
import { esPerfilSupervisor, esPerfilVendedor, normalizarRolNombre } from "@/lib/access-control";
import { getSessionUser } from "@/lib/auth";
import { CrmError } from "./crm-core";
import type { CrmInternalActor } from "./crm-internal-types";

type Session = {
  id?: number;
  activo?: boolean;
  perfilId?: number | null;
  perfilNombre?: string | null;
  perfilTipo?: unknown;
  rolNombre?: unknown;
  sedeId?: number;
  sessionKey?: string | null;
};

export type CrmInternalSession = CrmInternalActor & { userId: number; sedeId: number; sessionKey: string };

export function canAccessCrmInternal(session: Session | null | undefined): boolean {
  return Boolean(session && session.activo !== false && Number.isSafeInteger(session.perfilId) && Number(session.perfilId) > 0
    && !["BODEGA", "FACTURADOR"].includes(normalizarRolNombre(session.rolNombre))
    && (esPerfilSupervisor(session.perfilTipo) || esPerfilVendedor(session.perfilTipo)));
}

export function crmInternalSession(session: Session | null | undefined): CrmInternalSession {
  if (!session) throw new CrmError("No autenticado.", 401, "UNAUTHENTICATED");
  if (!canAccessCrmInternal(session) || !session.sessionKey || !Number.isSafeInteger(session.id) || Number(session.id) < 1
    || !Number.isSafeInteger(session.sedeId) || Number(session.sedeId) < 1) {
    throw new CrmError("Este perfil no tiene acceso a mensajes internos.", 403, "FORBIDDEN");
  }
  return {
    profileId: Number(session.perfilId), name: session.perfilNombre || "Usuario",
    role: esPerfilSupervisor(session.perfilTipo) ? "supervisor" : "seller",
    userId: Number(session.id), sedeId: Number(session.sedeId), sessionKey: session.sessionKey,
  };
}

export async function getCrmInternalSession(): Promise<CrmInternalSession> {
  return crmInternalSession(await getSessionUser());
}

export async function getCrmInternalActor(): Promise<CrmInternalActor> {
  const { profileId, name, role } = await getCrmInternalSession();
  return { profileId, name, role };
}
