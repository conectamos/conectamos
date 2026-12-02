"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import styles from "./nuevo.module.css";

type Reference = { id: number; nombre: string };

type ReferenceSelectorProps = {
  options: Reference[];
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
};

const listId = "ingreso-referencia-opciones";

function normalizeSearch(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export default function ReferenceSelector({ options, value, onChange, disabled }: ReferenceSelectorProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const query = normalizeSearch(draft ?? "").trim();
  const terms = query.split(/\s+/).filter(Boolean);
  const matches = terms.length ? options.filter(({ nombre }) => {
    const name = normalizeSearch(nombre);
    return terms.every((term) => name.includes(term));
  }) : options;
  const expanded = open && !disabled;
  const active = expanded ? matches[activeIndex] : undefined;
  const activeId = active ? `${listId}-${active.id}` : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  function close() {
    setOpen(false);
    setActiveIndex(-1);
  }

  function select(option: Reference) {
    onChange(option.nombre);
    setDraft(null);
    close();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;

    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        setOpen(true);
        if (!matches.length) return;
        const lastIndex = matches.length - 1;
        if (event.key === "ArrowDown") setActiveIndex(Math.min(activeIndex + 1, lastIndex));
        else setActiveIndex(activeIndex < 0 ? lastIndex : Math.max(activeIndex - 1, 0));
        break;
      }
      case "Enter":
        if (expanded) {
          event.preventDefault();
          const option = active ?? (matches.length === 1
            ? matches[0]
            : matches.find(({ nombre }) => normalizeSearch(nombre).trim() === query));
          if (option) select(option);
        }
        break;
      case "Escape":
        if (expanded) {
          event.preventDefault();
          close();
        }
        break;
    }
  }

  return (
    <div className={styles.referenceField}>
      <label htmlFor="ingreso-referencia">Referencia</label>
      <div className={styles.referencePicker}>
        <input
          id="ingreso-referencia"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={expanded}
          aria-activedescendant={activeId}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="Escribe o selecciona una referencia"
          value={draft ?? value}
          onFocus={(event) => {
            if (value) event.currentTarget.select();
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onBlur={close}
          onChange={(event) => {
            setDraft(event.target.value);
            onChange("");
            setActiveIndex(-1);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          required
        />
        <span className={styles.referenceSearchIcon} aria-hidden="true"><DashboardIcon name="search" /></span>
        <div className={styles.referencePopup} hidden={!expanded} onMouseDown={(event) => event.preventDefault()}>
          <ul id={listId} role="listbox" aria-label="Referencias del catálogo">
            {expanded && matches.map((option, index) => (
              <li
                id={`${listId}-${option.id}`}
                key={option.id}
                role="option"
                aria-selected={activeIndex < 0 ? value === option.nombre : activeIndex === index}
                onClick={() => select(option)}
              >
                {option.nombre}
              </li>
            ))}
          </ul>
          <div role="status">
            {expanded && matches.length === 0 && <p>Sin referencias coincidentes.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
