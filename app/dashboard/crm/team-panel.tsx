"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CrmAdvisor, CrmAdvisorCandidate, CrmAssignmentMode, CrmAssignmentPolicy, CrmAssignmentPolicyInput } from "@/lib/crm-types";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

type Props = { team: CrmAdvisor[]; candidates: CrmAdvisorCandidate[]; canManage: boolean; busy: boolean; ready: boolean; loading: boolean;
  assignmentPolicy?: CrmAssignmentPolicy; canManagePolicy?: boolean; saveAssignmentPolicy?: (input: CrmAssignmentPolicyInput) => Promise<void>;
  assignPendingCampaigns?: () => Promise<void>;
  setMembership: (profileId: number, enabled: boolean) => Promise<boolean>; openInbox: (profileId: number) => void; children?: ReactNode };
function responseTime(seconds: number | null) { return seconds === null ? "Sin datos" : seconds < 60 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`; }
function compareConversion(a: CrmAdvisor, b: CrmAdvisor) { return b.conversion - a.conversion || b.sales - a.sales || a.name.localeCompare(b.name, "es-CO", { sensitivity: "base" }) || a.profileId - b.profileId; }

export default function TeamPanel({ team, candidates, canManage, busy, ready, loading, assignmentPolicy, canManagePolicy, saveAssignmentPolicy, assignPendingCampaigns, setMembership, openInbox, children }: Props) {
  const [candidateId, setCandidateId] = useState(""), [removing, setRemoving] = useState<CrmAdvisor | null>(null);
  const [assigningCampaigns, setAssigningCampaigns] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const candidate = candidates.find(item => String(item.profileId) === candidateId);
  const ranking = [...team.filter(item => item.attended > 0).sort(compareConversion), ...team.filter(item => item.attended <= 0).sort((a, b) => a.name.localeCompare(b.name, "es-CO", { sensitivity: "base" }) || a.profileId - b.profileId)];
  useEffect(() => {
    if (!removing || !dialog.current) return;
    const element = dialog.current, previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => { if (element.open) element.close(); if (previous?.isConnected) previous.focus(); };
  }, [removing]);
  async function add() { if (canManage && candidate && !busy && ready && await setMembership(candidate.profileId, true)) setCandidateId(""); }
  async function remove() { if (canManage && removing && !busy && ready && await setMembership(removing.profileId, false)) setRemoving(null); }
  async function distributeCampaigns() {
    if (!canManage || !assignPendingCampaigns || assignmentPolicy?.mode !== "automatic" || busy || !ready || assigningCampaigns) return;
    setAssigningCampaigns(true);
    try { await assignPendingCampaigns(); }
    finally { setAssigningCampaigns(false); }
  }
  return <section className={styles.teamPanel} aria-label="Equipo del CRM y asignación">
    <div className={styles.sectionTitle}><h2>Asesores del CRM</h2><p>{assignmentPolicy?.mode === "automatic" ? "Los chats nuevos se reparten por turnos cuando llegan de campañas activas de Meta. Se prioriza a los asesores conectados y disponibles. Si ninguno puede recibir, el reparto continúa entre los asesores desconectados que estén habilitados. Si no hay asesores elegibles, los chats quedan pendientes." : "Los chats nuevos quedan pendientes hasta que administración o auditoría los asigne."} Administración y auditoría pueden asignar o reasignar manualmente en ambos modos.</p></div>
    <p className={styles.teamPresenceHelp}><strong>Conexión y disponibilidad.</strong> Conectado indica actividad reciente dentro del CRM con una sesión vigente. Para figurar Disponible, el asesor debe abrir su CRM y activar Disponible. Agregarlo al equipo no inicia su sesión. Puedes asignarle chats manualmente aunque esté desconectado o no disponible.</p>
    {canManage && <form className={styles.addAdvisor} onSubmit={event => { event.preventDefault(); void add(); }}>
      <label>Agregar asesor al CRM<select value={candidateId} disabled={busy || !ready || !candidates.length} onChange={event => setCandidateId(event.target.value)}><option value="">Seleccionar asesor</option>{candidates.map(item => <option key={item.profileId} value={item.profileId}>{item.name}</option>)}</select></label>
      <Button type="submit" disabled={busy || !ready || !candidate}>Agregar asesor</Button>
      {!loading && ready && !candidates.length && <p className={styles.muted}>No hay otros perfiles de asesor elegibles para agregar.</p>}
    </form>}
    {assignmentPolicy && <AssignmentPolicy policy={assignmentPolicy} canManage={Boolean(canManagePolicy)} disabled={busy || !ready} save={saveAssignmentPolicy} />}
    {canManage && assignPendingCampaigns && assignmentPolicy && <div className={styles.addAdvisor}>
      <Button variant="secondary" disabled={busy || !ready || assigningCampaigns || assignmentPolicy.mode !== "automatic"} aria-describedby="crm-campaign-assignment-help" onClick={() => void distributeCampaigns()}>{assigningCampaigns ? "Repartiendo…" : "Repartir pendientes de campañas"}</Button>
      <p id="crm-campaign-assignment-help" className={styles.muted}>{assignmentPolicy.mode === "automatic" ? "Reparte los chats sin asesor con una referencia de una campaña activa de Meta." : "Activa el modo automático para repartir los chats pendientes de campañas activas."}</p>
    </div>}
    {loading && !ready ? <p role="status">Cargando equipo…</p> : !team.length ? <p className={styles.empty}>Todavía no hay asesores incorporados al CRM.{canManage ? " Agrega un asesor para poder asignarle conversaciones." : " Administración o auditoría puede incorporar asesores al equipo."}</p> : <>
      <div className={styles.teamRankingHeading}><h3 id="crm-team-ranking-title">Ranking de conversión · 30 días</h3><p>Ordenado por conversión; los empates se resuelven por ventas y luego por nombre. Sin clientes atendidos no se asigna posición.</p></div>
      <div className={styles.tableScroll}><table aria-labelledby="crm-team-ranking-title"><thead><tr><th>Posición</th><th>Asesor</th><th>Conexión</th><th>Disponibilidad</th><th>Asignados</th><th>Atendidos · 30 días</th><th>Ventas · 30 días</th><th>Conversión · 30 días</th><th>Respuesta</th><th>Acciones</th></tr></thead><tbody>{ranking.map((item, index) => <tr key={item.profileId}>
        <td>{item.attended > 0 ? <span className={styles.rankingPosition} data-leading={index === 0 || undefined} aria-label={`Posición ${index + 1}`}>{index + 1}</span> : <span className={styles.muted}>Sin posición</span>}</td>
        <th scope="row">{item.name}{!item.active && <small>Perfil inactivo · no asignable</small>}</th><td><span className={styles.status}>{item.online ? "Conectado" : "Desconectado"}</span></td><td>{item.available ? "Disponible" : "No disponible"}</td><td>{item.assigned}</td><td>{item.attended}</td><td>{item.sales}</td><td>{item.attended > 0 ? `${item.conversion.toLocaleString("es-CO", { maximumFractionDigits: 1 })}%` : "Sin datos"}</td><td>{responseTime(item.averageResponseSeconds)}</td><td><div className={styles.rowActions}><Button variant="ghost" onClick={() => openInbox(item.profileId)}>Ver bandeja</Button>{canManage && <Button variant="secondary" className={styles.removeAdvisor} disabled={busy || !ready} onClick={() => setRemoving(item)}>Retirar</Button>}</div></td>
      </tr>)}</tbody></table></div>
    </>}
    <p className={styles.teamMetricsHelp}>Atendidos cuenta clientes únicos con respuesta confirmada en los últimos 30 días; ventas y conversión utilizan ese mismo grupo. La venta se atribuye al asesor responsable al registrarla. Asignados muestra la cartera actual; sin muestras de respuesta se indica «Sin datos».</p>
    {children}
    {removing && <dialog ref={dialog} className={styles.teamDialog} aria-labelledby="crm-remove-advisor-title" aria-describedby="crm-remove-advisor-effect" onCancel={event => { event.preventDefault(); if (!busy) setRemoving(null); }}><div className={styles.teamDialogBody}><h2 id="crm-remove-advisor-title">Retirar a {removing.name} del CRM</h2><p>{removing.assigned} {removing.assigned === 1 ? "cliente asignado actualmente" : "clientes asignados actualmente"}.</p><p id="crm-remove-advisor-effect">Sus conversaciones abiertas quedarán pendientes para que administración o auditoría las reasigne. Las conversaciones cerradas conservarán su responsable y el historial.</p><p>No se eliminarán su usuario, perfil ni mensajes.</p><div className={styles.teamDialogActions}><Button variant="secondary" disabled={busy} onClick={() => setRemoving(null)}>Cancelar</Button><Button disabled={busy || !ready || !canManage} onClick={() => void remove()}>{busy ? "Retirando…" : "Confirmar retiro"}</Button></div></div></dialog>}
  </section>;
}

export function AssignmentPolicy({ policy, canManage, disabled, save }: { policy: CrmAssignmentPolicy; canManage: boolean; disabled: boolean; save?: (input: CrmAssignmentPolicyInput) => Promise<void> }) {
  const [mode, setMode] = useState<CrmAssignmentMode>(policy.mode), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const intent = useRef<CrmAssignmentPolicyInput | null>(null);
  useEffect(() => { setMode(policy.mode); }, [policy.mode, policy.version]);
  async function submit() {
    if (!canManage || disabled || saving || !save || mode === policy.mode) return;
    if (!intent.current || intent.current.mode !== mode || intent.current.version !== policy.version) intent.current = { mode, version: policy.version, requestId: crypto.randomUUID() };
    setSaving(true); setError("");
    try { await save(intent.current); intent.current = null; }
    catch (failure) { setError(failure instanceof Error ? failure.message : "No fue posible guardar la política de asignación."); }
    finally { setSaving(false); }
  }
  return <div>
    <h3>Asignación de conversaciones</h3>
    <p>Modo actual: <strong>{policy.mode === "automatic" ? "Automático por turnos" : "Manual"}</strong>.</p>
    <p className={styles.teamPresenceHelp}>Si una conversación recibe una referencia nueva de una campaña activa y nunca ha tenido asesor, puede entrar al reparto automático. El reparto requiere un perfil activo y habilitado en Equipo con una sede autorizada. Los asesores conectados reciben chats automáticamente cuando marcan Disponible.</p>
    {canManage && <form className={styles.addAdvisor} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label>Modo de asignación<select value={mode} disabled={disabled || saving} onChange={event => setMode(event.target.value as CrmAssignmentMode)}><option value="manual">Manual</option><option value="automatic">Automático por turnos</option></select></label>
      <Button type="submit" disabled={disabled || saving || mode === policy.mode || !save}>{saving ? "Guardando…" : "Guardar modo"}</Button>
    </form>}
    {!canManage && <p className={styles.muted}>Sólo administración puede cambiar el modo de asignación.</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
