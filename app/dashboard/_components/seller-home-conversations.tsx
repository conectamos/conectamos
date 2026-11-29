"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { CrmConversation, CrmInbox } from "@/lib/crm-types";
import DashboardIcon from "./dashboard-icon";
import styles from "./seller-home.module.css";

type Conversation = Pick<CrmConversation, "id" | "name" | "preview" | "unreadCount">;
type InboxState =
  | { status: "loading" | "unavailable" | "unassigned" | "error" | "forbidden" }
  | { status: "ready"; conversations: Conversation[]; total: number };

const PREVIEW_LIMIT = 4;
const REFRESH_INTERVAL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
const messages = {
  loading: "Cargando conversaciones…",
  unavailable: "Bandeja del CRM no disponible",
  unassigned: "Bandeja sin habilitar para este perfil",
  error: "No se pudieron cargar las conversaciones",
  forbidden: "El CRM no está disponible para esta sesión",
  empty: "Sin conversaciones pendientes",
};

function AssignedConversations({ profileId }: { profileId: number }) {
  const [state, setState] = useState<InboxState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let request: AbortController | null = null;
    let disposed = false;

    function revokeAccess() {
      window.clearInterval(interval);
      setState({ status: "forbidden" });
    }

    async function loadInbox() {
      if (disposed || request) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch("/api/crm?filter=mine&section=active&page=1", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (disposed) return;
        if (response.status === 401 || response.status === 403) {
          revokeAccess();
          return;
        }
        const inbox: Partial<CrmInbox> = await response.json().catch(() => ({})) ?? {};
        if (disposed) return;
        if (response.status === 404 || response.status === 503 || inbox.schemaReady === false) {
          setState({ status: "unavailable" });
          return;
        }
        if (!response.ok || inbox.schemaReady !== true || !inbox.actor ||
          !Array.isArray(inbox.team) || !Array.isArray(inbox.conversations) ||
          typeof inbox.total !== "number") {
          setState({ status: "error" });
          return;
        }
        if (inbox.actor.central || inbox.actor.profileId !== profileId) {
          revokeAccess();
          return;
        }
        if (!inbox.team.some(advisor => advisor.profileId === profileId && advisor.active && advisor.enabled)) {
          setState({ status: "unassigned" });
          return;
        }
        const conversations = inbox.conversations
          .filter(item => item.assigneeProfileId === profileId && item.status !== "closed")
          .slice(0, PREVIEW_LIMIT)
          .map(({ id, name, preview, unreadCount }) => ({ id, name, preview, unreadCount }));
        setState({ status: "ready", conversations, total: inbox.total });
      } catch {
        if (!disposed) setState({ status: "error" });
      } finally {
        window.clearTimeout(timeout);
        request = null;
      }
    }
    const interval = window.setInterval(loadInbox, REFRESH_INTERVAL_MS);
    void loadInbox();
    return () => {
      disposed = true;
      window.clearInterval(interval);
      request?.abort();
    };
  }, [attempt, profileId]);

  function retry() {
    setState({ status: "loading" });
    setAttempt(previous => previous + 1);
  }

  const hasConversations = state.status === "ready" && state.conversations.length > 0;
  const canRetry = state.status === "error" || state.status === "unavailable";

  return <div className={styles.conversationBody} aria-busy={state.status === "loading"}>
    {hasConversations ? <>
      <ul className={styles.conversationList} aria-label="Conversaciones asignadas al asesor">
        {state.conversations.map(conversation => (
          <li key={conversation.id} className={styles.conversationRow}>
            <div className={styles.conversationRowText}>
              <strong>{conversation.name?.trim() || "Cliente sin nombre"}</strong>
              {conversation.preview && <span>{conversation.preview}</span>}
            </div>
            {!!conversation.unreadCount && (
              <span className={styles.unreadCount} aria-label={`${conversation.unreadCount} mensajes sin leer`}>
                {conversation.unreadCount.toLocaleString("es-CO")}
              </span>
            )}
          </li>
        ))}
      </ul>
      {state.total > state.conversations.length && (
        <p className={styles.conversationCount}>
          {state.total.toLocaleString("es-CO")} conversaciones asignadas
        </p>
      )}
    </> : (
      <div className={styles.conversationEmpty} role="status">
        <DashboardIcon name="message" />
        <p>{messages[state.status === "ready" ? "empty" : state.status]}</p>
      </div>
    )}
    {state.status !== "forbidden" && (
      <div className={styles.conversationFooter}>
        <Link href="/dashboard/crm" className={styles.secondaryButton}>Abrir CRM</Link>
        {canRetry && <button type="button" className={styles.retryButton} onClick={retry}>Reintentar</button>}
      </div>
    )}
  </div>;
}

export default function SellerHomeConversations({ canAccessCrm, profileId }: {
  canAccessCrm: boolean;
  profileId: number | null;
}) {
  return <section className={styles.conversations} aria-labelledby="seller-conversations">
    <h2 id="seller-conversations">Conversaciones</h2>
    <p className={styles.assignedLabel}>Asignadas</p>
    {canAccessCrm && profileId !== null ? (
      <AssignedConversations key={profileId} profileId={profileId} />
    ) : (
      <div className={styles.conversationBody}>
        <div className={styles.conversationEmpty}>
          <DashboardIcon name="message" />
          <p>CRM no disponible para este perfil</p>
        </div>
      </div>
    )}
  </section>;
}
