import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { PutObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { and, asc, eq, isNull } from "drizzle-orm";
import { createUIMessageStreamResponse, type UIMessage } from "ai";
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { getRun, start } from "workflow/api";
import { db } from "./db/index.js";
import { chatBranchSelections, chatFiles, chatMemories, chatNodes, projects } from "./db/schema.js";
import { chatTurn } from "./chat-workflow.js";

export const CHAT_MODELS = [
  { id: "deepseek-v4-1-flash", label: "DeepSeek" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { id: "gpt-6-sol", label: "GPT-6 Sol" },
  { id: "gpt-6-luna", label: "GPT-6 Luna" },
] as const;

type NodeRow = typeof chatNodes.$inferSelect;

function toUIMessage(node: NodeRow): UIMessage {
  return { id: node.id, role: node.role as UIMessage["role"], parts: (node.parts as any[]) ?? [] } as UIMessage;
}

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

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
      siblings[n.id] = { index: children.findIndex((c) => c.id === n.id), count: children.length, siblingIds: children.map((c) => c.id) };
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
    "日本語で、短く具体的に答えてください。覚えておくべき永続的な事実はrememberツールで記憶できます。",
    p?.name ? `プロジェクト名: ${p.name}` : "",
    p?.productDescription ? `商品/サービス: ${p.productDescription}` : "",
    p?.style ? `スタイル: ${p.style}` : "",
    p?.targetDuration ? `目標尺: ${p.targetDuration}秒` : "",
    memoryText ? `このプロジェクトの記憶:\n${memoryText}` : "",
  ].filter(Boolean).join("\n");
  return { instructions };
}

type Deps = {
  signedInForProjectAccess: (req: any, reply: any) => Promise<any>;
  s3: S3Client | null;
  bucket: string | undefined;
};

function pipeResponse(reply: any, response: Response) {
  reply.hijack();
  reply.raw.writeHead(response.status, {
    ...Object.fromEntries(response.headers.entries()),
    "access-control-allow-origin": process.env.WEB_URL ?? "http://localhost:5173",
    "access-control-allow-credentials": "true",
  });
  Readable.fromWeb(response.body as any).pipe(reply.raw);
  return reply;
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
    return { messages: branch.map(toUIMessage), siblings, models: CHAT_MODELS.map(({ id, label }) => ({ id, label })) };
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
        const [node] = await db.insert(chatNodes).values({ projectId: p.id, parentId, role: "user", parts: last.parts ?? [], status: "complete" }).returning();
        parentId = node.id;
        (last as any).id = node.id;
      } else {
        parentId = existing.id;
      }
    } else if (last.role === "assistant") {
      if (!isUuid(String(last.id))) return reply.code(400).send({ error: "不正なメッセージです" });
      updateNodeId = String(last.id);
    } else {
      return reply.code(400).send({ error: "不正なメッセージです" });
    }
    const run = await start(chatTurn, [{ messages, modelId, projectId: p.id, instructions, parentId, updateNodeId }]);
    const response = createUIMessageStreamResponse({
      stream: run.readable.pipeThrough(createModelCallToUIChunkTransform()),
      headers: { "x-workflow-run-id": run.runId },
    });
    return pipeResponse(reply, response);
  });

  app.get("/api/projects/:id/chat/messages/:runId/stream", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const startIndex = Number((req.query as any)?.startIndex ?? "0");
    const run = await getRun(req.params.runId);
    const readable = run.getReadable({ startIndex: 0 }).pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex: startIndex }));
    const response = createUIMessageStreamResponse({ stream: readable, headers: { "x-workflow-run-id": req.params.runId } });
    return pipeResponse(reply, response);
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
    const run = await start(chatTurn, [{ messages: upto.map(toUIMessage), modelId, projectId: p.id, instructions, parentId, updateNodeId: null }]);
    const response = createUIMessageStreamResponse({
      stream: run.readable.pipeThrough(createModelCallToUIChunkTransform()),
      headers: { "x-workflow-run-id": run.runId },
    });
    return pipeResponse(reply, response);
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
