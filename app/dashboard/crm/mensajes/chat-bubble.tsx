"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import type { CrmInternalActor } from "@/lib/crm-internal-types";
import CrmInternalUnread from "../internal-unread";
import styles from "./chat-bubble.module.css";

const PrivateWorkspace = dynamic(() => import("./private-workspace"), {
  loading: () => <p className={styles.loading} role="status">Cargando mensajes…</p>,
});

const fullPage = "/dashboard/crm/mensajes";

export default function CrmInternalChatBubble({ actor }: { actor: CrmInternalActor }) {
  const pathname = usePathname();
  const [state, setState] = useState<"closed" | "open" | "minimized">("closed");
  const panelId = useId();
  const dock = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const minimizeButton = useRef<HTMLButtonElement>(null);
  const fullPageOpen = pathname === fullPage;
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

  return <div ref={dock} className={styles.dock} hidden={fullPageOpen} data-crm={pathname === "/dashboard/crm"}>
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
      aria-describedby={`${panelId}-unread`}
      aria-expanded={open}
      aria-haspopup="dialog"
      title={open ? "Minimizar mensajes internos" : "Mensajes internos"}
      onClick={() => open ? minimize() : setState("open")}
    >
      <DashboardIcon name={open ? "chevron" : "message"} />
      {!fullPageOpen && <CrmInternalUnread profileId={actor.profileId} className={styles.unread} id={`${panelId}-unread`} />}
    </button>
  </div>;
}
