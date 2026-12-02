import assert from 'node:assert/strict';
import test from 'node:test';
import {hookProbe,renderWorkspace} from './helpers/crm-ui-harness.mjs';
const policy={mode:'manual',version:1,updatedAt:'2026-11-28T15:00:00Z'};
function probe(overrides={}){
  const calls=[],props={policy,canManage:true,disabled:false,save:async input=>{calls.push(input);},...overrides};
  const p=hookProbe('app/dashboard/crm/team-panel.tsx',props,{}, {},[],'AssignmentPolicy');
  return {...p,calls,async choose(mode){p.nodes(node=>node.type==='select')[0].props.onChange({target:{value:mode}});await p.flush();},async submit(){p.nodes(node=>node.type==='form')[0].props.onSubmit({preventDefault(){}});await p.flush();}};
}
test('policy control requires a deliberate administrator save and describes verified campaign referrals',async()=>{
  const p=probe();assert.equal(p.calls.length,0);assert.match(p.html(),/Modo actual: <strong>Manual/);
  assert.match(p.html(),/referencia nueva de una campaña activa/);assert.match(p.html(),/nunca ha tenido asesor/);
  await p.submit();assert.equal(p.calls.length,0);await p.choose('automatic');assert.equal(p.calls.length,0);await p.submit();
  assert.equal(p.calls.length,1);assert.equal(p.calls[0].mode,'automatic');assert.equal(p.calls[0].version,1);assert.match(p.calls[0].requestId,/^[a-f0-9-]{36}$/);
  for(const props of [{canManage:false},{disabled:true}]){const view=probe(props);assert.equal(view.calls.length,0);if(props.canManage===false){assert.doesNotMatch(view.html(),/<form|<select/);assert.match(view.html(),/Sólo administración/);}else assert.equal(view.nodes(node=>node.type==='select')[0].props.disabled,true);}
});
test('lost acknowledgement preserves chosen mode and request UUID for a safe repeat',async()=>{
  const attempts=[],p=probe({save:async input=>{attempts.push({...input});throw Error('Confirmación no recibida');}});
  await p.choose('automatic');await p.submit();assert.match(p.html(),/role="alert"/);assert.equal(p.nodes(node=>node.type==='select')[0].props.value,'automatic');
  await p.submit();assert.equal(attempts.length,2);assert.deepEqual(attempts[0],attempts[1]);
  p.updateProps({disabled:true});await p.submit();assert.equal(attempts.length,2);
});
test('Equipo receives the persisted automatic mode; only administration sees its editor while auditors retain membership management',()=>{
  const admin=renderWorkspace('admin-automatic-team'),auditor=renderWorkspace('auditor-automatic-team');
  for(const html of [admin,auditor]){assert.match(html,/Modo actual: <strong>Automático por turnos/);assert.match(html,/Los chats nuevos se reparten por turnos/);assert.match(html,/asignar o reasignar manualmente en ambos modos/);assert.match(html,/Agregar asesor al CRM/);assert.match(html,/>Retirar<\/button>/);assert.match(html,/>Repartir pendientes de campañas<\/button>/);}
  assert.match(admin,/Modo de asignación<select/);assert.match(admin,/>Guardar modo<\/button>/);
  assert.doesNotMatch(auditor,/Modo de asignación<select|>Guardar modo<\/button>/);assert.match(auditor,/Sólo administración puede cambiar/);
});
