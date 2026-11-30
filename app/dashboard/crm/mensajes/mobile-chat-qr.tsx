"use client";

import Image from "next/image";
import { useId, useRef, useState } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { CRM_INTERNAL_MOBILE_PATH } from "@/lib/crm-internal-links";
import styles from "./mobile-chat-qr.module.css";

export default function MobileChatQr() {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState("");
  const [error, setError] = useState(false);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  async function toggle() {
    if (open) return close();
    setOpen(true);
    if (image) return;
    setError(false);
    try {
      const { toDataURL } = await import("qrcode");
      const url = new URL(CRM_INTERNAL_MOBILE_PATH, window.location.origin);
      setImage(await toDataURL(url.href, { width: 220, margin: 3 }));
    } catch {
      setError(true);
    }
  }

  return <div className={styles.wrapper} onKeyDown={event => {
    if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <button ref={trigger} type="button" className={styles.trigger} aria-expanded={open} aria-controls={id}
      aria-label="Abrir chats en mi celular" title="Abrir chats en mi celular" onClick={() => void toggle()}>
      <DashboardIcon name="barcode" />
    </button>
    <div className={styles.card} id={id} hidden={!open}>
      <div><strong>Chats en tu celular</strong><button type="button" aria-label="Cerrar código QR" onClick={close}><DashboardIcon name="close" /></button></div>
      {image ? <Image src={image} width={180} height={180} alt="Código QR de Mensajes internos de CONECTAMOS" unoptimized />
        : <p role="status">{error ? "El código no cargó. También puedes abrir el enlace." : "Generando código QR…"}</p>}
      <p>Escanea el QR con la cámara y sigue los pasos para añadir la app.</p>
      <a href={CRM_INTERNAL_MOBILE_PATH} target="_blank" rel="noopener noreferrer">Abrir enlace <DashboardIcon name="arrow" /></a>
    </div>
  </div>;
}
