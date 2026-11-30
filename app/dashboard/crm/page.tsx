import { redirect } from "next/navigation";
import { esPerfilSupervisor } from "@/lib/access-control";
import { getSessionUser } from "@/lib/auth";
import { CrmError, crmActor, publicCrmActor } from "@/lib/crm-core";
import { canAccessCrmInternal } from "@/lib/crm-internal-access";
import CrmWorkspace from "./workspace";

export const metadata = { title: "CRM | CONECTAMOS", description: "Conversaciones y seguimiento comercial de CONECTAMOS." };

export default async function CrmPage() {
  const session = await getSessionUser();
  if (esPerfilSupervisor(session?.perfilTipo) && canAccessCrmInternal(session)) redirect("/dashboard/crm/mensajes");
  let actor: ReturnType<typeof crmActor>;
  try {
    actor = crmActor(session);
  } catch (error) {
    if (error instanceof CrmError && error.status === 401) redirect("/");
    if (error instanceof CrmError && error.status === 403) redirect("/dashboard");
    throw error;
  }
  return <CrmWorkspace key={actor.key} actor={publicCrmActor(actor)} canAccessInternal={canAccessCrmInternal(session)} />;
}
