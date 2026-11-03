// Project chat: AI-SDK-native conversation tree for ad idea development.
// Foundation: ToolLoopAgent + loop control + memory + subagent-as-tool +
// workflow patterns + tool approvals + UI message stream protocol (AI SDK v7).
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { PutObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  ToolLoopAgent,
  convertToModelMessages,
  hasToolCall,
  stepCountIs,
  tool,
  type UIMessage,
} from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { db } from "./db/index.js";
import { chatBranchSelections, chatFiles, chatMemories, chatNodes, projects } from "./db/schema.js";

export const CHAT_MODELS = [
  { id: "deepseek-v4-1-flash", label: "DeepSeek", endpoint: "https://api.kie.ai/openai/v1" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", endpoint: "https://api.kie.ai/codex/v1" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", endpoint: "https://api.kie.ai/codex/v1" },
  { id: "gpt-6-sol", label: "GPT-6 Sol", endpoint: "https://api.kie.ai/codex/v1" },
  { id: "gpt-6-luna", label: "GPT-6 Luna", endpoint: "https://api.kie.ai/codex/v1" },
] as const;
type ChatModelId = (typeof CHAT_MODELS)[number]["id"];

function resolveModel(modelId: string) {
  if (process.env.CHAT_MOCK_MODEL === "1") {
    // Paid Kie calls are not authorized for automated testing; the mock streams
    // text plus a finishIdeaDraft tool call so the full pipeline is exercised.
    return mockChatModel();
  }
  const def = CHAT_MODELS.find((m) => m.id === modelId) ?? CHAT_MODELS[0];
  const provider = createOpenAI({ name: "kie", baseURL: def.endpoint, apiKey: process.env.KIE_API_KEY });
  return provider.responses(def.id);
}

async function mockChatModel() {
  const { MockLanguageModelV4, simulateReadableStream } = await import("ai/test");
  return new MockLanguageModelV4({
    doStream: async () => (({
      stream: simulateReadableStream({
        chunks: [
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "承知しました。動画アイデアを整理します。" },
          { type: "text-end", id: "t1" },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "finishIdeaDraft",
            input: JSON.stringify({ title: "モック案", summary: "モックの企画サマリーです。", structure: ["導入", "課題", "解決", "CTA"], cta: "詳しくはこちら" }),
          },
          { type: "finish", finishReason: "tool-calls", usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } },
        ],
      }),
    }) as any),
  }) as any;
}

type Deps = {
  signedInForProjectAccess: (req: any, reply: any) => Promise<any>;
  s3: S3Client | null;
  bucket: string | undefined;
};

type NodeRow = typeof chatNodes.$inferSelect;

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function toUIMessage(node: NodeRow): UIMessage {
  return { id: node.id, role: node.role as UIMessage["role"], parts: (node.parts as any[]) ?? [] } as UIMessage;
}

function activeBranch(nodes: NodeRow[], selections: (typeof chatBranchSelections.$inferSelect)[]) {
  const byParent = new Map<string | null, NodeRow[]>();
  for (const n of nodes) {
    const key = n.parentId ?? null;
    const arr = byParent.get(key) ?? [];
    arr.push(n);
    byParent.set(key, arr);
  }
  const selected = new Map(selections.map((s) => [s.parentId ?? "", s.selectedChildId]));
  const branch: NodeRow[] = [];
  let parent: string | null = null;
  for (;;) {
    const children: NodeRow[] = byParent.get(parent) ?? [];
    if (!children.length) break;
    const sel = selected.get(parent ?? "");
    const next: NodeRow = (sel && children.find((c: NodeRow) => c.id === sel)) || children[children.length - 1];
    branch.push(next);
    parent = next.id;
  }
  const siblings: Record<string, { index: number; count: number; siblingIds: string[] }> = {};
  for (const n of branch) {
    const children = byParent.get(n.parentId ?? null) ?? [];
    if (children.length > 1) {
      siblings[n.id] = {
        index: children.findIndex((c) => c.id === n.id),
        count: children.length,
        siblingIds: children.map((c) => c.id),
      };
    }
  }
  return { branch, siblings };
}

async function projectContext(projectId: string) {
  const [p] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  const mems = await db.select().from(chatMemories).where(eq(chatMemories.projectId, projectId)).orderBy(asc(chatMemories.createdAt));
  const memoryText = mems.map((m) => `- ${m.memory}`).join("\n");
  const instructions = [
    "あなたはAdSurfの動画広告ディレクターです。ユーザーと一緒に動画広告のアイデアを育てます。",
    "日本語で、短く具体的に答えてください。アイデアが固まったらfinishIdeaDraftツールで企画の叩き台を提示してください。",
    p?.name ? `プロジェクト名: ${p.name}` : "",
    p?.productDescription ? `商品/サービス: ${p.productDescription}` : "",
    p?.style ? `スタイル: ${p.style}` : "",
    p?.targetDuration ? `目標尺: ${p.targetDuration}秒` : "",
    memoryText ? `このプロジェクトの記憶:\n${memoryText}` : "",
  ].filter(Boolean).join("\n");
  return { project: p, instructions };
}

function buildAgent(model: any, projectId: string, instructions: string) {
  // Subagent as a tool: an idea-coach agent the director can consult.
  const ideaCoach = new ToolLoopAgent({
    model,
    instructions: "あなたは動画広告のアイデアコーチです。質問に対し、実践的な広告アイデアの観点を日本語で2〜3文で返してください。",
  });
  const tools: Record<string, any> = {
    // Memory tool: persists durable project facts; requires user approval (tool approvals).
    remember: tool({
      description: "プロジェクトについて覚えておくべき永続的な事実を記憶する",
      inputSchema: z.object({ memory: z.string() }),
      execute: async ({ memory }: { memory: string }) => {
        await db.insert(chatMemories).values({ projectId, memory });
        return { remembered: true };
      },
    }),
    // Subagent-as-tool.
    askIdeaCoach: tool({
      description: "アイデアコーチのサブエージェントに広告観点のアドバイスを求める",
      inputSchema: z.object({ question: z.string() }),
      execute: async ({ question }: { question: string }) => {
        const res = await ideaCoach.generate({ messages: [{ role: "user", content: question }] as any });
        return { advice: (res as any).text ?? "" };
      },
    }),
    // Terminal tool: emits the idea draft. Loop control stops here.
    finishIdeaDraft: tool({
      description: "企画の叩き台(タイトル・サマリー・構成・CTA)が固まったら呼び出す",
      inputSchema: z.object({
        title: z.string(),
        summary: z.string(),
        structure: z.array(z.string()),
        cta: z.string(),
      }),
      execute: async (draft: any) => ({ received: true, draft }),
    }),
    // Workflow pattern (prompt chaining): audience analysis -> concept proposal.
    draftVideoConcept: tool({
      description: "ワークフローで動画コンセプトを組み立てる(ターゲット分析→コンセプト提案)",
      inputSchema: z.object({ brief: z.string() }),
      execute: async ({ brief }: { brief: string }) => {
        const analyst = new ToolLoopAgent({ model, instructions: "ターゲット視聴者を1〜2文で分析してください。" });
        const analysis = (await analyst.generate({ messages: [{ role: "user", content: brief }] as any }) as any).text ?? "";
        const creator = new ToolLoopAgent({ model, instructions: "分析をもとに動画コンセプトを3文で提案してください。" });
        const concept = (await creator.generate({ messages: [{ role: "user", content: `${brief}\n分析: ${analysis}` }] as any }) as any).text ?? "";
        return { analysis, concept };
      },
    }),
  };
  return new ToolLoopAgent({
    model,
    instructions,
    tools,
    toolApproval: { remember: "user-approval" } as any,
    stopWhen: [stepCountIs(6), hasToolCall("finishIdeaDraft")],
    prepareStep: async ({ stepNumber }: any) => (stepNumber >= 4 ? { toolChoice: "none" as const } : {}),
  });
}

async function streamAgentReply(app: any, reply: any, args: {
  model: any; instructions: string; projectId: string;
  messages: UIMessage[]; parentId: string | null; modelId: string;
  updateNodeId?: string | null;
}) {
  const agent = buildAgent(args.model, args.projectId, args.instructions);
  const result = await agent.stream({ messages: convertToModelMessages(args.messages as any) as any });
  const persist = async (message: UIMessage | undefined) => {
    if (!message) return;
    try {
      if (args.updateNodeId) {
        await db.update(chatNodes).set({ parts: message.parts as any, status: "complete", modelId: args.modelId }).where(eq(chatNodes.id, args.updateNodeId));
        return;
      }
      const [node] = await db.insert(chatNodes).values({
        projectId: args.projectId, parentId: args.parentId, role: "assistant",
        modelId: args.modelId, parts: message.parts as any, status: "complete",
      }).returning();
      if (node) {
        const selWhere = and(eq(chatBranchSelections.projectId, args.projectId), args.parentId ? eq(chatBranchSelections.parentId, args.parentId) : isNull(chatBranchSelections.parentId));
        const existing = await db.select().from(chatBranchSelections).where(selWhere).limit(1);
        if (existing.length) {
          await db.update(chatBranchSelections).set({ selectedChildId: node.id, updatedAt: new Date() }).where(eq(chatBranchSelections.id, existing[0].id));
        } else {
          await db.insert(chatBranchSelections).values({ projectId: args.projectId, parentId: args.parentId, selectedChildId: node.id });
        }
      }
    } catch (err) {
      app.log.warn({ err }, "chat node persist failed");
    }
  };
  const response = result.toUIMessageStreamResponse({
    sendReasoning: true,
    onFinish: async ({ responseMessage }: any) => { await persist(responseMessage as UIMessage | undefined); },
  } as any);
  reply.hijack();
  reply.raw.writeHead(response.status, {
    ...Object.fromEntries(response.headers.entries()),
    "access-control-allow-origin": process.env.WEB_URL ?? "http://localhost:5173",
    "access-control-allow-credentials": "true",
  });
  Readable.fromWeb(response.body as any).pipe(reply.raw);
}

export async function registerChatRoutes(app: any, deps: Deps) {
  const { signedInForProjectAccess, s3, bucket } = deps;

  app.get("/api/chat/models", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    return { models: CHAT_MODELS.map(({ id, label }) => ({ id, label })) };
  });

  app.get("/api/projects/:id/chat", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    const nodes = await db.select().from(chatNodes).where(eq(chatNodes.projectId, p.id)).orderBy(asc(chatNodes.createdAt));
    const selections = await db.select().from(chatBranchSelections).where(eq(chatBranchSelections.projectId, p.id));
    const { branch, siblings } = activeBranch(nodes, selections);
    return {
      messages: branch.map(toUIMessage),
      siblings,
      models: CHAT_MODELS.map(({ id, label }) => ({ id, label })),
    };
  });

  app.post("/api/projects/:id/chat/messages", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    const body = req.body as any;
    const messages: UIMessage[] = Array.isArray(body?.messages) ? body.messages : [];
    const modelId = typeof body?.model === "string" ? body.model : CHAT_MODELS[0].id;
    if (!messages.length) return reply.code(400).send({ error: "メッセージがありません" });
    const last = messages[messages.length - 1] as any;
    const { instructions } = await projectContext(p.id);

    let parentId: string | null = null;
    let updateNodeId: string | null = null;
    if (last.role === "user") {
      const prev = messages.length > 1 ? (messages[messages.length - 2] as any) : null;
      parentId = prev?.id ?? null;
      const [existing] = isUuid(String(last.id))
        ? await db.select({ id: chatNodes.id }).from(chatNodes).where(eq(chatNodes.id, String(last.id))).limit(1)
        : [undefined];
      if (!existing) {
        const [node] = await db.insert(chatNodes).values({
          projectId: p.id, parentId, role: "user", parts: last.parts ?? [], status: "complete",
        }).returning();
        parentId = node.id;
        (last as any).id = node.id;
      } else {
        parentId = existing.id;
      }
    } else if (last.role === "assistant") {
      // Tool-approval continuation: rerun with the updated conversation and
      // replace the awaiting assistant node's parts.
      if (!isUuid(String(last.id))) return reply.code(400).send({ error: "不正なメッセージです" });
      updateNodeId = String(last.id);
    } else {
      return reply.code(400).send({ error: "不正なメッセージです" });
    }
    await streamAgentReply(app, reply, {
      model: resolveModel(modelId), instructions, projectId: p.id,
      messages, parentId, modelId, updateNodeId,
    });
    return reply;
  });

  app.post("/api/projects/:id/chat/regenerate", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    const body = req.body as any;
    const parentId = typeof body?.parentId === "string" ? body.parentId : null;
    const modelId = typeof body?.model === "string" ? body.model : CHAT_MODELS[0].id;
    const nodes = await db.select().from(chatNodes).where(eq(chatNodes.projectId, p.id)).orderBy(asc(chatNodes.createdAt));
    const selections = await db.select().from(chatBranchSelections).where(eq(chatBranchSelections.projectId, p.id));
    const { branch } = activeBranch(nodes, selections);
    const upto = parentId ? branch.slice(0, branch.findIndex((n) => n.id === parentId) + 1) : [];
    const { instructions } = await projectContext(p.id);
    await streamAgentReply(app, reply, {
      model: resolveModel(modelId), instructions, projectId: p.id,
      messages: upto.map(toUIMessage), parentId, modelId,
    });
    return reply;
  });

  app.post("/api/projects/:id/chat/select", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    const body = req.body as any;
    const parentId = typeof body?.parentId === "string" ? body.parentId : null;
    const childId = String(body?.childId ?? "");
    if (!childId) return reply.code(400).send({ error: "childIdが必要です" });
    const existing = await db.select().from(chatBranchSelections)
      .where(and(eq(chatBranchSelections.projectId, p.id), parentId ? eq(chatBranchSelections.parentId, parentId) : isNull(chatBranchSelections.parentId))).limit(1);
    if (existing.length) {
      await db.update(chatBranchSelections).set({ selectedChildId: childId, updatedAt: new Date() }).where(eq(chatBranchSelections.id, existing[0].id));
    } else {
      await db.insert(chatBranchSelections).values({ projectId: p.id, parentId, selectedChildId: childId });
    }
    return { ok: true };
  });

  app.post("/api/projects/:id/chat/files", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    if (!s3 || !bucket) return reply.code(503).send({ error: "ファイルストレージが未設定です" });
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: "ファイルがありません" });
    const buf = await file.toBuffer();
    const safeName = String(file.filename ?? "file").replace(/[^\w.\-぀-ヿ一-龯]/g, "_").slice(0, 120);
    const key = `chat/${p.id}/${randomUUID()}-${safeName}`;
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: buf, ContentType: file.mimetype }));
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: 60 * 60 * 24 * 7 });
    const [row] = await db.insert(chatFiles).values({
      projectId: p.id, storagePath: key, url, filename: safeName, mimeType: file.mimetype ?? "application/octet-stream", byteSize: buf.byteLength,
    }).returning();
    return { id: row.id, url, filename: row.filename, mimeType: row.mimeType, byteSize: row.byteSize };
  });
}
