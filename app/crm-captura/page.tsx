import type { Metadata } from "next";
import Image from "next/image";
import PhotoCapture from "./photo-capture";
import styles from "./photo-capture.module.css";

export const metadata: Metadata = {
  title: "Enviar fotos al CRM | CONECTAMOS",
  description: "Captura y envía fotos al borrador del CRM de CONECTAMOS mediante un enlace temporal.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function CrmPhotoCapturePage() {
  return <main className={styles.page}>
    <header className={styles.header}><Image src="/branding/conectamos-logo.png" width={40} height={40} alt="" priority /><strong>CONECTAMOS</strong></header>
    <div className={styles.content}><p className={styles.eyebrow}>Fotos para el CRM</p><h1>Envía tus fotos desde el celular</h1><p className={styles.intro}>Las fotos se añaden al borrador del CRM. El asesor revisa el borrador antes de enviarlas por WhatsApp.</p><PhotoCapture /></div>
  </main>;
}
