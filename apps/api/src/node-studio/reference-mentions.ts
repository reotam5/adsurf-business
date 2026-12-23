/** Candidate v1 only. Not wired into persistence or execution. UTF-16 ranges,
 * as used by textarea selectionStart and JS string.slice. */
export type MentionBinding = {
  edgeId: string;
  sourceId: string;
  role: string;
  start: number;
  end: number;
  text: string;
};

export type PromptReferences = { version: 1; modelId: string; mentions: MentionBinding[] };

/** Exact entries produced alongside the resolver, NOT recovered by assetId. */
export type ResolvedReference = { edgeId: string; sourceId: string; role: string; assetId: string; index: number };

export class MentionContractError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

const fail = (code: string): never => {
  throw new MentionContractError(code);
};

const key = (s: unknown) => typeof s === "string" && s.length > 0 && s.length <= 100;

const splitsPair = (text: string, index: number) =>
  index > 0 &&
  index < text.length &&
  text.charCodeAt(index - 1) >= 0xd800 &&
  text.charCodeAt(index - 1) <= 0xdbff &&
  text.charCodeAt(index) >= 0xdc00 &&
  text.charCodeAt(index) <= 0xdfff;

const unpaired = (text: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text);

export function parsePromptReferences(raw: unknown, prompt: string): PromptReferences {
  const value = raw as PromptReferences;
  if (unpaired(prompt)) fail("invalid_prompt_unicode");
  if (
    !value ||
    value.version !== 1 ||
    !key(value.modelId) ||
    !Array.isArray(value.mentions) ||
    value.mentions.length > 100
  )
    fail("invalid_mentions");
  let end = 0;
  const mentions = value.mentions.map((m) => {
    if (
      !m ||
      !key(m.edgeId) ||
      !key(m.sourceId) ||
      !key(m.role) ||
      !Number.isInteger(m.start) ||
      !Number.isInteger(m.end) ||
      m.start < end ||
      m.start < 0 ||
      m.end <= m.start ||
      m.end > prompt.length ||
      typeof m.text !== "string" ||
      m.text.length > 200 ||
      !/^@[^\s@]+$/u.test(m.text) ||
      splitsPair(prompt, m.start) ||
      splitsPair(prompt, m.end) ||
      prompt.slice(m.start, m.end) !== m.text
    )
      fail("invalid_mentions");
    end = m.end;
    return { edgeId: m.edgeId, sourceId: m.sourceId, role: m.role, start: m.start, end: m.end, text: m.text };
  });
  return { version: 1, modelId: value.modelId, mentions };
}

/** One contiguous edit, as from controlled textarea state. Intersection drops
 * the binding but keeps the user's exact text. No filename auto-rebinding. */
export function remapPromptReferences(previous: string, next: string, raw: PromptReferences): PromptReferences {
  let parsed: PromptReferences;
  try {
    parsed = parsePromptReferences(raw, previous);
  } catch {
    return { version: 1, modelId: raw.modelId, mentions: [] };
  }

  if (previous === next) return parsed;
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let oldEnd = previous.length,
    newEnd = next.length;
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const delta = newEnd - oldEnd;
  const mentions = parsed.mentions.flatMap((m) => {
    // Adjacent token-character insertion extends the visible token. Drop its
    // binding rather than compiling only an invisible prefix of that token.
    const inserted = next.slice(start, newEnd);
    if (oldEnd === start && (start === m.start || start === m.end) && inserted && !/\s/u.test(inserted)) return [];
    if (m.end <= start) return [m];
    if (m.start >= oldEnd) return [{ ...m, start: m.start + delta, end: m.end + delta }];
    return [];
  });
  try {
    return parsePromptReferences({ ...parsed, mentions }, next);
  } catch {
    return { ...parsed, mentions: [] };
  }
}

/** Supported compiler: documented Grok @image(n) followed by ASCII space.
 * A nonwhitespace suffix is required because existing adapters trim prompts.
 * Other models fail explicitly, never silently dispatch a decorative binding.
 * No request signing, provider calls, or URL loading occurs here. */
export function compileOwnPrompt(
  prompt: string,
  raw: PromptReferences | undefined,
  modelId: string,
  resolved: readonly ResolvedReference[],
  maxPromptLength = 390000,
): string {
  if (!raw) return prompt;
  const refs = parsePromptReferences(raw, prompt);
  if (!refs.mentions.length) return prompt;
  if (refs.modelId !== modelId) fail("mention_model_changed");
  if (modelId !== "grok-imagine-image-to-image") fail("mention_model_unsupported");
  const images = resolved.filter((r) => r.role === "reference_images");
  if (
    images.length < 1 ||
    images.length > 5 ||
    images.some((r, i) => r.index !== i || !key(r.assetId) || !key(r.edgeId) || !key(r.sourceId)) ||
    new Set(images.map((r) => r.edgeId)).size !== images.length
  )
    fail("invalid_resolved_reference_order");
  let result = "",
    cursor = 0;
  for (const m of refs.mentions) {
    const hits = resolved.filter((r) => r.edgeId === m.edgeId && r.sourceId === m.sourceId && r.role === m.role);
    if (hits.length !== 1) fail("mention_binding_unavailable");
    const ref = hits[0];
    if (ref.role !== "reference_images" || !Number.isInteger(ref.index) || ref.index < 0 || ref.index >= 5)
      fail("mention_binding_unavailable");
    if (!prompt.slice(m.end).trim()) fail("mention_requires_following_text");
    result += prompt.slice(cursor, m.start) + "@image" + (ref.index + 1) + " ";
    cursor = m.end;
  }

  const compiled = result + prompt.slice(cursor);
  if (compiled.length > maxPromptLength) fail("compiled_prompt_too_long");
  return compiled;
}

/** Copy/import must supply explicit old-to-new identity maps. Missing or
 * colliding identities lose bindings. No filename or asset fallback. */
export function remapCopiedReferences(
  raw: PromptReferences,
  prompt: string,
  nodeIds: ReadonlyMap<string, string>,
  edgeIds: ReadonlyMap<string, string>,
): PromptReferences {
  const parsed = parsePromptReferences(raw, prompt);
  const mapped = parsed.mentions.flatMap((m) => {
    const sourceId = nodeIds.get(m.sourceId),
      edgeId = edgeIds.get(m.edgeId);
    return sourceId && edgeId ? [{ ...m, sourceId, edgeId }] : [];
  });
  if (new Set([...edgeIds.values()]).size !== edgeIds.size || new Set([...nodeIds.values()]).size !== nodeIds.size)
    return { ...parsed, mentions: [] };
  return { ...parsed, mentions: mapped };
}

export const hasPromptReferences = (raw: PromptReferences | undefined) => !!raw?.mentions.length;
