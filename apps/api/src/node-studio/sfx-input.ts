// Exact ordinary SFX wire builder, no provider-policy gates or defaults.
export function buildSfxInput(parameters: Record<string, unknown>, prompt: string): Record<string, unknown> {
  const input: Record<string, unknown> = { text: prompt };
  if (typeof parameters.loop === "boolean") input.loop = parameters.loop;
  for (const [key, wire] of [
    ["durationSeconds", "duration_seconds"],
    ["promptInfluence", "prompt_influence"],
  ]) {
    const v = parameters[key];
    if (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v))) input[wire] = Number(v);
  }

  if (typeof parameters.outputFormat === "string" && parameters.outputFormat.trim())
    input.output_format = parameters.outputFormat.trim();
  return input;
}
