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

const CHAT_MODEL_DEFS: Record<string, { endpoint: string }> = {
  "deepseek-v4-1-flash": { endpoint: "https://api.kie.ai/openai/v1" },
  "gpt-6.1-terra": { endpoint: "https://api.kie.ai/codex/v1" },
  "gpt-6.1-sol": { endpoint: "https://api.kie.ai/codex/v1" },
  "gpt-6-sol": { endpoint: "https://api.kie.ai/codex/v1" },
  "gpt-6-luna": { endpoint: "https://api.kie.ai/codex/v1" },
};

// Mock model honoring the official @workflow/serde contract so it can cross
// workflow step boundaries like first-party provider models do. Top-level class
// with a static classId so the workflow compiler auto-registers it.
class MockChatModel extends MockLanguageModelV4 {
  static [WORKFLOW_SERIALIZE]() { return {}; }
  static [WORKFLOW_DESERIALIZE]() { return new MockChatModel({ doStream: mockDoStream } as any); }
}
registerSerializationClass("adsurf/MockChatModel", MockChatModel);

async function mockDoStream(options: any) {
  const seen = JSON.stringify(options.prompt ?? []);
  const hasToolResult = seen.includes('"tool-result"');
  const chunks: any[] = [{ type: "stream-start", warnings: [] }];
  const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 20, text: 20 } };
  if (hasToolResult) {
    chunks.push(
      { type: "response-metadata", id: "r", modelId: "mock", timestamp: new Date() },
      { type: "text-start", id: "t2" }, { type: "text-delta", id: "t2", delta: "記憶しました。アイデアを進めましょう。" }, { type: "text-end", id: "t2" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
    );
  } else {
    chunks.push(
      { type: "response-metadata", id: "r", modelId: "mock", timestamp: new Date() },
      { type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: "承知しました。プロジェクトの前提を記憶します。" }, { type: "text-end", id: "t1" },
      { type: "tool-call", toolCallId: "call-1", toolName: "remember", input: JSON.stringify({ memory: "モック検証用の記憶" }) },
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
    );
  }
  return { stream: simulateReadableStream({ chunks }) };
}

async function resolveModel(modelId: string) {
  if (IS_MOCK()) {
    return new MockChatModel({ doStream: mockDoStream } as any) as any;
  }
  const { createOpenAI } = await import("@ai-sdk/openai");
  const def = CHAT_MODEL_DEFS[modelId] ?? CHAT_MODEL_DEFS["deepseek-v4-1-flash"];
  return createOpenAI({ name: "kie", baseURL: def.endpoint, apiKey: process.env.KIE_API_KEY }).responses(modelId) as any;
}

async function rememberStep(input: { memory: string }, { context }: any) {
  "use step";
  const { db } = await import("./db/index.js");
  const { chatMemories } = await import("./db/schema.js");
  await db.insert(chatMemories).values({ projectId: context?.projectId, memory: input.memory });
  return { remembered: true };
}

async function consultFixtureStep(input: { question: string }) {
  "use step";
  const advisor = new ToolLoopAgent({ model: await resolveModel("fixture"), instructions: "短く答えてください。" });
  const res: any = await advisor.generate({ messages: [{ role: "user", content: input.question }] as any });
  return { advice: res?.text ?? "" };
}

async function debugStep(info: any) {
  "use step";
  console.error("CHAT-DEBUG", JSON.stringify(info).slice(0, 2000));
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
  messages: UIMessage[]; modelId: string; projectId: string; instructions: string;
  parentId: string | null; updateNodeId: string | null;
}) {
  "use workflow";
  const modelMessages = await convertToModelMessages(payload.messages);
  const tools: Record<string, any> = {
    remember: tool({
      description: "プロジェクトについて覚えておくべき永続的な事実を記憶する",
      inputSchema: z.object({ memory: z.string() }),
      contextSchema: z.object({ projectId: z.string() }),
      needsApproval: true,
      execute: rememberStep as any,
    }),
  };
  const toolsContext: Record<string, any> = { remember: { projectId: payload.projectId } };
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
  await debugStep({
    keys: Object.keys(result as any),
    stepContent: ((result as any).steps ?? []).map((st: any) => (st.content ?? []).map((c: any) => c.type)),
    uiCount: ((result as any).uiMessages ?? []).length,
  });
  const uiAssistant = ((result as any).uiMessages ?? []).filter((m: any) => m.role === "assistant").pop();
  const modelLast = ((result as any).messages ?? []).filter((m: any) => m.role === "assistant").pop();
  const unwrap = (o: any) => (o && typeof o === "object" && "value" in o ? o.value : o);
  const content: any[] = modelLast?.content ?? [];
  const resultsByToolCall = new Map<string, any>(
    content.filter((c: any) => c.type === "tool-result").map((c: any) => [c.toolCallId, c]),
  );
  const parts: any[] = uiAssistant?.parts ?? content.flatMap((c: any): any[] => {
    if (c.type === "text") return [{ type: "text", text: c.text }];
    if (c.type === "tool-call") {
      const base = { type: `tool-${c.toolName}`, toolCallId: c.toolCallId, input: c.input };
      const r = resultsByToolCall.get(c.toolCallId);
      return [r
        ? { ...base, state: "output-available", output: unwrap(r.output) ?? null }
        : { ...base, state: "approval-requested", approval: { id: `approval-${c.toolCallId}` } }];
    }
    return [];
  });
  const fromMsgs = ((result as any).messages ?? [])
    .filter((m: any) => m.role === "tool")
    .flatMap((m: any) => (m.content ?? []).filter((c: any) => c.type === "tool-result"));
  const fromResult = ((result as any).toolResults ?? []) as any[];
  const toolResults = [...fromResult, ...fromMsgs]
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
