import assert from 'node:assert/strict';
import test from 'node:test';
import {actors,hookProbe,renderWorkspace} from './helpers/crm-ui-harness.mjs';
const policy={mode:'manual',version:1,updatedAt:'2026-11-28T15:00:00Z'};
function probe(overrides={}){
  const calls=[],props={policy,canManage:true,disabled:false,save:async input=>{calls.push(input);},...overrides};
  const p=hookProbe('app/dashboard/crm/team-panel.tsx',props,{}, {},[],'AssignmentPolicy');
  return {...p,calls,async choose(mode){p.nodes(node=>node.type==='select')[0].props.onChange({target:{value:mode}});await p.flush();},async submit(){p.nodes(node=>node.type==='form')[0].props.onSubmit({preventDefault(){}});await p.flush();}};
}
test('policy control displays the saved selection and requires a deliberate administrator save',async()=>{
  const p=probe();assert.equal(p.calls.length,0);assert.match(p.html(),/<option value="manual" selected="">Manual<\/option>/);
  assert.doesNotMatch(p.html(),/Modo actual/);
  await p.submit();assert.equal(p.calls.length,0);await p.choose('automatic');assert.equal(p.calls.length,0);await p.submit();
  assert.equal(p.calls.length,1);assert.equal(p.calls[0].mode,'automatic');assert.equal(p.calls[0].version,1);assert.match(p.calls[0].requestId,/^[a-f0-9-]{36}$/);
  for(const props of [{canManage:false},{disabled:true}]){
    const view=probe(props);
    assert.equal(view.nodes(node=>node.type==='select')[0].props.disabled,true);
    assert.equal(view.calls.length,0);
    if(props.canManage===false)assert.doesNotMatch(view.html(),/>Guardar modo<\/button>/);
  }
});
test('lost acknowledgement preserves chosen mode and request UUID for a safe repeat',async()=>{
  const attempts=[],p=probe({save:async input=>{attempts.push({...input});throw Error('Confirmación no recibida');}});
  await p.choose('automatic');await p.submit();assert.match(p.html(),/role="alert"/);assert.equal(p.nodes(node=>node.type==='select')[0].props.value,'automatic');
  await p.submit();assert.equal(attempts.length,2);assert.deepEqual(attempts[0],attempts[1]);
  p.updateProps({disabled:true});await p.submit();assert.equal(attempts.length,2);
});
test('Equipo places its real controls before the ranking with help closed by default',()=>{
  const admin=renderWorkspace('admin-automatic-team'),auditor=renderWorkspace('auditor-automatic-team');
  for(const html of [admin,auditor]){
    const help=html.match(/<details([^>]*)>\s*<summary[^>]*>(?:(?!<\/summary>)[\s\S])*?Cómo funciona(?:(?!<\/summary>)[\s\S])*?<\/summary>(.*?)<\/details>/);
    assert.ok(help);
    assert.doesNotMatch(help[1],/\bopen\b/);
    assert.match(help[2],/Los chats nuevos se reparten por turnos/);
    assert.match(help[2],/referencia nueva de una campaña activa|referencia de una campaña activa/);
    assert.match(help[2],/asignar o reasignar manualmente en ambos modos/);
    assert.match(help[2],/Conexión y disponibilidad/);
    assert.match(help[2],/Sin clientes atendidos no se asigna posición/);
    assert.doesNotMatch(html.replace(help[0],''),/Modo actual|Los chats nuevos se reparten|Sin clientes atendidos no se asigna posición/);
    assert.match(html,/<option value="automatic" selected="">Automático por turnos<\/option>/);
    assert.match(html,/>Retirar<\/button>/);
    const heading=html.indexOf('Asesores del CRM</h1>');
    const add=html.indexOf('>Agregar asesor</button>');
    const distribute=html.indexOf('>Repartir pendientes</button>');
    const rank=html.indexOf('Ranking de conversión · 30 días');
    assert.ok(heading>=0&&heading<add&&add<distribute&&distribute<rank);
    for(const column of ['Atendidos','Ventas','Conversión'])assert.match(html,new RegExp(`<th[^>]*>${column}</th>`));
    assert.doesNotMatch(html,/Atendidos · 30 días|Ventas · 30 días|Conversión · 30 días<\/th>/);
  }
  assert.match(admin,/>Guardar modo<\/button>/);
  assert.doesNotMatch(auditor,/>Guardar modo<\/button>/);
  assert.match(auditor,/Sólo administración puede cambiar/);
});

test('pending redistribution uses the persisted automatic mode and blocks concurrent triggers',async()=>{
  let resolve;
  const calls=[];
  const props={team:[],candidates:[],canManage:true,busy:false,ready:true,loading:false,assignmentPolicy:{...policy},
    assignPendingCampaigns:async()=>{calls.push('redistribute');await new Promise(done=>{resolve=done;});},setMembership:async()=>false,openInbox(){}};
  const p=hookProbe('app/dashboard/crm/team-panel.tsx',props);
  const find=label=>p.nodes(node=>node.props?.children===label)[0]?.props;
  assert.equal(find('Repartir pendientes').disabled,true);
  find('Repartir pendientes').onClick();await p.flush();assert.deepEqual(calls,[]);
  p.updateProps({assignmentPolicy:{...policy,mode:'automatic'}});
  assert.equal(find('Repartir pendientes').disabled,false);
  find('Repartir pendientes').onClick();await p.flush();
  assert.equal(find('Repartiendo…').disabled,true);
  find('Repartiendo…').onClick();await p.flush();assert.deepEqual(calls,['redistribute']);
  resolve();await p.flush();assert.equal(find('Repartir pendientes').disabled,false);
  p.updateProps({canManage:false});assert.equal(find('Repartir pendientes'),undefined);
});

test('central advisor controls keep API confirmations and errors visible outside help',async()=>{
  for(const role of ['admin','auditor']){
    const actor=actors[role];
    const inbox={actor,schemaReady:true,total:0,page:1,pageSize:40,conversations:[],team:[],advisorCandidates:[],quickReplies:[],
      metrics:{pending:0,open:0,closed:0,conversion:0},assignmentPolicy:{...policy,mode:'automatic'}};
    const calls=[];
    let reply={assigned:1,considered:2};
    const p=hookProbe('app/dashboard/crm/workspace.tsx',{actor},{0:inbox,8:'team'},{fetch:async(url,init)=>{
      calls.push({url,method:init?.method,body:init?.body});
      if(url==='/api/crm/campaign-assignment')return reply instanceof Response?reply:Response.json(reply);
      return Response.json(inbox);
    }});
    const controls=()=>p.nodes(node=>typeof node.props?.assignPendingCampaigns==='function')[0].props;
    assert.equal(controls().canManage,true);
    assert.equal(controls().canManagePolicy,role==='admin');
    await controls().assignPendingCampaigns();
    assert.deepEqual(calls.filter(call=>call.method==='POST'),[{url:'/api/crm/campaign-assignment',method:'POST',body:'{}'}]);
    assert.match(p.html(),/role="status"[^>]*><p>Se asignó 1 chat de campaña\. Quedó 1 chat pendiente\./);
    reply=Response.json({error:'Meta no pudo validar las campañas.'},{status:503});
    await controls().assignPendingCampaigns();
    assert.match(p.html(),/role="alert"[^>]*><p>Meta no pudo validar las campañas\./);
  }
});
