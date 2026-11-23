// No network, DB, paid provider calls or writes. Runtime and editor share this resolver.
import assert from 'node:assert/strict';
import {AUDITED_MODEL_CONTRACTS as C} from '../src/node-studio/audited-model-contracts.js';
import {resolveCapabilityMode,inferredCapabilityContext,buildCapabilityRequest,validateCapabilityContext} from '../src/node-studio/capability-evaluator.js';
import {bindCapabilityContext} from '../src/node-studio/capability-binding.js';
const image={assetId:'11111111-1111-4111-8111-111111111111',kind:'image' as const,contentType:'image/png',sizeBytes:10,url:'https://example.invalid/test.png'};
const context=(roles:Record<string,unknown[]>,mode='text')=>({mode,roles,settings:{},prompt:'test'});
const economy=C['gpt-image-2-6-economy'];
assert.deepEqual(resolveCapabilityMode(economy,context({reference_images:[image]})),{mode:'edit',candidates:['edit'],conflict:false});
assert.equal(resolveCapabilityMode(economy,context({},'edit')).mode,'text');
const saved={capabilityVersion:2,capabilityMode:'text',capabilitySettings:{aspect_ratio:'9:16'},capabilityInputs:{}};
const before=JSON.stringify(saved);
const store={asset:async()=>image,result:async()=>{throw Error('not used');}};
const bound=await bindCapabilityContext(economy,saved,{reference_images:[image]},'test',store);
assert.equal(bound.mode,'edit');assert.equal(JSON.stringify(saved),before);
const request=buildCapabilityRequest(economy,{...context({reference_images:[image]}),settings:{aspect_ratio:'9:16'}});
assert.ok(JSON.stringify(request.input).includes(image.url));
const inline=await bindCapabilityContext(economy,{...saved,capabilityInputs:{reference_images:[{$asset:image.assetId}]}},{},'test',store);
assert.equal(inline.mode,'edit');
assert.equal((await bindCapabilityContext(economy,{...saved,capabilityMode:''},{reference_images:[image]},'test',store)).mode,'edit');
const veo=C['veo-3.1-lite'];
assert.equal(resolveCapabilityMode(veo,context({frames:[image]})).mode,'frames');
assert.equal(resolveCapabilityMode(veo,context({reference_images:[image]})).mode,'reference');
assert.equal(resolveCapabilityMode(veo,context({frames:[image],reference_images:[image]})).conflict,true);
assert.ok(validateCapabilityContext(veo,context({frames:[image],reference_images:[image]})).some(i=>i.code==='input_mode_conflict'));
assert.throws(()=>buildCapabilityRequest(veo,context({frames:[image],reference_images:[image]})));
const grok=C['grok-imagine-video-1-5-preview'];
assert.deepEqual(resolveCapabilityMode(grok,context({first_frame:[image]},'image')).candidates,['first_only']);
const omni=C['kling-3.0-omni'];
assert.equal(resolveCapabilityMode(omni,context({frames:[image]})).mode,'first');
assert.equal(resolveCapabilityMode(omni,context({frames:[image,image]})).mode,'first_last');
// Same accepted shape, genuinely different requested operation, keeps choice.
const choice={...economy,schema:undefined,roles:economy.roles.map(r=>({...r,when:undefined}))};
assert.deepEqual(resolveCapabilityMode(choice,context({reference_images:[image]},'edit')).candidates,['text','edit']);
assert.equal(resolveCapabilityMode(choice,context({reference_images:[image]},'edit')).mode,'edit');
const seedance=C['bytedance/seedance-2-5'];
for(const mode of seedance.modes)for(const roles of [{},{first_frame:[image]},{reference_images:[image]}]){
 const result=resolveCapabilityMode(seedance,context(roles,mode.id));
 assert.equal(result.candidates.length,1);assert.equal(result.mode,mode.id);
}
// Review regressions: author the first structured item, repair stale modes,
// and retain explicitly disabled inline inputs without blocking dispatch.
const kling=C['kling-3.0'];
assert.deepEqual(resolveCapabilityMode(kling,context({},'multi')).candidates,['single','multi']);
assert.equal(resolveCapabilityMode(kling,context({},'multi')).mode,'multi');
const shots=[{prompt:'A bird',duration:3}];
const disabledShots={...context({shots},'text'),settings:{customize_multi_shots:false,duration:5}};
assert.equal(resolveCapabilityMode(omni,disabledShots).conflict,false);
assert.equal(buildCapabilityRequest(omni,disabledShots).input.multi_prompt,undefined);
assert.equal(resolveCapabilityMode(omni,{...disabledShots,connectedRoles:['shots']}).conflict,true);
assert.equal(resolveCapabilityMode(omni,{...disabledShots,settings:{...disabledShots.settings,customize_multi_shots:true}}).conflict,false);
const staleContext=context({},'removed-mode');
assert.equal(resolveCapabilityMode(economy,staleContext).mode,'removed-mode');
assert.equal(resolveCapabilityMode(economy,{...staleContext,mode:'text'}).mode,'text');
const wan=C['wan-2.7'];
assert.deepEqual(resolveCapabilityMode(wan,context({first_frame:[image]},'reference')).candidates,['reference','image_or_clip']);
assert.equal(resolveCapabilityMode(economy,context({},'removed-mode')).mode,'removed-mode');
let checked=0;for(const c of Object.values(C)){if(c.execution==='constraints')continue;for(const mode of c.modes){const ctx=inferredCapabilityContext(c,context({},mode.id));assert.equal(ctx.mode,inferredCapabilityContext(c,ctx).mode);checked++;}}
console.log('ok: input mode inference, binding, provider payload, disconnect, inline, saved data, conflicts, real choice and '+checked+' mode idempotence checks');
