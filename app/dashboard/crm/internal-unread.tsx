"use client";

import { useEffect, useState } from "react";

export default function CrmInternalUnread({ profileId, className, id }: { profileId: number; className: string; id?: string }) {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let active = true;
    let pending: AbortController | null = null;

    async function refresh() {
      if (!active || document.visibilityState !== "visible" || pending) return;
      const request = new AbortController();
      pending = request;
      try {
        const response = await fetch("/api/crm/internos?summary=1", {
          cache: "no-store",
          credentials: "same-origin",
          headers: { "X-CRM-Internal-Profile": String(profileId) },
          signal: request.signal,
        });
        const data = response.ok ? await response.json() : null;
        if (active && !request.signal.aborted) {
          setCount(Number.isSafeInteger(data?.unreadCount) && data.unreadCount > 0 ? data.unreadCount : 0);
        }
      } catch {
        // A badge update must never interfere with opening the inbox.
      } finally {
        if (pending === request) pending = null;
      }
    }

    function whenVisibilityChanges() {
      if (document.visibilityState === "visible") void refresh();
      else {
        pending?.abort();
        pending = null;
      }
    }

    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 10_000);
    document.addEventListener("visibilitychange", whenVisibilityChanges);
    return () => {
      active = false;
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", whenVisibilityChanges);
    };
  }, [profileId]);

  if (!count) return id ? <span id={id} hidden /> : null;
  return <span id={id} className={className} role="status" aria-label={`${count} ${count === 1 ? "mensaje sin leer" : "mensajes sin leer"}`}>{count > 99 ? "99+" : count}</span>;
}
