"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import type { CrmInternalActor } from "@/lib/crm-internal-types";
import MobileChatQr from "./mobile-chat-qr";
import { useInternalNotifications } from "./use-internal-notifications";
import styles from "./chat-bubble.module.css";

const PrivateWorkspace = dynamic(() => import("./private-workspace"), {
  loading: () => <p className={styles.loading} role="status">Cargando mensajes…</p>,
});

const fullPage = "/dashboard/crm/mensajes";

export default function CrmInternalChatBubble({ actor, standalone = false }: { actor: CrmInternalActor; standalone?: boolean }) {
  const pathname = usePathname();
  const [state, setState] = useState<"closed" | "open" | "minimized">("closed");
  const { unread, notice, enableDesktopAlerts, dismissNotice } = useInternalNotifications(actor.profileId, standalone);
  const panelId = useId();
  const dock = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const minimizeButton = useRef<HTMLButtonElement>(null);
  const fullPageOpen = standalone || pathname === fullPage;
  const open = state === "open" && !fullPageOpen;

  useEffect(() => {
    if (open) minimizeButton.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const element = dock.current;
    if (!viewport || !element) return;

    const keepAboveKeyboard = () => {
      const overlap = viewport.scale === 1 ? window.innerHeight - viewport.height - viewport.offsetTop : 0;
      element.style.setProperty("--viewport-overlap", `${overlap > 80 ? Math.round(overlap) : 0}px`);
      element.toggleAttribute("data-keyboard", overlap > 80);
    };

    keepAboveKeyboard();
    viewport.addEventListener("resize", keepAboveKeyboard);
    viewport.addEventListener("scroll", keepAboveKeyboard);
    return () => {
      viewport.removeEventListener("resize", keepAboveKeyboard);
      viewport.removeEventListener("scroll", keepAboveKeyboard);
      element.style.removeProperty("--viewport-overlap");
      element.removeAttribute("data-keyboard");
    };
  }, [open]);

  function minimize() {
    setState("minimized");
    launcher.current?.focus();
  }

  return <div ref={dock} className={styles.dock} data-crm={pathname === "/dashboard/crm"}>
    {notice && <div key={notice.id} className={styles.notice} data-open={open || fullPageOpen}>
      <DashboardIcon name="bell" />
      <span role="alert">{notice.text}</span>
      {!open && !fullPageOpen && <button type="button" onClick={() => { dismissNotice(); setState("open"); }}>Abrir</button>}
      <button type="button" onClick={dismissNotice} title="Cerrar aviso" aria-label="Cerrar aviso">
        <DashboardIcon name="close" />
      </button>
    </div>}
    {state !== "closed" && <section
      id={panelId}
      className={styles.panel}
      role="dialog"
      aria-labelledby={`${panelId}-title`}
      hidden={!open}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          minimize();
        }
      }}
    >
      <header className={styles.header}>
        <h2 id={`${panelId}-title`}><DashboardIcon name="message" /> Mensajes internos</h2>
        <button
          type="button"
          title="Probar sonido y activar avisos de escritorio"
          aria-label="Probar sonido y activar avisos de escritorio"
          onClick={() => void enableDesktopAlerts()}
        >
          <DashboardIcon name="bell" />
        </button>
        <MobileChatQr />
        <Link className={styles.expand} href={fullPage} title="Abrir en pantalla completa" aria-label="Abrir Mensajes internos en pantalla completa">
          <DashboardIcon name="arrow" />
        </Link>
        <button ref={minimizeButton} type="button" className={styles.minimize} title="Minimizar" aria-label="Minimizar mensajes internos" onClick={minimize}>
          <DashboardIcon name="chevron" />
        </button>
      </header>
      <PrivateWorkspace actor={actor} compact active={open} />
    </section>}
    <button
      ref={launcher}
      type="button"
      className={styles.launcher}
      aria-label={open ? "Minimizar mensajes internos" : "Abrir mensajes internos"}
      aria-controls={state === "closed" ? undefined : panelId}
      aria-describedby={unread > 0 ? `${panelId}-unread` : undefined}
      aria-expanded={open}
      aria-haspopup="dialog"
      hidden={fullPageOpen}
      data-alert={!!notice}
      title={open ? "Minimizar mensajes internos" : "Mensajes internos"}
      onClick={() => open ? minimize() : setState("open")}
    >
      <DashboardIcon name={open ? "chevron" : "message"} />
      <span id={`${panelId}-unread`} className={styles.unread} hidden={unread === 0}
        aria-label={`${unread} ${unread === 1 ? "mensaje sin leer" : "mensajes sin leer"}`}>
        {unread > 99 ? "99+" : unread}
      </span>
    </button>
  </div>;
}
