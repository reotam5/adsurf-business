// Every media role that applies in a mode must be mapped into that mode's provider request, and a
// connected input in a mode where its role does not apply must be rejected, never silently dropped.
import {AUDITED_MODEL_CONTRACTS} from "../src/node-studio/audited-model-contracts.ts";
import {capabilityConditionState, inactiveRolesWithInputs} from "../src/node-studio/capability-evaluator.ts";

const problems: string[] = [];
let modesChecked = 0, rolesChecked = 0;
for (const [id, contract] of Object.entries(AUDITED_MODEL_CONTRACTS) as [string, any][]) {
  if (contract.execution === "constraints") continue;
  const media = contract.roles.filter((r: any) => r.kind !== "structured" && r.kind !== "text");
  for (const mode of contract.modes) {
    modesChecked++;
    const request = contract.requestsByMode?.[mode.id] ?? contract.request;
    if (!request) { problems.push(`${id}/${mode.id}: no request mapping`); continue; }
    const mapped = new Set<string>((request.bindings ?? []).flatMap((b: any) => { const m = /^roles\.([^.\[]+)/.exec(String(b.from ?? "")); return m ? [m[1]] : []; }));
    const ctx = { mode: mode.id, settings: {}, roles: {} } as any;
    for (const role of media) {
      rolesChecked++;
      const state = capabilityConditionState(role.when, ctx, "dispatch");
      if (state === "no-match") {
        if (inactiveRolesWithInputs(contract, ctx, [role.role]).length !== 1) problems.push(`${id}/${mode.id}: connected ${role.role} would be silently dropped`);
      } else if (!mapped.has(role.role)) problems.push(`${id}/${mode.id}: role ${role.role} applies but is not mapped into the request`);
    }
  }
}
const sd = (AUDITED_MODEL_CONTRACTS as Record<string, any>)["seedream-5-pro-image-to-image"];
const inText = inactiveRolesWithInputs(sd, { mode: "text", settings: {}, roles: {} } as any, ["reference_images"]);
const inEdit = inactiveRolesWithInputs(sd, { mode: "edit", settings: {}, roles: {} } as any, ["reference_images"]);
if (inText.length !== 1 || inEdit.length !== 0) problems.push("Seedream 5 Pro: connected image must be rejected in text mode and accepted in edit mode");
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
console.log(`ok: ${rolesChecked} media role/mode pairs across ${modesChecked} modes: applicable roles are mapped, inapplicable connected inputs are rejected`);
