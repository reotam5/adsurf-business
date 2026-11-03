// Durable workflow definition for project chat. Workflow-scope code must stay
// free of Node-module imports; db and provider access live inside step bodies.
import { convertToModelMessages, isStepCount, tool, ToolLoopAgent, type UIMessage } from "ai";
import { WorkflowAgent, type ModelCallStreamPart } from "@ai-sdk/workflow";
import { getWritable } from "workflow";
import { z } from "zod";

const IS_MOCK = () => process.env.CHAT_MOCK_MODEL === "1";

const CHAT_MODEL_DEFS: Record<string, { endpoint: string }> = {
  "deepseek-v4-1-flash": { endpoint: "https://api.kie.ai/openai/v1" },
  "gpt-6.1-terra": { endpoint: "https://api.kie.ai/codex/v1" },
  "gpt-6.1-sol": { endpoint: "https://api.kie.ai/codex/v1" },
  "gpt-6-sol": { endpoint: "https://api.kie.ai/codex/v1" },
  "gpt-6-luna": { endpoint: "https://api.kie.ai/codex/v1" },
};

// Mock model honoring the official @workflow/serde contract so it can cross
// workflow step boundaries like first-party provider models do.
async function mockDoStream(options: any) {
  const { simulateReadableStream } = await import("ai/test");
  const seen = JSON.stringify(options.prompt ?? []);
  const hasToolResult = seen.includes('"tool-result"');
  const chunks: any[] = [{ type: "stream-start", warnings: [] }];
  if (hasToolResult) {
    chunks.push(
      { type: "text-start", id: "t2" }, { type: "text-delta", id: "t2", delta: "記憶しました。アイデアを進めましょう。" }, { type: "text-end", id: "t2" },
      { type: "finish", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } },
    );
  } else {
    chunks.push(
      { type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: "承知しました。プロジェクトの前提を記憶します。" }, { type: "text-end", id: "t1" },
      { type: "tool-call", toolCallId: "call-1", toolName: "remember", input: JSON.stringify({ memory: "モック検証用の記憶" }) },
      { type: "finish", finishReason: "tool-calls", usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } },
    );
  }
  return { stream: simulateReadableStream({ chunks }) };
}

async function mockChatModelClass() {
  const { MockLanguageModelV4 } = await import("ai/test");
  const { WORKFLOW_SERIALIZE, WORKFLOW_DESERIALIZE } = await import("@ai-sdk/provider-utils");
  class MockChatModel extends MockLanguageModelV4 {
    static [WORKFLOW_SERIALIZE]() { return {}; }
    static [WORKFLOW_DESERIALIZE]() { const C: any = MockChatModel; return new C({ provider: "mock", modelId: "mock-chat", doStream: mockDoStream }); }
  }
  return MockChatModel;
}

async function resolveModel(modelId: string) {
  if (IS_MOCK()) {
    const MockChatModel = await mockChatModelClass();
    return new MockChatModel({ provider: "mock", modelId: "mock-chat", doStream: mockDoStream } as any) as any;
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

async function persistAssistantStep(input: { projectId: string; parentId: string | null; updateNodeId: string | null; modelId: string; parts: any[] }) {
  "use step";
  const { db } = await import("./db/index.js");
  const { chatNodes, chatBranchSelections } = await import("./db/schema.js");
  const { and, eq, isNull } = await import("drizzle-orm");
  if (input.updateNodeId) {
    await db.update(chatNodes).set({ parts: input.parts as any, status: "complete", modelId: input.modelId }).where(eq(chatNodes.id, input.updateNodeId));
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
  const last = ((result as any).messages ?? []).filter((m: any) => m.role === "assistant").pop();
  if (last) {
    await persistAssistantStep({
      projectId: payload.projectId, parentId: payload.parentId, updateNodeId: payload.updateNodeId,
      modelId: payload.modelId, parts: (last as any).parts ?? [],
    });
  }
  return { done: true };
}
