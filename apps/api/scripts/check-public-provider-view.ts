import assert from 'node:assert/strict';
import {studioCatalog, STUDIO_MODELS} from '../src/node-studio/catalog.js';
import {publicModelData,publicEstimate,publicQuote} from '../src/node-studio/public-provider-view.js';
import {publicCapabilityOutput} from '../src/node-studio/capability-results.js';
import fs from 'node:fs';
const catalog=studioCatalog();
assert(!/kie/i.test(JSON.stringify(catalog)), 'No provider identity in any model, enabled or disabled');
assert(catalog.models.length>50);
for(const model of STUDIO_MODELS){
 const source={id:model.id,parameters:model.parameters,capabilities:model.capabilities};
 const before=JSON.stringify(source), projected=publicModelData(source);
 assert.equal(JSON.stringify(source),before,'Server contract is never mutated');
 assert(!/kie/i.test(JSON.stringify(projected)),model.id);
 assert.deepEqual(projected.capabilities.contract?.settings,model.capabilities.contract?.settings);
 assert.deepEqual(projected.capabilities.contract?.modes,model.capabilities.contract?.modes);
 assert.deepEqual(projected.capabilities.contract?.outputs,model.capabilities.contract?.outputs);
 assert(!projected.capabilities.contract?.transport);
 assert(!projected.capabilities.contract?.request);
 assert(!projected.capabilities.contract?.requestsByMode);
}
assert(!/kie/i.test(JSON.stringify(publicEstimate({source:'https://kie.ai',exact:true,basis:'Kie pricing details'}))));
const detailedError='Kie createTask refused: 422 quality is required';
const result=publicCapabilityOutput({text:'User text mentioning kie.ai stays intact',error:detailedError,kieCreditRateSource:'https://kie.ai/pricing',kieCreditsProvenance:'provider_rendered',capabilityRawV2:{msg:'private'}});
assert.deepEqual(result,{text:'User text mentioning kie.ai stays intact',error:detailedError});
assert.deepEqual(publicQuote({id:'quote',credits:12,kieCredits:60}),{id:'quote',credits:12});
assert.deepEqual(publicEstimate({source:'https://kie.ai/pricing',exact:true,providerCredits:12,basis:'flat'}),{source:'AdSurf generation pricing',exact:true,providerCredits:12,basis:'flat'});
for(const f of ['apps/api/src/node-studio/routes.ts','apps/api/src/node-studio/app/generation.ts']){
 const s=fs.readFileSync('../../'+f,'utf8');assert(!s.includes('source: estimate.source'));assert(s.includes('quote: publicQuote(quote)'));
}
assert(!fs.readFileSync('../web/src/legal-content.ts','utf8').includes('Kie.ai'));
console.log(`PASS: public projection of ${catalog.models.length} models; server contracts, settings, ports, user content and detailed errors unchanged`);
