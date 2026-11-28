import CrmPublicPolicy from "@/app/_components/crm-public-policy";
import { CRM_PRIVACY_DRAFT, crmDeletionDocument } from "@/lib/crm-privacy-content";

export const metadata = { title: "Eliminación de datos del CRM | CONECTAMOS", description: crmDeletionDocument.summary,
  robots: { index: !CRM_PRIVACY_DRAFT, follow: !CRM_PRIVACY_DRAFT } };

export default function CrmDeletionPage() { return <CrmPublicPolicy document={crmDeletionDocument} />; }
