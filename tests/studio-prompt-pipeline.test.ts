import {test} from 'node:test';import assert from 'node:assert/strict';
import {authorGenerationPrompt,executeAuthoredImage,type BoundReference} from '../apps/api/src/studio/prompt-pipeline.ts';
const refs:BoundReference[]=[{assetId:'00000000-0000-4000-8000-000000000001',nodeId:'face',version:1,role:'face',sha256:'a'.repeat(64)},{assetId:'00000000-0000-4000-8000-000000000002',nodeId:'outfit',version:2,role:'outfit',sha256:'b'.repeat(64)}];
const resolve=async(ref:BoundReference)=>({url:`https://fixture.test/${ref.assetId}`,sha256:ref.sha256});
test('two-stage pipeline passes identical ordered images, not template, to generation',async()=>{
 let authored:any,generated:any;
 const artifact=await authorGenerationPrompt({templateId:'character-sheet',templateVersion:'1',templateText:'META TEMPLATE ONLY',instructions:'Make a sheet',references:refs},{model:'fixture-author',async author(input){authored=input;return 'Character reference sheet, three panels on white, source face with source outfit, consistent light.'}},resolve);
 await executeAuthoredImage(artifact,refs,{model:'fixture-image',async generate(input){generated=input;return {taskId:'fixture'}}},resolve,'request');
 assert.equal(authored.template,'META TEMPLATE ONLY');assert.equal(generated.prompt,artifact.prompt);assert.ok(!generated.prompt.includes('META TEMPLATE'));assert.deepEqual(generated.images,authored.images);assert.equal(artifact.referenceBindings[1].version,2);
});
test('role reversal or changed source is rejected before image spend',async()=>{
 let calls=0;const author={model:'fixture',async author(){return 'A long enough generated character reference sheet prompt, three views.'}};
 await assert.rejects(authorGenerationPrompt({templateId:'character-sheet',templateVersion:'1',templateText:'template',instructions:'',references:refs.slice().reverse()},author,resolve),/face first/);
 const artifact=await authorGenerationPrompt({templateId:'character-sheet',templateVersion:'1',templateText:'template',instructions:'',references:refs},author,resolve);
 await assert.rejects(executeAuthoredImage(artifact,[{...refs[0],version:2},refs[1]],{model:'fixture',async generate(){calls++;return {taskId:'x'}}},resolve,'request'),/References changed/);assert.equal(calls,0);
 await assert.rejects(executeAuthoredImage(artifact,refs,{model:'fixture',async generate(){calls++;return {taskId:'x'}}},async r=>({url:'https://fixture.test',sha256:'c'.repeat(64)}),'request'),/Source image changed/);assert.equal(calls,0);
});

import {KieStudioAssistant} from '../apps/api/src/studio/assistant.ts';
test('assistant makes structured proposals without mutating or approving project',async()=>{
 const document={schemaVersion:1 as const,nodes:[],messages:[]};let payload:any;
 const assistant=new KieStudioAssistant('fixture-secret','gpt-5-6-sol',async(_url,options)=>{payload=JSON.parse(options?.body as string);return new Response(JSON.stringify({status:"completed",usage:{output_tokens:100},output:[{type:"message",content:[{type:'output_text',text:JSON.stringify({message:'提案です',proposals:[{kind:'story',content:{title:'Story',description:'Story text',prompt:''},dependencyIds:[],reason:'Reason'}]})}]}],credits_consumed:1}),{status:200})});
 const result=await assistant.respond({message:'Make an ad',document,product:{name:'Coffee',description:'Coffee',url:null},images:[]});assert.equal(result.result.proposals.length,1);assert.equal(document.nodes.length,0);assert.equal(payload.stream,false);assert.equal(result.providerCredits,1);
});

test('assistant creation actions are bounded suggestions rather than executed side effects',async()=>{const {assistantResultSchema}=await import('../apps/api/src/studio/assistant.ts');const parsed=assistantResultSchema.parse({message:'確認しましょう',proposals:[],creationActions:[{type:'generate',nodeId:'prop',version:2,label:'この素材を生成'}]});assert.equal(parsed.creationActions?.[0].type,'generate');assert.throws(()=>assistantResultSchema.parse({message:'test',proposals:[],creationActions:[{type:'spend',amount:500}]}));});

test('reference identity survives JSON database key-order roundtrip',async()=>{const artifact=await authorGenerationPrompt({templateId:'character-sheet',templateVersion:'1',templateText:'template',instructions:'',references:refs},{model:'fixture',async author(){return 'A sufficiently detailed character reference prompt, consistent identity and outfit.'}},resolve);const dbRefs=refs.map(r=>({role:r.role,sha256:r.sha256,version:r.version,nodeId:r.nodeId,assetId:r.assetId}));let calls=0;await executeAuthoredImage(artifact,dbRefs,{model:'fixture',async generate(){calls++;return{taskId:'one'}}},resolve,'key');assert.equal(calls,1);await assert.rejects(executeAuthoredImage(artifact,dbRefs.slice().reverse(),{model:'fixture',async generate(){throw Error('must not spend')}},resolve,'key'),/References changed/)});
test('prompt author receives actual output aspect ratio rather than conflicting canvas instruction',async()=>{let instructions='';await authorGenerationPrompt({templateId:'prop-base',templateVersion:'1',templateText:'template',instructions:'Create a product reference',references:[],aspectRatio:'16:9'},{model:'fixture',async author(input){instructions=input.instructions;return 'A landscape single product reference photograph on a neutral cafe counter.'}},resolve);assert.match(instructions,/Output layout is 16:9/);assert.match(instructions,/do not request a conflicting canvas orientation/)});
