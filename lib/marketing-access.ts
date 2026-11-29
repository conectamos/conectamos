import "server-only";
import { esAdministradorCentral } from "./access-control";
import { getSessionUser } from "./auth";
import prisma from "./prisma";
import type { MarketingCapabilities } from "./marketing-types";

export type MarketingUser = NonNullable<Awaited<ReturnType<typeof getSessionUser>>>;
export type MarketingActor = { key: string; name: string; capabilities: MarketingCapabilities };
export type MarketingGrantPermissions = Omit<MarketingCapabilities, "canManageAccess">;

export class MarketingError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function marketingActorKey(userId: number, profileId: number | null) {
  return `user:${userId}:profile:${profileId ?? "none"}`;
}

export async function marketingAccessFor(user: MarketingUser | null): Promise<MarketingActor | null> {
  if (!user) return null;
  const key = marketingActorKey(user.id, user.perfilId);
  const name = user.perfilNombre || user.nombre;
  if (esAdministradorCentral(user)) {
    return { key, name, capabilities: { canDraft: true, canSync: true, canManageRules: true, canAnalyze: true, canManageAccess: true } };
  }
  // Keep the rest of the dashboard usable before the additive migration.
  try {
    const [grant] = await prisma.$queryRawUnsafe<MarketingGrantPermissions[]>(
      'SELECT "canDraft","canSync","canManageRules","canAnalyze" FROM "MarketingAccess" WHERE "actorKey" = $1',
      key,
    );
    return grant ? { key, name, capabilities: { ...grant, canManageAccess: false } } : null;
  } catch {
    return null;
  }
}

export async function getMarketingAccess() {
  const user = await getSessionUser();
  if (!user) throw new MarketingError("Inicia sesión para continuar.", 401);
  const actor = await marketingAccessFor(user);
  if (!actor) throw new MarketingError("Tu perfil no tiene acceso a MARKETING IA.", 403);
  return actor;
}

export function assertMarketingCapability(actor: MarketingActor, capability: keyof MarketingCapabilities) {
  if (!actor.capabilities[capability]) throw new MarketingError("Tu perfil no puede realizar esta acción.", 403);
}
