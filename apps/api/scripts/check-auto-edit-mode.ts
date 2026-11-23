import {AUDITED_MODEL_CONTRACTS as C} from "../src/node-studio/audited-model-contracts.ts";
import {modeForConnectedRoles} from "../../web/src/editor/capability-configuration.ts";
const sd=(C as any)["seedream-5-pro-image-to-image"];
const fail=(m:string)=>{console.error("FAIL",m);process.exit(1);};
const base={capabilityVersion:2,capabilityMode:"text",capabilitySettings:{aspect_ratio:"9:16"},capabilityInputs:{}};
const r:any=modeForConnectedRoles(sd,base,["reference_images"]);
if(!r||r.kind!=="switch"||r.mode!=="edit"||(r.parameters as any).capabilityMode!=="edit")fail("text -> edit on connected image");
if((r.parameters as any).capabilitySettings.quality!=="basic"||(r.parameters as any).capabilitySettings.aspect_ratio!=="9:16")fail("settings kept and required quality seeded");
if(modeForConnectedRoles(sd,{...base,capabilityMode:"edit"},["reference_images"]))fail("already edit: no change");
const unset=modeForConnectedRoles(sd,{...base,capabilityMode:""},["reference_images"]);
if(!unset||unset.mode!=="edit")fail("unset mode (default text) -> edit");
if(modeForConnectedRoles(sd,{capabilityVersion:1},["reference_images"]))fail("non-v2 untouched");
// Codex review cases on #72
const mk=(mode:string,settings:Record<string,unknown>)=>({capabilityVersion:2,capabilityMode:mode,capabilitySettings:settings,capabilityInputs:{}});
const veo=(C as any)["veo-3.1-lite"];
const v1:any=modeForConnectedRoles(veo,mk("text",{duration:8}),["reference_images"]);
if(v1?.kind!=="switch"||v1.mode!=="reference")fail("veo: reference image from text mode switches to reference");
const v2:any=modeForConnectedRoles(veo,mk("frames",{duration:8}),["frames","reference_images"]);
if(v2?.kind!=="conflict")fail("veo: frames already connected plus a reference image must conflict, not switch");
if(modeForConnectedRoles(veo,mk("frames",{duration:8}),["frames"]))fail("veo: frames in frames mode untouched");
const fl=(C as any)["gpt-image-2-6-flare"];
const m1:any=modeForConnectedRoles(fl,mk("text",{output_format:"png"}),["mask"]);
if(m1?.kind!=="switch"||m1.mode!=="edit")fail("flare: mask with png output switches to edit");
const m2:any=modeForConnectedRoles(fl,mk("text",{output_format:"gif"}),["mask"]);
if(m2?.kind!=="conflict")fail("flare: mask with gif output is accepted by no mode");
// models with several accepting modes are left for the user to choose
let multi=0;for(const [id,c] of Object.entries(C) as [string,any][]){if(c.execution==="constraints")continue;for(const role of c.roles){if(role.kind==="structured"||role.kind==="text")continue;const p={capabilityVersion:2,capabilityMode:c.defaultMode??"",capabilitySettings:{},capabilityInputs:{}};const x=modeForConnectedRoles(c,p,[role.role]);if(x&&!c.modes.some((m:any)=>m.id===x.mode))fail(id+" produced unknown mode");if(x)multi++;}}
console.log(`ok: auto Edit mode on connect (${multi} model/role pairs would auto-switch, all to a declared mode)`);
