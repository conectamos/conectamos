import { configuredFinancialRuntime } from "@/lib/crm-financial-server-runtime";
import { createFinancialConsentPollPost } from "@/lib/crm-financial-consent-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const POST=createFinancialConsentPollPost(configuredFinancialRuntime);
