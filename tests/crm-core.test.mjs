import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {core,admin,advisor} from './crm-test-helpers.mjs';

test('CRM permissions use nominal selected profile, never base administrator role',()=>{
  const base={id:2,activo:true,sedeId:1,rolNombre:'ADMIN',sessionKey:'private-session',perfilId:10,perfilTipo:'VENDEDOR'};
  assert.equal(core.canAccessCrm(base),true);
  const actor=core.crmActor(base);assert.equal(actor.central,false);assert.equal(actor.key,'profile:10');
  for(const perfilTipo of ['BODEGA','FACTURADOR','AUDITOR','SUPERVISOR_TIENDA','APOYO_OPERATIVO','UNKNOWN'])assert.equal(core.canAccessCrm({...base,perfilTipo}),false);
  assert.equal(core.canAccessCrm({...base,activo:false}),false);
  assert.throws(()=>core.crmActor({...base,sessionKey:null}),{status:403});
  assert.equal(core.crmActor({...base,perfilTipo:'ADMINISTRADOR'}).central,true);
  assert.equal(core.crmActor({...base,perfilId:null,perfilTipo:null}).central,true);
  const auditSession={...base,rolNombre:'AUDITOR',perfilTipo:'AUDITOR',perfilId:14};
  assert.equal(core.canManageCrm(auditSession),true);assert.equal(core.crmActor(auditSession).role,'auditor');
  assert.equal(core.crmActor({...auditSession,perfilId:null,perfilTipo:null}).central,true);
  assert.equal(core.crmActor({...auditSession,perfilTipo:'VENDEDOR'}).central,false);
  assert.equal(core.canAccessCrm({...auditSession,perfilTipo:'SUPERVISOR_TIENDA'}),false);
  assert.equal(core.canManageCrm({...auditSession,perfilId:null}),false);
  assert.deepEqual(core.publicCrmActor(core.crmActor(auditSession)),{userId:2,profileId:14,key:'profile:14',name:'Usuario',central:true,sedeId:1,role:'auditor',canManageAdvisors:true,canManageQuickReplies:false});
  core.assertCrmTeamManager(core.crmActor(auditSession));
  assert.throws(()=>core.assertCrmAdministrator(core.crmActor(auditSession)),{status:403});
  assert.throws(()=>core.assertCrmTeamManager({...advisor,role:'auditor'}),{status:403});
  assert.equal(Object.hasOwn(core.publicCrmActor(advisor),'sessionKey'),false);
  assert.equal(Object.hasOwn(core.publicCrmActor(admin),'sessionKey'),false);
});
test('strict filters and versioned mutations reject unknown fields and invalid commercial states',()=>{
  assert.equal(core.parseCrmFilters(new URLSearchParams('stage=venta_realizada&filter=open')).stage,'venta_realizada');
  assert.throws(()=>core.parseCrmFilters(new URLSearchParams('page=-1')));
  assert.throws(()=>core.parseCrmFilters(new URLSearchParams('filter=all&filter=mine')));
  assert.throws(()=>core.parseCrmFilters(new URLSearchParams('scope=foreign')));
  assert.throws(()=>core.parseCrmMutation({action:'assign',version:1,requestId:randomUUID(),profileId:1,role:'ADMIN'}));
  assert.throws(()=>core.parseCrmMutation({action:'stage',version:1,requestId:randomUUID(),stage:'inventado'}));
  assert.equal(core.parseCrmMutation({action:'assign',version:1,requestId:randomUUID(),profileId:null}).profileId,null);
  assert.deepEqual(core.parseCrmMutation({action:'tags',version:1,requestId:randomUUID(),tags:['Interesado','Interesado']}).tags,['Interesado']);
  const financialName='Financiera de nombre largo '.repeat(9).trim();
  assert.deepEqual(core.parseCrmMutation({action:'tags',version:1,requestId:randomUUID(),tags:[financialName,financialName]}).tags,[financialName]);
  assert.equal(core.parseCrmFilters(new URLSearchParams({tag:financialName})).tag,financialName);
  assert.deepEqual(core.parseCrmMutation({action:'tags',version:1,requestId:randomUUID(),tags:[' Histórica ','Histórica']}).tags,[' Histórica ','Histórica']);
  assert.equal(core.parseCrmFilters(new URLSearchParams({tag:' Histórica '})).tag,' Histórica ');
  for(const dueAt of ['2026-11-29','2026-11-29T15:00:00','2026-02-30T15:00:00Z'])assert.throws(()=>core.parseCrmMutation({action:'task',version:1,requestId:randomUUID(),text:'Llamar',dueAt}));
  assert.equal(core.parseCrmMutation({action:'task',version:1,requestId:randomUUID(),text:'Llamar',dueAt:'2026-11-29T10:00:00-05:00'}).dueAt,'2026-11-29T15:00:00.000Z');
});

test('customer rename normalizes visible names, supports reset and rejects empty or oversized input',()=>{
  const rename=name=>core.parseCrmMutation({action:'rename',name,version:1,requestId:randomUUID()});
  assert.equal(rename('  Jose\u0301\n\t de\u00a0la  Cruz\u0000 ').name,'José de la Cruz');
  assert.equal(rename('Cliente <em>especial</em> 👩‍💼').name,'Cliente <em>especial</em> 👩‍💼');
  assert.equal(rename('X'.repeat(160)).name.length,160);assert.equal(rename(null).name,null);
  for(const name of [undefined,1,{},'',' \n\t ','\u0000\u0007','\u200b','X'.repeat(161)])assert.throws(()=>rename(name),{status:400});
  assert.throws(()=>core.parseCrmMutation({action:'rename',name:'Cliente',customName:'Otro',version:1,requestId:randomUUID()}),{status:400});
});
