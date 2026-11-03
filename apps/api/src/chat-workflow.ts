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

import { chatModel } from "./chat-models.js";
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
// and calls the fixture subagent; after the fixture result it answers final text.
// A "loop-test" user message keeps requesting the fixture tool so the workflow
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
  if (toolChoiceNone) {
    chunks.push(meta, ...text("t9", "ループ制限に達したためツール呼び出しを停止しました。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else if (lastRole === "user" && lastUserText.includes("image-test:")) {
    // mock-only: drives the real generate_image tool dispatch with a chosen model id
    const m = lastUserText.match(/image-test:([a-z0-9.-]+)/);
    console.log("MOCK_TOOLS_JSON " + JSON.stringify(options?.tools ?? null));
    chunks.push(meta, call("img-call-1", "generate_image", { model: m?.[1] ?? "grok-imagine-image-2-0", prompt: "synthetic prompt", aspectRatio: "1:1" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "tool" && lastToolName === "generate_image") {
    chunks.push(meta, ...text("t5", "画像生成を依頼しました。完了までお待ちください。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else if (lastRole === "user" && lastUserText.includes("loop-test")) {
    chunks.push(meta, call(`loop-${toolResults}`, "fixtureConsult", { question: "loop" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "tool" && lastToolName === "fixtureConsult" && seen.includes("loop-test")) {
    chunks.push(meta, call(`loop-${toolResults}`, "fixtureConsult", { question: "loop" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  } else if (lastRole === "tool" && lastToolName === "fixtureConsult") {
    chunks.push(meta, ...text("t3", "サブエージェントの提案も反映しました。次はターゲット層を絞りましょう。"),
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else {
    chunks.push(meta, ...text("t1", "承知しました。プロジェクトの前提を記憶します。"),
      call("call-1", "fixtureConsult", { question: "次の一手は?" }),
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage });
  }
  return { stream: simulateReadableStream({ chunks }) };
}

// Non-streaming path for nested agents (subagent fixture uses generate()).
async function mockDoGenerate(options: any) {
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
  const def = chatModel(modelId);
  if (!def) throw new Error("Unknown chat model");
  return createOpenAI({ name: "kie", baseURL: def.endpoint, apiKey: process.env.KIE_API_KEY }).responses(def.providerId) as any;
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

async function consultFixtureStep(input: { question: string }) {
  "use step";
  const advisor = new ToolLoopAgent({ model: await resolveModel("fixture"), instructions: "短く答えてください。" });
  const res: any = await advisor.generate({ messages: [{ role: "user", content: input.question }] as any });
  return { advice: res?.text ?? "" };
}

async function persistAssistantStep(input: { projectId: string; parentId: string | null; updateNodeId: string | null; modelId: string; parts: any[]; toolResults: { toolCallId: string; toolName: string; output: any }[] }) {
  "use step";
  const { db } = await import("./db/index.js");
  const { chatNodes, chatBranchSelections } = await import("./db/schema.js");
  const { and, eq, isNull } = await import("drizzle-orm");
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

export async function chatTurn(payload: {
  messages: UIMessage[]; modelId: string; projectId: string; userId: string; instructions: string;
  parentId: string | null; updateNodeId: string | null;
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
      description: "画像を生成する。modelは必須。使えるモデルと設定、既定の優先順位は list_image_models で確認する。参照画像はプロジェクト内の画像ID(referenceFileIds)で指定する。呼び出すとすぐに開始され、完了まで時間がかかる。リクエスト直後は『生成した』と言わず、依頼済みであることだけを伝える。",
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
  const toolsContext: Record<string, any> = { generate_image: { projectId: payload.projectId, userId: payload.userId } };
  if (IS_MOCK()) {
    tools.fixtureConsult = tool({
      description: "fixture subagent",
      inputSchema: z.object({ question: z.string() }),
      execute: consultFixtureStep as any,
    });
  }
  const agent = new WorkflowAgent({
    model: await resolveModel(payload.modelId),
    instructions: payload.instructions,
    tools,
    toolsContext,
    prepareStep: async ({ stepNumber }: any) => (stepNumber >= 4 ? { toolChoice: "none" as const } : {}),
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
  const resultsByToolCall = new Map<string, any>(fromMsgs.map((c: any) => [c.toolCallId, c]));
  const parts: any[] = newMsgs
    .filter((m: any) => m.role === "assistant")
    .flatMap((m: any) => (m.content ?? []).flatMap((c: any): any[] => {
      if (c.type === "text") return [{ type: "text", text: c.text }];
      if (c.type === "tool-call") {
        const base = { type: `tool-${c.toolName}`, toolCallId: c.toolCallId, input: c.input };
        const r = resultsByToolCall.get(c.toolCallId);
        return [r
          ? { ...base, state: "output-available", output: unwrap(r.output) ?? null }
          : { ...base, state: "approval-requested", approval: { id: `approval-${c.toolCallId}` } }];
      }
      return [];
    }));
  const toolResults = fromMsgs
    .map((r: any) => ({
      toolCallId: r.toolCallId ?? r.toolCall?.toolCallId,
      toolName: r.toolName ?? r.toolCall?.toolName,
      output: unwrap(r.output ?? r.result) ?? null,
    }))
    .filter((r: any) => r.toolCallId);
  await persistAssistantStep({
    projectId: payload.projectId, parentId: payload.parentId, updateNodeId: payload.updateNodeId,
    modelId: payload.modelId, parts, toolResults,
  });
  return { done: true };
}
