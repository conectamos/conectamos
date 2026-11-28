import { redirect } from "next/navigation";
import { CrmError, getCrmAccess, publicCrmActor } from "@/lib/crm-core";
import CrmWorkspace from "./workspace";

export const metadata = { title: "CRM | CONECTAMOS", description: "Conversaciones y seguimiento comercial de CONECTAMOS." };

export default async function CrmPage() {
  const actor = await getCrmAccess().catch((error: unknown) => {
    if (error instanceof CrmError && error.status === 401) redirect("/");
    if (error instanceof CrmError && error.status === 403) redirect("/dashboard");
    throw error;
  });
  return <CrmWorkspace key={actor.key} actor={publicCrmActor(actor)} />;
}
