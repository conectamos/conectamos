import { redirect } from "next/navigation";
import { CrmError } from "@/lib/crm-core";
import { getCrmInternalActor } from "@/lib/crm-internal-access";
import CrmPrivateWorkspace from "./private-workspace";

export const metadata = { title: "Mensajes internos | CRM CONECTAMOS" };

export default async function CrmInternalMessagesPage() {
  const actor = await getCrmInternalActor().catch((error: unknown) => {
    if (error instanceof CrmError && error.status === 401) redirect("/");
    if (error instanceof CrmError && error.status === 403) redirect("/dashboard");
    throw error;
  });

  return <CrmPrivateWorkspace key={actor.profileId} actor={actor} />;
}
