// Durable workflow definition for project chat. Workflow-scope code must stay
// free of Node-module imports; db and provider access live inside step bodies.
import { convertToModelMessages, isStepCount, tool, ToolLoopAgent, type UIMessage } from "ai";
import { WorkflowAgent, type ModelCallStreamPart } from "@ai-sdk/workflow";
import { getWritable } from "workflow";
import { z } from "zod";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { WORKFLOW_SERIALIZE, WORKFLOW_DESERIALIZE } from "@workflow/serde";
import { registerSerializationClass } from "@workflow/core/class-serialization";

const IS_MOCK = () => process.env.CHAT_MOCK_MODEL === "1";

import { chatSurfaceModel } from "./chat-models.js";
import { IMAGE_MODEL_IDS, listImageModels } from "./image-models.js";

// Mock model honoring the official @workflow/serde contract so it can cross
// workflow step boundaries like first-party provider models do. Top-level class
// with a static classId so the workflow compiler auto-registers it.
class MockChatModel extends MockLanguageModelV4 {
  static [WORKFLOW_SERIALIZE]() { return {}; }
  static [WORKFLOW_DESERIALIZE]() { return new MockChatModel({ doStream: mockDoStream, doGenerate: mockDoGenerate } as any); }
}
registerSerializationClass("adsurf/MockChatModel", MockChatModel);

// Mock scenarios, gated to CHAT_MOCK_MODEL=1 and driven by the tail of the
// prompt so no customer behavior is exercised: a fresh user turn answers text1
// and calls the delegate subagent; after the subagent result it answers final text.
// A "loop-test" user message keeps requesting the delegate tool so the workflow
// loop cutoff must force text-only output; toolChoice "none" is always honored.
async function mockDoStream(options: any) {
  const prompt: any[] = options?.prompt ?? [];
  const seen = JSON.stringify(prompt);
  const toolResults = (seen.match(/"tool-result"/g) ?? []).length;
  const toolChoiceNone = options?.toolChoice === "none" || options?.toolChoice?.type === "none";
  const last = prompt[prompt.length - 1] as any;
  const lastRole: string | undefined = last?.role;
  const lastToolName: string | undefined = lastRole === "tool" ? last?.content?.[0]?.toolName : undefined;
  const lastUserText = lastRole === "user" ? JSON.stringify(last?.content ?? "") : "";
  const chunks: any[] = [{ type: "stream-start", warnings: [] }];
  const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 20, text: 20 } };
  const meta = { type: "response-metadata", id: "r", modelId: "mock", timestamp: new Date() };
  const text = (id: string, delta: string) => [
    { type: "text-start", id }, { type: "text-delta", id, delta }, { type: "text-end", id },
  ];
  const call = (toolCallId: string, toolName: string, input: unknown) => ({
    type: "tool-call", toolCallId, toolName, input: JSON.stringify(input),
  });
  if (!toolChoiceNone && lastRole === "user" && lastUserText.includes("ツール提供の画像コンテキスト")) {
    // Relocated-transport proof: after relocation the last message is the
    // tool-supplied user context carrying the images; the tool result itself
    // must be text-only. Log the full prompt shape (URLs redacted).
    const redacted = seen.replace(/https:\/\/[^"\\]+/g, "<URL>");
    console.log("MOCK_TOOL_RESULT_SHAPE " + redacted.slice(0, 4000));
    chunks.push(meta, ...text("t8", "ツール提供の画像を確認しました。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else if (!toolChoiceNone && lastRole === "user" && lastUserText.includes("view-test:")) {
    // mock-only: drives the real view_images dispatch + toModelOutput conversion
    const m = lastUserText.match(/view-test:([0-9a-fA-F,-]+)/);
    chunks.push(meta, call("view-call-1", "view_images", { imageIds: (m?.[1] ?? "").split(",").filter(Boolean) }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (!toolChoiceNone && lastRole === "user" && lastUserText.includes("list-test")) {
    const cm = lastUserText.match(/list-test:([A-Za-z0-9_-]+)/);
    chunks.push(meta, call("list-call-1", "list_project_images", cm?.[1] ? { cursor: cm[1] } : {}),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (!toolChoiceNone && lastRole === "tool" && (lastToolName === "view_images" || lastToolName === "list_project_images")) {
    // Sanitized proof: shape/types of what the model would receive, URLs redacted.
    const redacted = seen.replace(/https:\/\/[^"\\]+/g, "<URL>");
    console.log("MOCK_TOOL_RESULT_SHAPE " + redacted.slice(0, 4000));
    chunks.push(meta, ...text("t7", "ツール結果を確認しました。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else if (!toolChoiceNone && lastRole === "user" && lastUserText.includes("skill-test:")) {
    // mock-only: drives the real loadSkill dispatch (actual filesystem read of
    // the shipped SKILL.md, zero model/provider cost).
    console.log(`MOCK_SKILL_PROMPT phase:call body:${seen.includes("画像を使った広告作業の標準手順")} note:${seen.includes("スキル本文はこの呼び出し内でのみ有効")}`);
    const m = lastUserText.match(/skill-test:([A-Za-z0-9_-]+)/);
    chunks.push(meta, call("skill-call-1", "loadSkill", { name: m?.[1] ?? "?" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "tool" && lastToolName === "loadSkill") {
    // Truthful outcome: a failed load must not produce a success reply.
    const ok = !JSON.stringify(last?.content ?? "").includes('"status":"error"');
    console.log(`MOCK_SKILL_PROMPT phase:result result:${ok ? "ok" : "error"} body:${seen.includes("画像を使った広告作業の標準手順")} note:${seen.includes("スキル本文はこの呼び出し内でのみ有効")}`);
    chunks.push(meta, ...text("t6", ok
      ? "スキルを読み込みました。この手順に沿って進めます。"
      : "スキルが見つかりませんでした。利用できるスキル名を確認してから再度お試しください。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else if (toolChoiceNone) {
    chunks.push(meta, ...text("t9", "ループ制限に達したためツール呼び出しを停止しました。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else if (lastRole === "user" && lastUserText.includes("image-test:")) {
    // mock-only: drives the real generate_image tool dispatch with a chosen model id
    const m = lastUserText.match(/image-test:([a-z0-9.-]+)/);
    console.log("MOCK_TOOLS_JSON " + JSON.stringify(options?.tools ?? null));
    chunks.push(meta, call("img-call-1", "generate_image", { model: m?.[1] ?? "gpt-4o-image", prompt: "synthetic prompt", aspectRatio: "1:1" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "tool" && lastToolName === "generate_image") {
    chunks.push(meta, ...text("t5", "画像生成を依頼しました。完了までお待ちください。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else if (lastRole === "user" && lastUserText.includes("delegate-reference-test:")) {
    const ids = lastUserText.match(/delegate-reference-test:([0-9a-fA-F,-]+)/)?.[1]?.split(",") ?? [];
    chunks.push(meta, call("delegate-reference-1", "delegate", { task: "DISPLAY TEST ONLY. FACE: first reference. OUTFIT: second reference. Preserve ordered image inputs; no generation.", referenceImageIds: ids }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "user" && lastUserText.includes("loop-test")) {
    chunks.push(meta, call(`loop-${toolResults}`, "delegate", { task: "loop" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "tool" && lastToolName === "delegate" && seen.includes("loop-test")) {
    chunks.push(meta, call(`loop-${toolResults}`, "delegate", { task: "loop" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "tool" && lastToolName === "delegate") {
    chunks.push(meta, ...text("t3", "サブエージェントの提案も反映しました。次はターゲット層を絞りましょう。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else {
    chunks.push(meta, ...text("t1", "承知しました。プロジェクトの前提を記憶します。"),
      call("call-1", "delegate", { task: "次の一手は?" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  }
  return { stream: simulateReadableStream({ chunks }) };
}

// Non-streaming path for nested agents (the delegate subagent uses generate()).
async function mockDoGenerate(options: any) {
  // Subagent observability (mock-only): the delegate subagent's call is the one
  // whose system message is the subagent instructions. Logs prove isolated
  // context (system + task only, no history) and absent child tools.
  const p: any[] = options?.prompt ?? [];
  if (p[0]?.role === "system" && JSON.stringify(p[0]?.content ?? "").includes("サブエージェント")) {
    const t = options?.tools;
    console.log(`MOCK_DELEGATE_SUBPROMPT messages:${p.length} childTools:${Array.isArray(t) && t.length ? "PRESENT" : "none"}`);
  }
  const { stream } = await mockDoStream(options);
  const reader = (stream as ReadableStream<any>).getReader();
  let text = "";
  let finishReason: any = { unified: "stop", raw: "stop" };
  let usage: any = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 20, text: 20 } };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value?.type === "text-delta") text += value.delta ?? "";
    if (value?.type === "finish") { finishReason = value.finishReason; usage = value.usage ?? usage; }
  }
  return { content: [{ type: "text", text }], finishReason, usage, warnings: [] };
}

async function resolveModel(modelId: string) {
  if (IS_MOCK()) {
    return new MockChatModel({ doStream: mockDoStream, doGenerate: mockDoGenerate } as any) as any;
  }
  const { createOpenAI } = await import("@ai-sdk/openai");
  const def = chatSurfaceModel(modelId);
  if (!def) throw new Error("Unknown chat model");
  // Every entry in CHAT_SURFACE_MODELS is Responses-shape by construction
  // (chat-models.ts), so any id the picker offered resolves here; anything
  // else is an unknown model, not a shape mismatch.
  return createOpenAI({ name: "kie", baseURL: def.baseUrl, apiKey: process.env.KIE_API_KEY }).responses(def.providerId) as any;
}

// Trusted run id from the workflow step runtime (same source the debug capture uses).
function currentWorkflowRunId(): string | null {
  try {
    const run = (globalThis as any)[Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE")]?.getStore?.()?.workflowMetadata?.workflowRunId;
    return typeof run === "string" && run ? run : null;
  } catch { return null; }
}

async function generateImageStep(input: any, { context, toolCallId }: any) {
  "use step";
  const { startImageGeneration, ImageStartError } = await import("./image-generation.js");
  try {
    const r = await startImageGeneration(String(context?.userId), String(context?.projectId), {
      model: input.model, prompt: input.prompt, referenceCount: (input.referenceFileIds ?? []).length,
      referenceFileIds: input.referenceFileIds ?? [], aspectRatio: input.aspectRatio, resolution: input.resolution,
      outputFormat: input.outputFormat, toolCallId: toolCallId ? String(toolCallId) : "", runId: currentWorkflowRunId() ?? undefined,
    });
    return {
      status: "submitted", generationId: r.generationId,
      message: "画像生成をリクエストしました。完了するまで画像はありません。完成したことをまだ伝えないでください。結果はユーザーの画面に表示されます。",
    };
  } catch (e: any) {
    if (e instanceof ImageStartError) return { status: "error", code: e.code, message: e.message };
    throw e;
  }
}

// General-purpose subagent (official pattern, https://ai-sdk.dev/docs/agents/subagents):
// a separate ToolLoopAgent with its own isolated context, invoked through the
// delegate tool below. Inherits the chat's selected model; no tools of its own
// yet. Under CHAT_MOCK_MODEL=1 resolveModel returns the scripted mock, so mock
// runs exercise this same real dispatch path (mock-only, zero provider cost).
async function delegateStep(input: { task: string; referenceImageIds?: string[] }, { context, abortSignal }: any) {
  "use step";
  if (IS_MOCK()) console.log(`MOCK_DELEGATE model:${context?.modelId} childTools:none task:${String(input?.task ?? "").slice(0, 120)}`);
  const subagent = new ToolLoopAgent({
    model: await resolveModel(String(context?.modelId)),
    instructions: "あなたはAdSurfの動画広告ディレクターを支援する汎用サブエージェントです。委任されたタスクに集中して自律的に取り組み、最終回答として結果を簡潔にまとめてください。この最終回答がメインエージェントに返されます。",
  });
  const content: any[] = [{ type: "text", text: input.task }];
  const ids = input.referenceImageIds ?? [];
  if (ids.length) {
    const refs = await readProjectImages({ imageIds: ids }, context);
    if (refs.status !== "ok" || !refs.images) return refs;
    for (const [i, img] of refs.images.entries()) {
      content.push({ type: "text", text: `Reference ${i + 1}: ${img.filename} (project image ID: ${img.id})` });
      content.push({ type: "image", image: `data:${img.mediaType};base64,${img.data}` });
    }
  }
  if (IS_MOCK()) console.log(`MOCK_DELEGATE_REFERENCES count:${ids.length} contentTypes:${content.map(p => p.type).join(",")}`);
  const res: any = await subagent.generate({ messages: [{ role: "user", content }] as any, abortSignal });
  return { status: "ok", result: res?.text ?? "" };
}

// Loads one skill body on demand. The catalog (name/description) lives in
// the turn instructions; only this step reads the file, keeping workflow scope
// free of Node-module imports.
async function loadSkillStep(input: { name: string }, { context }: any) {
  "use step";
  const { readSkillBody } = await import("./skills.js");
  const skills = (context?.skills ?? []) as { name: string; description: string; path: string }[];
  const wanted = String(input?.name ?? "").toLowerCase();
  const skill = skills.find((s) => s.name.toLowerCase() === wanted);
  if (!skill) return { status: "error", error: `Skill '${String(input?.name ?? "")}' not found`, available: skills.map((s) => s.name) };
  try {
    return { status: "ok", name: skill.name, skillDirectory: skill.path, content: await readSkillBody(skill.path) };
  } catch (e: any) {
    return { status: "error", error: `Skill '${skill.name}' を読み込めませんでした: ${String(e?.message ?? e)}` };
  }
}

// Project image tools: full-library discovery (list) and actual viewing (view).
// Execute returns lightweight JSON (persisted + shown in the UI); toModelOutput
// turns a successful view into interleaved labels + actual images for the live
// model call only. History replays the JSON, never image bytes.
async function listProjectImagesStep(input: { cursor?: string; limit?: number }, { context }: any) {
  "use step";
  const { db } = await import("./db/index.js");
  const { chatFiles, projects } = await import("./db/schema.js");
  const { and, eq, isNull, sql, desc } = await import("drizzle-orm");
  const projectId = String(context?.projectId), userId = String(context?.userId);
  const [owner] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userId))).limit(1);
  if (!owner) return { status: "error", message: "プロジェクトが見つかりません" };
  const limit = Math.min(50, Math.max(1, Number(input.limit) || 50));
  let cursor: { createdAt: string; id: string } | null = null;
  if (input.cursor) {
    try { cursor = JSON.parse(Buffer.from(String(input.cursor), "base64url").toString("utf8")); } catch { return { status: "error", message: "cursor が不正です" }; }
  }
  const base = and(eq(chatFiles.projectId, projectId), isNull(chatFiles.deletedAt), sql`${chatFiles.mimeType} like 'image/%'`);
  const where = cursor
    ? and(base, sql`(${chatFiles.createdAt}, ${chatFiles.id}) < (${cursor.createdAt}::timestamp, ${cursor.id}::uuid)`)
    : base;
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(chatFiles).where(base);
  const rows = await db.select().from(chatFiles).where(where).orderBy(desc(chatFiles.createdAt), desc(chatFiles.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  // createdAt is a timezone-less UTC timestamp (DEV DB TimeZone = Etc/UTC).
  const iso = (v: any) => (v instanceof Date ? v : new Date(v)).toISOString();
  return {
    status: "ok",
    images: page.map((f: any) => ({
      id: f.id, filename: f.filename,
      source: f.storagePath.startsWith(`chat/${projectId}/generated-`) ? "generated" : "uploaded",
      addedAt: iso(f.createdAt),
    })),
    total: Number(count),
    nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify({ createdAt: iso(last.createdAt), id: last.id })).toString("base64url") : null,
  };
}

// Reads only the image header to learn pixel dimensions - no decode, no
// third-party deps. Returns null when the format is unrecognized - the caller
// then decodes metadata with bounded sharp instead of skipping the bound.
function sniffImageDimensions(buf: any, mime: string): { w: number; h: number } | null {
  try {
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; // PNG
    if (buf.length >= 10 && buf.toString("ascii", 0, 3) === "GIF") return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) }; // GIF
    if (buf.length >= 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const kind = buf.toString("ascii", 12, 16);
      if (kind === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (kind === "VP8 " && buf.length >= 30) return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L" && buf.length >= 25) { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
      return null;
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) { // JPEG: scan for SOF0-SOF15 (excl DHT/DAC/RST)
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) { off++; continue; }
        const marker = buf[off + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: buf.readUInt16BE(off + 5), w: buf.readUInt16BE(off + 7) };
        const len = buf.readUInt16BE(off + 2);
        if (len < 2) return null;
        off += 2 + len;
      }
      return null;
    }
    return null;
  } catch { return null; }
}

// Vision-cost bound, grounded in actual inspected pixels: roughly the
// high-detail budget of current vision models. Larger originals are refused
// explicitly instead of silently handed to the provider.
const VIEW_MAX_SIDE = 2048;
const VIEW_MAX_PIXELS = 4_000_000;
// Decode is bounded too: 25MB compressed cap first (above), then libvips
// refuses to decode inputs past 100MP. animated: false reads frame 1 only
// (GIF/WebP), so a huge animation cannot expand into memory.
const SHARP_OPTS = { limitInputPixels: 100_000_000, animated: false } as const;

async function viewImagesStep(input: { imageIds: string[] }, { context, toolCallId }: any) {
  "use step";
  return readProjectImages(input, context);
}

// Shared owner-checked image transport. Used by view_images and delegate;
// bytes stay inside the live model call, never in delegate's persisted result.
async function readProjectImages(input: { imageIds: string[] }, context: any) {
  const { db } = await import("./db/index.js");
  const { chatFiles, projects } = await import("./db/schema.js");
  const { and, eq, inArray, isNull } = await import("drizzle-orm");
  const { GetObjectCommand } = await import("@aws-sdk/client-s3");
  const { storageFor } = await import("./image-generation.js");
  const projectId = String(context?.projectId), userId = String(context?.userId);
  const [owner] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userId))).limit(1);
  if (!owner) return { status: "error", message: "プロジェクトが見つかりません" };
  const st = storageFor();
  if (!st) return { status: "error", message: "ファイルストレージが未設定です" };
  const ids = [...new Set((input.imageIds ?? []).map(String))].slice(0, 4);
  if (!ids.length) return { status: "error", message: "画像IDを1〜4件指定してください" };
  const rows = await db.select().from(chatFiles).where(and(inArray(chatFiles.id, ids), eq(chatFiles.projectId, projectId), isNull(chatFiles.deletedAt)));
  const images: any[] = [];
  const bad: string[] = [];
  const tooBig: string[] = [];
  const unreadable: string[] = [];
  for (const id of ids) {
    const f: any = rows.find((r: any) => r.id === id);
    if (!f || !String(f.mimeType).startsWith("image/")) { bad.push(id); continue; }
    // Hard memory guard only: anything beyond this is refused honestly.
    if (Number(f.byteSize) > 25 * 1024 * 1024) { tooBig.push(`${f.filename} (${Math.round(Number(f.byteSize) / 1048576)}MB)`); continue; }
    const head = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: f.storagePath, Range: "bytes=0-262143" }));
    const headBuf = head.Body ? Buffer.from(await head.Body.transformToByteArray()) : Buffer.alloc(0);
    let dims = sniffImageDimensions(headBuf, String(f.mimeType));
    let fullBuf: any = null;
    if (!dims) {
      // Fail CLOSED: unknown header layout never skips the pixel budget.
      // Decode metadata with sharp and decide from real dimensions.
      const full = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: f.storagePath }));
      fullBuf = full.Body ? Buffer.from(await full.Body.transformToByteArray()) : Buffer.alloc(0);
      try {
        const { default: sharp } = await import("sharp");
        const meta = await sharp(fullBuf, SHARP_OPTS).metadata();
        if (!meta.width || !meta.height) throw new Error("no dimensions");
        dims = { w: meta.width, h: meta.height };
      } catch {
        unreadable.push(f.filename);
        continue;
      }
    }
    if (dims.w > VIEW_MAX_SIDE || dims.h > VIEW_MAX_SIDE || dims.w * dims.h > VIEW_MAX_PIXELS) {
      // Ordinary large images (e.g. our own 1536x2752 generations) are
      // downscaled into the vision budget, never rejected.
      if (!fullBuf) {
        const full = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: f.storagePath }));
        fullBuf = full.Body ? Buffer.from(await full.Body.transformToByteArray()) : Buffer.alloc(0);
      }
      try {
        const { default: sharp } = await import("sharp");
        // Preserve alpha: transparent product cutouts must never be flattened
        // onto an invented background. PNG keeps RGBA; JPEG only for opaque.
        const meta2 = await sharp(fullBuf, SHARP_OPTS).metadata();
        const hasAlpha = !!meta2.hasAlpha;
        const pipe = sharp(fullBuf, SHARP_OPTS).rotate().resize(VIEW_MAX_SIDE, VIEW_MAX_SIDE, { fit: "inside", withoutEnlargement: true });
        const resized = hasAlpha ? await pipe.png({ compressionLevel: 9 }).toBuffer() : await pipe.jpeg({ quality: 85 }).toBuffer();
        images.push({ id: f.id, filename: f.filename, mediaType: hasAlpha ? "image/png" : "image/jpeg", data: resized.toString("base64"), downscaledFrom: `${dims.w}x${dims.h}` });
      } catch {
        unreadable.push(f.filename);
      }
      continue;
    }
    // Always inline bytes; no URL handoff remains. Transport to the model is
    // relocated to a tool-supplied user-context message by prepareStep (see
    // relocateViewImages below): Kie's docs support input_image in user
    // message content, while their function_call_output schema documents
    // text-only output. Why the original signed-URL handoff lost the image is
    // unverified (provider HEAD probe gets 403 from GET-only R2 signatures;
    // gateway dropping non-text tool output is the other hypothesis).
    if (!fullBuf) {
      const full = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: f.storagePath }));
      fullBuf = full.Body ? Buffer.from(await full.Body.transformToByteArray()) : Buffer.alloc(0);
    }
    images.push({ id: f.id, filename: f.filename, mediaType: f.mimeType, data: fullBuf.toString("base64") });
  }
  // No silent partial success: an unknown ID or unreadably large file fails the call.
  if (bad.length) return { status: "error", message: `このプロジェクトに存在しない画像IDです: ${bad.join(", ")}` };
  if (tooBig.length) return { status: "error", message: `画像が大きすぎて表示できません（25MB超）: ${tooBig.join(", ")}` };
  if (unreadable.length) return { status: "error", message: `画像データを読み取れません（破損または上限100MP超）: ${unreadable.join(", ")}` };
  return { status: "ok", images, note: "画像はこの呼び出し内でのみ表示されます。履歴には画像データを保存しません。後で必要なら view_images を再度呼んでください。画像が実際に見えていない場合は、内容を推測せず「見えていない」と正直に伝えてください。" };
}

async function persistAssistantStep(input: { projectId: string; parentId: string | null; updateNodeId: string | null; modelId: string; parts: any[]; toolResults: { toolCallId: string; toolName: string; output: any }[]; loadedSkills?: string[] }) {
  "use step";
  const { db } = await import("./db/index.js");
  const { chatNodes, chatBranchSelections, chatRuns } = await import("./db/schema.js");
  const { and, eq, isNull } = await import("drizzle-orm");
  // Record which skills this run actually loaded, for the DEV debug overlay.
  if (input.loadedSkills?.length) {
    const runId = currentWorkflowRunId();
    if (runId) await db.update(chatRuns).set({ loadedSkills: input.loadedSkills }).where(eq(chatRuns.runId, runId));
  }
  if (input.updateNodeId) {
    const [existing] = await db.select({ parts: chatNodes.parts }).from(chatNodes).where(eq(chatNodes.id, input.updateNodeId)).limit(1);
    const prior: any[] = (existing?.parts as any[]) ?? [];
    const outputs = new Map(input.toolResults.map((r) => [r.toolCallId, r.output]));
    // Resolve any approval-pending tool parts with the outputs produced this run.
    const merged = prior.map((p: any) =>
      p?.toolCallId && outputs.has(p.toolCallId)
        ? { ...p, state: "output-available", output: outputs.get(p.toolCallId) }
        : p,
    );
    const knownToolCalls = new Set(merged.map((p: any) => p?.toolCallId).filter(Boolean));
    for (const p of input.parts) {
      if (p?.toolCallId && knownToolCalls.has(p.toolCallId)) {
        const i = merged.findIndex((q: any) => q?.toolCallId === p.toolCallId);
        merged[i] = p;
      } else {
        merged.push(p);
      }
    }
    await db.update(chatNodes).set({ parts: merged as any, status: "complete", modelId: input.modelId }).where(eq(chatNodes.id, input.updateNodeId));
    return;
  }
  const [node] = await db.insert(chatNodes).values({
    projectId: input.projectId, parentId: input.parentId, role: "assistant",
    modelId: input.modelId, parts: input.parts as any, status: "complete",
  }).returning();
  if (node) {
    const selWhere = and(eq(chatBranchSelections.projectId, input.projectId), input.parentId ? eq(chatBranchSelections.parentId, input.parentId) : isNull(chatBranchSelections.parentId));
    const existing = await db.select().from(chatBranchSelections).where(selWhere).limit(1);
    if (existing.length) {
      await db.update(chatBranchSelections).set({ selectedChildId: node.id, updatedAt: new Date() }).where(eq(chatBranchSelections.id, existing[0].id));
    } else {
      await db.insert(chatBranchSelections).values({ projectId: input.projectId, parentId: input.parentId, selectedChildId: node.id });
    }
  }
}

// Transport for viewed images, grounded in the owning gateway's docs
// (docs.kie.ai/market/deepseek-v4-1-flash): input_image is documented inside
// user-message content; function_call_output is documented with text-only
// output. So the tool result that reaches the model stays structured text
// (ids, labels, notes) and the actual image bytes ride in a following
// user-role message that is explicitly marked as tool-supplied context, never
// user-authored intent. Live call only: the persisted/history path keeps the
// slim execute JSON and never carries bytes.
const VIEW_CONTEXT_MARKER =
  "[ツール提供の画像コンテキスト: 直前の view_images の結果の画像です。ユーザーの発言や新しいアップロードではありません。]";
function relocateViewImages(messages: any[]): { messages: any[]; changed: boolean } {
  let changed = false;
  const out: any[] = [];
  for (const m of messages ?? []) {
    if (m?.role === "tool" && Array.isArray(m.content)) {
      const fileParts: any[] = [];
      const nextContent: any[] = [];
      let relocated = false;
      for (const c of m.content) {
        if (c?.type === "tool-result" && c?.toolName === "view_images" && c?.output?.type === "content" && Array.isArray(c.output.value)) {
          const keep: any[] = [];
          for (const p of c.output.value) {
            if (p?.type === "file") fileParts.push(p);
            else keep.push(p);
          }
          if (fileParts.length) {
            keep.push({ type: "text", text: "画像データは直後の「ツール提供の画像コンテキスト」メッセージにあります。" });
            nextContent.push({ ...c, output: { type: "content", value: keep } });
            relocated = true;
            continue;
          }
        }
        nextContent.push(c);
      }
      if (relocated) {
        changed = true;
        out.push({ ...m, content: nextContent });
        out.push({ role: "user", content: [{ type: "text", text: VIEW_CONTEXT_MARKER }, ...fileParts] });
        continue;
      }
    }
    out.push(m);
  }
  return { messages: out, changed };
}

export async function chatTurn(payload: {
  messages: UIMessage[]; modelId: string; projectId: string; userId: string; instructions: string;
  parentId: string | null; updateNodeId: string | null;
  skills?: { name: string; description: string; path: string }[];
}) {
  "use workflow";
  // The memory tool was removed: drop its obsolete calls/outputs from the outbound model history only.
  // Visible chat, user text, other tool history and the DB are untouched.
  const outboundMessages = payload.messages
    .map((m: any) => ({ ...m, parts: (m.parts ?? []).filter((p: any) => p?.type !== "tool-remember") }))
    .filter((m: any) => m.parts.length > 0);
  const modelMessages = await convertToModelMessages(outboundMessages);
  const tools: Record<string, any> = {
    list_image_models: tool({
      description: "画像生成に使えるモデルの一覧を返す。各モデルの参照画像の要否と枚数、アスペクト比・解像度・出力形式、プロンプト上限と、既定の優先順位を含む。generate_image の前に、モデルを選ぶ根拠が必要なときに呼ぶ。",
      inputSchema: z.object({}),
      execute: async () => listImageModels(),
    }),
    generate_image: tool({
      description: "画像を生成する。modelは必須。使えるモデルと設定、既定の優先順位は list_image_models で確認する。参照画像はプロジェクト内の画像ID(referenceFileIds)で指定する。画像IDの検索には list_project_images、内容の確認には view_images を使う。呼び出すとすぐに開始され、完了まで時間がかかる。リクエスト直後は『生成した』と言わず、依頼済みであることだけを伝える。",
      inputSchema: z.object({
        model: z.enum(IMAGE_MODEL_IDS),
        prompt: z.string().min(1),
        referenceFileIds: z.array(z.string()).max(16).optional(),
        aspectRatio: z.string().optional(),
        resolution: z.string().optional(),
        outputFormat: z.string().optional(),
      }),
      contextSchema: z.object({ projectId: z.string(), userId: z.string() }),
      execute: generateImageStep as any,
    }),
  };
  // Agent skills (official pattern): the catalog rides the instructions, the
  // full body loads on demand through this tool - never everything up front.
  const skillList = payload.skills ?? [];
  if (skillList.length) {
    tools.loadSkill = tool({
      description: "スキル（専門の手順書）を名前で読み込む。使えるのはシステムプロンプトの「スキル」一覧にある名前だけ。依頼がスキルの説明に合うときだけ呼ぶ。",
      inputSchema: z.object({ name: z.string().describe("読み込むスキルの名前") }),
      contextSchema: z.object({ skills: z.array(z.object({ name: z.string(), description: z.string(), path: z.string() })) }),
      execute: loadSkillStep as any,
    });
  }
  tools.list_project_images = tool({
    description: "プロジェクト内の全画像を新しい順にページングして一覧する。各項目は id / filename / source(uploaded|generated) / addedAt(ISO8601 UTC)。画像IDを探すときに最初に呼ぶ。nextCursor が null でない限り続きがある。",
    inputSchema: z.object({
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    contextSchema: z.object({ projectId: z.string(), userId: z.string() }),
    execute: listProjectImagesStep as any,
  });
  tools.view_images = tool({
    description: "画像ID(1〜4件)の画像そのものをラベル付きで見る。内容の確認や比較に使う。存在しないIDを1つでも含むとエラーになる。大きい画像は自動で縮小されて表示される。画像はこの呼び出し内だけで有効。",
    inputSchema: z.object({ imageIds: z.array(z.string().min(1)).min(1).max(4) }),
    contextSchema: z.object({ projectId: z.string(), userId: z.string() }),
    execute: viewImagesStep as any,
    // Live call only: interleaved labels + actual images. The persisted/UI
    // output stays the lightweight execute JSON, so history never re-bills vision.
    toModelOutput: ({ output }: any) => {
      if (!output || output.status !== "ok" || !Array.isArray(output.images)) {
        return { type: "content" as const, value: [{ type: "text" as const, text: JSON.stringify(output ?? null) }] };
      }
      const value: any[] = [];
      for (const img of output.images) {
        value.push({ type: "text" as const, text: `画像ID ${img.id} (${img.filename}${img.downscaledFrom ? `, 元 ${img.downscaledFrom}px から縮小` : ""}):` });
        value.push(img.data
          ? { type: "file" as const, mediaType: String(img.mediaType), data: { type: "data" as const, data: String(img.data) } }
          : { type: "file" as const, mediaType: String(img.mediaType), data: { type: "url" as const, url: new URL(String(img.url)) } });
      }
      value.push({ type: "text" as const, text: String(output.note ?? "") });
      return { type: "content" as const, value };
    },
  });
  const toolsContext: Record<string, any> = {
    delegate: { modelId: payload.modelId, projectId: payload.projectId, userId: payload.userId },
    generate_image: { projectId: payload.projectId, userId: payload.userId },
    list_project_images: { projectId: payload.projectId, userId: payload.userId },
    view_images: { projectId: payload.projectId, userId: payload.userId },
    ...(skillList.length ? { loadSkill: { skills: skillList } } : {}),
  };
  // Real subagent delegation (mock model drives this same tool under CHAT_MOCK_MODEL=1).
  tools.delegate = tool({
    description: "焦点を絞ったタスクを汎用サブエージェントに委任する。サブエージェントは独立したコンテキストで自律的に作業し、結果の要約だけが返る。会話履歴は共有されないので、タスクには必要な前提をすべて含めて自己完結に書く。参照テキストはtaskに、参照画像はreferenceImageIdsに指定し、順番と役割をtaskに明記する。画像生成などこのチャットのツールはサブエージェントからは使えない。",
    inputSchema: z.object({
      task: z.string().min(1).describe("必要な前提と参照テキストを含む自己完結のタスク。参照画像の順番と役割を明記する"),
      referenceImageIds: z.array(z.string().uuid()).max(4).optional().describe("このプロジェクトの参照画像ID。指定順で実際の画像をサブエージェントへ渡す（最大4枚）"),
    }),
    contextSchema: z.object({ modelId: z.string(), projectId: z.string(), userId: z.string() }),
    execute: delegateStep as any,
  });
  const agent = new WorkflowAgent({
    model: await resolveModel(payload.modelId),
    instructions: payload.instructions,
    tools,
    toolsContext,
    prepareStep: async ({ stepNumber, messages }: any) => {
      const rel = relocateViewImages(messages);
      return {
        ...(stepNumber >= 4 ? { toolChoice: "none" as const } : {}),
        ...(rel.changed ? { messages: rel.messages } : {}),
      };
    },
  } as any);
  const result = await agent.stream({
    messages: modelMessages,
    writable: getWritable<ModelCallStreamPart>(),
    stopWhen: isStepCount(6),
  } as any);
  const unwrap = (o: any) => (o && typeof o === "object" && "value" in o ? o.value : o);
  const allMsgs: any[] = (result as any).messages ?? [];
  const newMsgs = allMsgs.slice(modelMessages.length);
  const fromMsgs = newMsgs
    .filter((m: any) => m.role === "tool")
    .flatMap((m: any) => (m.content ?? []).filter((c: any) => c.type === "tool-result"));
  // Never persist image payloads/URLs from view_images: ids + filenames only.
  // result.messages holds MODEL messages: tool outputs arrive already
  // converted by toModelOutput (content arrays), not as the execute JSON.
  // Strip image payloads/URLs from BOTH shapes - history keeps ids+filenames only.
  const slimToolOutput = (name: string, out: any) => {
    // Skill bodies ride the live call only; history keeps identity, not the
    // content (same rule as view_images: re-load on demand, never persist bulk).
    if (name === "loadSkill" && out) {
      if (out.status === "ok") return { status: "ok", name: out.name, skillDirectory: out.skillDirectory, note: "スキル本文はこの呼び出し内でのみ有効。履歴には保存しない。必要なときは再度 loadSkill で読み込む。" };
      return out;
    }
    if (name !== "view_images" || !out) return out;
    if (out.status === "ok") return { status: "ok", images: (out.images ?? []).map((i: any) => ({ id: i.id, filename: i.filename })), note: String(out.note ?? "") };
    if (Array.isArray(out)) {
      const images = out
        .filter((p: any) => p?.type === "text")
        .map((p: any) => String(p.text).match(/^画像ID ([0-9a-fA-F-]+) \(([^,)]+)/))
        .filter(Boolean)
        .map((m: any) => ({ id: m[1], filename: m[2] }));
      if (images.length) return { status: "ok", images, note: "画像はこの呼び出し内でのみ表示されました。履歴には画像データを保存しません。" };
      // No labels: a FAILED call (bad ID / unreadable / oversize) arrives as
      // the error JSON wrapped in a text part. Persist that error truthfully.
      // Never emit a fake success, and never persist an unrecognized shape
      // wholesale - it could carry media.
      try {
        const parsed = JSON.parse(String(out.find((p: any) => p?.type === "text")?.text));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !("url" in parsed) && !("data" in parsed)) return parsed;
      } catch { /* fall through */ }
      return { status: "error", message: "view_images の結果を履歴に保存できませんでした" };
    }
    return out;
  };
  const resultsByToolCall = new Map<string, any>(fromMsgs.map((c: any) => [c.toolCallId, c]));
  const parts: any[] = newMsgs
    .filter((m: any) => m.role === "assistant")
    .flatMap((m: any) => (m.content ?? []).flatMap((c: any): any[] => {
      if (c.type === "text") return [{ type: "text", text: c.text }];
      if (c.type === "tool-call") {
        const base = { type: `tool-${c.toolName}`, toolCallId: c.toolCallId, input: c.input };
        const r = resultsByToolCall.get(c.toolCallId);
        return [r
          ? { ...base, state: "output-available", output: slimToolOutput(c.toolName, unwrap(r.output)) ?? null }
          : { ...base, state: "approval-requested", approval: { id: `approval-${c.toolCallId}` } }];
      }
      return [];
    }));
  const toolResults = fromMsgs
    .map((r: any) => {
      const toolName = r.toolName ?? r.toolCall?.toolName;
      return {
        toolCallId: r.toolCallId ?? r.toolCall?.toolCallId,
        toolName,
        output: slimToolOutput(toolName, unwrap(r.output ?? r.result)) ?? null,
      };
    })
    .filter((r: any) => r.toolCallId);
  const loadedSkills = [...new Set(toolResults
    .filter((t) => t.toolName === "loadSkill" && t.output?.status === "ok" && t.output?.name)
    .map((t) => String(t.output.name)))];
  await persistAssistantStep({
    projectId: payload.projectId, parentId: payload.parentId, updateNodeId: payload.updateNodeId,
    modelId: payload.modelId, parts, toolResults, loadedSkills,
  });
  return { done: true };
}
