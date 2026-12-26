import {configuredFinancialAuthorityAdmission,createFinancialAuthorityAdmissionPost} from "@/lib/crm-financial-authority-admission";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const POST=createFinancialAuthorityAdmissionPost(configuredFinancialAuthorityAdmission);
