import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createJiti } from 'jiti';
import { PGlite } from '@electric-sql/pglite';
export const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
export const {createCrmStore}=await jiti.import('../lib/crm-storage.ts');
export const core=await jiti.import('../lib/crm-core.ts');
export const templates=await jiti.import('../lib/crm-meta-templates.ts');
export const scope={phoneNumberId:'22000000000001',wabaId:'33000000000001'};
export const admin={userId:1,profileId:null,key:'admin:1',name:'Administrador de pruebas',central:true,sedeId:1,sessionKey:'admin-session'};
export const advisor={userId:2,profileId:10,key:'profile:10',name:'Asesor A',central:false,sedeId:1,sessionKey:'advisor-a-session'};
export const other={...advisor,profileId:11,key:'profile:11',name:'Asesor B',sessionKey:'advisor-b-session'};
export const auditor={...advisor,profileId:14,key:'profile:14',name:'Auditor de pruebas',central:true,sessionKey:'auditor-profile-session'};
export const directAuditor={userId:3,profileId:null,key:'admin:3',name:'Auditor directo',central:true,sedeId:2,sessionKey:'auditor-user-session'};
export const migration=readFileSync(path.join(root,'scripts/apply-crm-schema.sql'),'utf8');
export const adapter=db=>({$queryRawUnsafe:async(sql,...values)=>(await db.query(sql,values)).rows,$transaction:fn=>db.transaction(tx=>fn(adapter(tx)))});
export async function fixture(t){
  const db=new PGlite();t.after(()=>db.close());let current=new Date('2026-11-28T15:00:00Z'),sequence=0;
  await db.exec(`CREATE TABLE "Rol"(id integer PRIMARY KEY,nombre text NOT NULL);
    CREATE TABLE "Sede"(id integer PRIMARY KEY,nombre text,activa boolean NOT NULL DEFAULT true,"eliminadoEn" timestamptz);
    CREATE TABLE "Usuario"(id integer PRIMARY KEY,nombre text,activo boolean DEFAULT true,"sedeId" integer,"rolId" integer,"activeSessionKey" text,"activeSessionLastSeenAt" timestamptz);
    CREATE TABLE "PerfilVendedor"(id integer PRIMARY KEY,nombre text,tipo text,activo boolean NOT NULL DEFAULT true,"eliminadoEn" timestamptz,"activeSessionKey" text,"activeSessionLastSeenAt" timestamptz);
    CREATE TABLE "PerfilVendedorSede"(id serial PRIMARY KEY,"perfilVendedorId" integer,"sedeId" integer,UNIQUE("perfilVendedorId","sedeId"));
    INSERT INTO "Rol" VALUES(1,'ADMIN'),(2,'BODEGA'),(3,'AUDITOR');
    INSERT INTO "Sede"(id,nombre) VALUES(1,'Central'),(2,'Otra sede');
    INSERT INTO "Usuario" VALUES(1,'Administrador',true,1,1,'admin-session','2026-11-28T15:00:00Z'),(2,'Acceso sede',true,1,1,'base-session','2026-11-28T15:00:00Z'),(3,'Auditor directo',true,2,3,'auditor-user-session','2026-11-28T15:00:00Z');
    INSERT INTO "PerfilVendedor"(id,nombre,tipo,"activeSessionKey","activeSessionLastSeenAt") VALUES
      (10,'Asesor A','VENDEDOR','advisor-a-session','2026-11-28T15:00:00Z'),(11,'Asesor B','VENDEDOR','advisor-b-session','2026-11-28T15:00:00Z'),
      (12,'Facturador','FACTURADOR','facturador-session','2026-11-28T15:00:00Z'),(13,'Admin perfil','ADMINISTRADOR','admin-profile-session','2026-11-28T15:00:00Z'),(14,'Auditor de pruebas','AUDITOR','auditor-profile-session','2026-11-28T15:00:00Z');
    INSERT INTO "PerfilVendedorSede"("perfilVendedorId","sedeId") VALUES(10,1),(11,1),(12,1);`);
  await db.exec(migration);
  const store=createCrmStore(adapter(db),{now:()=>new Date(current),scope});
  const inbound=(contact='573000000001',overrides={})=>({id:`wamid.test_${++sequence}`,from:contact,phone:`+${contact}`,name:'Cliente de prueba',timestamp:current.toISOString(),type:'text',text:'Consulta de prueba',...overrides});
  const ingest=(messages,extra={})=>store.ingest({scope,messages,statuses:[],ignored:0,...extra});
  const list=async(actor=admin,filters={})=>store.inbox(actor,{search:'',filter:'all',page:1,...filters});
  const act=async(actor,id,action,values={})=>store.mutate(actor,id,{action,version:(await store.detail(actor,id)).conversation.version,requestId:randomUUID(),...values});
  const connect=async(actor=advisor)=>{await store.setAdvisor(admin,{profileId:actor.profileId,enabled:true});return store.presence(actor,{available:true});};
  const advance=ms=>{current=new Date(current.getTime()+ms);};
  const refreshSessions=async()=>{await db.query(`UPDATE "Usuario" SET "activeSessionLastSeenAt"=$1`,[current]);await db.query(`UPDATE "PerfilVendedor" SET "activeSessionLastSeenAt"=$1`,[current]);};
  return {db,store,inbound,ingest,list,act,connect,advance,refreshSessions,now:()=>new Date(current)};
}
