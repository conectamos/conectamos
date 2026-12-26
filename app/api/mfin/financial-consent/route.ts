import { configuredFinancialRuntime } from "@/lib/crm-financial-server-runtime";
import { configuredFinancialNativeReuseRuntime } from "@/lib/crm-financial-native-reuse-runtime";
import { createFinancialConsentIssuePost } from "@/lib/crm-financial-consent-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const POST=createFinancialConsentIssuePost(()=>configuredFinancialNativeReuseRuntime()??configuredFinancialRuntime());
