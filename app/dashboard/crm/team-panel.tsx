"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CrmAdvisor, CrmAdvisorCandidate, CrmAssignmentMode, CrmAssignmentPolicy, CrmAssignmentPolicyInput } from "@/lib/crm-types";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

type Props = { team: CrmAdvisor[]; candidates: CrmAdvisorCandidate[]; canManage: boolean; busy: boolean; ready: boolean; loading: boolean;
  assignmentPolicy?: CrmAssignmentPolicy; canManagePolicy?: boolean; saveAssignmentPolicy?: (input: CrmAssignmentPolicyInput) => Promise<void>;
  assignPendingCampaigns?: () => Promise<void>; tools?: ReactNode; actionError?: string;
  setMembership: (profileId: number, enabled: boolean) => Promise<boolean>; openInbox: (profileId: number) => void; children?: ReactNode };
function responseTime(seconds: number | null) { return seconds === null ? "Sin datos" : seconds < 60 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`; }
function compareConversion(a: CrmAdvisor, b: CrmAdvisor) { return b.conversion - a.conversion || b.sales - a.sales || a.name.localeCompare(b.name, "es-CO", { sensitivity: "base" }) || a.profileId - b.profileId; }

export default function TeamPanel({ team, candidates, canManage, busy, ready, loading, assignmentPolicy, canManagePolicy, saveAssignmentPolicy, assignPendingCampaigns, setMembership, openInbox, tools, actionError, children }: Props) {
  const [candidateId, setCandidateId] = useState(""), [removing, setRemoving] = useState<CrmAdvisor | null>(null);
  const [assigningCampaigns, setAssigningCampaigns] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const candidate = candidates.find(item => String(item.profileId) === candidateId);
  const canDistribute = Boolean(canManage && assignPendingCampaigns && assignmentPolicy);
  const ranking = [...team.filter(item => item.attended > 0).sort(compareConversion), ...team.filter(item => item.attended <= 0).sort((a, b) => a.name.localeCompare(b.name, "es-CO", { sensitivity: "base" }) || a.profileId - b.profileId)];
  useEffect(() => {
    if (!removing || !dialog.current) return;
    const element = dialog.current, previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => { if (element.open) element.close(); if (previous?.isConnected) previous.focus(); };
  }, [removing]);
  async function add() { if (canManage && candidate && !busy && ready && await setMembership(candidate.profileId, true)) setCandidateId(""); }
  async function remove() {
    if (!canManage || !removing || busy || !ready) return;
    setRemoveFailed(false);
    if (await setMembership(removing.profileId, false)) setRemoving(null);
    else setRemoveFailed(true);
  }
  async function distributeCampaigns() {
    if (!canManage || !assignPendingCampaigns || assignmentPolicy?.mode !== "automatic" || busy || !ready || assigningCampaigns) return;
    setAssigningCampaigns(true);
    try { await assignPendingCampaigns(); }
    finally { setAssigningCampaigns(false); }
  }
  return <section className={styles.teamPanel} aria-labelledby="crm-team-title">
    <div className={styles.teamHeading}>
      <h1 id="crm-team-title">Asesores del CRM</h1>
      <details className={styles.teamHelp}>
        <summary>Cómo funciona</summary>
        <div className={styles.teamHelpBody}>
          <p><strong>Reparto.</strong> {assignmentPolicy?.mode === "automatic" ? "Los chats nuevos se reparten por turnos cuando llegan de campañas activas de Meta. Se prioriza a los asesores conectados y disponibles. Si ninguno puede recibir, el reparto continúa entre los asesores desconectados que estén habilitados. Si no hay asesores elegibles, los chats quedan pendientes." : "Los chats nuevos quedan pendientes hasta que administración o auditoría los asigne."} Administración y auditoría pueden asignar o reasignar manualmente en ambos modos.</p>
          <p>El reparto automático requiere un perfil activo y habilitado en el equipo con una sede autorizada. Una conversación que nunca ha tenido asesor puede entrar al reparto al recibir una referencia nueva de una campaña activa.</p>
          {canDistribute && <p id="crm-campaign-assignment-help">{assignmentPolicy?.mode === "automatic" ? "Repartir pendientes asigna los chats sin asesor con una referencia de una campaña activa de Meta." : "Activa el modo automático para repartir los chats pendientes de campañas activas."}</p>}
          {assignmentPolicy && !canManagePolicy && <p id="crm-mode-restriction">Sólo administración puede cambiar el modo de asignación.</p>}
          {canManage && !loading && ready && !candidates.length && <p id="crm-team-no-candidates">No hay otros perfiles de asesor elegibles para agregar.</p>}
          <p><strong>Conexión y disponibilidad.</strong> Conectado indica actividad reciente dentro del CRM con una sesión vigente. Para figurar Disponible, el asesor debe abrir su CRM y activar Disponible. Agregarlo al equipo no inicia su sesión. Puedes asignarle chats manualmente aunque esté desconectado o no disponible.</p>
          <p><strong>Criterios del ranking.</strong> Ordenado por conversión; los empates se resuelven por ventas y luego por nombre. Sin clientes atendidos no se asigna posición. Atendidos cuenta clientes únicos con respuesta confirmada en los últimos 30 días; ventas y conversión utilizan ese mismo grupo. La venta se atribuye al asesor responsable al registrarla. Asignados muestra la cartera actual; sin muestras de respuesta se indica «Sin datos».</p>
          {tools && <div className={styles.teamHelpTools}>{tools}</div>}
        </div>
      </details>
    </div>
    {(canManage || assignmentPolicy) && <div className={styles.teamControls}>
      {canManage && <form className={styles.teamControlGroup} onSubmit={event => { event.preventDefault(); void add(); }}>
        <label htmlFor="crm-add-advisor" className={styles.srOnly}>Seleccionar asesor</label>
        <select id="crm-add-advisor" value={candidateId} disabled={busy || !ready || !candidates.length} aria-describedby={!loading && ready && !candidates.length ? "crm-team-no-candidates" : undefined} onChange={event => setCandidateId(event.target.value)}>
          <option value="">Seleccionar asesor</option>
          {candidates.map(item => <option key={item.profileId} value={item.profileId}>{item.name}</option>)}
        </select>
        <Button type="submit" disabled={busy || !ready || !candidate}>Agregar asesor</Button>
      </form>}
      {assignmentPolicy && <AssignmentPolicy policy={assignmentPolicy} canManage={Boolean(canManagePolicy)} disabled={busy || !ready} save={saveAssignmentPolicy} />}
      {canDistribute && <div className={`${styles.teamControlGroup} ${styles.teamDistribution}`}>
        <Button variant="secondary" className={styles.teamOutline} disabled={busy || !ready || assigningCampaigns || assignmentPolicy?.mode !== "automatic"} aria-describedby="crm-campaign-assignment-help" onClick={() => void distributeCampaigns()}>
          {assigningCampaigns ? "Repartiendo…" : "Repartir pendientes"}
        </Button>
      </div>}
    </div>}
    <section className={styles.teamRanking} aria-labelledby="crm-team-ranking-title">
      <h2 id="crm-team-ranking-title">Ranking de conversión · 30 días</h2>
      {loading && !ready ? <p className={styles.teamRankingState} role="status">Cargando equipo…</p> : !team.length ? <p className={styles.teamRankingState}>Todavía no hay asesores incorporados al CRM.{canManage ? " Agrega un asesor para poder asignarle conversaciones." : " Administración o auditoría puede incorporar asesores al equipo."}</p> :
        <div className={styles.teamTableScroll} role="region" aria-labelledby="crm-team-ranking-title" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">Posición</th><th scope="col">Asesor</th><th scope="col">Conexión</th><th scope="col">Disponibilidad</th><th scope="col">Asignados</th><th scope="col">Atendidos</th><th scope="col">Ventas</th><th scope="col">Conversión</th><th scope="col">Respuesta</th><th scope="col">Acciones</th></tr></thead>
            <tbody>{ranking.map((item, index) => <tr key={item.profileId}>
              <td>{item.attended > 0 ? <span className={styles.rankingPosition} data-leading={index === 0 || undefined} aria-label={`Posición ${index + 1}`}>{index + 1}</span> : <span className={styles.muted}>Sin posición</span>}</td>
              <th scope="row">{item.name}{!item.active && <small>Perfil inactivo · no asignable</small>}</th>
              <td><span className={styles.status} data-online={item.online || undefined}>{item.online ? "Conectado" : "Desconectado"}</span></td>
              <td>{item.available ? "Disponible" : "No disponible"}</td>
              <td>{item.assigned}</td><td>{item.attended}</td><td>{item.sales}</td>
              <td>{item.attended > 0 ? `${item.conversion.toLocaleString("es-CO", { maximumFractionDigits: 1 })}%` : "Sin datos"}</td>
              <td>{responseTime(item.averageResponseSeconds)}</td>
              <td><div className={styles.rowActions}><Button variant="ghost" onClick={() => openInbox(item.profileId)}>Ver bandeja</Button>{canManage && <Button variant="secondary" className={styles.teamOutline} disabled={busy || !ready} onClick={() => { setRemoveFailed(false); setRemoving(item); }}>Retirar</Button>}</div></td>
            </tr>)}</tbody>
          </table>
        </div>}
    </section>
    {children && <details className={styles.teamExtra}><summary>Respuestas rápidas</summary>{children}</details>}
    {removing && <dialog ref={dialog} className={styles.teamDialog} aria-labelledby="crm-remove-advisor-title" aria-describedby="crm-remove-advisor-effect" onCancel={event => { event.preventDefault(); if (!busy) setRemoving(null); }}>
      <div className={styles.teamDialogBody}>
        <h2 id="crm-remove-advisor-title">Retirar a {removing.name} del CRM</h2>
        <p>{removing.assigned} {removing.assigned === 1 ? "cliente asignado actualmente" : "clientes asignados actualmente"}.</p>
        <p id="crm-remove-advisor-effect">Sus conversaciones abiertas quedarán pendientes para que administración o auditoría las reasigne. Las conversaciones cerradas conservarán su responsable y el historial.</p>
        {removeFailed && <p className={styles.errorText} role="alert">{actionError || "No fue posible retirar al asesor. Vuelve a intentarlo."}</p>}
        <div className={styles.teamDialogActions}><Button variant="secondary" disabled={busy} onClick={() => setRemoving(null)}>Cancelar</Button><Button disabled={busy || !ready || !canManage} onClick={() => void remove()}>{busy ? "Retirando…" : "Confirmar retiro"}</Button></div>
      </div>
    </dialog>}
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
  return <form className={`${styles.teamControlGroup} ${styles.teamPolicy}`} onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label htmlFor="crm-assignment-mode">Modo de asignación</label>
    <select id="crm-assignment-mode" value={canManage ? mode : policy.mode} disabled={!canManage || disabled || saving} aria-describedby={!canManage ? "crm-mode-restriction" : undefined} onChange={event => { setMode(event.target.value as CrmAssignmentMode); setError(""); }}>
      <option value="manual">Manual</option><option value="automatic">Automático por turnos</option>
    </select>
    {canManage && <Button type="submit" variant="secondary" className={styles.teamOutline} disabled={disabled || saving || mode === policy.mode || !save}>{saving ? "Guardando…" : "Guardar modo"}</Button>}
    {error && <p className={styles.teamControlError} role="alert">{error}</p>}
  </form>;
}
