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
  assert.deepEqual(core.publicCrmActor(core.crmActor(auditSession)),{userId:2,profileId:14,key:'profile:14',name:'Usuario',central:true,sedeId:1,role:'auditor',canManageAdvisors:false,canManageQuickReplies:false});
  assert.equal(Object.hasOwn(core.publicCrmActor(advisor),'sessionKey'),false);
  assert.equal(Object.hasOwn(core.publicCrmActor(admin),'sessionKey'),false);
});
test('conversion weights use a minimum real sample and remain bounded with a baseline turn',()=>{
  assert.equal(core.crmAssignmentWeight(0,0),1);assert.equal(core.crmAssignmentWeight(4,4),1);
  assert.equal(core.crmAssignmentWeight(10,0),1);assert.equal(core.crmAssignmentWeight(10,5),3);
  assert.equal(core.crmAssignmentWeight(5,5),5);assert.equal(core.crmAssignmentWeight(5,500),5);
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
  for(const dueAt of ['2026-11-29','2026-11-29T15:00:00','2026-02-30T15:00:00Z'])assert.throws(()=>core.parseCrmMutation({action:'task',version:1,requestId:randomUUID(),text:'Llamar',dueAt}));
  assert.equal(core.parseCrmMutation({action:'task',version:1,requestId:randomUUID(),text:'Llamar',dueAt:'2026-11-29T10:00:00-05:00'}).dueAt,'2026-11-29T15:00:00.000Z');
});
