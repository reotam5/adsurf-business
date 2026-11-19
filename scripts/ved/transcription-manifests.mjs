// Deterministic CANDIDATE manifest generation. No download, build, approval,
// registry mutation or runtime start. Called only with explicitly staged files.
import {open,readdir,lstat} from "node:fs/promises";
import {constants} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {pathToFileURL} from "node:url";
const cliCommit="d1be6fde11ac6e0407606b4e42fe72d34add8037",cliSourceSha256="675b63066ed1f3364305af3cb2ea70e379396c1d6511f6358df867c163c98ff9";
async function measure(path){const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const before=await file.stat();if(!before.isFile()||before.size<=0)throw Error("Manifest input is not a regular file");const hash=createHash("sha256");for await(const bytes of file.createReadStream({autoClose:false,start:0}))hash.update(bytes);const after=await file.stat();if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error("Manifest input changed");return {bytes:before.size,sha256:hash.digest("hex")};}finally{await file.close();}}
export async function generateTranscriptionCandidateManifests(config){
 for(const key of ["qualificationId","modelIdentity"])if(typeof config[key]!=="string"||!config[key]||config[key].length>200)throw Error("Candidate identity invalid");
 for(const key of ["maxDurationSeconds","maxRunSeconds"])if(!Number.isFinite(config[key])||config[key]<=0||config[key]>1800)throw Error("Candidate duration invalid");
 if(!Number.isSafeInteger(config.profileScratchBytes)||config.profileScratchBytes<0||!Number.isSafeInteger(config.maxResultBytes)||config.maxResultBytes<1024||config.maxResultBytes>2_000_000)throw Error("Candidate resource bound invalid");
 const source=await measure(config.cliSourcePath);if(source.sha256!==cliSourceSha256)throw Error("Candidate CLI source differs from pinned schema");
 const binary=await measure(config.binaryPath),model=await measure(config.modelPath),whisperNotice=await measure(config.whisperNoticePath),cppNotice=await measure(config.whisperCppNoticePath),browser=await measure(config.browserPath);
 const bundle=[];const mime={".html":"text/html",".js":"application/javascript",".css":"text/css",".wasm":"application/wasm",".woff2":"font/woff2",".png":"image/png",".svg":"image/svg+xml",".json":"application/json"};
 async function walk(path,relative=""){for(const name of (await readdir(path)).sort()){const full=join(path,name),key=relative+name;const stat=await lstat(full);if(stat.isSymbolicLink())throw Error("Candidate bundle symlink refused");if(stat.isDirectory())await walk(full,key+"/");else if(stat.isFile()){if(bundle.length>=2048)throw Error("Candidate bundle inventory exceeds cap");const measured=await measure(full);const extension=name.slice(name.lastIndexOf("."));bundle.push({key:"/"+key,name:`bundle-${bundle.length}${/^[.a-z0-9]+$/i.test(extension)?extension:".bin"}`,bytes:measured.bytes,sha256:measured.sha256,contentType:mime[extension]??"application/octet-stream",source:full});}else throw Error("Candidate bundle special file refused");}}
 if(!(await lstat(config.bundleDirectory)).isDirectory())throw Error("Candidate bundle root must be a directory, not symlink");
 await walk(config.bundleDirectory);if(!bundle.some(file=>file.key==="/render.html"))throw Error("Candidate render.html missing");
 const manifestBundle=bundle.map(({source,...file})=>file);const bundleSha256=createHash("sha256").update(JSON.stringify(manifestBundle)).digest("hex");
 const asr={schemaVersion:1,qualificationId:config.qualificationId,modelIdentity:config.modelIdentity,cliCommit,cliSourceSha256,binarySha256:binary.sha256,modelSha256:model.sha256,modelBytes:model.bytes,multilingual:true,sampleRate:16000,licenseIds:["whisper-mit","whisper-cpp-mit"],whisperLicenseSha256:whisperNotice.sha256,whisperCppLicenseSha256:cppNotice.sha256,maxResultBytes:config.maxResultBytes};
 const composer={schemaVersion:1,qualificationId:config.qualificationId,browserSha256:browser.sha256,bundle:manifestBundle,bundleSha256,network:"none",localMediaOnly:true,maxDurationSeconds:config.maxDurationSeconds,maxRunSeconds:config.maxRunSeconds,maxBytes:64*1024*1024,profileScratchBytes:config.profileScratchBytes};
 const asrBytes=Buffer.from(JSON.stringify(asr)),composerBytes=Buffer.from(JSON.stringify(composer));
 if(asrBytes.length>16*1024||composerBytes.length>16*1024)throw Error("Candidate manifest exceeds actual entry 16KiB cap");
 if(bundle.some(file=>file.bytes>2*1024**3)||bundle.reduce((sum,file)=>sum+file.bytes,0)>8*1024**3)throw Error("Candidate bundle exceeds actual inventory byte caps");
 return {status:"CANDIDATE-NOT-APPROVED-NOT-RUNTIME-QUALIFIED",asr,composer,asrManifestSha256:createHash("sha256").update(asrBytes).digest("hex"),composerManifestSha256:createHash("sha256").update(composerBytes).digest("hex"),bundleCopyPlan:bundle,unqualified:["multilingual/model/license claims require pinned provenance and actual review","image digest/platform/SBOM and all runtime/resource/containment checks","registry remains empty; generated hashes do not approve themselves"]};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const fd=await open(process.argv[2],constants.O_RDONLY|constants.O_NOFOLLOW);try{const stat=await fd.stat();if(!stat.isFile()||stat.size>16384)throw Error("Candidate config exceeds bound");const config=JSON.parse(await fd.readFile("utf8"));process.stdout.write(JSON.stringify(await generateTranscriptionCandidateManifests(config),null,2));}finally{await fd.close();}}
