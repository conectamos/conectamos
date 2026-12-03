import { getSessionUser } from "@/lib/auth";
import { esAdministradorCentral, esPerfilAuditor, esRolAuditor, normalizarPerfilTipo } from "@/lib/access-control";
import { CRM_STAGES, type CrmActor, type CrmAssignmentPolicyInput, type CrmFilters, type CrmMutation, type CrmPublicActor } from "./crm-types";

export class CrmError extends Error {
  constructor(message: string, public status = 400, public code = "INVALID_INPUT") { super(message); this.name = "CrmError"; }
}
type Session = { id: number; perfilId?: number | null; perfilTipo?: unknown; rolNombre?: unknown; activo?: boolean;
  sedeId: number; sessionKey?: string | null; nombre?: string | null; perfilNombre?: string | null };
export type CrmAccessRole = "admin" | "auditor" | "advisor";
export type CrmAccessActor = CrmActor & { role: CrmAccessRole };
export type CrmPublicAccessActor = CrmPublicActor & { role: CrmAccessRole; canManageAdvisors: boolean; canManageQuickReplies: boolean };
export const CRM_CONVERSION_WINDOW_DAYS = 30;
export const CRM_REPLY_LEASE_MS = 120_000;

export function crmDeliveryFailure(code: string | null): string {
  switch (code) {
    case "META_ACCOUNT_RATE_LIMIT":
    case "META_RATE_LIMIT":
      return "WhatsApp limitó temporalmente la conexión. Conserva tu borrador y vuelve a intentar en unos minutos.";
    case "LEASE_EXPIRED_BEFORE_SEND":
    case "ABANDONED_BEFORE_SEND":
      return "El intento venció antes de enviarse a WhatsApp. Puedes preparar el mensaje de nuevo.";
    case "VERSION_CONFLICT":
      return "El chat cambió antes del envío. Actualiza la conversación y vuelve a intentar.";
    case "WINDOW_CLOSED":
    case "SERVICE_WINDOW_CLOSED":
      return "La conversación ya no permite este envío. Revisa su estado y la ventana de respuesta.";
    case "META_UNAVAILABLE":
    case "META_TIMEOUT":
    case "META_UPSTREAM_UNAVAILABLE":
    case "META_TEMPORARILY_UNAVAILABLE":
      return "La conexión con WhatsApp falló antes de confirmar el envío. Consulta el historial antes de reintentar.";
    case "META_PERMISSION_REQUIRED":
      return "WhatsApp rechazó los permisos de la conexión. Informa a administración.";
    default:
      return "WhatsApp no completó este envío.";
  }
}
/** CRM-only permission: a selected profile always takes precedence over its base login. */
export function canManageCrm(session: Session | null | undefined): boolean {
  if (!session || session.activo === false) return false;
  const profile = normalizarPerfilTipo(session.perfilTipo);
  if (profile ? !Number.isSafeInteger(session.perfilId) || Number(session.perfilId) < 1 : session.perfilId != null) return false;
  return esAdministradorCentral(session) || (esRolAuditor(session.rolNombre) && (!profile || esPerfilAuditor(profile)));
}
export function canAccessCrm(session: Session | null | undefined): boolean {
  if (!session || session.activo === false) return false;
  if (canManageCrm(session)) return true;
  return String(session.perfilTipo || "").trim().toUpperCase() === "VENDEDOR" && Number.isSafeInteger(session.perfilId) && Number(session.perfilId) > 0;
}
export function crmActor(session: Session | null | undefined): CrmAccessActor {
  if (!session) throw new CrmError("No autenticado.", 401, "UNAUTHENTICATED");
  if (!canAccessCrm(session) || !session.sessionKey || !Number.isSafeInteger(session.id) || session.id < 1 || !Number.isSafeInteger(session.sedeId) || session.sedeId < 1) {
    throw new CrmError("Este perfil no tiene acceso al CRM.", 403, "FORBIDDEN");
  }
  const central = canManageCrm(session), profileId = session.perfilId ?? null;
  const role: CrmAccessRole = esAdministradorCentral(session) ? "admin" : central ? "auditor" : "advisor";
  return { userId: session.id, profileId, key: profileId ? `profile:${profileId}` : `admin:${session.id}`,
    name: session.perfilNombre || session.nombre || "Usuario", central, role, sedeId: session.sedeId, sessionKey: session.sessionKey };
}
export async function getCrmAccess(): Promise<CrmAccessActor> { return crmActor(await getSessionUser()); }
export function assertCrmAdministrator(actor: CrmAccessActor): void {
  if (actor.role !== "admin") throw new CrmError("Solo el administrador puede realizar esta operación.", 403, "FORBIDDEN");
}
export function assertCrmTeamManager(actor: CrmAccessActor): void {
  if (!actor.central || !["admin", "auditor"].includes(actor.role)) throw new CrmError("Solo administración o auditoría pueden gestionar el equipo CRM.",403,"FORBIDDEN");
}
export function publicCrmActor(actor: CrmActor, verifiedRole?: CrmAccessRole): CrmPublicAccessActor {
  const candidate = (actor as Partial<CrmAccessActor>).role;
  const role = verifiedRole ?? (candidate === "admin" || candidate === "auditor" ? candidate : "advisor");
  const { userId, profileId, key, name, central, sedeId } = actor;
  return { userId, profileId, key, name, central, sedeId, role, canManageAdvisors: role === "admin" || role === "auditor", canManageQuickReplies: role === "admin" };
}
export function assertCrmActor(actor: CrmActor) {
  if (!actor || !Number.isSafeInteger(actor.userId) || actor.userId < 1 || !Number.isSafeInteger(actor.sedeId) || actor.sedeId < 1 || !actor.sessionKey ||
    actor.key !== (actor.profileId ? `profile:${actor.profileId}` : `admin:${actor.userId}`) || (!actor.central && !actor.profileId)) throw new CrmError("Perfil no autorizado.",403,"FORBIDDEN");
}
export function crmUuid(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value)) throw new CrmError("Identificador inválido.");
  return value.toLowerCase();
}
export function parseCrmAssignmentPolicy(input: unknown): CrmAssignmentPolicyInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CrmError("Configuración de asignación inválida.");
  const body = input as Record<string,unknown>;
  if (Object.keys(body).some(key=>!['mode','version','requestId'].includes(key)) || body.mode!=='manual'&&body.mode!=='automatic' || !Number.isSafeInteger(body.version) || Number(body.version)<1) throw new CrmError("Configuración de asignación inválida.");
  return {mode:body.mode as CrmAssignmentPolicyInput['mode'],version:Number(body.version),requestId:crmUuid(body.requestId)};
}
export function crmText(value: unknown, max = 4096, optional = false): string {
  if (optional && (value === undefined || value === null)) return "";
  if (typeof value !== "string" || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || (!optional && !value.trim())) throw new CrmError("Texto inválido o demasiado largo.");
  return value.trim();
}
export function crmCustomerName(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new CrmError("El nombre del cliente debe tener entre 1 y 160 caracteres.");
  const name = value.normalize("NFC").replace(/\p{White_Space}+/gu," ").replace(/[\p{Cc}\p{Cs}]/gu,"").replace(/ +/g," ").trim();
  if (!name || name.length > 160 || !name.replace(/\p{Cf}/gu,"").trim()) throw new CrmError("El nombre del cliente debe tener entre 1 y 160 caracteres.");
  return name;
}
/** Tags are catalog labels or existing historical values. Validate without
 * rewriting their spelling, whitespace or case into a different label. */
export function crmTag(value: unknown): string {
  crmText(value,Infinity);
  return value as string;
}
function positiveId(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw new CrmError("Perfil inválido."); return Number(value);
}
export function parseCrmFilters(params: URLSearchParams): CrmFilters {
  const keys = ["search","filter","page","assigneeProfileId","stage","tag","section"];
  for (const key of params.keys()) if (!keys.includes(key) || params.getAll(key).length > 1) throw new CrmError("Filtro inválido.");
  const filter = params.get("filter") || "all", page = Number(params.get("page") || 1), stage = params.get("stage"), profile = params.get("assigneeProfileId"), section = params.get("section");
  if (!["all","mine","pending","open","closed","unassigned","unanswered","unread","attended"].includes(filter) || !Number.isSafeInteger(page) || page < 1 || page > 100000 || stage && !Object.hasOwn(CRM_STAGES,stage)) throw new CrmError("Filtro inválido.");
  if (section !== null && section !== "active" && section !== "closed") throw new CrmError("Sección de conversaciones inválida.");
  return { search: crmText(params.get("search"),120,true), filter: filter as CrmFilters["filter"], page,
    ...(profile ? { assigneeProfileId: positiveId(Number(profile)) } : {}), ...(stage ? { stage: stage as CrmFilters["stage"] } : {}),
    ...(params.get("tag") ? { tag: crmTag(params.get("tag")) } : {}), ...(section ? { section } : {}) };
}
export function parseCrmMutation(input: unknown): CrmMutation {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new CrmError("Solicitud inválida.");
  const b = input as Record<string, unknown>, action = b.action;
  const fields: Record<string,string[]> = { assign:["profileId"], status:["status"], stage:["stage"], rename:["name"], note:["text"], tags:["tags"], task:["text","dueAt"], complete_task:["taskId"] };
  if (typeof action !== "string" || !Object.hasOwn(fields,action) || Object.keys(b).some(k=>!["action","version","requestId",...fields[action]].includes(k)) || !Number.isSafeInteger(b.version) || Number(b.version)<1) throw new CrmError("Solicitud inválida.");
  const result: CrmMutation = {action: action as CrmMutation["action"],version:Number(b.version),requestId:crmUuid(b.requestId)};
  if (action === "assign") result.profileId = b.profileId === null ? null : positiveId(b.profileId);
  if (action === "status") { if (!["pending","open","closed"].includes(String(b.status))) throw new CrmError("Estado inválido."); result.status = b.status as CrmMutation["status"]; }
  if (action === "stage") { if (typeof b.stage !== "string" || !Object.hasOwn(CRM_STAGES,b.stage)) throw new CrmError("Etapa comercial inválida."); result.stage = b.stage as CrmMutation["stage"]; }
  if (action === "rename") result.name = crmCustomerName(b.name);
  if (action === "note" || action === "task") result.text=crmText(b.text, action === "task" ? 240 : 4000);
  // Canonical financial names are TEXT without a catalog length limit. The HTTP
  // JSON reader bounds total bytes; additions are checked against catalog rows.
  if (action === "tags") { if (!Array.isArray(b.tags) || b.tags.length>15) throw new CrmError("Máximo 15 etiquetas."); result.tags=[...new Set(b.tags.map(crmTag))]; }
  if (action === "task") {
    if (b.dueAt != null && (typeof b.dueAt !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(b.dueAt) || !Number.isFinite(Date.parse(b.dueAt)) || new Date(`${b.dueAt.slice(0,10)}T00:00:00Z`).toISOString().slice(0,10)!==b.dueAt.slice(0,10))) throw new CrmError("La fecha de tarea debe ser ISO con zona horaria explícita.");
    result.dueAt=b.dueAt ? new Date(String(b.dueAt)).toISOString() : null;
  }
  if (action === "complete_task") result.taskId=crmUuid(b.taskId);
  return result;
}
