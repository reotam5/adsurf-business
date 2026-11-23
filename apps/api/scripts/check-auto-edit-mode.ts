import {AUDITED_MODEL_CONTRACTS as C} from "../src/node-studio/audited-model-contracts.ts";
import {modeForConnectedRole} from "../../web/src/editor/capability-configuration.ts";
const sd=(C as any)["seedream-5-pro-image-to-image"];
const fail=(m:string)=>{console.error("FAIL",m);process.exit(1);};
const base={capabilityVersion:2,capabilityMode:"text",capabilitySettings:{aspect_ratio:"9:16"},capabilityInputs:{}};
const r=modeForConnectedRole(sd,base,"reference_images");
if(!r||r.mode!=="edit"||(r.parameters as any).capabilityMode!=="edit")fail("text -> edit on connected image");
if((r.parameters as any).capabilitySettings.quality!=="basic"||(r.parameters as any).capabilitySettings.aspect_ratio!=="9:16")fail("settings kept and required quality seeded");
if(modeForConnectedRole(sd,{...base,capabilityMode:"edit"},"reference_images"))fail("already edit: no change");
const unset=modeForConnectedRole(sd,{...base,capabilityMode:""},"reference_images");
if(!unset||unset.mode!=="edit")fail("unset mode (default text) -> edit");
if(modeForConnectedRole(sd,{capabilityVersion:1},"reference_images"))fail("non-v2 untouched");
// models with several accepting modes are left for the user to choose
let multi=0;for(const [id,c] of Object.entries(C) as [string,any][]){if(c.execution==="constraints")continue;for(const role of c.roles){if(role.kind==="structured"||role.kind==="text")continue;const p={capabilityVersion:2,capabilityMode:c.defaultMode??"",capabilitySettings:{},capabilityInputs:{}};const x=modeForConnectedRole(c,p,role.role);if(x&&!c.modes.some((m:any)=>m.id===x.mode))fail(id+" produced unknown mode");if(x)multi++;}}
console.log(`ok: auto Edit mode on connect (${multi} model/role pairs would auto-switch, all to a declared mode)`);
