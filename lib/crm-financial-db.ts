import "server-only";
import {X509Certificate} from "node:crypto";

const officialHost="postgres.railway.internal";
const officialRootFingerprint="1df96ace5a80591c9fcf9a09ec6b5c05cd58f26d1168b1dea7a461e1293629c7";
const accounts={
  runtime:{url:"CRM_FINANCIAL_DATABASE_URL",role:"CRM_FINANCIAL_DATABASE_ROLE",name:"crm_financial_runtime_login",group:"crm_financial_runtime"},
  webhook:{url:"CRM_FINANCIAL_WEBHOOK_DATABASE_URL",role:"CRM_FINANCIAL_WEBHOOK_ROLE",name:"crm_financial_webhook_login",group:"crm_financial_webhook"},
  authority:{url:"CRM_FINANCIAL_AUTHORITY_DATABASE_URL",role:"CRM_FINANCIAL_AUTHORITY_ROLE",name:"crm_financial_authority_writer_login",group:"crm_financial_authority_writer"},
} as const;
type FinancialDatabaseKind=keyof typeof accounts;

export function financialDatabaseRoleIdentity(kind:FinancialDatabaseKind){
  return {sessionUser:accounts[kind].name,currentUser:accounts[kind].group};
}

/** Every newly created physical pool connection activates only its approved group. */
export function financialDatabaseStartupOptions(kind:FinancialDatabaseKind):string{
  return `-c role=${financialDatabaseRoleIdentity(kind).currentUser}`;
}

/** The production client uses the same independently pinned public root as the gate-off installer. */
export function createFinancialDatabaseConnection(env:NodeJS.ProcessEnv,kind:FinancialDatabaseKind,now=new Date()){
  try{
    const account=accounts[kind],value=env[account.url],pem=env.CRM_FINANCIAL_PG_CA_PEM;
    if(!value||value===env.DATABASE_URL||env[account.role]!==account.name||!pem)return null;
    const blocks=pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    if(blocks?.length!==1||pem.trim()!==blocks[0].trim())return null;
    const root=new X509Certificate(blocks[0]);
    if(!root.ca||root.fingerprint256.replaceAll(":","").toLowerCase()!==officialRootFingerprint||!root.verify(root.publicKey)||
      !Number.isFinite(now.getTime())||now.getTime()<Date.parse(root.validFrom)||now.getTime()>=Date.parse(root.validTo))return null;
    const url=new URL(value),mode=url.searchParams.get("sslmode");
    if(!["postgres:","postgresql:"].includes(url.protocol)||url.hostname!==officialHost||url.hash||!url.password||
      decodeURIComponent(url.username)!==account.name||!/^\/[A-Za-z0-9_-]{1,63}$/.test(url.pathname)||
      (url.port&&url.port!=="5432")||[...url.searchParams.keys()].some(key=>key!=="sslmode")||url.searchParams.getAll("sslmode").length>1||
      mode!==null&&!["require","verify-ca","verify-full"].includes(mode))return null;
    // Node-postgres otherwise lets URL SSL query parameters replace the explicitly pinned CA.
    url.searchParams.delete("sslmode");
    return {connectionString:url.toString(),ssl:{ca:root.toString(),rejectUnauthorized:true as const,servername:officialHost},options:financialDatabaseStartupOptions(kind),
      connectionTimeoutMillis:10_000,lock_timeout:10_000,query_timeout:30_000,statement_timeout:30_000,
      databaseIdentity:url.hostname+":"+(url.port||"5432")+url.pathname};
  }catch{return null;}
}
