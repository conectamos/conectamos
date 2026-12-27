import "server-only";
import {financialNativeReuseOnlyEnabled} from "./crm-financial-native-mode";

const flags=["CRM_FINANCIAL_HOLDER_DATA_LINK_ENABLED","CRM_FINANCIAL_HOLDER_DATA_LINK_APPROVED"] as const;
export function financialHolderDataLinkAttempted(env:NodeJS.ProcessEnv){
  return flags.some(key=>env[key]!==undefined&&env[key]!=="false");
}
export function financialHolderDataLinkEnabled(env:NodeJS.ProcessEnv){
  return flags.every(key=>env[key]==="true")&&financialNativeReuseOnlyEnabled(env);
}
