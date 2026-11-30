import Link from "next/link";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import CrmInternalChatBubble from "@/app/dashboard/crm/mensajes/chat-bubble";
import { InternalChatPushControl } from "@/app/dashboard/crm/mensajes/internal-chat-push-control";
import CrmPrivateWorkspace from "@/app/dashboard/crm/mensajes/private-workspace";
import { CrmError } from "@/lib/crm-core";
import { getCrmInternalMobileSession } from "@/lib/crm-internal-access";
import { CRM_INTERNAL_MOBILE_LOGIN } from "@/lib/crm-internal-links";
import type { CrmInternalActor } from "@/lib/crm-internal-types";
import MobileChatControls, { MobileInstallControl } from "./mobile-chat-controls";
import styles from "./mobile-chat.module.css";

export const dynamic = "force-dynamic";

export default async function MobileChatPage() {
  let actor: CrmInternalActor | null;
  try {
    const { profileId, name, role } = await getCrmInternalMobileSession();
    actor = { profileId, name, role };
  } catch (error) {
    if (!(error instanceof CrmError) || ![401, 403].includes(error.status)) throw error;
    actor = null;
  }

  if (!actor) return <main className={styles.welcome}>
    <div className={styles.welcomeCard}>
      <span className={styles.mark}><DashboardIcon name="message" /></span>
      <p className={styles.brand}>CONECTAMOS</p>
      <h1>Mensajes internos</h1>
      <p>Habla en privado con tu equipo desde el celular.</p>
      <Link className={styles.signIn} href={CRM_INTERNAL_MOBILE_LOGIN}>Iniciar sesión</Link>
      <MobileInstallControl registerWorker />
    </div>
  </main>;

  return <div className={styles.frame}>
    <header className={styles.header}>
      <div className={styles.headerRow}>
        <span className={styles.mark}><DashboardIcon name="message" /></span>
        <div className={styles.headerIdentity}><h1>Mensajes internos</h1><p>{actor.name}</p></div>
        <MobileChatControls />
      </div>
      <div className={styles.controls}>
        <InternalChatPushControl profileId={actor.profileId} />
        <MobileInstallControl compact />
      </div>
    </header>
    <CrmPrivateWorkspace key={actor.profileId} actor={actor} standalone />
    <CrmInternalChatBubble key={`alerts:${actor.profileId}`} actor={actor} standalone />
  </div>;
}
