import assert from 'node:assert/strict';
import test from 'node:test';
import {renderWorkspace,workspaceSectionProbe} from './helpers/crm-ui-harness.mjs';

test('chat rail provides icon names and focus/hover tooltip text while preserving role-specific navigation',()=>{
  for(const role of ['advisor','admin','auditor']){
    const html=renderWorkspace(`${role}-chat`);
    assert.match(html,/data-chat-theme="light"/);
    for(const label of ['Bandeja','Cerrados','Tablero','Grupos']){assert.match(html,new RegExp(`aria-label="${label}" title="${label}"`));assert.match(html,new RegExp(`<span class="crm_railTooltip">${label}</span>`));}
    assert.equal(html.includes('aria-label="Equipo"'),role!=='advisor');assert.match(html,/href="\/dashboard" aria-label="Inicio"/);assert.match(html,/CONECTAMOS, ir al inicio/);
  }
});

test('conversation summary holds one set of metrics and leaves availability/live/refresh reachable outside the disclosure',()=>{
  const html=renderWorkspace('advisor-chat'),summary=html.indexOf('<details class="crm_summaryPanel"'),summaryEnd=html.indexOf('</details>',summary),metrics=html.indexOf('aria-label="Indicadores de conversaciones"');
  assert.ok(summary>=0&&metrics>summary&&metrics<summaryEnd);assert.equal((html.match(/aria-label="Indicadores de conversaciones"/g)||[]).length,1);
  assert.match(html.slice(summary,metrics),/>Resumen<\/span>/);assert.doesNotMatch(html.slice(summary,html.indexOf('>',summary)),/ open/);
  assert.ok(html.indexOf('aria-label="Actualizar conversaciones"')<summary);assert.ok(html.indexOf('type="checkbox"')<summary);assert.ok(html.indexOf('Actualización en vivo')<summary);
  const team=renderWorkspace('admin-team');assert.doesNotMatch(team,/data-chat-theme="light"/);
  const teamHeading=team.search(/<h1[^>]*>Asesores del CRM<\/h1>/),teamMetrics=team.indexOf('aria-label="Indicadores de conversaciones"');
  assert.ok(teamMetrics>=0&&teamMetrics<teamHeading);assert.equal((team.match(/aria-label="Indicadores de conversaciones"/g)||[]).length,1);
  assert.equal((team.slice(teamMetrics,teamHeading).match(/<article/g)||[]).length,4);
  assert.match(team,/\/branding\/conectamos-logo\.png/);
});

test('customer panel is on demand at every width, restores focus, and the composer keeps the message input outside its accessible action menu',async()=>{
  const html=renderWorkspace('advisor-chat');assert.match(html,/aria-controls="crm-contact-panel" aria-expanded="false"/);assert.match(html,/<aside id="crm-contact-panel"[^>]*hidden=""[^>]*data-open="false"/);
  assert.match(html,/class="[^"]*\bcrm_individualComposerRow\b/);assert.match(html,/<textarea id="crm-reply"/);assert.match(html,/Insertar respuesta rápida/);assert.match(html,/aria-label="Adjuntar y más opciones"/);
  const actions=html.indexOf('class="composer_actions_actions"');assert.ok(actions>=0);assert.ok(html.indexOf('<textarea id="crm-reply"')>html.indexOf('</details>',actions));
  const opened=renderWorkspace('advisor-contact');assert.match(opened,/aria-controls="crm-contact-panel" aria-expanded="true"/);assert.doesNotMatch(opened,/<aside id="crm-contact-panel"[^>]*hidden/);assert.match(opened,/aria-label="Volver al chat" title="Cerrar ficha"/);
  const focus=[],p=workspaceSectionProbe({environment:{document:{getElementById:id=>{assert.equal(id,'crm-contact-panel');return {querySelector:()=>({focus:()=>focus.push('panel')})};},querySelector:selector=>{assert.equal(selector,'[aria-controls="crm-contact-panel"]');return {focus:()=>focus.push('trigger')};}}}});
  try{await p.click('Ficha');await new Promise(resolve=>setTimeout(resolve,5));assert.equal(p.states.get(9),true);assert.deepEqual(focus,['panel']);p.nodes(node=>node.props?.['aria-label']==='Volver al chat')[0].props.onClick();await p.flush();assert.equal(p.states.get(9),false);assert.deepEqual(focus,['panel','trigger']);}finally{p.dispose();}
});

test('the chat header presents its identity and keeps the authorized delete action under the overflow disclosure',()=>{
  const html=renderWorkspace('admin-chat'), menu=html.indexOf('class="crm_chatMenu"');
  assert.match(html,/class="crm_chatMetadata"[^>]*>.*573000000000.*WhatsApp.*En atención.*Asesor:/);
  assert.ok(menu>html.indexOf('aria-label="Invitar a tienda"'));
  assert.match(html.slice(menu,html.indexOf('</details>',menu)),/Eliminar definitivamente el historial de esta conversación/);
  assert.doesNotMatch(renderWorkspace('advisor-chat'),/Eliminar definitivamente el historial de esta conversación/);
});
