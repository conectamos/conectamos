"use client";

import { useEffect, useRef, useState } from "react";
import type { MarketingGrant } from "@/lib/marketing-types";
import styles from "./marketing.module.css";

type Permissions=Pick<MarketingGrant,"canDraft"|"canSync"|"canManageRules"|"canAnalyze">;
type Account={userId:number;name:string;profiles:{profileId:number|null;name:string}[]};
type Target={userId:number;profileId:number|null;name:string};
type Props={grants:MarketingGrant[];disabled:boolean;save:(target:Target,permissions:Permissions|null)=>Promise<boolean>;denied:(error:unknown)=>void};
const empty:Permissions={canDraft:false,canSync:false,canManageRules:false,canAnalyze:false};
const options:{key:keyof Permissions;label:string}[]=[{key:"canDraft",label:"Preparar y editar borradores"},{key:"canSync",label:"Sincronizar datos de Meta"},{key:"canManageRules",label:"Configurar reglas y ejecutar simulaciones"},{key:"canAnalyze",label:"Solicitar análisis de IA"}];

export default function AccessPanel({grants,disabled,save,denied}:Props) {
  const [query,setQuery]=useState(""),[accounts,setAccounts]=useState<Account[]>([]),[userId,setUserId]=useState("");
  const [target,setTarget]=useState<Target|null>(null),[permissions,setPermissions]=useState<Permissions>(empty),[confirm,setConfirm]=useState(false);
  const [loading,setLoading]=useState(false),[error,setError]=useState("");
  const currentQuery=useRef(query);currentQuery.current=query;
  useEffect(()=>{
    const q=query.trim();if(q.length<2)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{void(async()=>{
      try {
        const response=await fetch(`/api/marketing-ia/access?${new URLSearchParams({q})}`,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        const result=await response.json().catch(()=>null);
        if(!response.ok)throw Object.assign(new Error(result?.error||"No se pudieron buscar usuarios."),{status:response.status});
        if(!Array.isArray(result?.accounts))throw new Error("No se confirmó el resultado de la búsqueda.");
        if(!controller.signal.aborted&&currentQuery.current.trim()===q)setAccounts(result.accounts);
      }catch(failure){if(!controller.signal.aborted&&currentQuery.current.trim()===q){setError(failure instanceof Error?failure.message:"No se pudieron buscar usuarios.");denied(failure);}}
      finally{if(!controller.signal.aborted&&currentQuery.current.trim()===q)setLoading(false);}
    })();},250);
    return()=>{clearTimeout(timer);controller.abort();};
  },[query,denied]);
  const account=accounts.find(item=>String(item.userId)===userId);
  const existing=target?grants.find(item=>item.userId===target.userId&&item.profileId===target.profileId):null;
  function choose(selected:Target) {
    setTarget(selected);setConfirm(false);
    const grant=grants.find(item=>item.userId===selected.userId&&item.profileId===selected.profileId);
    setPermissions(grant?{canDraft:grant.canDraft,canSync:grant.canSync,canManageRules:grant.canManageRules,canAnalyze:grant.canAnalyze}:{...empty});
  }
  async function apply(revoke=false) {
    if(disabled||!target||revoke&&!confirm)return;
    if(await save(target,revoke?null:permissions)){setTarget(null);setConfirm(false);setUserId("");}
  }
  return <section className={styles.panel} aria-labelledby="marketing-access-title"><div className={styles.sectionHeader}><div><h2 id="marketing-access-title">Accesos autorizados</h2><p>Autoriza una cuenta y un perfil concreto. El acceso de consulta está incluido; las capacidades adicionales se eligen por separado.</p></div><span className={styles.status}>Administración central</span></div>
    <form onSubmit={event=>{event.preventDefault();void apply();}}>
      <div className={styles.formGrid}>
        <label className={`${styles.field} ${styles.full}`}>Buscar usuario<input type="search" value={query} maxLength={80} disabled={disabled} autoComplete="off" placeholder="Escribe al menos dos caracteres" onChange={event=>{setQuery(event.target.value);setAccounts([]);setUserId("");setTarget(null);setError("");setLoading(event.target.value.trim().length>=2);}}/><small>La búsqueda consulta usuarios reales. Selecciona también el perfil al que se aplicará el permiso.</small></label>
        <label className={styles.field}>Cuenta de acceso<select value={userId} disabled={disabled||loading||!accounts.length} onChange={event=>{setUserId(event.target.value);setTarget(null);setConfirm(false);}}><option value="">Seleccionar cuenta</option>{accounts.map(item=><option key={item.userId} value={item.userId}>{item.name}</option>)}</select></label>
        <label className={styles.field}>Perfil autorizado<select value={target&&account&&target.userId===account.userId?target.profileId===null?"base":String(target.profileId):""} disabled={disabled||!account} onChange={event=>{const selected=account?.profiles.find(item=>(item.profileId===null?"base":String(item.profileId))===event.target.value);if(account&&selected)choose({userId:account.userId,profileId:selected.profileId,name:selected.name});else setTarget(null);}}><option value="">Seleccionar perfil</option>{account?.profiles.map(item=><option key={item.profileId===null?"base":item.profileId} value={item.profileId===null?"base":item.profileId}>{item.name}</option>)}</select></label>
      </div>
      {loading&&<p className={styles.loading} role="status">Buscando usuarios…</p>}
      {!loading&&query.trim().length>=2&&!accounts.length&&!error&&<p className={styles.info}>No hay usuarios que coincidan con esta búsqueda.</p>}
      {error&&<p className={styles.alert} role="alert">{error}</p>}
      {target&&<div className={styles.permissionEditor}><h3 className={styles.subheading}>Permisos de {target.name}</h3><p className={styles.info}>Consulta de MARKETING IA incluida para este perfil. Esta autorización no concede publicación, activación de campañas ni gestión de otros accesos.</p><div className={styles.permissionOptions}>{options.map(option=><label key={option.key}><input type="checkbox" disabled={disabled} checked={permissions[option.key]} onChange={event=>setPermissions(value=>({...value,[option.key]:event.target.checked}))}/>{option.label}</label>)}</div><div className={styles.formActions}><button className={`${styles.button} ${styles.primary}`} type="submit" disabled={disabled}>{existing?"Guardar permisos":"Autorizar acceso"}</button></div>{existing&&<div className={styles.revokeAccess}><label><input type="checkbox" checked={confirm} disabled={disabled} onChange={event=>setConfirm(event.target.checked)}/>Confirmo retirar el acceso de {target.name} a MARKETING IA.</label><button type="button" className={`${styles.button} ${styles.danger}`} disabled={disabled||!confirm} onClick={()=>void apply(true)}>Retirar acceso</button></div>}</div>}
    </form>
    <h3 className={styles.subheading}>Autorizaciones vigentes</h3>{!grants.length?<p className={styles.info}>No hay autorizaciones adicionales. El administrador central conserva su acceso.</p>:<div className={styles.tableScroll}><table className={styles.table}><thead><tr><th>Usuario o perfil</th><th>Capacidades adicionales</th><th>Acción</th></tr></thead><tbody>{grants.map(grant=><tr key={`${grant.userId}:${grant.profileId??"base"}`}><td className={styles.nameCell}><strong>{grant.name}</strong><small>{grant.profileId===null?"Cuenta sin perfil seleccionado":"Perfil seleccionado"} · Consulta incluida</small></td><td>{options.filter(item=>grant[item.key]).map(item=>item.label).join(" · ")||"Sólo consulta"}</td><td><button className={styles.button} disabled={disabled} onClick={()=>choose({userId:grant.userId,profileId:grant.profileId,name:grant.name})}>Editar permisos</button></td></tr>)}</tbody></table></div>}
  </section>;
}
