import "server-only";
import {verify,type KeyObject} from "node:crypto";
import {PrismaClient} from "@/app/generated/prisma/client";
import {PrismaPg} from "@prisma/adapter-pg";
import {canonicalFinancialAuthority,financialAuthoritySigningBytes,financialRecipientDigest,parseFinancialAuthority,readAuthorityPublicKey,type FinancialAuthoritySnapshot} from "./crm-financial-authority";
import {APPROVED_FINANCIAL_REUSE_DIGEST,FINANCIAL_REUSE_VERSION} from "./crm-financial-consent";
import {createFinancialDatabaseConnection,financialDatabaseRoleIdentity} from "./crm-financial-db";
import {readCrmBody} from "./crm-http";
import {getMetaAttentionScope} from "./crm-meta";
import {isMetaRecipient} from "./crm-meta-identity";
import {readPilotConfig} from "./crm-pilot-auth";
import type {CrmDatabase,CrmDb} from "./crm-storage";

export const FINANCIAL_AUTHORITY_ADMISSION_PATH="/api/movil-ai-mfin/authority-admission";
const maxAge=120_000, windowMargin=120_000;
const day=86_400_000;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const casePattern=/^MFIN-[a-f0-9]{32}$/;
const eventPattern=/^MFIN-E-[a-f0-9]{32}$/;
const digest=/^[a-f0-9]{64}$/;
const keyPattern=/^[A-Za-z0-9_-]{1,64}$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>object(v)&&Object.keys(v).length===keys.length&&keys.every(key=>Object.hasOwn(v,key));
const date=(v:unknown):v is string=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const iso=(v:string|Date)=>new Date(v).toISOString();
const timestamp=(v:string)=>Date.parse(v);

export type FinancialAuthorityAdmissionSource={inboundId:string;sourceVersion:number;recipientDigest:string;observedAt:string;windowExpiresAt:string};
type AdmissionBase={version:1;requestRef:string;caseRef:string;conversationId:string;issuedAt:string;expiresAt:string};
export type FinancialAuthorityAdmissionRequest=AdmissionBase&({operation:"read-source"}|{operation:"register";source:FinancialAuthorityAdmissionSource;
  snapshot:FinancialAuthoritySnapshot;snapshotSignature:string});
type Result={status:"source";source:FinancialAuthorityAdmissionSource}|{status:"registered"|"duplicate"};
type RoleEvidence={sessionUser:string;currentUser:string;safeLogin:boolean;safeGroup:boolean;member:boolean;otherMember:boolean;canSelect:boolean;canInsert:boolean;canMutate:boolean;directoryReadOrWrite:boolean;loginDirectAccess:boolean;sourceExecute:boolean;reuseReady:boolean};
type LockedSource={conversationId:string;sourceVersion:number;inboundId:string;recipient:string;lastInboundAt:Date|string};
type RegistryRow={caseRef:string;conversationId:string;revision:number;issuerKeyId:string;snapshot:unknown;signature:string};

export const financialAuthorityAdmissionSigningBytes=(request:unknown)=>Buffer.from("conectamos-financial-authority-admission-v1\n"+canonicalFinancialAuthority(request),"utf8");
function signatureBytes(value:unknown):Buffer|null{
  if(typeof value!=="string"||! /^[A-Za-z0-9_-]{86}$/.test(value))return null;
  const bytes=Buffer.from(value,"base64url");
  return bytes.length===64&&bytes.toString("base64url")===value?bytes:null;
}
function verifySignature(publicKey:KeyObject,bytes:Uint8Array,encoded:unknown){
  const signature=signatureBytes(encoded);
  return !!signature&&verify(null,bytes,publicKey,signature);
}
function validSource(v:unknown):v is FinancialAuthorityAdmissionSource{
  return exact(v,["inboundId","sourceVersion","recipientDigest","observedAt","windowExpiresAt"])&&
    typeof v.inboundId==="string"&&uuid.test(v.inboundId)&&integer(v.sourceVersion)&&typeof v.recipientDigest==="string"&&digest.test(v.recipientDigest)&&
    date(v.observedAt)&&date(v.windowExpiresAt)&&timestamp(v.windowExpiresAt)>timestamp(v.observedAt)+windowMargin;
}
function fresh(req:AdmissionBase,now:Date){
  const issued=timestamp(req.issuedAt),expiry=timestamp(req.expiresAt),clock=now.getTime();
  return Number.isFinite(clock)&&issued<=clock+5_000&&issued>=clock-maxAge&&expiry>clock&&expiry>issued&&expiry-issued<=maxAge;
}
function parseRequest(v:unknown):FinancialAuthorityAdmissionRequest|null{
  if(!object(v)||!['read-source','register'].includes(String(v.operation)))return null;
  const base=["version","operation","requestRef","caseRef","conversationId","issuedAt","expiresAt"];
  if(!exact(v,v.operation==="register"?[...base,"source","snapshot","snapshotSignature"]:base)||v.version!==1||
    typeof v.requestRef!=="string"||!eventPattern.test(v.requestRef)||typeof v.caseRef!=="string"||!casePattern.test(v.caseRef)||
    typeof v.conversationId!=="string"||!uuid.test(v.conversationId)||!date(v.issuedAt)||!date(v.expiresAt))return null;
  if(v.operation==="register"){
    const snapshot=parseFinancialAuthority(v.snapshot);
    if(!validSource(v.source)||!snapshot||snapshot.revision!==1||snapshot.operation.kind!=="consent"||snapshot.actDigest!==APPROVED_FINANCIAL_REUSE_DIGEST||
      snapshot.consentVersion!==FINANCIAL_REUSE_VERSION||Object.hasOwn(snapshot,"historicalRiskConsentDigest")||
      snapshot.caseRef!==v.caseRef||snapshot.conversationId!==v.conversationId||
      snapshot.sourceVersion!==v.source.sourceVersion||snapshot.inboundId!==v.source.inboundId||snapshot.recipientDigest!==v.source.recipientDigest||
      Math.min(snapshot.sessionRemaining,snapshot.slotRemaining)<3||snapshot.slotRemaining>18||!signatureBytes(v.snapshotSignature))return null;
  }
  return v as unknown as FinancialAuthorityAdmissionRequest;
}

async function roleAllowed(tx:CrmDb,expected:string){
  const group=financialDatabaseRoleIdentity("authority").currentUser;
  const [r]=await tx.$queryRawUnsafe<RoleEvidence[]>(`SELECT session_user::text AS "sessionUser",current_user::text AS "currentUser",
    (login.rolcanlogin AND NOT(login.rolinherit OR login.rolsuper OR login.rolcreaterole OR login.rolcreatedb OR login.rolreplication OR login.rolbypassrls)) AS "safeLogin",
    (NOT(grp.rolcanlogin OR grp.rolsuper OR grp.rolcreaterole OR grp.rolcreatedb OR grp.rolreplication OR grp.rolbypassrls)) AS "safeGroup",
    (pg_has_role(session_user,$1,'MEMBER') AND NOT pg_has_role(session_user,$1,'USAGE') AND
      (SELECT count(*) FROM pg_auth_members m WHERE m.member=login.oid)=1 AND
      EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=login.oid AND m.roleid=grp.oid AND NOT m.admin_option)) AS member,
    (pg_has_role(session_user,'crm_financial_runtime','MEMBER') OR pg_has_role(session_user,'crm_financial_webhook','MEMBER') OR
      pg_has_role(current_user,'crm_financial_runtime','MEMBER') OR pg_has_role(current_user,'crm_financial_webhook','MEMBER')) AS "otherMember",
    has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','SELECT') AS "canSelect",
    has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','INSERT') AS "canInsert",
    (has_table_privilege(current_user,'public."CrmFinancialAuthorityRevision"','UPDATE,DELETE,TRUNCATE') OR has_any_column_privilege(current_user,'public."CrmFinancialAuthorityRevision"','UPDATE')) AS "canMutate",
    EXISTS(SELECT 1 FROM unnest(ARRAY['public."CrmConversation"','public."CrmMessage"','public."CrmContactAlias"']) AS names(name)
      WHERE has_any_column_privilege(current_user,name,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(current_user,name,'DELETE,TRUNCATE')) AS "directoryReadOrWrite",
    (EXISTS(SELECT 1 FROM unnest(ARRAY['public."CrmConversation"','public."CrmMessage"','public."CrmContactAlias"','public."CrmFinancialAuthorityRevision"']) AS names(name)
      WHERE has_any_column_privilege(session_user,name,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(session_user,name,'DELETE,TRUNCATE')) OR
      has_function_privilege(session_user,'public.crm_financial_authority_admission_source(uuid,text,text,timestamp with time zone)','EXECUTE')) AS "loginDirectAccess",
    has_function_privilege(current_user,'public.crm_financial_authority_admission_source(uuid,text,text,timestamp with time zone)','EXECUTE') AS "sourceExecute",
    public.crm_financial_reuse_ready() AS "reuseReady"
    FROM pg_roles login CROSS JOIN pg_roles grp WHERE login.rolname=session_user AND grp.rolname=current_user`,group);
  return r?.sessionUser===expected&&r.currentUser===group&&r.safeLogin===true&&r.safeGroup===true&&r.member===true&&r.otherMember===false&&r.canSelect===true&&r.canInsert===true&&r.canMutate===false&&
    r.directoryReadOrWrite===false&&r.loginDirectAccess===false&&r.sourceExecute===true&&r.reuseReady===true;
}

type Provision={enabled:boolean;database:CrmDatabase;databaseRole:string;issuerKeyId:string;publicKey:KeyObject;recipientKey:string;caseRef:string;conversationId:string;
  env:NodeJS.ProcessEnv;now?:()=>Date};

/** Deliberately separate from financial dispatch/runtime and ordinary CRM authentication. */
export function createFinancialAuthorityAdmissionService(options:Provision){
  if(options.enabled!==true||options.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED!=="true"||!keyPattern.test(options.databaseRole)||
    options.databaseRole==="crm_financial_authority_writer"||!keyPattern.test(options.issuerKeyId)||options.publicKey.asymmetricKeyType!=="ed25519"||
    !digest.test(options.recipientKey)||!casePattern.test(options.caseRef)||!uuid.test(options.conversationId))return null;
  const now=options.now??(()=>new Date()),recipientKey=Buffer.from(options.recipientKey,"hex");
  function scopeCurrent(clock:Date){
    try{
      const pilot=readPilotConfig(clock,options.env),line=getMetaAttentionScope(options.env);
      if(options.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED!=="true"||options.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF!==options.caseRef||
        options.env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID!==options.conversationId||!line||!pilot.ids.includes(options.conversationId)||pilot.paused.includes(options.conversationId))return null;
      return {pilot,line};
    }catch{return null;}
  }
  function authenticated(value:unknown){
    if(!exact(value,["keyId","request","signature"])||value.keyId!==options.issuerKeyId)return null;
    const request=parseRequest(value.request);
    if(!request||request.caseRef!==options.caseRef||request.conversationId!==options.conversationId||!fresh(request,now())||
      !verifySignature(options.publicKey,financialAuthorityAdmissionSigningBytes(request),value.signature))return null;
    if(request.operation==="register"&&!verifySignature(options.publicKey,financialAuthoritySigningBytes(request.snapshot),request.snapshotSignature))return null;
    return request;
  }
  async function readLockedSource(tx:CrmDb,clock:Date,scope:NonNullable<ReturnType<typeof scopeCurrent>>):Promise<FinancialAuthorityAdmissionSource|null>{
    const rows=await tx.$queryRawUnsafe<LockedSource[]>(`SELECT * FROM public.crm_financial_authority_admission_source($1::uuid,$2::text,$3::text,$4::timestamptz)`,
      options.conversationId,scope.line.wabaId,scope.line.phoneNumberId,scope.pilot.startsAt);
    if(rows.length!==1)return null;
    const row=rows[0],lastInbound=Date.parse(iso(row.lastInboundAt)),windowExpiresAt=new Date(lastInbound+day).toISOString();
    if(row.conversationId!==options.conversationId||!uuid.test(row.inboundId)||!integer(row.sourceVersion)||!isMetaRecipient(row.recipient)||
      lastInbound>clock.getTime()||lastInbound<timestamp(scope.pilot.startsAt)||timestamp(windowExpiresAt)<=clock.getTime()+windowMargin)return null;
    return {inboundId:row.inboundId,sourceVersion:row.sourceVersion,recipientDigest:financialRecipientDigest(recipientKey,options.conversationId,scope.line.wabaId,scope.line.phoneNumberId,row.recipient),
      observedAt:clock.toISOString(),windowExpiresAt};
  }
  return {
    async execute(value:unknown):Promise<Result|null|"unauthenticated">{
      const request=authenticated(value);if(!request)return "unauthenticated";
      if(!scopeCurrent(now()))return null;
      return options.database.$transaction(async tx=>{
        if(!await roleAllowed(tx,options.databaseRole))return null;
        const before=now(),scope=scopeCurrent(before);
        if(!scope||!fresh(request,before))return null;
        const current=await readLockedSource(tx,before,scope);
        const checkedAt=now(),latest=scopeCurrent(checkedAt);
        if(!current||!latest||latest.pilot.startsAt!==scope.pilot.startsAt||latest.line.wabaId!==scope.line.wabaId||latest.line.phoneNumberId!==scope.line.phoneNumberId||!fresh(request,checkedAt))return null;
        if(request.operation==="read-source")return {status:"source",source:{...current,observedAt:checkedAt.toISOString()}};
        const {source,snapshot,snapshotSignature}=request,clock=checkedAt.getTime();
        if(source.inboundId!==current.inboundId||source.sourceVersion!==current.sourceVersion||source.recipientDigest!==current.recipientDigest||source.windowExpiresAt!==current.windowExpiresAt||
          timestamp(source.observedAt)>clock||timestamp(source.observedAt)<clock-maxAge||timestamp(snapshot.issuedAt)<timestamp(source.observedAt)||timestamp(snapshot.issuedAt)>clock+5_000||
          timestamp(snapshot.expiresAt)<=clock+windowMargin||timestamp(snapshot.expiresAt)>timestamp(current.windowExpiresAt)||timestamp(snapshot.expiresAt)>timestamp(scope.pilot.expiresAt))return null;
        await tx.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))`,"crm-financial-case:"+options.caseRef);
        const existing=await tx.$queryRawUnsafe<RegistryRow[]>(`SELECT "caseRef","conversationId",revision,"issuerKeyId",snapshot,signature FROM public."CrmFinancialAuthorityRevision"
          WHERE "caseRef"=$1 OR "conversationId"=$2::uuid ORDER BY revision DESC LIMIT 2`,options.caseRef,options.conversationId);
        if(existing.length){
          const prior=existing[0];
          return existing.length===1&&prior.caseRef===options.caseRef&&prior.conversationId===options.conversationId&&prior.revision===1&&prior.issuerKeyId===options.issuerKeyId&&
            prior.signature===snapshotSignature&&canonicalFinancialAuthority(prior.snapshot)===canonicalFinancialAuthority(snapshot)?{status:"duplicate"}:null;
        }
        if(!fresh(request,now())||!scopeCurrent(now()))return null;
        const inserted=await tx.$queryRawUnsafe<{revision:number}[]>(`INSERT INTO public."CrmFinancialAuthorityRevision" ("caseRef",revision,"conversationId","issuerKeyId",snapshot,signature)
          VALUES($1,1,$2::uuid,$3,$4::jsonb,$5) RETURNING revision`,options.caseRef,options.conversationId,options.issuerKeyId,JSON.stringify(snapshot),snapshotSignature);
        if(inserted.length!==1||inserted[0].revision!==1)throw Error("Authority admission failed");
        return {status:"registered"};
      });
    },
  };
}

type AdmissionService=NonNullable<ReturnType<typeof createFinancialAuthorityAdmissionService>>;
const reply=(status:number,value:object)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const closed=()=>reply(404,{error:"AUTHORITY_ADMISSION_UNAVAILABLE"});
function originAllowed(request:Request){
  const url=new URL(request.url),host=request.headers.get("host"),protocol=request.headers.get("x-forwarded-proto");
  return request.method==="POST"&&url.pathname===FINANCIAL_AUTHORITY_ADMISSION_PATH&&!url.search&&!url.hash&&
    (url.origin==="https://conectamos.app"||host==="conectamos.app"&&protocol==="https")&&!request.headers.has("cookie")&&!request.headers.has("authorization")&&
    !request.headers.has("origin")&&request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()==="application/json";
}

export function createFinancialAuthorityAdmissionPost(context:()=>AdmissionService|null){
  return async(request:Request)=>{
    try{
      if(!originAllowed(request))return closed();
      const service=context();if(!service)return closed();
      const raw=await readCrmBody(request,16_384,5_000),value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
      const result=await service.execute(value);if(result==="unauthenticated")return closed();
      return result?reply(200,result):reply(409,{error:"AUTHORITY_ADMISSION_BLOCKED"});
    }catch{return closed();}
  };
}

let installed:{connection:string;database:CrmDatabase}|undefined;
export function configuredFinancialAuthorityAdmission(env=process.env){
  if(env.CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED!=="true")return null;
  const connection=createFinancialDatabaseConnection(env,"authority"),role=env.CRM_FINANCIAL_AUTHORITY_ROLE,issuerKeyId=env.CRM_FINANCIAL_ISSUER_KEY_ID,
    issuer=env.CRM_FINANCIAL_ISSUER_PUBLIC_KEY,recipientKey=env.CRM_FINANCIAL_RECIPIENT_KEY,caseRef=env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CASE_REF,conversationId=env.CRM_FINANCIAL_AUTHORITY_ADMISSION_CONVERSATION_ID;
  if(!connection||!role||!issuerKeyId||!issuer||!recipientKey||!caseRef||!conversationId)return null;
  const publicKey=readAuthorityPublicKey(issuer);if(!publicKey)return null;
  if(installed&&installed.connection!==connection.connectionString)return null;
  if(!installed){const {databaseIdentity:_,...pg}=connection;installed={connection:connection.connectionString,database:new PrismaClient({adapter:new PrismaPg(pg)})};}
  return createFinancialAuthorityAdmissionService({enabled:true,database:installed.database,databaseRole:role,issuerKeyId,publicKey,recipientKey,caseRef,conversationId,env});
}
