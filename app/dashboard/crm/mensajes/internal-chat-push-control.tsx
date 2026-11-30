"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { observeChatDisplayMode, requiresAppleHomeScreen, STANDALONE_DISPLAY } from "@/lib/crm-internal-install";
import styles from "./internal-chat-push-control.module.css";

const endpoint = "/api/crm/internos/avisos";
type PushSetup = { registration: ServiceWorkerRegistration; publicKey: string; enabled: boolean };

const isOpenInAppleTab = () => requiresAppleHomeScreen(navigator, window.matchMedia(STANDALONE_DISPLAY).matches);
const browserUnavailable = () => false;

function applicationKey(encoded: string) {
  const raw = window.atob(encoded.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(encoded.length / 4) * 4, "="));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

async function installWorker() {
  const registration = await navigator.serviceWorker.register("/mensajes-internos/push-sw.js", { scope: "/mensajes-internos" });
  if (registration.active) return registration;
  const worker = registration.installing ?? registration.waiting;
  if (!worker) throw new Error("Falta el servicio de Mensajes internos.");
  // Wait for this scoped worker, even when the supplier module already has a root worker.
  return new Promise<ServiceWorkerRegistration>((resolve, reject) => {
    function finish(error?: Error) {
      window.clearTimeout(timeout);
      worker?.removeEventListener("statechange", check);
      if (error) reject(error);
      else resolve(registration);
    }
    function check() {
      if (registration.active?.state === "activated") finish();
      else if (worker?.state === "redundant") finish(new Error("No se pudo instalar el servicio de Mensajes internos."));
    }
    const timeout = window.setTimeout(() => finish(new Error("El servicio de Mensajes internos tardó demasiado.")), 10_000);
    worker.addEventListener("statechange", check);
    check();
  });
}

export function InternalChatPushControl({ profileId }: { profileId: number }) {
  const openedInAppleTab = useSyncExternalStore(observeChatDisplayMode, isOpenInAppleTab, browserUnavailable);
  const [setup, setSetup] = useState<PushSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (openedInAppleTab || !("serviceWorker" in navigator)) return;
    const operation = new AbortController();
    async function prepare() {
      try {
        const registration = await installWorker();
        if (operation.signal.aborted || !("PushManager" in window) || !("Notification" in window)) return;
        const response = await fetch(endpoint, { cache: "no-store", signal: operation.signal, headers: { "X-CRM-Internal-Profile": String(profileId) } });
        const details = response.ok ? await response.json() : null;
        if (operation.signal.aborted) return;
        if (!details?.publicKey) {
          if (response.ok) setNotice("Los avisos del celular aún están pendientes de configuración.");
          return;
        }
        const subscription = await registration.pushManager.getSubscription();
        if (!operation.signal.aborted) setSetup({ registration, publicKey: details.publicKey, enabled: Boolean(subscription && details.enabled) });
      } catch {
        if (!operation.signal.aborted) setNotice("No se pudieron preparar los avisos del celular.");
      }
    }
    void prepare();
    return () => operation.abort();
  }, [openedInAppleTab, profileId]);

  async function changeSubscription() {
    if (!setup || busy) return;
    const { registration, publicKey, enabled } = setup;
    setBusy(true);
    setNotice("");
    try {
      if (!enabled && window.Notification.permission === "denied") {
        setNotice("Permite las notificaciones de CONECTAMOS en los ajustes del dispositivo.");
        return;
      }
      const subscription = enabled
        ? await registration.pushManager.getSubscription()
        : await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationKey(publicKey) });
      const response = await fetch(endpoint, {
        method: enabled ? "DELETE" : "POST",
        cache: "no-store",
        headers: { "X-CRM-Internal-Profile": String(profileId), "Content-Type": "application/json" },
        body: enabled ? undefined : JSON.stringify({ subscription }),
      });
      if (!response.ok) throw new Error();
      setSetup({ registration, publicKey, enabled: !enabled });
      if (enabled) await subscription?.unsubscribe().catch(() => {});
      setNotice(enabled ? "Avisos del celular desactivados." : "Avisos del celular activados.");
    } catch {
      setNotice("No se pudieron cambiar los avisos. Revisa los permisos del dispositivo e intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  if (openedInAppleTab) return <div className={styles.control}><p>Abre CONECTAMOS desde el icono de inicio para activar los avisos del iPhone.</p></div>;

  return <div className={styles.control}>
    {setup && <button type="button" aria-pressed={setup.enabled} disabled={busy} onClick={() => void changeSubscription()}>
      <DashboardIcon name="bell" /> {setup.enabled ? "Desactivar avisos" : "Activar avisos"}
    </button>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
