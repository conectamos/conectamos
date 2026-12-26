import { configuredFinancialRuntime } from "@/lib/crm-financial-server-runtime";
import { createFinancialContinuationPost } from "@/lib/crm-financial-continuation-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const POST=createFinancialContinuationPost(configuredFinancialRuntime);
