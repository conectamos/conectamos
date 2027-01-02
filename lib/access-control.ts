export function normalizarRolNombre(valor: unknown) {
  return String(valor || "").trim().toUpperCase();
}

export function normalizarPerfilTipo(valor: unknown) {
  return String(valor || "").trim().toUpperCase();
}

/** Financial CIERRE access is independent of the daily cash closing. A selected
 * restricted profile never inherits access from an underlying ADMIN account. */
export function puedeAccederCierre(user: { rolNombre?: unknown; perfilTipo?: unknown } | null | undefined) {
  if (!user) return false;
  const restricted = ["VENDEDOR", "SUPERVISOR", "SUPERVISOR_TIENDA"];
  return !restricted.includes(normalizarRolNombre(user.rolNombre))
    && !restricted.includes(normalizarPerfilTipo(user.perfilTipo));
}

export function esRolAdmin(rolNombre: unknown) {
  return normalizarRolNombre(rolNombre) === "ADMIN";
}

export function esRolAuditor(rolNombre: unknown) {
  return normalizarRolNombre(rolNombre) === "AUDITOR";
}

export function esRolBodega(rolNombre: unknown) {
  return normalizarRolNombre(rolNombre) === "BODEGA";
}

export function esSedeBodegaPrincipal(nombre: unknown) {
  return String(nombre || "").trim().replace(/\s+/g, " ").toUpperCase() === "BODEGA PRINCIPAL";
}

export function esRolAdministrativo(rolNombre: unknown) {
  return esRolAdmin(rolNombre) || esRolAuditor(rolNombre);
}

export function puedeGestionarBodegaPrincipal(rolNombre: unknown) {
  return esRolAdministrativo(rolNombre) || esRolBodega(rolNombre);
}

export function puedeEliminarRegistros(rolNombre: unknown) {
  return esRolAdmin(rolNombre);
}

export function esPerfilAdministrador(perfilTipo: unknown) {
  return normalizarPerfilTipo(perfilTipo) === "ADMINISTRADOR";
}

export function esAdministradorCentral(user: { rolNombre?: unknown; perfilTipo?: unknown } | null | undefined) {
  return Boolean(user && esRolAdmin(user.rolNombre) &&
    (!normalizarPerfilTipo(user.perfilTipo) || esPerfilAdministrador(user.perfilTipo)));
}

export function esPerfilAuditor(perfilTipo: unknown) {
  return normalizarPerfilTipo(perfilTipo) === "AUDITOR";
}

export function puedeConsultarIva(user: { rolNombre?: unknown; perfilTipo?: unknown } | null | undefined) {
  return Boolean(user && (esAdministradorCentral(user) ||
    (esRolAuditor(user.rolNombre) && (!normalizarPerfilTipo(user.perfilTipo) || esPerfilAuditor(user.perfilTipo)))));
}

export function esPerfilBodega(perfilTipo: unknown) {
  return normalizarPerfilTipo(perfilTipo) === "BODEGA";
}

export function esPerfilAdministrativo(perfilTipo: unknown) {
  return esPerfilAdministrador(perfilTipo) || esPerfilAuditor(perfilTipo);
}

export function esPerfilSupervisor(perfilTipo: unknown) {
  return normalizarPerfilTipo(perfilTipo) === "SUPERVISOR_TIENDA";
}

export function esSesionSupervisor(session: { rolNombre?: unknown; perfilTipo?: unknown }) {
  return esPerfilSupervisor(session.perfilTipo) || normalizarRolNombre(session.rolNombre) === "SUPERVISOR";
}

export function esPerfilFacturador(perfilTipo: unknown) {
  return normalizarPerfilTipo(perfilTipo) === "FACTURADOR";
}

export function esPerfilApoyoOperativo(perfilTipo: unknown) {
  return normalizarPerfilTipo(perfilTipo) === "APOYO_OPERATIVO";
}

export function esPerfilVendedor(perfilTipo: unknown) {
  return normalizarPerfilTipo(perfilTipo) === "VENDEDOR";
}

export function esPerfilRegistroVenta(perfilTipo: unknown) {
  return esPerfilVendedor(perfilTipo) || esPerfilApoyoOperativo(perfilTipo);
}

export function puedeAccederModulosOperativos(perfilTipo: unknown) {
  return !esPerfilRegistroVenta(perfilTipo) && !esPerfilFacturador(perfilTipo);
}

export function puedeAccederPanelVendedor(
  perfilTipo: unknown,
  rolNombre: unknown
) {
  return (
    esPerfilRegistroVenta(perfilTipo) ||
    esPerfilSupervisor(perfilTipo) ||
    esPerfilAdministrativo(perfilTipo) ||
    esRolAdministrativo(rolNombre)
  );
}

export function puedeAccederPanelFacturador(
  perfilTipo: unknown,
  rolNombre: unknown
) {
  return (
    esPerfilFacturador(perfilTipo) ||
    esPerfilAdministrativo(perfilTipo) ||
    esRolAdministrativo(rolNombre)
  );
}

export function puedeConsultarReporteSiigo(
  rolNombre: unknown,
  perfilTipo: unknown,
  perfilNombre?: unknown
) {
  const perfilNombreNormalizado = String(perfilNombre || "")
    .trim()
    .toUpperCase();

  return (
    esRolAdministrativo(rolNombre) ||
    esPerfilAdministrativo(perfilTipo) ||
    perfilNombreNormalizado.includes("CONTABILIDAD")
  );
}

export function puedeGestionarProveedores(
  perfilTipo: unknown,
  rolNombre: unknown
) {
  return (
    esRolAdministrativo(rolNombre) ||
    esPerfilAdministrativo(perfilTipo) ||
    esPerfilSupervisor(perfilTipo) ||
    normalizarRolNombre(rolNombre) === "SUPERVISOR"
  );
}
