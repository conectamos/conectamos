import { esAdministradorCentral, esPerfilAuditor, esRolAuditor, normalizarPerfilTipo } from "@/lib/access-control";
import { BODEGA_IPHONE_PATH } from "@/lib/bodega-iphone-domain";

type IphoneSession = { perfilTipo?: unknown; perfilId?: number | null; rolNombre?: unknown };

export function puedeGestionarBodegaIphone(session: IphoneSession | null | undefined) {
  if (!session) return false;
  const profile = normalizarPerfilTipo(session.perfilTipo);
  if (profile) {
    return typeof session.perfilId === "number" && Number.isSafeInteger(session.perfilId) && session.perfilId > 0 &&
      (esAdministradorCentral(session) || (esRolAuditor(session.rolNombre) && esPerfilAuditor(profile)));
  }
  return session.perfilId == null && (esAdministradorCentral(session) || esRolAuditor(session.rolNombre));
}

export const bodegaIphoneNavigation = { href: BODEGA_IPHONE_PATH, icon: "inventory", label: "Bodega iPhone" } as const;
