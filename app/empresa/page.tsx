import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { CRM_PRIVACY_CONTACT } from "@/lib/crm-privacy-content";
import styles from "@/app/_components/crm-public-policy.module.css";

const identity = "CONECTAMOS es la marca comercial de FINANSERVICES SAS.";

export const metadata: Metadata = {
  title: "Información empresarial | CONECTAMOS",
  description: identity,
  robots: { index: true, follow: true },
};

export default function CompanyPage() {
  return (
    <div className={styles.page}>
      <a className={styles.skip} href="#company-content">Ir al contenido</a>
      <header className={styles.header}>
        <Link className={styles.brand} href="/" aria-label="CONECTAMOS, inicio">
          <Image src="/branding/conectamos-logo.png" alt="" width={44} height={44} priority />
          <strong>CONECTAMOS</strong>
        </Link>
        <Link className={styles.home} href="/">Inicio<DashboardIcon name="arrow" /></Link>
      </header>

      <main id="company-content" className={styles.main}>
        <div className={styles.intro}>
          <h1>Información empresarial de CONECTAMOS</h1>
          <p>{identity}</p>
        </div>
        <article className={styles.document}>
          <section aria-labelledby="company-identity">
            <h2 id="company-identity">Identificación comercial</h2>
            <p>Razón social: FINANSERVICES SAS.</p>
            <p>Marca comercial: CONECTAMOS.</p>
            <p>Tienda oficial: <Link href="https://tiendaconectamos.com/" className="underline underline-offset-2">tiendaconectamos.com</Link>.</p>
            <p>Plataforma empresarial: <Link href="/" className="underline underline-offset-2">conectamos.app</Link>.</p>
          </section>
          <section aria-labelledby="company-services">
            <h2 id="company-services">Actividad comercial</h2>
            <p>CONECTAMOS comercializa equipos de telefonía móvil y brinda atención y asesoría comercial a sus clientes.</p>
          </section>
        </article>
        <div className={styles.contact}>
          <DashboardIcon name="send" />
          <div>
            <strong>Contacto para solicitudes sobre tus datos</strong>
            <a href={`mailto:${CRM_PRIVACY_CONTACT}`}>{CRM_PRIVACY_CONTACT}</a>
          </div>
        </div>
        <footer className={styles.footer}>
          <nav aria-label="Información del CRM">
            <Link href="/privacidad">Privacidad del CRM</Link>
            <Link href="/eliminacion-de-datos">Eliminación de datos</Link>
          </nav>
        </footer>
      </main>
    </div>
  );
}
