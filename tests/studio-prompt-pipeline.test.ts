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
 const assistant=new KieStudioAssistant('fixture-secret','fixture-model',async(_url,options)=>{payload=JSON.parse(options?.body as string);return new Response(JSON.stringify({output:[{content:[{type:'output_text',text:JSON.stringify({message:'提案です',proposals:[{kind:'story',content:{title:'Story',description:'Story text',prompt:''},dependencyIds:[],reason:'Reason'}]})}]}],credits_consumed:1}),{status:200})});
 const result=await assistant.respond({message:'Make an ad',document,product:{name:'Coffee',description:'Coffee',url:null},images:[]});assert.equal(result.result.proposals.length,1);assert.equal(document.nodes.length,0);assert.equal(payload.stream,false);assert.equal(result.providerCredits,1);
});

test('assistant creation actions are bounded suggestions rather than executed side effects',async()=>{const {assistantResultSchema}=await import('../apps/api/src/studio/assistant.ts');const parsed=assistantResultSchema.parse({message:'確認しましょう',proposals:[],creationActions:[{type:'generate',nodeId:'prop',version:2,label:'この素材を生成'}]});assert.equal(parsed.creationActions?.[0].type,'generate');assert.throws(()=>assistantResultSchema.parse({message:'test',proposals:[],creationActions:[{type:'spend',amount:500}]}));});
