import { configuredFinancialRuntime } from "@/lib/crm-financial-server-runtime";
import { createFinancialReturnPost } from "@/lib/crm-financial-return-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const POST=createFinancialReturnPost(configuredFinancialRuntime);
