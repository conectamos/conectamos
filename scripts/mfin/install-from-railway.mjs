import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { bootstrapConectamosDedicatedLoginsGateOff, installConectamosGateOff, sourceRevision, verifyInstallContext } from "./install-conectamos-mfin.mjs";

const deployment = Object.freeze({
  projectId: "43d95469-d748-4345-b32e-30cd323f1491",
  environmentId: "89a6df5d-934e-4a08-849f-604387c7927d",
  serviceId: "2b347e3f-00ee-4ffe-b572-73ffa6c426ba",
});

/** Called after the ordinary CONECTAMOS CRM schema chain in the same Railway predeploy. */
export async function installConectamosFromRailway(env = process.env, dependencies = {}) {
  const schema = env.CRM_FINANCIAL_SCHEMA_INSTALL_ENABLED;
  const logins = env.CRM_FINANCIAL_SCHEMA_LOGIN_BOOTSTRAP_ENABLED;
  if (![schema,logins].every(value=>[undefined,"","false","true"].includes(value))) throw new Error("MFIN installation flags invalid.");
  if(schema!=="true" && logins!=="true")return { gate:"disabled", skipped:true };
  const approved = {
    ...deployment, sourceRevision, commit:env.CRM_FINANCIAL_SCHEMA_INSTALL_COMMIT,
    loginBootstrap:logins==="true" && env.CRM_FINANCIAL_SCHEMA_LOGIN_BOOTSTRAP_COMMIT===env.CRM_FINANCIAL_SCHEMA_INSTALL_COMMIT,
  };
  const stage = schema==="true" ? (logins==="true" ? "combined":"schema") : "logins";
  verifyInstallContext(env,approved,stage);
  const ownerUrl=env.DATABASE_URL;
  if(!ownerUrl)throw new Error("MFIN installation database unavailable.");
  const sqlDir=dependencies.sqlDir??fileURLToPath(new URL("../",import.meta.url));
  const createClient=dependencies.createClient??await defaultClientFactory();
  const args={env,approved,ownerUrl,sqlDir,createClient};
  return stage==="logins" ? bootstrapConectamosDedicatedLoginsGateOff(args) : installConectamosGateOff(args);
}

async function defaultClientFactory() {
  const {Client}=(await import("pg")).default;
  return config=>new Client(config);
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {
    const result=await installConectamosFromRailway();
    // All returned receipt fields are non-secret. TLS material contains only the independently pinned public root PEM.
    console.log(JSON.stringify(result));
  } catch {
    console.error("Instalación MFIN CONECTAMOS no acreditada. Las funciones financieras conservan sus guardas.");
    process.exitCode=1;
  }
}
