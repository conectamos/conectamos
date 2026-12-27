import "server-only";

const legacyFlags=["CRM_FINANCIAL_CAPTURE_ENABLED","CRM_FINANCIAL_INSTALLATION_APPROVED","CRM_FINANCIAL_INSTITUTIONAL_APPROVED",
  "CRM_FINANCIAL_PRIVACY_APPROVED","CRM_FINANCIAL_DISPATCH_APPROVED","CRM_FINANCIAL_SOURCE_PROOF_APPROVED","CRM_FINANCIAL_REUSE_ACT_ENABLED"] as const;
const nativeFlags=["CRM_FINANCIAL_NATIVE_REUSE_ONLY_ENABLED","CRM_FINANCIAL_NATIVE_REUSE_ONLY_APPROVED"] as const;

export function financialNativeReuseOnlyEnabled(env:NodeJS.ProcessEnv){
  return nativeFlags.every(key=>env[key]==="true")&&legacyFlags.every(key=>env[key]==="false");
}

export function financialLegacyModeAllowed(env:NodeJS.ProcessEnv){
  return [...nativeFlags,"CRM_FINANCIAL_HOLDER_DATA_LINK_ENABLED","CRM_FINANCIAL_HOLDER_DATA_LINK_APPROVED"].every(key=>env[key]===undefined||env[key]==="false");
}
