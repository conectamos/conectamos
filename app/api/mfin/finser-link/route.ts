import { configuredFinancialRuntime } from "@/lib/crm-financial-server-runtime";
import { createFinancialLinkPost } from "@/lib/crm-financial-link-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const POST=createFinancialLinkPost(configuredFinancialRuntime);
