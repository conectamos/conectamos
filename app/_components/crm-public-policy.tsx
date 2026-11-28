import Image from "next/image";
import Link from "next/link";
import { CRM_PRIVACY_CONTACT, CRM_PRIVACY_DRAFT, CRM_PRIVACY_REVIEW_NOTICE, CRM_PRIVACY_VERSION, type CrmPolicyDocument } from "@/lib/crm-privacy-content";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import styles from "./crm-public-policy.module.css";

export default function CrmPublicPolicy({ document }: { document: CrmPolicyDocument }) {
  return <div className={styles.page}>
    <a className={styles.skip} href="#policy-content">Ir al contenido</a>
    <header className={styles.header}><Link className={styles.brand} href="/" aria-label="CONECTAMOS, inicio"><Image src="/branding/conectamos-logo.png" alt="" width={44} height={44} priority /><strong>CONECTAMOS</strong></Link><Link className={styles.home} href="/">Inicio<DashboardIcon name="arrow" /></Link></header>
    <main id="policy-content" className={styles.main}>
      <div className={styles.intro}><p className={styles.eyebrow}>Información sobre tus datos</p><h1>{document.title}</h1><p>{document.summary}</p></div>
      {CRM_PRIVACY_DRAFT && <aside className={styles.draft} aria-label="Estado del documento"><strong>Borrador para revisión</strong><p>{CRM_PRIVACY_REVIEW_NOTICE}</p></aside>}
      <article className={styles.document}>{document.sections.map((section, index) => <section key={section.title} aria-labelledby={`policy-section-${index}`}><h2 id={`policy-section-${index}`}>{section.title}</h2>{section.paragraphs?.map(paragraph => <p key={paragraph}>{paragraph}</p>)}{section.items?.length ? <ul>{section.items.map(item => <li key={item}>{item}</li>)}</ul> : null}</section>)}</article>
      <div className={styles.contact}><DashboardIcon name="send" /><div><strong>Contacto para solicitudes sobre tus datos</strong><a href={`mailto:${CRM_PRIVACY_CONTACT}`}>{CRM_PRIVACY_CONTACT}</a></div></div>
      <footer className={styles.footer}><nav aria-label="Información del CRM"><Link href="/privacidad">Privacidad del CRM</Link><Link href="/eliminacion-de-datos">Eliminación de datos</Link></nav><p>{CRM_PRIVACY_DRAFT ? "Versión de revisión" : "Versión"}: {CRM_PRIVACY_VERSION}</p></footer>
    </main>
  </div>;
}
