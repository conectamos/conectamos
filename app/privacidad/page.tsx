import CrmPublicPolicy from "@/app/_components/crm-public-policy";
import { CRM_PRIVACY_DRAFT, crmPrivacyDocument } from "@/lib/crm-privacy-content";

export const metadata = { title: "Privacidad del CRM | CONECTAMOS", description: crmPrivacyDocument.summary,
  robots: { index: !CRM_PRIVACY_DRAFT, follow: !CRM_PRIVACY_DRAFT } };

export default function CrmPrivacyPage() { return <CrmPublicPolicy document={crmPrivacyDocument} />; }
