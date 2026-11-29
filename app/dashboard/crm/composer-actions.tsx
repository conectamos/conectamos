"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import DashboardIcon from "../_components/dashboard-icon";
import { COMPOSER_EMOJIS } from "./composer-tools";
import { Button } from "./crm-ui";
import styles from "./composer-actions.module.css";

type Props = {
  disabled: boolean;
  emojiDisabled: boolean;
  attachments: (reveal: () => void) => ReactNode;
  replies: ReactNode;
  onEmoji: (emoji: string) => void;
};

export default function ComposerActions({ disabled, emojiDisabled, attachments, replies, onEmoji }: Props) {
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [position, setPosition] = useState({ left: 12, bottom: 70, maxHeight: 480 });
  const id = useId();
  const [recoveryEpoch, setRecoveryEpoch] = useState(0);

  const hasDialog = useCallback(() => Boolean(details.current?.querySelector("dialog[open]")), []);
  const measure = useCallback(() => {
    if (!details.current?.open || !trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    setPosition({
      left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      bottom: Math.max(12, window.innerHeight - rect.top + 8),
      maxHeight: Math.max(120, rect.top - 20),
    });
  }, []);
  const close = useCallback((focus = false) => {
    if (!details.current?.open || hasDialog()) return;
    details.current.open = false;
    if (focus) trigger.current?.focus();
  }, [hasDialog]);
  const reveal = useCallback(() => setRecoveryEpoch(value => value + 1), []);
  const focusMessage = () => trigger.current?.closest("form")?.querySelector<HTMLTextAreaElement>("textarea")?.focus();

  useEffect(() => {
    if (!recoveryEpoch) return;
    const timer = setTimeout(() => {
      if (!details.current) return;
      details.current.open = true;
      measure();
    }, 0);
    return () => clearTimeout(timer);
  }, [recoveryEpoch, measure]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && !details.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [close, measure]);

  return (
    <details ref={details} className={styles.actions} onToggle={() => measure()} onKeyDown={event => {
      if (event.key !== "Escape" || hasDialog()) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }}>
      <summary
        ref={trigger}
        aria-label="Más acciones del chat"
        title="Más acciones del chat"
        aria-controls={id}
        aria-disabled={disabled}
        onClick={event => { if (disabled) event.preventDefault(); }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </summary>
      <div id={id} className={styles.panel} style={position} onChange={event => {
        const target = event.target as HTMLElement;
        if (target.closest("dialog")) return;
        if (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type === "file")) {
          close();
          focusMessage();
        }
      }}>
        <header>
          <strong>Acciones del chat</strong>
          <Button variant="ghost" aria-label="Cerrar acciones" onClick={() => close(true)}>
            <DashboardIcon name="close" />
          </Button>
        </header>
        <div className={styles.items}>
          <section>
            <h3>Archivos</h3>
            <div className={styles.options}>{attachments(reveal)}</div>
          </section>
          <section>
            <h3>Respuestas</h3>
            <div className={styles.options}>{replies}</div>
          </section>
          <section>
            <h3>Emojis</h3>
            <div className={styles.emojis}>
              {COMPOSER_EMOJIS.map(([emoji, name]) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={name}
                  disabled={disabled || emojiDisabled}
                  onClick={() => {
                    onEmoji(emoji);
                    close();
                    focusMessage();
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </details>
  );
}
