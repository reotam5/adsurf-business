import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { PutObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { createUIMessageStreamResponse, type UIMessage } from "ai";
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
// Side-effect import: registers the provider model classes in the workflow class registry
// so workflow steps can deserialize them (the registry entry is created when the module loads).
import "@ai-sdk/openai";
import { getRun, start } from "workflow/api";
import { installLlmCapture, llmCaptureEnabled, llmCaptureStats, llmCapturesForRuns } from "./chat-debug.js";
import { db } from "./db/index.js";
import { chatBranchSelections, chatFiles, chatNodes, chatRuns, projects } from "./db/schema.js";
import { chatTurn } from "./chat-workflow.js";
import { imageGenerationDebug, imageGenerationStatus, startImagePoller, useStorage } from "./image-generation.js";

import { CHAT_MODELS, chatModel } from "./chat-models.js";

type NodeRow = typeof chatNodes.$inferSelect;

// Persisted assistant parts do not record model-step boundaries. Without them the SDK
// folds "tool call, answer text" into one step and sends call, text, result to the model
// instead of call, result, text. Text after a tool part is always a later step, so mark
// that boundary the way the SDK's own streamed messages do.
function withStepBoundaries(parts: any[]): any[] {
  const isTool = (x: any) => typeof x?.type === "string" && x.type.startsWith("tool-");
  const out: any[] = [];
  for (const part of parts) {
    const prev = out[out.length - 1];
    if (prev && isTool(prev) && !isTool(part) && part?.type !== "step-start") out.push({ type: "step-start" });
    out.push(part);
  }
  return out;
}

function toUIMessage(node: NodeRow): UIMessage {
  return { id: node.id, role: node.role as UIMessage["role"], parts: withStepBoundaries((node.parts as any[]) ?? []) } as UIMessage;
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
  const imgs = (await db.select({ id: chatFiles.id, filename: chatFiles.filename, mimeType: chatFiles.mimeType }).from(chatFiles).where(eq(chatFiles.projectId, projectId)).orderBy(asc(chatFiles.createdAt)))
    .filter((f) => String(f.mimeType).startsWith("image/")).slice(-40);
  const instructions = [
    "あなたはAdSurfの動画広告ディレクターです。ユーザーと一緒に動画広告のアイデアを育てます。",
    "日本語で、短く具体的に答えてください。",
    p?.name ? `プロジェクト名: ${p.name}` : "",
    p?.productDescription ? `商品/サービス: ${p.productDescription}` : "",
    p?.style ? `スタイル: ${p.style}` : "",
    p?.targetDuration ? `目標尺: ${p.targetDuration}秒` : "",
    imgs.length ? `プロジェクト内の画像（generate_imageの参照にはIDを使う）:\n${imgs.map((f) => `- ${f.id}: ${f.filename}`).join("\n")}` : "",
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

installLlmCapture();

export async function registerChatRoutes(app: any, deps: Deps) {
  const { signedInForProjectAccess, s3, bucket } = deps;
  useStorage(s3, bucket);
  startImagePoller();

  // Never trust a stored, expiring URL or a client-supplied URL as file authority.
  // Match only files uploaded into this project, then mint a fresh read URL.
  const refreshFiles = async (projectId: string, messages: UIMessage[]) => {
    const files = await db.select().from(chatFiles).where(eq(chatFiles.projectId, projectId));
    const identity = (url: string) => { try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return ""; } };
    const known = new Map(files.map(f => [identity(f.url), f]));
    return Promise.all(messages.map(async m => ({ ...m, parts: await Promise.all(m.parts.map(async (part: any) => {
      if (part.type !== "file") return part;
      const file = known.get(identity(part.url));
      if (!file || !s3 || !bucket) throw new Error("Attachment is not available in this project");
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: file.storagePath }), { expiresIn: 3600 });
      return { ...part, url, filename: file.filename, mediaType: file.mimeType };
    })) }))) as Promise<UIMessage[]>;
  };

  // The model stream can close before its final DB step. Do not let the client
  // reload the tree until persistence has finished (including approval pauses).
  const persistedStream = (run: any, readable: ReadableStream<any>, startIndex = 0) =>
    readable.pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex: startIndex })).pipeThrough(new TransformStream({
      transform(chunk, controller) { controller.enqueue(chunk); },
      async flush() { await run.returnValue; },
    }));

  // DEV only: the exact requests sent to the model provider for this project.
  app.get("/api/projects/:id/chat/debug", async (req: any, reply: any) => {
    if (!llmCaptureEnabled()) return { enabled: false, requests: [] };
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    const runs = await db.select({ runId: chatRuns.runId }).from(chatRuns).where(eq(chatRuns.projectId, p.id));
    const { kieRequests, unbound } = llmCaptureStats();
    return { enabled: true, requests: llmCapturesForRuns(new Set(runs.map((r) => r.runId))), kieRequests, unbound, imageGenerations: await imageGenerationDebug(p.id) };
  });

  app.get("/api/projects/:id/chat/images/:genId", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p || !isUuid(String(req.params.genId))) return reply.code(404).send({ error: "見つかりません" });
    const status = await imageGenerationStatus(p.id, req.params.genId);
    if (!status) return reply.code(404).send({ error: "見つかりません" });
    return status;
  });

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
    return { messages: await refreshFiles(p.id, branch.map(toUIMessage)), siblings, models: CHAT_MODELS.map(({ id, label }) => ({ id, label })) };
  });

  app.post("/api/projects/:id/chat/messages", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    const body = req.body as any;
    let messages: UIMessage[] = Array.isArray(body?.messages) ? body.messages : [];
    const modelId = typeof body?.model === "string" ? body.model : CHAT_MODELS[0].id;
    if (!chatModel(modelId)) return reply.code(400).send({ error: "モデルが見つかりません" });
    if (!messages.length) return reply.code(400).send({ error: "メッセージがありません" });
    // Reject foreign persisted node IDs before using them as parents or updates.
    for (const message of messages) {
      if (!isUuid(String(message.id))) continue;
      const [node] = await db.select({ projectId: chatNodes.projectId }).from(chatNodes).where(eq(chatNodes.id, message.id)).limit(1);
      if (node && node.projectId !== p.id) return reply.code(404).send({ error: "メッセージが見つかりません" });
    }
    try { messages = await refreshFiles(p.id, messages); }
    catch { return reply.code(400).send({ error: "添付ファイルが見つかりません" }); }
    const last = messages[messages.length - 1] as any;
    if (last.role === "user" && messages.slice(0, -1).some(m => m.parts.some((p: any) => p.type?.startsWith("tool-") && !["output-available", "output-error", "output-denied"].includes(p.state)))) {
      return reply.code(409).send({ error: "先のツール承認を完了してから次のメッセージを送ってください。" });
    }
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
      const [assistant] = await db.select({ id: chatNodes.id }).from(chatNodes).where(and(eq(chatNodes.id, String(last.id)), eq(chatNodes.projectId, p.id), eq(chatNodes.role, "assistant"))).limit(1);
      if (!assistant) return reply.code(404).send({ error: "メッセージが見つかりません" });
      updateNodeId = assistant.id;
    } else {
      return reply.code(400).send({ error: "不正なメッセージです" });
    }
    const run = await start(chatTurn, [{ messages, modelId, projectId: p.id, userId: user.id, instructions, parentId, updateNodeId }]);
    await db.insert(chatRuns).values({ runId: run.runId, projectId: p.id });
    const response = createUIMessageStreamResponse({
      stream: persistedStream(run, run.readable),
      headers: { "x-workflow-run-id": run.runId },
    });
    return pipeResponse(reply, response);
  });

  app.get("/api/projects/:id/chat/messages/:runId/stream", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    const [binding] = await db.select().from(chatRuns).where(and(eq(chatRuns.runId, req.params.runId), eq(chatRuns.projectId, p.id))).limit(1);
    if (!binding) return reply.code(404).send({ error: "実行が見つかりません" });
    const startIndex = Math.max(0, Number((req.query as any)?.startIndex ?? "0") || 0);
    const run = await getRun(req.params.runId);
    const readable = persistedStream(run, run.getReadable({ startIndex: 0 }), startIndex);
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
    if (!chatModel(modelId)) return reply.code(400).send({ error: "モデルが見つかりません" });
    const nodes = await db.select().from(chatNodes).where(eq(chatNodes.projectId, p.id)).orderBy(asc(chatNodes.createdAt));
    const selections = await db.select().from(chatBranchSelections).where(eq(chatBranchSelections.projectId, p.id));
    const { branch } = activeBranch(nodes, selections);
    if (parentId && !branch.some(n => n.id === parentId)) return reply.code(404).send({ error: "メッセージが見つかりません" });
    const upto = parentId ? branch.slice(0, branch.findIndex((n) => n.id === parentId) + 1) : [];
    const { instructions } = await projectContext(p.id);
    const run = await start(chatTurn, [{ messages: await refreshFiles(p.id, upto.map(toUIMessage)), modelId, projectId: p.id, userId: user.id, instructions, parentId, updateNodeId: null }]);
    await db.insert(chatRuns).values({ runId: run.runId, projectId: p.id });
    const response = createUIMessageStreamResponse({
      stream: persistedStream(run, run.readable),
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
    if (!isUuid(childId)) return reply.code(400).send({ error: "不正なメッセージです" });
    const [child] = await db.select({ id: chatNodes.id }).from(chatNodes).where(and(eq(chatNodes.id, childId), eq(chatNodes.projectId, p.id), parentId ? eq(chatNodes.parentId, parentId) : isNull(chatNodes.parentId))).limit(1);
    if (!child) return reply.code(404).send({ error: "メッセージが見つかりません" });
    const existing = await db.select().from(chatBranchSelections)
      .where(and(eq(chatBranchSelections.projectId, p.id), parentId ? eq(chatBranchSelections.parentId, parentId) : isNull(chatBranchSelections.parentId))).limit(1);
    if (existing.length) {
      await db.update(chatBranchSelections).set({ selectedChildId: childId, updatedAt: new Date() }).where(eq(chatBranchSelections.id, existing[0].id));
    } else {
      await db.insert(chatBranchSelections).values({ projectId: p.id, parentId, selectedChildId: childId });
    }
    return { ok: true };
  });

  // Project asset library: every file stored for this project (uploaded and generated),
  // newest first, each with a fresh short-lived read URL. Owner-checked like the upload route.
  app.get("/api/projects/:id/chat/files", async (req: any, reply: any) => {
    const user = await signedInForProjectAccess(req, reply);
    if (!user) return;
    const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, user.id))).limit(1);
    if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
    if (!s3 || !bucket) return reply.code(503).send({ error: "ファイルストレージが未設定です" });
    const rows = await db.select().from(chatFiles).where(eq(chatFiles.projectId, p.id)).orderBy(desc(chatFiles.createdAt));
    const files = await Promise.all(rows.map(async (f) => ({
      id: f.id, filename: f.filename, mimeType: f.mimeType, byteSize: f.byteSize, createdAt: f.createdAt,
      kind: f.storagePath.startsWith(`chat/${p.id}/generated-`) ? "generated" : "uploaded",
      url: await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: f.storagePath }), { expiresIn: 3600 }),
    })));
    return { files };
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
