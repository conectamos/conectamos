"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import DashboardIcon from "../_components/dashboard-icon";
import { Button } from "./crm-ui";
import styles from "./store-invitation.module.css";

export type StoreInvitationChoice = { id: number; nombre: string };

type MenuState = { status: "loading" } | { status: "ready"; choices: StoreInvitationChoice[] } | { status: "error"; message: string };
type Props = {
  unavailableReason: string | null;
  loadChoices: (signal: AbortSignal) => Promise<StoreInvitationChoice[]>;
  onInvite: (sedeId: number) => void;
};

export default function StoreInvitation({ unavailableReason, loadChoices, onInvite }: Props) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const anchor = useRef<HTMLElement>(null);
  const pending = useRef<AbortController | null>(null);
  const panelId = useId();
  const open = menu !== null;

  const close = useCallback((focus = false) => {
    pending.current?.abort();
    pending.current = null;
    setMenu(null);
    if (focus) anchor.current?.querySelector("button")?.focus({ preventScroll: true });
  }, []);

  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  useEffect(() => {
    if (!open) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close(true);
    };
    const pointerdown = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) close();
    };
    document.addEventListener("keydown", keydown);
    document.addEventListener("pointerdown", pointerdown);
    return () => {
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("pointerdown", pointerdown);
    };
  }, [open, close]);

  async function load() {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setMenu({ status: "loading" });
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const choices = await loadChoices(controller.signal);
      if (pending.current === controller) setMenu({ status: "ready", choices });
    } catch (failure) {
      if (pending.current === controller) setMenu({ status: "error", message: controller.signal.aborted
        ? "La consulta de sedes tardó demasiado."
        : failure instanceof Error ? failure.message : "No se pudieron consultar las sedes." });
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  }

  return <section className={styles.anchor} ref={anchor} onBlur={event => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close();
  }}>
    <Button variant="secondary" className={styles.trigger} aria-label="Invitar a tienda" aria-expanded={open}
      aria-controls={open ? panelId : undefined} title={unavailableReason || "Invitar a tienda"} disabled={Boolean(unavailableReason)}
      onClick={() => { if (open) close(); else void load(); }}>
      <DashboardIcon name="store" /><span className={styles.label}>INVITAR A TIENDA</span>
    </Button>
    {menu && <div id={panelId} className={styles.panel} role="group" aria-label="Seleccionar sede" aria-busy={menu.status === "loading"}>
      {menu.status === "loading" ? <p role="status">Consultando sedes…</p> : menu.status === "error" ? <>
        <p role="alert">{menu.message}</p>
        <Button variant="secondary" disabled={Boolean(unavailableReason)} onClick={() => void load()}>Reintentar</Button>
      </> : menu.choices.length === 0 ? <p role="status">Aún no hay sedes con invitación configurada.</p> : <>
        <p>Elige una sede para enviar su invitación por WhatsApp.</p>
        <ul>{menu.choices.map(sede => <li key={sede.id}>
          <button type="button" disabled={Boolean(unavailableReason)} onClick={() => { close(true); onInvite(sede.id); }}>
            <DashboardIcon name="pin" />{sede.nombre}
          </button>
        </li>)}</ul>
      </>}
    </div>}
  </section>;
}
