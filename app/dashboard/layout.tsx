import { Suspense, type ReactNode } from "react";
import { getSessionUser } from "@/lib/auth";
import { canAccessCrmInternal, publicCrmInternalActor } from "@/lib/crm-internal-access";
import CrmInternalChatBubble from "./crm/mensajes/chat-bubble";

async function InternalChat() {
  const session = await getSessionUser();
  if (!canAccessCrmInternal(session)) return null;
  const actor = publicCrmInternalActor(session);
  return <CrmInternalChatBubble key={actor.profileId} actor={actor} />;
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <>
    {children}
    <Suspense fallback={null}><InternalChat /></Suspense>
  </>;
}
