"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { isStandaloneChat, observeChatDisplayMode, STANDALONE_DISPLAY } from "@/lib/crm-internal-install";
import { CRM_INTERNAL_MOBILE_LOGIN, CRM_INTERNAL_MOBILE_PATH } from "@/lib/crm-internal-links";
import styles from "./mobile-chat.module.css";

const MOBILE_SESSION = "/api/crm/internos/mobile";
const RENEW_EVERY_MS = 5 * 60_000;

type InstallPrompt = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function installedDisplayMode() {
  return isStandaloneChat(navigator, window.matchMedia(STANDALONE_DISPLAY).matches);
}

const serverDisplayMode = () => false;

export function MobileInstallControl({ compact = false, registerWorker = false }: { compact?: boolean; registerWorker?: boolean }) {
  const standalone = useSyncExternalStore(observeChatDisplayMode, installedDisplayMode, serverDisplayMode);
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    function available(event: Event) {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    }
    const finished = () => { setInstalled(true); setPrompt(null); };
    window.addEventListener("beforeinstallprompt", available);
    window.addEventListener("appinstalled", finished);
    if (registerWorker && "serviceWorker" in navigator) {
      void navigator.serviceWorker.register(`${CRM_INTERNAL_MOBILE_PATH}/push-sw.js`, { scope: CRM_INTERNAL_MOBILE_PATH }).catch(() => undefined);
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", available);
      window.removeEventListener("appinstalled", finished);
    };
  }, [registerWorker]);

  async function install() {
    if (!prompt) return;
    setPrompt(null);
    try {
      await prompt.prompt();
      if ((await prompt.userChoice).outcome === "accepted") setInstalled(true);
    } catch {
      // The manual installation instructions remain available.
    }
  }

  if (standalone || installed) return null;
  if (prompt) return <button type="button" className={styles.install} onClick={() => void install()}><DashboardIcon name="download" />{compact ? "Instalar" : "Instalar en el celular"}</button>;
  return <details className={styles.installHelp} data-compact={compact || undefined}>
    <summary className={styles.install}><DashboardIcon name="download" />{compact ? "Instalar" : "Instalar en el celular"}</summary>
    <div className={styles.steps}>
      <p><strong>Android.</strong> En Chrome, abre el menú ⋮ y elige <strong>Instalar aplicación</strong> o <strong>Añadir a pantalla de inicio</strong>.</p>
      <p><strong>iPhone.</strong> En Chrome o Safari, abre esta página y toca <strong>Compartir</strong> y <strong>Agregar a inicio</strong>. Activa <strong>Abrir como app web</strong> si aparece.</p>
      <p>Abre <strong>CONECTAMOS</strong> desde el icono de inicio. La app se abre sin la barra de direcciones.</p>
    </div>
  </details>;
}

async function updateSession(method: "POST" | "DELETE") {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12_000);
  try {
    return await fetch(MOBILE_SESSION, { method, credentials: "same-origin", cache: "no-store", signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}

export default function MobileChatControls() {
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const controls = useRef<HTMLDivElement>(null);
  const ending = useRef(false);
  const renewal = useRef<Promise<void>>(null);

  useEffect(() => {
    let mounted = true;
    function renew() {
      if (ending.current || renewal.current || document.visibilityState === "hidden") return;
      renewal.current = updateSession("POST").then(response => {
        if (mounted && !ending.current && [401, 403].includes(response.status)) window.location.replace(CRM_INTERNAL_MOBILE_LOGIN);
      }).catch(() => undefined).finally(() => { renewal.current = null; });
    }
    renew();
    const interval = window.setInterval(renew, RENEW_EVERY_MS);
    document.addEventListener("visibilitychange", renew);
    return () => {
      mounted = false;
      document.removeEventListener("visibilitychange", renew);
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    const frame = controls.current?.closest<HTMLElement>(`.${styles.frame}`);
    if (!viewport || !frame) return;

    const heightProperty = "--internal-chat-visual-height";
    const topProperty = "--internal-chat-visual-top";
    let pendingFrame: number | null = null;
    let lastHeight = 0;
    let lastTop: number | null = null;

    function sync() {
      pendingFrame = null;
      if (!viewport || !frame || Math.abs(viewport.scale - 1) > 0.01 || viewport.height <= 0) return;
      const height = Math.round(viewport.height);
      const clipped = Math.max(0, Math.max(window.innerHeight, document.documentElement.clientHeight) - height);
      const top = Math.round(Math.min(Math.max(0, viewport.offsetTop), clipped));
      const focus = document.activeElement;
      const editing = focus && frame.contains(focus) && focus.matches("input, textarea, [contenteditable=true]");
      // iOS can pan the visible viewport independently while the keyboard animates.
      if (height !== lastHeight) frame.style.setProperty(heightProperty, `${height}px`);
      if (top !== lastTop) frame.style.setProperty(topProperty, `${top}px`);
      frame.toggleAttribute("data-keyboard-open", clipped > 100 && Boolean(editing || frame.hasAttribute("data-keyboard-open")));
      lastHeight = height;
      lastTop = top;
    }

    function schedule() {
      if (pendingFrame === null) pendingFrame = window.requestAnimationFrame(sync);
    }

    sync();
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("pageshow", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("pageshow", schedule);
      document.removeEventListener("visibilitychange", schedule);
      frame.style.removeProperty(heightProperty);
      frame.style.removeProperty(topProperty);
      frame.removeAttribute("data-keyboard-open");
    };
  }, []);

  async function signOut() {
    if (ending.current) return;
    ending.current = true;
    setLeaving(true);
    setError("");
    try {
      await renewal.current;
      const response = await updateSession("DELETE");
      if (!response.ok && response.status !== 401) throw new Error();
      window.location.replace(CRM_INTERNAL_MOBILE_LOGIN);
    } catch {
      ending.current = false;
      setLeaving(false);
      setError("No pudimos cerrar la sesión. Intenta de nuevo.");
    }
  }

  return <div ref={controls} className={styles.session}>
    <button type="button" className={styles.signOut} aria-label="Cerrar sesión de Mensajes internos" disabled={leaving} onClick={() => void signOut()}>{leaving ? "Saliendo…" : "Salir"}</button>
    {error && <p className={styles.error} role="alert">{error}</p>}
  </div>;
}
