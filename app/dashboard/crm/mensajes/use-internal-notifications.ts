"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const foregroundPoll = 6_000;
const backgroundPoll = 20_000;
const chimePeak = 0.74;

function countValue(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function claimAlerts(key: string, received: number, previous: number | null) {
  // The shared checkpoint suppresses repeated sound from multiple tabs and after a reload.
  const claim = () => {
    let last = previous;
    try {
      const saved = window.localStorage.getItem(key);
      const count = saved === null ? null : countValue(Number(saved));
      if (count !== null) last = Math.max(last ?? 0, count);
      if (last === null || received > last) window.localStorage.setItem(key, String(received));
    } catch {
      // With browser storage disabled, the tab's in-memory checkpoint is sufficient.
    }
    return last === null ? 0 : Math.max(0, received - last);
  };
  return window.navigator.locks?.request(key, claim).catch(claim) ?? Promise.resolve(claim());
}

function sound(context: AudioContext | null, count = 1) {
  if (context?.state !== "running") return;
  const start = context.currentTime + 0.015;
  for (let alert = 0; alert < Math.min(count, 3); alert++) {
    for (const [pitch, offset] of [[880, 0], [1318, 0.22]]) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const when = start + alert * 0.52 + offset;
      oscillator.frequency.value = pitch;
      gain.gain.setValueAtTime(0.001, when);
      gain.gain.exponentialRampToValueAtTime(chimePeak, when + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.195);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(when);
      oscillator.stop(when + 0.21);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    }
  }
}

async function desktopAlert(amount: number, silent: boolean) {
  if (!("Notification" in window) || window.Notification.permission !== "granted") return;
  const title = "Mensajes internos · CONECTAMOS";
  const body = amount === 1 ? "Tienes un mensaje interno nuevo." : `Tienes ${amount} mensajes internos nuevos.`;
  const options = { body, icon: "/branding/conectamos-logo.png", tag: "conectamos-internal-messages", silent };
  try {
    const notification = new window.Notification(title, options);
    notification.onclick = () => { window.focus(); notification.close(); };
  } catch {
    // Some mobile browsers use an installed service worker to display system notifications.
    try {
      const registration = await window.navigator.serviceWorker?.getRegistration();
      await registration?.showNotification(title, { ...options, data: { url: window.location.pathname } });
    } catch {
      // The in-app alert remains available when system notifications are unsupported.
    }
  }
}

export function useInternalNotifications(profileId: number, standalone = false) {
  const [unread, setUnread] = useState(0);
  const [notice, setNotice] = useState<{ text: string; id: number } | null>(null);
  const audioContext = useRef<AudioContext | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const noticeId = useRef(0);

  const unlockAudio = useCallback(() => {
    try {
      if (!audioContext.current && "AudioContext" in window) audioContext.current = new window.AudioContext();
      const context = audioContext.current;
      if (context && context.state !== "running") void context.resume().catch(() => {});
    } catch {
      // The visual notification does not depend on access to an audio output.
    }
  }, []);

  const dismissNotice = useCallback(() => {
    window.clearTimeout(noticeTimer.current);
    setNotice(null);
  }, []);

  const showNotice = useCallback((text: string, autoDismiss = true) => {
    window.clearTimeout(noticeTimer.current);
    setNotice({ text, id: ++noticeId.current });
    if (autoDismiss) noticeTimer.current = window.setTimeout(dismissNotice, 7_500);
  }, [dismissNotice]);

  async function enableDesktopAlerts() {
    unlockAudio();
    void audioContext.current?.resume().then(() => sound(audioContext.current)).catch(() => {});
    try {
      if ("Notification" in window) {
        const permission = window.Notification.permission === "default" ? await window.Notification.requestPermission() : window.Notification.permission;
        showNotice(permission === "granted" ? "Avisos de escritorio activados."
          : "Permite las notificaciones de CONECTAMOS para recibir avisos de escritorio.");
      } else showNotice("Los avisos seguirán apareciendo en CONECTAMOS.");
    } catch {
      showNotice("Los avisos seguirán apareciendo en CONECTAMOS.");
    }
  }

  useEffect(() => {
    const key = `conectamos:crm:internal:notice:${profileId}`;
    const lifetime = new AbortController();
    let pollTimer: number | undefined;
    let pending = false;
    let received: number | null = null;

    async function refresh() {
      if (lifetime.signal.aborted || pending) return;
      window.clearTimeout(pollTimer);
      pending = true;
      const request = new AbortController();
      const cancel = () => request.abort();
      const timeout = window.setTimeout(cancel, 12_000);
      lifetime.signal.addEventListener("abort", cancel, { once: true });
      try {
        const response = await fetch("/api/crm/internos?summary=1", {
          cache: "no-store",
          credentials: "same-origin",
          headers: {
            "X-CRM-Internal-Profile": String(profileId),
            ...(standalone ? { "X-CRM-Internal-Scope": "mobile" } : {}),
          },
          signal: request.signal,
        });
        if (lifetime.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setUnread(0);
          dismissNotice();
          lifetime.abort();
          return;
        }
        if (!response.ok) return;
        const data = await response.json();
        if (lifetime.signal.aborted) return;
        setUnread(countValue(data?.unreadCount) ?? 0);
        const next = countValue(data?.receivedCount);
        if (next === null || received !== null && next <= received) return;
        const previous = received;
        received = next;
        const fresh = await claimAlerts(key, next, previous);
        if (lifetime.signal.aborted || fresh === 0) return;
        const label = fresh === 1 ? "Nuevo mensaje interno" : `${fresh} mensajes internos nuevos`;
        const visible = document.visibilityState === "visible";
        showNotice(label, visible);
        if (!visible && !standalone) void desktopAlert(fresh, audioContext.current?.state === "running");
        if (visible || !standalone) sound(audioContext.current, fresh);
      } catch {
        // Retry on the next poll without clearing the last confirmed badge.
      } finally {
        window.clearTimeout(timeout);
        lifetime.signal.removeEventListener("abort", cancel);
        pending = false;
        if (!lifetime.signal.aborted) {
          pollTimer = window.setTimeout(() => void refresh(),
            document.visibilityState === "visible" ? foregroundPoll : backgroundPoll);
        }
      }
    }

    function visibilityChanged() {
      if (document.visibilityState === "visible") {
        void refresh();
        window.clearTimeout(noticeTimer.current);
        noticeTimer.current = window.setTimeout(dismissNotice, 7_500);
      }
    }

    function confirmForegroundAudio(event: MessageEvent) {
      if (event.data?.type !== "internal-chat-audio-status") return;
      const reply = event.ports[0];
      if (!reply) return;
      reply.postMessage(document.visibilityState === "visible" && audioContext.current?.state === "running");
      reply.close();
    }

    const activate = () => unlockAudio();
    window.addEventListener("click", activate);
    window.addEventListener("keydown", activate);
    document.addEventListener("visibilitychange", visibilityChanged);
    const worker = standalone ? window.navigator.serviceWorker : undefined;
    worker?.addEventListener("message", confirmForegroundAudio);
    void refresh();
    return () => {
      lifetime.abort();
      window.clearTimeout(pollTimer);
      window.clearTimeout(noticeTimer.current);
      window.removeEventListener("click", activate);
      window.removeEventListener("keydown", activate);
      document.removeEventListener("visibilitychange", visibilityChanged);
      worker?.removeEventListener("message", confirmForegroundAudio);
      const context = audioContext.current;
      audioContext.current = null;
      if (context) void context.close().catch(() => {});
    };
  }, [dismissNotice, profileId, showNotice, standalone, unlockAudio]);

  return { unread, notice, enableDesktopAlerts, dismissNotice };
}
