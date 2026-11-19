// Actual Docker supervisor class with synthetic daemon/receipt storage. Does
// not invoke docker, processes, model, or a service. Restart creates a new class.
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DockerTranscriptionSupervisor,type SupervisorIO} from "../../apps/api/src/node-studio/ved-transcription-supervisor.js";
const root=await mkdtemp(join(tmpdir(),"ved-supervisor-source-"));
const cfg={root,daemonSocket:"/no-daemon",daemonId:"synthetic-only",imageDigest:"sha256:"+"a".repeat(64),qualificationId:"test-no-runtime",modelIdentity:"fake-no-model",modelDirectory:"/no-model",memoryBytes:256*1024*1024,cpus:1,pids:32,maxRunSeconds:20};
const files=new Map<string,string>();let item:any=null;let outage=false;let failReceipt=false;let killCount=0;let startCount=0;let failRemoved=false;let failCreate=false;const calls:string[][]=[];
const io:SupervisorIO={load:async path=>files.get(path)??null,store:async(path,text)=>{if((failReceipt&&JSON.parse(text).phase==="stopped")||(failRemoved&&JSON.parse(text).phase==="removed"))throw new Error("simulated crash before receipt");files.set(path,text);},command:async args=>{
 calls.push(args);if(outage)throw new Error("daemon unavailable");
 if(args[1]==="create"){if(failCreate)throw new Error("ambiguous create in-flight");const labels=Object.fromEntries(args.flatMap((arg,index)=>arg==="--label"?[args[index+1].split("=")]:[]));item={Id:"b".repeat(64),Name:"/"+args[args.indexOf("--name")+1],Config:{Image:cfg.imageDigest,Labels:labels},State:{Running:false,Paused:false,Restarting:false,Status:"created",ExitCode:0},HostConfig:{AutoRemove:false,RestartPolicy:{Name:"no"},NetworkMode:"none"}};return item.Id;}
 if(args[1]==="logs")return JSON.stringify({text:"synthetic"});
 if(args[1]==="ls")return item?.Id??"";
 if(args[1]==="inspect")return JSON.stringify([item]);
 if(args[1]==="start"){startCount++;item.State={...item.State,Running:true,Status:"running"};return item.Id;}
 if(args[1]==="rm"){assert.equal(item.State.Running,false);item=null;return "removed";}
 if(args[1]==="kill"){killCount++;item.State={...item.State,Running:false,Status:"exited",ExitCode:137};return item.Id;}
 throw new Error("unexpected Docker call "+args.join(" "));
}};
const job="00000000-0000-4000-8000-000000000001",token="00000000-0000-4000-8000-000000000002";
try{
 let supervisor=DockerTranscriptionSupervisor.forSourceTest(cfg,io);
 assert.equal(await supervisor.confirmStopped(job,token),true);files.clear(); // durable no-submission + successful absence
 await supervisor.create(job,token);await supervisor.start(job,token);assert.equal(startCount,1);
 const create=calls.find(args=>args[1]==="create")!;for(const arg of ["--network","none","--read-only","--restart","no","--cap-drop","ALL","--memory-swap","--pids-limit","--security-opt","no-new-privileges"])assert.ok(create.includes(arg));assert.ok(!create.includes("--rm"));
 await assert.rejects(()=>supervisor.start(job,token),/Only a new verified/);
 // Process crash: a NEW supervisor uses durable receipt + same daemon ID.
 supervisor=DockerTranscriptionSupervisor.forSourceTest(cfg,io);failReceipt=true;
 await assert.rejects(()=>supervisor.stop(job,token),/simulated crash/);assert.equal(item.State.Running,false);assert.equal(killCount,1);
 // Crash after stop before receipt: no auto-remove means same exited object
 // remains inspectable. New supervisor can prove and persist, never restart.
 failReceipt=false;supervisor=DockerTranscriptionSupervisor.forSourceTest(cfg,io);
 await Promise.all([supervisor.stop(job,token),supervisor.stop(job,token)]);assert.equal(killCount,1);assert.equal(startCount,1);assert.equal(await supervisor.confirmStopped(job,token),true);
 await supervisor.stop(job,token);assert.equal(killCount,1);
 outage=true;assert.equal(await supervisor.confirmStopped(job,token),false);outage=false;
 // Crash after irreversible rm before terminal receipt: same daemon empty
 // name plus prior exact-ID stopped lineage safely reconciles on restart.
 files.clear();item=null;const token2="00000000-0000-4000-8000-000000000003";
 supervisor=DockerTranscriptionSupervisor.forSourceTest(cfg,io);await supervisor.create(job,token2);await supervisor.start(job,token2);failRemoved=true;
 await assert.rejects(()=>supervisor.stop(job,token2),/simulated crash/);assert.equal(item,null);failRemoved=false;
 supervisor=DockerTranscriptionSupervisor.forSourceTest(cfg,io);assert.equal(await supervisor.confirmStopped(job,token2),true);
 const terminal=JSON.parse([...files.values()][0]);
 // Unknown in-flight create is not a drained operation even with successful
 // empty listing. Never create a false removed receipt for this window.
 files.clear();failCreate=true;const token3="00000000-0000-4000-8000-000000000004";
 await assert.rejects(()=>supervisor.create(job,token3),/ambiguous create/);failCreate=false;assert.equal(await supervisor.confirmStopped(job,token3),false);
 // Name impostor after removal cannot pass old job/token/image provenance.
 files.clear();files.set(join(root,terminal.name.slice(8)+".json"),JSON.stringify(terminal));
 item={Id:"c".repeat(64),Name:"/"+terminal.name,Config:{Image:cfg.imageDigest,Labels:{"ved.job":job,"ved.claim":"impostor","ved.qualification":cfg.qualificationId}},State:{Running:true,Paused:false,Restarting:false,Status:"running"},HostConfig:{AutoRemove:false,RestartPolicy:{Name:"no"},NetworkMode:"none"}};
 assert.equal(await supervisor.confirmStopped(job,token2),false);
 assert.ok(calls.every(args=>!["prune","pull","run"].includes(args[1])));
 assert.ok(calls.filter(args=>args[1]==="rm").every(args=>args.length===3&&!args.includes("--force")));
 files.clear();item=null;const outputToken="00000000-0000-4000-8000-000000000005";
 supervisor=DockerTranscriptionSupervisor.forSourceTest(cfg,io);await supervisor.create(job,outputToken);await supervisor.start(job,outputToken);item.State={...item.State,Running:false,Status:"exited",ExitCode:0};assert.deepEqual(await supervisor.readResult(job,outputToken,1024,new AbortController().signal),{text:"synthetic"});assert.equal(calls.findLast(args=>args[1]==="logs")?.[2],item.Id);
 item.State={...item.State,Running:true,Status:"running"};const cancel=new AbortController();const waiting=supervisor.readResult(job,outputToken,1024,cancel.signal);await Promise.resolve();cancel.abort();await supervisor.stop(job,outputToken);await assert.rejects(()=>waiting,/canceled|removed/);assert.equal(await supervisor.confirmStopped(job,outputToken),true);
 console.log("TRANSCRIPTION_SUPERVISOR_ACTUAL_SOURCE_SYNTHETIC_PASS: restart identity, crash-before-stop-receipt and after-rm reconciliation, idempotent/concurrent stop, daemon-outage/impostor refusal, unresolved-create absence refusal, fixed resource args; fake Docker+receipts, no concrete-runtime acceptance");
}finally{await rm(root,{recursive:true,force:true});}
