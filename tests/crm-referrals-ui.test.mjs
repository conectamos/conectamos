import assert from 'node:assert/strict';
import test from 'node:test';
import {hookProbe} from './helpers/crm-ui-harness.mjs';
test('ad evidence displays only the real ID/headline, escapes markup and makes no campaign or verified-sale claim',()=>{
  const props={evidence:{adId:'88000000000001',headline:'<script>Texto externo</script>',ctwaClid:'private-click',source_url:'https://example.invalid/private'}};
  const p=hookProbe('app/dashboard/crm/workspace.tsx',props,{}, {},[],'AdReferralEvidence');
  const html=p.html();assert.match(html,/Origen: Meta Ads/);assert.match(html,/Anuncio 88000000000001/);assert.match(html,/&lt;script&gt;/);assert.match(html,/campaña y las ventas atribuidas aún no están verificadas/);assert.doesNotMatch(html,/<script>|private-click|https:|<a /);
  p.updateProps({evidence:null});assert.equal(p.html(),'');
});
