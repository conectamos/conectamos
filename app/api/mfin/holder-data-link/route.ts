import {configuredFinancialHolderDataLinkRuntime} from "@/lib/crm-financial-holder-data-link-runtime";
import {createFinancialHolderDataLinkPost} from "@/lib/crm-financial-holder-data-link-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const POST=createFinancialHolderDataLinkPost(configuredFinancialHolderDataLinkRuntime);
