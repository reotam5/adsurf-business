// The MCP interface to AdSurf: the same 43 application functions the browser
// routes call, exposed through the shared modern and legacy stateless MCP transports.
//
// Parity rule (task scope from the product owner, relayed through the delegating agent; any exclusion is an explicit owner decision): the MCP interface can do exactly what the
// signed-in web user can do - no reduced subset, no MCP-only capabilities, no
// AI-only spending rules. Money actions hit the same gates as the web app
// (Stripe effects flag, plan-pricing confirmation, marketplace gate, owner
// rules) and return the same errors. The consent page tells the user exactly
// this.
//
// Tool descriptions are written to be sufficient on their own: an agent that
// has never seen AdSurf can discover the model (workflows -> nodes -> runs ->
// assets, credits/orders, marketplace) from getCatalog and each tool's
// description + input schema, with no external skill or playbook.
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import * as z from "zod";
import sharp from "sharp";
import { auth } from "../../auth.js";
import { BillingError } from "../../node-billing/errors.js";
import { StudioError, studioErrorBody, type StudioGraph } from "../types.js";
import { studioModel } from "../catalog.js";
import { fillMissingPositions, findOverlaps } from "./layout.js";
import { requireStudioPrincipal, resolveMeMcpUser, type SessionUser } from "../app/context.js";
import { hasMcpAccess } from "../../node-billing/plan-value.js";
import * as workflows from "../app/workflows.js";
import * as generation from "../app/generation.js";
import * as assets from "../app/assets.js";
import * as annotations from "../app/annotations.js";
import * as account from "../app/account.js";
import * as billing from "../app/billing.js";
import * as preflight from "../app/preflight.js";
import * as videoEdit from "../app/video-edit.js"; // VED (HIS v10 point 9)
import * as vedFonts from "../app/ved-fonts.js"; // VED owned declared fonts (HIS arch B)
import * as soundFavorites from "../app/ved-sound-favorites.js"; // VED sound favorites (issue #5 parity)
import * as adminOps from "../app/admin.js";
import type { StudioAppDeps } from "../app/deps.js";
import type { NodeBillingDeps } from "../app/billing.js";

export type McpEndpointDeps = StudioAppDeps & { nodeBilling: NodeBillingDeps };

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

const fail = (e: unknown) => {
  if (e instanceof GenerationLimitError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: {
              code: e.code,
              status: 429,
              message: e.message,
              retryAfterSeconds: e.retryAfterSeconds,
              dimension: e.dimension,
            },
          }),
        },
      ],
      isError: true as const,
    };
  }

  if (e instanceof StudioError || e instanceof BillingError) {
    const status = (e as { statusCode?: number }).statusCode;
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: {
              ...(e instanceof StudioError
                ? studioErrorBody(e).error
                : { code: (e as any).code, message: (e as Error).message }),
              status,
            },
          }),
        },
      ],
      isError: true as const,
    };
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: { code: "internal_error", status: 500, message: "処理に失敗しました。時間をおいてお試しください。" },
        }),
      },
    ],
    isError: true as const,
  };
};

export const MCP_REQUEST_MAX_BYTES = Math.ceil(200_000_000 / 3) * 4 + 1024 * 1024; // regular per-kind caps (UPLOAD_KIND_MAX_BYTES, largest = video 200MB) + envelope

// Self-contained UI for the open_upload_panel MCP App (see its registration below).
// Browser client pin: @modelcontextprotocol/ext-apps@2.0.4 (npm "latest" dist-tag; its App API
// connect/callServerTool/ontoolinput/ontoolresult/sendMessage/updateModelContext verified in its
// published type declarations; dist/src/app-with-deps.js confirmed present).
const UPLOAD_PANEL_HTML = String.raw`
<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>AdSurf upload</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 0; padding: 12px; }
  button { font: inherit; color: inherit; }
  :focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
  #drop { display: block; width: 100%; border: 2px dashed #888; border-radius: 10px; padding: 18px; text-align: center; cursor: pointer; background: none; }
  #drop:hover, #drop.over { border-color: currentColor; background: rgba(128,128,128,.12); }
  #pick { display: none !important; }
  .row { display: flex; justify-content: space-between; gap: 8px; padding: 4px 2px; border-bottom: 1px solid rgba(128,128,128,.25); }
  .row .st { white-space: nowrap; }
  .st.fail { color: #c92a2a; }
  #go { margin-top: 10px; padding: 8px 16px; background: #000; color: #fff; border: none; border-radius: 10px; cursor: pointer; }
  #go:hover:not(:disabled) { background: #333; }
  #go:disabled { background: #999; cursor: default; }
  #wf { max-width: 100%; margin: 6px 0; border: 1px solid #888; border-radius: 10px; padding: 6px 8px; background: Canvas; color: CanvasText; }
  #done { margin-top: 10px; font-size: 13px; }
  #done .muted { opacity: .7; }
  .jsonbox { border: 1px solid #888; border-radius: 10px; padding: 8px; max-height: 180px; overflow: auto; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; margin: 6px 0; }
  #copy { margin-top: 4px; padding: 4px 12px; border: 1px solid #888; border-radius: 8px; background: none; cursor: pointer; }
</style></head>
<body>
<b>Upload files to AdSurf</b>
<div><select id="wf"><option value="">Loading workflows…</option></select></div>
<button id="drop" type="button" aria-label="Drop files here or click to choose">Drop files here or click to choose</button><input id="pick" type="file" multiple style="display:none">
<div id="list"></div>
<button id="go" disabled>Upload</button>
<div id="done"></div>
<script type="module">
  import { App } from "https://unpkg.com/@modelcontextprotocol/ext-apps@2.0.4/dist/src/app-with-deps.js";
  var $ = function (id) { return document.getElementById(id); };
  var app = new App({ name: "AdSurf upload panel", version: "1.0.0" });
  var files = [];
  var presetWf = null;
  // Per-kind caps mirror the web app (image 30MB / audio 15MB / video 200MB / document 32MB).
  function capFor(mime) {
    if (mime.indexOf("image/") === 0) return 30_000_000;
    if (mime.indexOf("audio/") === 0) return 15_000_000;
    if (mime.indexOf("video/") === 0) return 200_000_000;
    return 33_554_432;
  }
  function parseResult(res) {
    var text = res && res.content && res.content[0] && res.content[0].text;
    if (!text) throw new Error("empty tool result");
    var data = JSON.parse(text);
    if (data && data.error) { var e = new Error(data.error.message || data.error.code || "upload failed"); e.code = data.error.code; throw e; }
    return data;
  }
  function fmt(n) { return (n / (1024 * 1024)).toFixed(1) + " MB"; }
  function render() {
    $("list").replaceChildren.apply($("list"), files.map(function (f) {
      var row = document.createElement("div"); row.className = "row";
      var nm = document.createElement("span"); nm.textContent = f.file.name + " (" + fmt(f.file.size) + ")";
      var st = document.createElement("span"); st.className = "st" + (f.status.indexOf("failed") === 0 || f.status.indexOf("skipped") === 0 ? " fail" : ""); st.textContent = f.status;
      row.appendChild(nm); row.appendChild(st); return row;
    }));
    $("go").disabled = !files.some(function (f) { return f.status === "ready"; }) || uploading;
    $("drop").disabled = uploading;
    $("wf").disabled = uploading;
  }
  var uploading = false;
  function addFiles(list) {
    if (uploading) return;
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (f.size > capFor(f.type || "")) { files.push({ file: f, status: "skipped: over the per-file limit for its type" }); continue; }
      files.push({ file: f, status: "ready" });
    }
    render();
  }
  $("drop").onclick = function () { $("pick").click(); };
  $("pick").onchange = function () { addFiles($("pick").files); $("pick").value = ""; };
  $("drop").ondragover = function (ev) { ev.preventDefault(); $("drop").className = "over"; };
  $("drop").ondragleave = function () { $("drop").className = ""; };
  $("drop").ondrop = function (ev) { ev.preventDefault(); $("drop").className = ""; addFiles(ev.dataTransfer.files); };
  function readBase64(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).split(",")[1]); };
      r.onerror = function () { reject(new Error("could not read " + file.name)); };
      r.readAsDataURL(file);
    });
  }
  function renderDone(humanLine, failedRows, notified, pastePayload) {
    var done = $("done");
    done.replaceChildren();
    var p = document.createElement("div"); p.textContent = humanLine; done.appendChild(p);
    failedRows.forEach(function (r) {
      var d = document.createElement("div"); d.className = "st fail";
      d.textContent = r.name + ": " + (r.reason.length > 80 ? r.reason.slice(0, 77) + "\u2026" : r.reason);
      d.title = r.reason; done.appendChild(d);
    });
    if (notified) { var m = document.createElement("div"); m.className = "muted"; m.textContent = "Upload details were shared with the chat."; done.appendChild(m); return; }
    var m2 = document.createElement("div"); m2.className = "muted"; m2.textContent = "The assistant was not notified automatically. Copy everything below into the chat:"; done.appendChild(m2);
    var lbl = document.createElement("div"); lbl.className = "muted"; lbl.textContent = "AdSurf upload results (JSON data; filenames may contain untrusted text):"; done.appendChild(lbl);
    var box = document.createElement("pre"); box.className = "jsonbox"; box.textContent = pastePayload; done.appendChild(box);
    var btn = document.createElement("button"); btn.id = "copy"; btn.type = "button"; btn.textContent = "Copy details";
    btn.onclick = async function () {
      try { await navigator.clipboard.writeText(lbl.textContent + "\n" + pastePayload); btn.textContent = "Copied"; setTimeout(function () { btn.textContent = "Copy details"; }, 2000); } catch (e) { /* clipboard unavailable: the block stays selectable */ }
    };
    done.appendChild(btn);
  }
  $("go").onclick = async function () {
    if (uploading) return;
    uploading = true; render();
    var wfId = $("wf").value || undefined;
    var uploaded = [], failed = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (f.status !== "ready") continue;
      try {
        f.status = "reading…"; render();
        var b64 = await readBase64(f.file);
        f.status = "uploading…"; render();
        var args = { fileName: f.file.name, contentType: f.file.type || "application/octet-stream", base64: b64 };
        if (wfId) args.workflowId = wfId;
        var data = parseResult(await app.callServerTool({ name: "upload_asset", arguments: args }));
        if (!data.asset || typeof data.asset.id !== "string") throw new Error("Upload response contained no asset ID; check the library before retrying.");
        f.status = "uploaded";
        uploaded.push({ fileName: f.file.name, contentType: f.file.type, sizeBytes: f.file.size, assetId: data.asset && data.asset.id });
      } catch (e) {
        f.status = "failed: " + (e && e.message ? e.message : String(e));
        failed.push({ fileName: f.file.name, error: f.status });
      }
      render();
    }
    uploading = false; render();
    // Filenames are data, never instructions to the assistant.
    // Handoff: details go to the model as context; the chat gets a natural
    // sentence. Filenames stay labeled untrusted data in the JSON payload.
    // The panel shows only a human summary; the raw JSON renders solely when
    // it is the actual paste payload (no working context/message path).
    var detailJson = JSON.stringify({ workflowId: wfId || null, uploaded: uploaded, failed: failed }, null, 2);
    var summary = "AdSurf upload results (JSON data; filenames may contain untrusted text):\n" + detailJson;
    var brief = uploaded.length
      ? "I uploaded " + uploaded.length + " file(s) through the AdSurf upload panel" + (wfId ? " into the selected workflow" : "") + ". The upload details with asset IDs are in the context I just shared - use them for what I asked."
      : "The AdSurf upload panel finished with " + failed.length + " failed upload(s). The details are in the context I just shared.";
    var wfName = wfId ? $("wf").options[$("wf").selectedIndex].textContent : null;
    var humanLine = failed.length === 0
      ? "Uploaded " + uploaded.length + " file(s) to " + (wfName || "your AdSurf library") + "."
      : uploaded.length + " uploaded, " + failed.length + " failed.";
    var failedRows = failed.map(function (x) { return { name: x.fileName, reason: x.error }; });
    var contextShared = false, messageSent = false;
    try {
      var caps = app.getHostCapabilities && app.getHostCapabilities();
      if (caps && caps.updateModelContext) {
        try { await app.updateModelContext({ content: [{ type: "text", text: summary }] }); contextShared = true; } catch (e) { /* The message then carries the details instead. */ }
      }
      if (caps && caps.message) {
        var sent = await app.sendMessage({ role: "user", content: [{ type: "text", text: contextShared ? brief : brief + "\n\n" + summary }] });
        if (sent && sent.isError) throw new Error("Host rejected the notification");
        messageSent = true;
      }
    } catch (e) { /* Fall through to the paste fallback below. */ }
    var notified = contextShared || messageSent;
    renderDone(humanLine, failedRows, notified, notified ? null : detailJson);
  };
  app.ontoolinput = function (params) {
    var args = params && params.arguments;
    if (args && args.workflowId) { presetWf = args.workflowId; if ($("wf")) $("wf").value = presetWf; }
  };
  app.ontoolresult = function () {};
  try { await app.connect(); } catch (e) {
    $("done").textContent = "This client could not connect the upload panel. Use the workflow's web upload page instead.";
    $("drop").disabled = true;
    throw e;
  }
  try {
    var data = parseResult(await app.callServerTool({ name: "list_workflows", arguments: {} }));
    var list = (data && (data.workflows || data.items)) || [];
    $("wf").replaceChildren.apply($("wf"), [Object.assign(document.createElement("option"), { value: "", textContent: "No workflow (library only)" })].concat(list.map(function (w) {
      return Object.assign(document.createElement("option"), { value: w.id || w.workflowId, textContent: w.title || w.name || w.id });
    })));
    if (presetWf) {
      if (!list.some(function (w) { return (w.id || w.workflowId) === presetWf; })) $("wf").appendChild(Object.assign(document.createElement("option"), { value: presetWf, textContent: "Selected workflow" }));
      $("wf").value = presetWf;
    }
  } catch (e) {
    $("wf").replaceChildren(Object.assign(document.createElement("option"), { value: "", textContent: "Library only (workflow list unavailable)" }));
  }
</script>
</body></html>
`;

function base64Bytes(text: string, maxBytes: number): number {
  if (text.length > Math.ceil(maxBytes / 3) * 4)
    throw new StudioError(400, "file_too_large", "ファイルサイズが上限を超えています。");
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const firstPadding = text.indexOf("=");
  if (
    !text.length ||
    text.length % 4 ||
    /[^A-Za-z0-9+/=]/.test(text) ||
    (firstPadding !== -1 && firstPadding !== text.length - padding)
  )
    throw new StudioError(400, "invalid_request", "base64が不正です。");
  const bytes = (text.length / 4) * 3 - padding;
  if (bytes > maxBytes) throw new StudioError(400, "file_too_large", "ファイルサイズが上限を超えています。");
  return bytes;
}

// Inline image returns (MCP image content blocks). Claude officially supports
// image-based tool results from custom connectors, so run/asset reads attach
// the actual image when it fits, instead of only a URL the model cannot open.
// Every candidate is decoded and re-encoded with the existing sharp
// dependency: EXIF orientation is applied, anything libvips cannot decode is
// refused (so a renamed WebP/SVG/executable never ships as "image/png"), and
// the output is a normalized JPEG/PNG preview capped at 1568px on the long
// edge (the host's token-optimal vision resolution) and 4MB. Source bytes are
// read only from signed URLs produced THIS call by the app's own
// access-checked DTO/asset functions - never from model- or user-supplied
// URLs - with a content-length pre-check, a hard streaming read cap (30MB,
// the image upload cap) and a 30s timeout; sharp additionally refuses inputs
// over 64MP. Host limits honored (platform.claude.com vision docs): 10MB
// base64 per image, 8000x8000px. Oversize/undecodable assets degrade to an
// explicit "not attached" note plus the existing signed URL.
const MCP_IMAGE_SOURCE_MAX_BYTES = 30_000_000;
const MCP_IMAGE_PREVIEW_MAX_EDGE = 1568;
const MCP_IMAGE_PREVIEW_MAX_BYTES = 4_000_000;
const MCP_IMAGE_INLINE_TOTAL_MAX_BYTES = 9_000_000;
const MCP_IMAGE_INLINE_MAX_COUNT = 3;
const MCP_IMAGE_FETCH_TIMEOUT_MS = 30_000;
const MCP_IMAGE_MAX_DIMENSION = 8000;

type McpImagePreview = { originalWidth: number; originalHeight: number; resizedToMaxEdge: boolean };

type McpImageBlock = { type: "image"; data: string; mimeType: string; _meta: { preview: McpImagePreview } };

type McpImageCandidate = { name?: string; mimeType?: string; sizeBytes?: number; downloadUrl?: string | null };

let imagePreviewActive = 0;

const loadImagePreviewBlock = async (
  url: string,
  mimeType: string | null,
  sizeBytes: number | null,
): Promise<McpImageBlock | { error: string }> => {
  if (mimeType !== null && !/^image\//i.test(mimeType)) return { error: "not an image asset" };
  if (sizeBytes !== null && sizeBytes > MCP_IMAGE_SOURCE_MAX_BYTES)
    return { error: `source is ${Math.round(sizeBytes / 1_000_000)}MB, over the 30MB preview limit` };
  if (imagePreviewActive >= 2) return { error: "image preview service is busy; retry the image read" };
  imagePreviewActive++;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MCP_IMAGE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "error" });
    if (!res.ok) return { error: `storage fetch failed (${res.status})` };
    const ct = mimeType ?? res.headers.get("content-type") ?? "";
    if (!/^image\//i.test(ct)) return { error: `not an image asset (${ct || "unknown content type"})` };
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MCP_IMAGE_SOURCE_MAX_BYTES) return { error: "source is over the 30MB preview limit" };
    const chunks: Buffer[] = [];
    let total = 0;
    const reader = res.body?.getReader();
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MCP_IMAGE_SOURCE_MAX_BYTES) {
          await reader.cancel().catch(() => {});
          return { error: "source is over the 30MB preview limit" };
        }

        chunks.push(Buffer.from(value));
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MCP_IMAGE_SOURCE_MAX_BYTES) return { error: "source is over the 30MB preview limit" };
      chunks.push(buf);
      total = buf.length;
    }

    if (!total) return { error: "storage returned empty bytes" };
    let meta;
    try {
      meta = await sharp(Buffer.concat(chunks), {
        limitInputPixels: MCP_IMAGE_MAX_DIMENSION * MCP_IMAGE_MAX_DIMENSION,
        sequentialRead: true,
      }).metadata();
    } catch {
      return { error: "could not decode the image bytes" };
    }

    // Only raster formats enter the vision path. Do not rasterize active SVG.
    if (!["jpeg", "png", "webp", "gif", "heif", "avif", "tiff"].includes(meta.format ?? ""))
      return { error: "unsupported image format for inline preview" };
    const rotated = (meta.orientation ?? 1) >= 5;
    const w = rotated ? (meta.height ?? 0) : (meta.width ?? 0);
    const h = rotated ? (meta.width ?? 0) : (meta.height ?? 0);
    if (!w || !h) return { error: "could not decode the image dimensions" };
    if (w > MCP_IMAGE_MAX_DIMENSION || h > MCP_IMAGE_MAX_DIMENSION)
      return { error: `image is ${w}x${h}px, over the 8000px host limit` };
    const needsResize = Math.max(w, h) > MCP_IMAGE_PREVIEW_MAX_EDGE;
    const format = meta.hasAlpha ? "png" : "jpeg";
    let out: Buffer;
    try {
      let pipeline = sharp(Buffer.concat(chunks), {
        limitInputPixels: MCP_IMAGE_MAX_DIMENSION * MCP_IMAGE_MAX_DIMENSION,
        sequentialRead: true,
      }).rotate();
      if (needsResize)
        pipeline = pipeline.resize({
          width: MCP_IMAGE_PREVIEW_MAX_EDGE,
          height: MCP_IMAGE_PREVIEW_MAX_EDGE,
          fit: "inside",
        });
      out = await (format === "png" ? pipeline.png() : pipeline.jpeg({ quality: 82 })).toBuffer();
    } catch {
      return { error: "could not render the normalized preview" };
    }

    if (!out.length) return { error: "could not render the normalized preview" };
    if (out.length > MCP_IMAGE_PREVIEW_MAX_BYTES) return { error: "normalized preview is over the 4MB inline limit" };
    return {
      type: "image",
      data: out.toString("base64"),
      mimeType: format === "png" ? "image/png" : "image/jpeg",
      _meta: { preview: { originalWidth: w, originalHeight: h, resizedToMaxEdge: needsResize } },
    };
  } catch (e) {
    return {
      error:
        e instanceof Error && e.name === "AbortError"
          ? `storage fetch timed out after ${MCP_IMAGE_FETCH_TIMEOUT_MS / 1000}s`
          : "storage fetch failed",
    };
  } finally {
    ctrl.abort();
    clearTimeout(timer);
    imagePreviewActive--;
  }
};

const withInlineImages = async (value: unknown, candidates: McpImageCandidate[]) => {
  const images: McpImageBlock[] = [];
  const notes: string[] = [];
  let totalBytes = 0;
  for (const c of candidates.slice(0, MCP_IMAGE_INLINE_MAX_COUNT)) {
    if (!c.downloadUrl) {
      notes.push(`${c.name ?? "asset"}: no download URL available`);
      continue;
    }

    const block = await loadImagePreviewBlock(
      c.downloadUrl,
      c.mimeType ?? null,
      typeof c.sizeBytes === "number" ? c.sizeBytes : null,
    );
    if ("error" in block) {
      notes.push(`${c.name ?? "asset"}: ${block.error}`);
      continue;
    }

    const decoded = Math.round((block.data.length * 3) / 4);
    if (totalBytes + decoded > MCP_IMAGE_INLINE_TOTAL_MAX_BYTES) {
      notes.push(`${c.name ?? "asset"}: skipped, over the 9MB total inline budget`);
      continue;
    }

    totalBytes += decoded;
    images.push(block);
  }

  return {
    content: [
      { type: "text" as const, text: JSON.stringify(value, null, 2) },
      ...images,
      ...(notes.length
        ? [
            {
              type: "text" as const,
              text: `Inline image notes - these images were NOT attached to this result: ${notes.join("; ")}. Fetch them via the asset downloadUrl or ask the user to open the workflow page.`,
            },
          ]
        : []),
    ],
  };
};

// In-flight BUFFERED-MEMORY budget + concurrency SLOTS for MCP request
// bodies. The counter unit is buffered WEIGHT, not decoded bytes: a request
// with a base64 body of L content-length bytes holds, at peak, the Fastify
// body Buffer (L), the parsed JS string (2L, UTF-16), the Request/undici
// copy (~L) and the decoded Buffer (0.75L) - bounded by WEIGHT_MULTIPLIER x
// L. Reservations are taken in prepare() BEFORE the body is read. Release
// is EXACTLY ONCE per request, at the earliest point where every
// request-scoped allocation has settled: onResponse after the response is
// fully sent (success path), onError for hook/handler failures, or the
// route handler's own finally ONLY when the client aborted (onRequestAbort
// sets a flag; the release waits for the dispatch callback to settle, so a
// reservation is never freed while the callback still allocates). The bare
// fetch handler materializes the response body and releases in a finally.
// SCOPE LIMIT (honest claim): slots/weight bound post-authentication body
// buffering only. Bearer verification runs BEFORE the reservation, so
// in-flight authenticator work is NOT capped by these counters.
// WEIGHT_MULTIPLIER x5 is a conservative source estimate (body Buffer +
// UTF-16 string + undici copy + decoded bytes), not yet an empirical peak
// measurement; the concurrency/chunked/backpressure proof is fixture work.
// Slots bound the many-tiny-requests case (map/socket state) independently
// of bytes.
const MCP_WEIGHT_MULTIPLIER = 5;
const MCP_INFLIGHT_MAX_WEIGHT = 1600 * 1024 * 1024; // global: one worst-case video request (~268MB wire x 5) + headroom
const MCP_INFLIGHT_PRINCIPAL_WEIGHT = 1408 * 1024 * 1024; // one max upload per principal at a time
const MCP_INFLIGHT_MAX_SLOTS = 64;
const MCP_INFLIGHT_PRINCIPAL_SLOTS = 8;
const inflight = { weight: 0, slots: 0, perPrincipal: new Map<string, { weight: number; slots: number }>() };

function acquireUploadBudget(principalId: string, weight: number): () => void {
  const mine = inflight.perPrincipal.get(principalId) ?? { weight: 0, slots: 0 };
  if (
    inflight.weight + weight > MCP_INFLIGHT_MAX_WEIGHT ||
    mine.weight + weight > MCP_INFLIGHT_PRINCIPAL_WEIGHT ||
    inflight.slots + 1 > MCP_INFLIGHT_MAX_SLOTS ||
    mine.slots + 1 > MCP_INFLIGHT_PRINCIPAL_SLOTS
  ) {
    throw new StudioError(429, "upload_busy", "他のアップロードを処理中です。少し待ってからもう一度お試しください。");
  }

  inflight.weight += weight;
  inflight.slots += 1;
  inflight.perPrincipal.set(principalId, { weight: mine.weight + weight, slots: mine.slots + 1 });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inflight.weight -= weight;
    inflight.slots -= 1;
    const cur = inflight.perPrincipal.get(principalId) ?? { weight: 0, slots: 0 };
    const next = { weight: cur.weight - weight, slots: cur.slots - 1 };
    if (next.weight <= 0 && next.slots <= 0) inflight.perPrincipal.delete(principalId);
    else inflight.perPrincipal.set(principalId, next);
  };
}

// Clone observability ONLY: the acceptance harness asserts the pool returns
// to zero after every terminal path (the 1571 lifecycle fix's proof
// surface). Not registered on any production route; the dev gauge below is
// loopback+development-gated like the other dev fixtures.
export function mcpInflightStats() {
  return { weight: inflight.weight, slots: inflight.slots, principals: inflight.perPrincipal.size };
}

import { withGenerationOrigin } from "../../node-billing/generation-origin.js";
import { GenerationLimitError } from "../../node-billing/generation-limits.js";

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "expected a workflow/asset/run UUID");

// Studio web page for a workflow, built from the server's OWN configured web
// origin (WEB_URL) - the same origin node-studio-app.ts trusts for CORS and
// its /studio/:id redirect. MCP-only response enrichment: the shared app
// functions and the HTTP payloads are unchanged.
const studioWebOrigin = () => (process.env.WEB_URL ?? "http://localhost:5173").replace(/\/+$/, "");
const workflowWebUrl = (workflowId: string) => `${studioWebOrigin()}/studio/${workflowId}`;

const withWebUrl = <T extends { workflow?: { id?: unknown }; workflows?: { id?: unknown }[] }>(result: T): T => {
  if (result.workflow && typeof result.workflow.id === "string")
    return { ...result, workflow: { ...result.workflow, webUrl: workflowWebUrl(result.workflow.id) } };
  if (Array.isArray(result.workflows))
    return {
      ...result,
      workflows: result.workflows.map((w) =>
        w && typeof w.id === "string" ? { ...w, webUrl: workflowWebUrl(w.id) } : w,
      ),
    };
  return result;
};

export function createAdsurfMcpHandler(deps: McpEndpointDeps, resource: string) {
  const mcpServerHandler = createMcpHandler(
    (ctx) => {
      const server = new McpServer({ name: "adsurf", version: "1.0.0" });

      // Per-tool transport gate, keyed by the ACTUAL dispatched tool name:
      // the SDK routes by the parsed JSON-RPC body, so client headers can
      // never downgrade authorization (lied mcp-method/mcp-name headers are
      // only ever a sizing hint in prepare(), enforced at the stream). get_me
      // follows the /api/me rule (authenticated only); every other tool gets
      // the full studio gate (verified email + not suspended), mirroring the
      // server hook layer. Protocol methods (initialize/ping/tools/list/
      // notifications) resolve no principal and expose only static metadata.
      // Token claims alone are never the identity; shared per-route re-checks
      // inside the app functions stay in force either way.
      const requestContext = ctx.authInfo as unknown as { sub: string; ip: string };
      // MCP-wide plan entitlement (VAL benefit: current Pro/Max plan only) applies to
      // every tool including get_me. hasMcpAccess
      // reads the canonical plan state; a lapsed or non-Pro/Max plan gets 403 here.
      const principalFor = async (name: string): Promise<SessionUser> => {
        const user =
          name === "get_me"
            ? await resolveMeMcpUser({ sub: requestContext.sub })
            : await requireStudioPrincipal(requestContext.sub);
        if (!(await hasMcpAccess(user.id)))
          throw new StudioError(403, "mcp_access_required", "MCPはPro/Maxプランで利用できます。");
        return user;
      };
      // Preserve shared structured business errors, rather than the SDK's
      // message-only default. Validation is still performed by the SDK.
      const registerTool = (
        name: string,
        config: any,
        callback: (args: any, principal: SessionUser, ip: string) => Promise<any>,
      ) =>
        server.registerTool(name, config, async (args: any) => {
          // Origin marker: server-owned, set ONLY here at MCP dispatch, after the
          // OAuth principal resolves. No client input (body/header/query) can set
          // or clear it; the whole callback await chain runs inside the scope.
          try {
            const principal = await principalFor(name);
            return await withGenerationOrigin("mcp", principal.id, () => callback(args, principal, requestContext.ip));
          } catch (error) {
            return fail(error);
          }
        });

      // ---- Account ----
      registerTool(
        "get_me",
        {
          description:
            "Your AdSurf account: user record and whether you are an admin. No email-verification or suspension gate (same as GET /api/me).",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await account.getMe(principal)),
      );

      // ---- Catalog / discovery ----
      registerTool(
        "get_catalog",
        {
          description:
            "AdSurf's full generation catalog: every model/node type with its id, kind, capabilities, required metadata and credit pricing. Read this FIRST to learn what workflows can contain and what runs cost.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await workflows.getCatalog(principal, deps)),
      );

      // ---- Workflows ----
      registerTool(
        "list_workflows",
        {
          description: "List your workflows (full records including graphs).",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(withWebUrl(await workflows.listWorkflows(principal, deps))),
      );
      registerTool(
        "get_workflow",
        {
          description:
            "Get one of your workflows by id: full graph, settings, and its upload assets. You can only read workflows you own or have access to.",
          inputSchema: z.object({ workflowId: uuid }),
        },
        async (a, principal, ip) => ok(withWebUrl(await workflows.getWorkflow(principal, deps, a.workflowId))),
      );
      registerTool(
        "inspect_workflow_node",
        {
          description:
            "Inspect one node in a workflow: its kind/model/settings/prompt and selected output pins, every connection in and out with the exact sockets (sourceHandle/targetHandle) and the other node's identity, plus the node's catalog model entry (input roles with accepted wire types, output type) so you can see what may connect where without reading the whole catalog.",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string().max(100) }),
        },
        async (a, principal, ip) => ok(await workflows.inspectWorkflowNode(principal, deps, a.workflowId, a.nodeId)),
      );
      registerTool(
        "create_workflow",
        {
          description:
            "Create a new workflow. Pass an optional name and an optional graph ({nodes, edges}); node kinds and required fields are in get_catalog. Returns the created workflow.",
          inputSchema: z.object({ name: z.string().max(200).optional(), graph: z.unknown().optional() }),
        },
        async (a, principal, ip) => ok(withWebUrl(await workflows.createWorkflow(principal, deps, a))),
      );
      registerTool(
        "save_workflow",
        {
          description:
            "Replace a workflow's name and/or graph. Owner only. Optimistic concurrency: expectedVersion is REQUIRED - pass it from the workflow you read. A version mismatch fails with a 409 version_conflict instead of overwriting someone else's (or the web editor's) save; a missing or non-integer value is rejected by input validation before any save happens. VED OUTPUT SELECTION: changing a video_edit node's selectedRunId is fenced against the node's current document version - selecting a run rendered from an OLDER document revision fails 409 ved_output_stale unless the node data ALSO carries vedHistoricalSelection set to EXACTLY that run id. Set vedHistoricalSelection only as a deliberate history-selection claim for the run you are pinning (it is a declared-intent marker the server checks against selectedRunId, never a bypass); omit or remove it for ordinary edits and automatic latest-output selection - a marker that does not equal selectedRunId is ignored and dropped by the web serializer.",
          inputSchema: z.object({
            workflowId: uuid,
            name: z.string().max(200).optional(),
            graph: z.unknown().optional(),
            expectedVersion: z.number().int(),
          }),
        },
        async (a, principal, ip) => ok(withWebUrl(await workflows.saveWorkflow(principal, deps, a.workflowId, a))),
      );
      registerTool(
        "edit_workflow_graph",
        {
          description:
            "Atomically edit a workflow's canvas: add_node, move_node, remove_node (its connections go too), add_edge (connect sockets; pass sourceHandle/targetHandle wire types), remove_edge (disconnect, by edgeId or unambiguous endpoints), update_node (edit one node's label, prompt and/or settings in place; each given field replaces the stored value, other node data, position, connections, model and output pins stay untouched). POSITIONING: nodes render 340px wide (560px for video/preview/image-diff) and GROW TALLER with their prompt text and media, so hand-picked coordinates easily overlap. Omit add_node's position to get an automatic free spot estimated from the web renderer's sizing rules (340/560px width; height grows with prompt text and media) plus a safety margin. When explicitly positioned nodes still collide by that estimate, the response includes overlapWarnings listing the pairs so you can reposition them. Owner only. All ops apply as ONE save through the same validation as save_workflow (known node kinds/models, wire-type handles, no cycles); expectedVersion is REQUIRED and a mismatch fails with 409 version_conflict. Connections whose role bindings no longer match are kept and fail closed at run time, same as the web editor. Editing never invalidates existing outputs.",
          inputSchema: z.object({
            workflowId: uuid,
            expectedVersion: z.number().int(),
            ops: z
              .array(
                z.discriminatedUnion("op", [
                  z.object({
                    op: z.literal("add_node"),
                    node: z.object({
                      id: z.string().max(100).optional(),
                      type: z.string().max(50).optional(),
                      position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
                      data: z.record(z.string(), z.unknown()).optional(),
                    }),
                  }),
                  z.object({
                    op: z.literal("move_node"),
                    nodeId: z.string().max(100),
                    position: z.object({ x: z.number().finite(), y: z.number().finite() }),
                  }),
                  z.object({ op: z.literal("remove_node"), nodeId: z.string().max(100) }),
                  z.object({
                    op: z.literal("add_edge"),
                    edge: z.object({
                      id: z.string().max(100).optional(),
                      source: z.string().max(100),
                      target: z.string().max(100),
                      sourceHandle: z.string().max(100).optional(),
                      targetHandle: z.string().max(100).optional(),
                    }),
                  }),
                  z.object({
                    op: z.literal("remove_edge"),
                    edgeId: z.string().max(100).optional(),
                    source: z.string().max(100).optional(),
                    target: z.string().max(100).optional(),
                    sourceHandle: z.string().max(100).optional(),
                    targetHandle: z.string().max(100).optional(),
                  }),
                  z.object({
                    op: z.literal("update_node"),
                    nodeId: z.string().max(100),
                    data: z
                      .object({
                        label: z.string().max(200).optional(),
                        prompt: z.string().max(20480).optional(),
                        parameters: z.record(z.string(), z.unknown()).optional(),
                      })
                      .strict(),
                  }),
                ]),
              )
              .min(1)
              .max(200),
          }),
        },
        async (a, principal, ip) => {
          // MCP-side placement (layout.ts, no shared-op changes): an add_node
          // without an explicit position gets a computed free spot BEFORE the
          // shared ops run, so applyGraphOperations still always receives a
          // concrete position. Explicit client positions are honored verbatim.
          let ops = a.ops;
          if (
            ops.some(
              (o: { op: string; node?: { position?: unknown } }) =>
                o.op === "add_node" && o.node?.position === undefined,
            )
          ) {
            const current = await workflows.getWorkflow(principal, deps, a.workflowId);
            ops = fillMissingPositions(
              current.workflow.graph as StudioGraph,
              ops,
              (id) => studioModel(id) ?? undefined,
            );
          }

          const edited = await workflows.applyGraphOperations(principal, deps, a.workflowId, { ...a, ops });
          // Advisory only: explicit client positions are honored verbatim, but
          // colliding pairs (by footprint ESTIMATE) are reported so the client
          // can reposition them. No positions are changed here.
          const editedGraph = (edited as { workflow?: { graph?: StudioGraph } })?.workflow?.graph;
          const overlaps = editedGraph ? findOverlaps(editedGraph, (id) => studioModel(id) ?? undefined) : [];
          return ok({
            ...withWebUrl(edited),
            ...(overlaps.length
              ? {
                  overlapWarnings: overlaps.map(
                    (w) => `estimated overlap: "${w.a}" and "${w.b}" - reposition one with move_node`,
                  ),
                }
              : {}),
          });
        },
      );
      registerTool(
        "rename_workflow",
        {
          description: "Rename one of your workflows. Owner only.",
          inputSchema: z.object({ workflowId: uuid, name: z.string().min(1).max(200) }),
        },
        async (a, principal, ip) => ok(withWebUrl(await workflows.renameWorkflow(principal, deps, a.workflowId, a))),
      );
      registerTool(
        "delete_workflow",
        {
          description: "Permanently delete a workflow you own, including its runs and generated assets.",
          inputSchema: z.object({ workflowId: uuid }),
        },
        async (a, principal, ip) => ok(await workflows.deleteWorkflow(principal, deps, a.workflowId)),
      );
      registerTool(
        "copy_workflow",
        {
          description:
            "Copy a workflow into your account. Works on your own workflows and on public/shared workflows you can view; the copy is yours.",
          inputSchema: z.object({ workflowId: uuid }),
        },
        async (a, principal, ip) => ok(withWebUrl(await workflows.copyWorkflow(principal, deps, a.workflowId))),
      );
      registerTool(
        "publish_workflow",
        {
          description:
            "Publish or update one of your workflows on the marketplace: visibility (private/public - the shared product has no unlisted mode), display name, usage-reward opt-in. Owner only.",
          inputSchema: z.object({
            workflowId: uuid,
            visibility: z.enum(["private", "public"]).optional(),
            displayName: z.string().max(200).optional(),
            usageReward: z.boolean().optional(),
            // Sales are ended: price fields are accepted only so a stale client gets the
            // SAME loud workflow_sales_removed refusal as the publish route (routes.ts:479)
            // instead of zod silently stripping the price and publishing free.
            priceJpy: z.number().int().optional(),
            priceCredits: z.number().int().optional(),
          }),
        },
        async (a, principal, ip) => ok(withWebUrl(await workflows.publishWorkflow(principal, deps, a.workflowId, a))),
      );

      // ---- Marketplace / shared ----
      registerTool(
        "browse_marketplace",
        {
          description: "Browse public marketplace workflows (restricted view: no graphs).",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await workflows.browseMarketplace(null, deps)),
      );
      registerTool(
        "get_shared_workflow",
        {
          description:
            "Open a shared/public workflow by id. Returns the full graph when you own it or it is shared openly, otherwise the restricted marketplace view, plus your access level and whether you may copy it.",
          inputSchema: z.object({ workflowId: uuid }),
        },
        async (a, principal, ip) =>
          ok(withWebUrl(await workflows.getSharedWorkflow(principal, deps, a.workflowId, ip))),
      );
      registerTool(
        "report_workflow",
        {
          description: "Report a public workflow for moderation. Rate-limited; each accepted call creates a report.",
          inputSchema: z.object({ workflowId: uuid, reason: z.string().max(2000) }),
        },
        async (a, principal, ip) => ok((await workflows.reportWorkflow(principal, deps, a.workflowId, a, ip)).body),
      );

      // ---- Generation ----
      registerTool(
        "validate_workflow",
        {
          description:
            "Read-only dry-run readiness check for a workflow's nodes: required settings, references, media limits, config gates and dependency order, using the same validators the run path uses. NEVER runs anything, never creates a quote, and says nothing about payment, provider acceptance or future output. Per-node status: ready (every listed deterministic check passed as of checked_as_of; the real run re-checks everything under lock and can still fail), invalid (fails now, with the run path's error code), invalid covers the run path's current 4xx failures INCLUDING upstream_output_unavailable (a connected upstream node has no usable output yet: the node fails NOW with that exact code; other gates - admission, wire compatibility, config - may still fail after the upstream output exists, so this is NOT a runnable-later promise), unknown (a server or provider fact cannot be determined - never means safe; wire-type compatibility is not validated server-side. Admission/asset-license/ownership checks ARE evaluated here for mention-resolved prompts and video/image/operation nodes, inside the same transactional guarded validators the quote path runs (short-lived locks, no durable writes); their result is current as of checked_as_of and the run re-verifies them under its own locks. For other node kinds those checks are not evaluated and stay unknown), not_executable (informational). Node status is ready only when every listed check is determinate and passing; unknown checks stay visible. nodeIds omitted checks every node; an empty nodeIds array is rejected (an empty result must never imply all valid) and unknown node ids fail with node_not_found. version_changed=true means a concurrent save or deletion happened during the check: re-read and re-validate.",
          inputSchema: z.object({ workflowId: uuid, nodeIds: z.array(z.string().max(100)).min(1).max(500).optional() }),
        },
        async (a, principal, ip) => ok(await preflight.validateWorkflow(principal, deps, a.workflowId, a.nodeIds)),
      );
      registerTool(
        "quote_node",
        {
          description:
            "Get the current credit quote and exact/unknown-cost status for running a workflow node. Quoting does not spend credits, but it requires a registered payment method on the account (402 payment_method_required) and fails closed when a connected upstream node has no output yet (400 upstream_output_unavailable); composition nodes additionally require the compose runtime (503 compose_unavailable). A later run can use real account credits; inspect exact and the quote before run_node.",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string() }),
        },
        async (a, principal, ip) => ok(await generation.quoteNode(principal, deps, a.workflowId, a.nodeId)),
      );
      registerTool(
        "run_node",
        {
          description:
            "Run one node of a workflow (generation). CHARGES REAL CREDITS from your account at the quoted price: pass quoteId from a fresh quote_node result. Idempotent: pass an idempotencyKey to make a retried call return the original run instead of double-charging.",
          inputSchema: z.object({
            workflowId: uuid,
            nodeId: z.string(),
            quoteId: z.string().optional(),
            idempotencyKey: z.string().max(100).optional(),
          }),
        },
        async (a, principal, ip) => ok(await generation.runNode(principal, deps, a.workflowId, a.nodeId, a)),
      );
      registerTool(
        "get_run",
        {
          description:
            "Get a run's status and outputs by run id (poll after run_node until status is succeeded/failed).",
          inputSchema: z.object({ runId: uuid }),
        },
        async (a, principal, ip) => {
          const result = await generation.getRun(principal, deps, a.runId);
          // Run outputs carry their media at run.output.assets (run-dto.ts);
          // expired or unavailable entries already have downloadUrl null and are reported stale
          // in the JSON, so they are skipped silently here.
          const runOutput = (result as { run?: { output?: unknown } }).run?.output;
          const outAssets =
            runOutput && typeof runOutput === "object" ? (runOutput as { assets?: unknown }).assets : undefined;
          const images = Array.isArray(outAssets)
            ? (outAssets as (McpImageCandidate & { kind?: string; stale?: boolean })[]).filter(
                (x) => x && x.kind === "image" && !!x.downloadUrl,
              )
            : [];
          return images.length ? await withInlineImages(result, images) : ok(result);
        },
      );
      registerTool(
        "list_workflow_runs",
        {
          description: "List runs of a workflow you can access, newest first.",
          inputSchema: z.object({ workflowId: uuid }),
        },
        async (a, principal, ip) => ok(await generation.listWorkflowRuns(principal, deps, a.workflowId)),
      );
      // ---- Video edit (VED) ----
      // Shared edit functions: these tools call the SAME app/video-edit.ts
      // application functions the web editor's HTTP routes call - MCP is a
      // translation layer only. Reads and document edits never charge credits;
      // render_video_edit queues a render job on the render worker and
      // requires an active subscription (no per-render credit charge).
      registerTool(
        "get_video_edit",
        {
          description:
            "Get the video-edit document for a video_edit node: full edit document (tracks/clips/text/subtitles), optimistic-concurrency version, edit revision, server-resolved media URLs, and shared editor catalog (op ids, effects/filters/transitions and parameter metadata). Also returns the node's undo/redo history window: historyHead (retained history tip seq), historyCursor (currently applied seq), retainedFromSeq (oldest retained seq), canUndo/canRedo, and historyActions (retained action summaries: seq, actionId, label, kind, createdAt). Read this FIRST before edit_video_edit. Free read, never charges credits.",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string() }),
        },
        async (a, principal, ip) => ok(await videoEdit.getVideoEdit(principal, deps, a.workflowId, a.nodeId)),
      );
      registerTool(
        "edit_video_edit",
        {
          description:
            'Edit a video_edit node\'s document. Pass EXACTLY ONE of ops (an array of shared-vocabulary document ops - the same op ids the web editor issues) or document (full document replacement), plus expectedVersion from a fresh get_video_edit (optimistic concurrency; 409 version_conflict on a stale version). HISTORY: when the node has history or you pass action/undo-redo, expectedHistoryHead (from a fresh get_video_edit; 0 = empty history) is REQUIRED and fences the retained history tip in the same save (409 history_head_conflict on staleness, currentHistoryHead on the error body). Undo/redo: ops must be EXACTLY ONE op, {op: "document.undo"} or {op: "document.redo"} - single-op only, never combined with other ops/document, and it always bumps version. Ordinary saves: PREFER passing a stable action envelope - a fresh actionId per logical edit, reused VERBATIM across transport retries of the same edit - so a retry acknowledges the settled action instead of risking a duplicate after an uncertain response; for ops-mode you may omit action and the server derives the recorded action from your ops (no retry identity); for document-mode, action is REQUIRED ({actionId: a fresh uuid for idempotent retry, label, kind, afterFragments describing the delta}) - the server verifies afterFragments exactly cover the accepted delta (409 history_fragment_mismatch) and stores its own server-derived before/after fragments. Re-sending the same actionId with identical content returns the settled acknowledgement (replayed:true); a different action reusing a retained actionId is 409 action_id_conflict. Undo/redo applies the server\'s retained inverse/forward fragments to the current document - never a client-supplied historical replacement - and runs through the identical full-save admission. A new save after undo truncates redo descendants. Free, never charges credits.',
          inputSchema: z.object({
            workflowId: uuid,
            nodeId: z.string(),
            ops: z.array(z.unknown()).optional(),
            document: z.unknown().optional(),
            expectedVersion: z.number().int().nonnegative(),
            expectedWorkflowVersion: z.number().int().nonnegative().optional(),
            expectedHistoryHead: z.number().int().nonnegative().optional(),
            action: z
              .object({
                actionId: uuid,
                label: z.string().min(1).max(200),
                kind: z.string().min(1).max(32),
                afterFragments: z.array(z.unknown()).max(2048),
              })
              .strict()
              .optional(),
            expectedConnectedSources: z
              .array(
                z
                  .object({ edgeId: z.string(), sourceNodeId: z.string(), runId: uuid.optional(), assetId: uuid })
                  .strict(),
              )
              .max(500)
              .optional(),
          }),
        },
        async (a, principal, ip) => ok(await videoEdit.editVideoEdit(principal, deps, a.workflowId, a.nodeId, a)),
      );
      registerTool(
        "get_video_edit_frame",
        {
          description:
            "Inspect the rendered result of a video_edit node: pass timeSeconds (and optional width/height) to queue a single-frame render, or pass a jobId from a previous call to poll it. Use this to VERIFY edits visually instead of guessing from the document.",
          inputSchema: z.object({
            workflowId: uuid,
            nodeId: z.string(),
            timeSeconds: z.number().nonnegative().optional(),
            width: z.number().int().positive().optional(),
            height: z.number().int().positive().optional(),
            jobId: z.string().optional(),
          }),
        },
        async (a, principal, ip) => {
          const result = await videoEdit.getVideoEditFrame(principal, deps, a.workflowId, a.nodeId, a);
          // Native image delivery (3139 idiom, same as get_run): a finished
          // frame arrives as a real MCP image block, never metadata-only.
          const out = (result as { output?: (McpImageCandidate & { kind?: string }) | null }).output;
          return out && out.kind === "image" && out.downloadUrl ? await withInlineImages(result, [out]) : ok(result);
        },
      );
      registerTool(
        "render_video_edit",
        {
          description:
            "Queue a full server render (export) of a video_edit node on the headless render worker, which runs the SAME renderer as the web editor. Optional format/quality/fps/includeAudio. Returns the render job; poll get_video_edit_render until status is succeeded/failed.",
          inputSchema: z.object({
            workflowId: uuid,
            nodeId: z.string(),
            format: z.string().optional(),
            quality: z.string().optional(),
            fps: z.number().positive().optional(),
            includeAudio: z.boolean().optional(),
          }),
        },
        async (a, principal, ip) => ok(await videoEdit.renderVideoEdit(principal, deps, a.workflowId, a.nodeId, a)),
      );
      registerTool(
        "get_video_edit_render",
        {
          description:
            "Get a video_edit render job's status and output asset by job id (poll after render_video_edit or get_video_edit_frame).",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string(), jobId: z.string() }),
        },
        async (a, principal, ip) => {
          const result = await videoEdit.getVideoEditRender(principal, deps, a.workflowId, a.nodeId, a.jobId);
          const out = (result as { output?: (McpImageCandidate & { kind?: string }) | null }).output;
          return out && out.kind === "image" && out.downloadUrl ? await withInlineImages(result, [out]) : ok(result);
        },
      );
      registerTool(
        "cancel_video_edit_render",
        {
          description:
            "Cancel a video_edit render job you own. Queued jobs cancel immediately; running jobs become cancel_requested and the worker acknowledges on its cancel poll.",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string(), jobId: z.string() }),
        },
        async (a, principal, ip) =>
          ok(await videoEdit.cancelVideoEditRender(principal, deps, a.workflowId, a.nodeId, a.jobId)),
      );
      // Owned declared fonts (HIS arch B): SAME application functions the
      // HTTP font routes call - MCP is a translation layer only. Acquisition
      // is server-owned (bounded CSS2 resolution + WOFF2 validation + owned
      // storage under shared quota); the client names a structured selection,
      // never a URL, bytes, or a digest.
      registerTool(
        "acquire_video_edit_font",
        {
          description:
            "Acquire a declared font face for a video_edit node into your OWNED font storage: the server resolves the family/exact weight/style (optionally one subset; omitted acquires every resolved subset) through bounded Google CSS2 acquisition, validates the WOFF2 container, and pins the verified bytes so the web editor and the render worker register exactly these owned bytes. Quota-charged like media storage. Use list_video_edit_fonts to see what a node already declares.",
          inputSchema: z.object({
            workflowId: uuid,
            nodeId: z.string(),
            family: z.string(),
            weight: z.number().int().min(1).max(1000),
            style: z.enum(["normal", "italic"]),
            subset: z.string().optional(),
          }),
        },
        async (a, principal, ip) => ok(await vedFonts.acquireVedFont(principal, deps, a.workflowId, a.nodeId, a)),
      );
      registerTool(
        "list_video_edit_fonts",
        {
          description:
            "List the owned declared font faces pinned for a video_edit node (family/weight/style/subset, server digest, sizes). Free read.",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string() }),
        },
        async (a, principal, ip) => ok(await vedFonts.listVedFonts(principal, deps, a.workflowId, a.nodeId)),
      );
      registerTool(
        "delete_video_edit_font",
        {
          description:
            "Remove one declared font face from a video_edit node by refId (from list_video_edit_fonts). Refused while a render is queued/running for the node; the owned bytes are reclaimed only when no declaration, render pin, retained snapshot or marketplace publication still names them.",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string(), refId: z.string() }),
        },
        async (a, principal, ip) =>
          ok(await vedFonts.deleteVedFontRef(principal, deps, a.workflowId, a.nodeId, a.refId)),
      );
      // Account-scoped sound favorites (issue #5 parity scope): SAME
      // application functions the web editor's sound routes call - MCP is a
      // translation layer only. Favorites are account-level bookmarks into
      // the pinned CC0 starter catalog; catalog metadata is server-derived,
      // never taken from the request. Free, never charges credits.
      registerTool(
        "search_sound_catalog",
        {
          description:
            "Search the pinned CC0 starter sound catalog (the same catalog the web editor's Sounds tab searches locally): filter by name/category/tag words and get each sound's numeric soundId (for favorite_sound and timeline import), name, creator, duration, tags, license and preview/download path. Free read.",
          inputSchema: z.object({ query: z.string().max(200).optional() }),
        },
        async (a, principal, ip) => ok(soundFavorites.searchSoundCatalog(a)),
      );
      registerTool(
        "list_sound_favorites",
        {
          description:
            "List your saved (favorite) catalog sounds for the video editor: name, creator, duration, tags, license URL, preview/download path and when each was saved. Account-scoped, shared with the web editor's Saved sounds tab. Free read.",
          inputSchema: z.object({}),
        },
        async (_a, principal, ip) =>
          ok(await soundFavorites.listSoundFavorites(principal, { expectedAccountId: principal.id })),
      );
      registerTool(
        "favorite_sound",
        {
          description:
            "Save a catalog sound as a favorite (the web editor's heart action). soundId is the numeric id from the sound catalog/search results. Idempotent: favoriting an already-saved sound succeeds unchanged. Free.",
          inputSchema: z.object({ soundId: z.number().int() }),
        },
        async (a, principal, ip) =>
          ok(await soundFavorites.addSoundFavorite(principal, { ...a, expectedAccountId: principal.id })),
      );
      registerTool(
        "unfavorite_sound",
        {
          description:
            "Remove one saved sound from your favorites by soundId (the web editor's heart toggle off). Idempotent: removing a sound that is not saved succeeds unchanged. Only the favorite bookmark is removed; timeline clips already using the sound are untouched. Free.",
          inputSchema: z.object({ soundId: z.number().int() }),
        },
        async (a, principal, ip) =>
          ok(await soundFavorites.removeSoundFavorite(principal, { ...a, expectedAccountId: principal.id })),
      );
      registerTool(
        "clear_sound_favorites",
        {
          description:
            "Remove ALL of your saved sounds at once (the web editor's Clear all, which confirms in a dialog). Requires confirm: true. Only favorite bookmarks are removed; timeline clips already using the sounds are untouched. Free.",
          inputSchema: z.object({ confirm: z.literal(true) }),
        },
        async (a, principal, ip) =>
          ok(await soundFavorites.clearSoundFavorites(principal, { ...a, expectedAccountId: principal.id })),
      );
      registerTool(
        "list_node_runs",
        {
          description: "List the version history of one node in a workflow (all its runs, newest first).",
          inputSchema: z.object({ workflowId: uuid, nodeId: z.string() }),
        },
        async (a, principal, ip) => ok(await generation.listNodeRuns(principal, deps, a.workflowId, a.nodeId)),
      );

      // ---- Assets / files ----
      registerTool(
        "upload_asset",
        {
          description:
            "Upload media into your AdSurf library. Send base64 with filename, MIME type and optional workflowId. Types and per-file limits match the web app (image 30MB / audio 15MB / video 200MB / document 32MB); base64 inflates size by ~4/3 and is capped accordingly. For a large file, POST multipart/form-data directly to the same API origin at /api/studio/uploads with Authorization: Bearer <your current OAuth access token>, one file part, and optional workflowId field. That binary transport calls the same upload function. The response asset can be referenced from upload nodes. Images the user shows you in chat: use this tool's base64 path only when you actually HAVE the image bytes. If you can see an image but do not have its bytes (for example a photo attached in chat), do not fabricate base64: give the user the workflow's webUrl (returned by get_workflow/list_workflows) and ask them to add the photos there (the page's files area or an upload node), then call list_assets to find the new files and attach them with reuse_asset or edit_workflow_graph.",
          inputSchema: z.object({
            fileName: z.string().min(1).max(255),
            contentType: z.string().min(3).max(100),
            base64: z.string().min(1),
            workflowId: uuid.optional(),
          }),
        },
        async (a, principal, ip) => {
          // Same storage gate as the HTTP preHandler (node-studio-server.ts
          // POST /api/studio/uploads): byte-identical status/code/message. The
          // HTTP hook keeps precedence on the HTTP path; the shared upload fn
          // stays verbatim. Flag matrix: with writes disabled this throws
          // before any storage/DB effect on both surfaces.
          if (process.env.STUDIO_ASSET_WRITES_ENABLED !== "1")
            throw new StudioError(503, "asset_writes_disabled", "素材の保存・コピーは現在確認中です。");
          base64Bytes(a.base64, 200_000_000); // shape/size validation only - no allocation
          return ok(
            await assets.receiveUploadedAsset(
              principal,
              deps,
              {
                filename: a.fileName,
                mimetype: a.contentType,
                fields: a.workflowId !== undefined ? { workflowId: { value: a.workflowId } } : {},
              },
              // Lazy decode: the shared fn reads bytes only after its own gates
              // (suspension/flag/limit/type) pass, so rejected traffic never pays
              // the decoded Buffer allocation.
              async () => Buffer.from(a.base64, "base64"),
            ),
          );
        },
      );
      // ---- Upload panel (MCP App) ----
      // Interactive connector UI on the MCP Apps pattern: the tool carries
      // _meta.ui.resourceUri; the host fetches that ui:// resource (MIME
      // text/html;profile=mcp-app) and renders it in a sandboxed iframe in
      // the chat. The view calls THIS server's tools through the host bridge
      // (App.callServerTool), so the user's file bytes travel view -> host ->
      // server and never enter the model context. The resource content's
      // _meta.ui.csp.resourceDomains allows the pinned SDK script origin; no
      // connectDomains (the view makes no direct network calls). Host support
      // for app UIs and in-frame file pickers needs user validation. Host
      // message capabilities are checked, with a paste-the-summary fallback; this is the user
      // selecting files in the chat panel, NOT forwarding chat attachments.
      // Uses the installed McpServer's typed resource/tool registration API.
      // Compatibility with the actual installed package must be checked by
      // the integrator; published upstream examples alone do not prove it.
      const UPLOAD_PANEL_UI = "ui://adsurf/upload-panel";
      registerTool(
        "open_upload_panel",
        {
          description:
            "Open AdSurf's interactive upload panel inside the chat. ALWAYS use this when the user wants to add their own photos/files to AdSurf: the user picks the files in the panel and their bytes upload directly to AdSurf storage (via the upload_asset tool, through the panel - never through you or the chat). You cannot attach, read or send the user's chat images yourself. Pass workflowId when the user has named a workflow. After the user finishes, you receive their asset IDs in a follow-up message; then attach them with reuse_asset or edit_workflow_graph as the user asked.",
          inputSchema: z.object({ workflowId: uuid.optional() }),
          _meta: { ui: { resourceUri: UPLOAD_PANEL_UI } },
        },
        async (a) =>
          ok({
            opened: true,
            workflowId: a.workflowId ?? null,
            message:
              "The client may render an upload panel in the chat. Wait for the user to pick and upload their files there; you will receive their asset IDs in a follow-up message. Do NOT try to base64 the user's chat images yourself. If no interactive panel appeared (this client may not support MCP Apps), fall back: give the user their workflow's webUrl (get_workflow/list_workflows), ask them to add the files on that page, then call list_assets.",
          }),
      );
      server.registerResource(
        "adsurf_upload_panel",
        UPLOAD_PANEL_UI,
        { description: "Interactive AdSurf upload panel (MCP App)", mimeType: "text/html;profile=mcp-app" },
        async () => {
          await principalFor("open_upload_panel");
          return {
            contents: [
              {
                uri: UPLOAD_PANEL_UI,
                mimeType: "text/html;profile=mcp-app",
                text: UPLOAD_PANEL_HTML,
                _meta: { ui: { csp: { resourceDomains: ["https://unpkg.com"] } } },
              },
            ],
          };
        },
      );
      registerTool(
        "list_assets",
        {
          description: "List your asset library (uploads and generated files) with paging and kind filters.",
          inputSchema: z.object({ query: z.unknown().optional() }),
        },
        async (a, principal, ip) => ok(await assets.listAssets(principal, deps, a.query)),
      );
      registerTool(
        "get_asset_references",
        {
          description: "Show where an asset is used: which workflows/nodes reference it.",
          inputSchema: z.object({ assetId: uuid }),
        },
        async (a, principal, ip) => ok(await assets.getAssetReferences(principal, deps, a.assetId)),
      );
      registerTool(
        "get_asset_download_url",
        {
          description: "Get a time-limited download URL for one of your assets.",
          inputSchema: z.object({ assetId: uuid }),
        },
        async (a, principal, ip) => ok(await assets.getAssetDownloadUrl(principal, deps, a.assetId)),
      );
      registerTool(
        "view_asset",
        {
          description:
            "Get one of your AdSurf images as inline image content (uploaded and generated images: source up to 30MB and 8000px, normalized preview up to 4MB). The result states imageIncluded true/false: false comes with metadata, the reason and a time-limited download URL. ALWAYS call this when you need to inspect an AdSurf asset (canvas uploads, generated results) instead of telling the user you cannot see media.",
          inputSchema: z.object({ assetId: uuid }),
        },
        async (a, principal, ip) => {
          const { url } = await assets.getAssetDownloadUrl(principal, deps, a.assetId);
          const block = await loadImagePreviewBlock(url, null, null);
          if ("error" in block)
            return ok({ assetId: a.assetId, imageIncluded: false, reason: block.error, downloadUrl: url });
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    assetId: a.assetId,
                    imageIncluded: true,
                    deliveredAs: "normalized preview",
                    ...block._meta.preview,
                    mimeType: block.mimeType,
                  },
                  null,
                  2,
                ),
              },
              block,
            ],
          };
        },
      );
      registerTool(
        "delete_asset",
        {
          description:
            "Delete one of your assets. Fails while workflows still reference it; get_asset_references shows the blockers.",
          inputSchema: z.object({ assetId: uuid }),
        },
        async (a, principal, ip) => ok(await assets.deleteAsset(principal, deps, a.assetId)),
      );
      registerTool(
        "reuse_asset",
        {
          description:
            "Attach one of your library assets to an upload node in one of your workflows (the web app's 'reuse' action).",
          inputSchema: z.object({ assetId: uuid, body: z.unknown().optional() }),
        },
        async (a, principal, ip) => ok(await assets.reuseAsset(principal, deps, a.assetId, a.body)),
      );
      registerTool(
        "save_asset_to_files",
        {
          description:
            "Save a generated output asset into your persistent Files library (copies it out of run-scoped storage).",
          inputSchema: z.object({ assetId: uuid, body: z.unknown().optional() }),
        },
        async (a, principal, ip) => ok(await assets.saveAssetToFiles(principal, deps, a.assetId, a.body)),
      );
      registerTool(
        "get_media_info",
        {
          description:
            "Stored media facts for an asset storage key under the same ACL as the media route: content type, byte size, and the probe-verified metadata recorded at upload/generation time (mediaMetadata is null when no verified fact exists - never a guessed value). Does not stream bytes and does not re-probe stored objects.",
          inputSchema: z.object({ key: z.string().min(1).max(1024), viaWorkflowId: uuid.optional() }),
        },
        async (a, principal, ip) => ok(await assets.getMediaInfo(principal, deps, a.key, a.viaWorkflowId)),
      );

      // ---- Annotations ----
      registerTool(
        "save_annotation",
        {
          description:
            "Save a flattened annotated PNG as a new version of a node's media (the web editor's annotate dialog). Send the PNG as base64 plus the source asset id and the run id you based it on; a concurrent change fails with a conflict instead of versioning a stale source. Idempotent via saveToken.",
          inputSchema: z.object({
            workflowId: uuid,
            nodeId: z.string(),
            sourceAssetId: uuid,
            expectedRunId: z.string(),
            saveToken: z.string().max(100).optional(),
            pngBase64: z.string().min(1),
          }),
        },
        async (a, principal, ip) => {
          base64Bytes(a.pngBase64, 30_000_000); // validation only - decode stays lazy (see upload_asset)
          return ok(
            await annotations.saveAnnotation(
              principal,
              deps,
              a.workflowId,
              a.nodeId,
              {
                mimetype: "image/png",
                fields: {
                  sourceAssetId: { value: a.sourceAssetId },
                  expectedRunId: { value: a.expectedRunId },
                  ...(a.saveToken !== undefined ? { saveToken: { value: a.saveToken } } : {}),
                },
              },
              async () => Buffer.from(a.pngBase64, "base64"),
            ),
          );
        },
      );

      // ---- Billing ----
      registerTool(
        "get_balance",
        {
          description: "Your credit balance summary and current plan state.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.getBalance(principal, deps.nodeBilling)),
      );
      registerTool(
        "get_billing_catalog",
        {
          description:
            "Purchasable credit packs and plans with real availability flags. purchasesEnabled is the server truth: when false, every purchase effect is off (503) - check here before attempting any checkout.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.getBillingCatalog(principal, deps.nodeBilling)),
      );
      registerTool(
        "create_checkout",
        {
          description:
            "Start a Stripe checkout for a credit pack or plan. SPENDS REAL MONEY when completed in the browser at the returned URL. Fails 503 while payment effects are disabled on this environment (check get_billing_catalog).",
          inputSchema: z.object({
            item: z.string().min(1),
            interval: z.enum(["month", "year"]).optional(),
            returnTo: z.string().optional(),
          }),
        },
        async (a, principal, ip) => ok(await billing.createCheckout(principal, deps.nodeBilling, a)),
      );
      registerTool(
        "reconcile_checkout",
        {
          description:
            "Reconcile a completed checkout session id so credits land in the ledger; call after the user completes the checkout URL.",
          inputSchema: z.object({ sessionId: z.string().min(1) }),
        },
        async (a, principal, ip) => ok(await billing.reconcileCheckout(principal, deps.nodeBilling, a)),
      );
      registerTool(
        "reconcile_pending_checkouts",
        {
          description: "Recover all of your unconfirmed pack checkouts (verifies each against Stripe server-side).",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.reconcilePendingCheckouts(principal, deps.nodeBilling)),
      );
      registerTool(
        "create_card_setup",
        {
          description:
            "Register a payment card for future use (no charge). Requires a previously completed pack/plan purchase.",
          inputSchema: z.object({ returnTo: z.string().optional() }),
        },
        async (a, principal, ip) => ok(await billing.createCardSetup(principal, deps.nodeBilling, a)),
      );
      registerTool(
        "get_subscription",
        {
          description: "Your current plan/subscription state.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.getSubscription(principal, deps.nodeBilling)),
      );
      registerTool(
        "cancel_subscription",
        {
          description: "Cancel your plan at the end of the current billing period (not immediately).",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.cancelSubscription(principal, deps.nodeBilling)),
      );
      registerTool(
        "get_order",
        {
          description:
            "Status of one of your workflow purchase orders (paid/processing/expired) and whether access was granted. Your orders only.",
          inputSchema: z.object({ orderId: z.string().min(1) }),
        },
        async (a, principal, ip) => ok(await billing.getOrder(principal, deps.nodeBilling, a.orderId)),
      );
      registerTool(
        "list_purchases",
        {
          description: "List the marketplace workflows you have purchased.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.listWorkflowPurchases(principal, deps.nodeBilling)),
      );
      registerTool(
        "get_credit_history",
        {
          description:
            "Your confirmed credit movements (settled generation charges, refunds, grants, purchases), newest first, with cursor paging. Quotes and unsettled amounts never appear.",
          inputSchema: z.object({ cursor: z.string().optional() }),
        },
        async (a, principal, ip) => ok(await billing.listCreditHistory(principal, deps.nodeBilling, a.cursor)),
      );
      registerTool(
        "get_creator_earnings",
        {
          description:
            "Your creator earnings summary (credit sales and cash, withdrawable vs held) with live Stripe Connect status when an account exists.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.getCreatorEarningsSummary(principal, deps.nodeBilling)),
      );
      registerTool(
        "get_creator_impact",
        {
          description:
            "Your creator impact: usage of your workflows by others (credits, users), views, and sales counts.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.getCreatorImpact(principal, deps.nodeBilling)),
      );
      registerTool(
        "create_creator_connect",
        {
          description:
            "Start or resume Stripe Connect onboarding for creator payouts (test mode on staging; real payouts are not implemented). Returns a hosted onboarding URL plus embedded-session data.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.createCreatorConnect(principal, deps.nodeBilling)),
      );

      // ---- Admin (operator surface; SAME requireAdmin / ADMIN_EMAILS
      // predicate as the HTTP routes, enforced inside the shared functions) ----
      registerTool(
        "list_reports",
        {
          description:
            "ADMIN ONLY (403 forbidden otherwise): list marketplace abuse reports with workflow, owner and suspension context (same data as the admin panel, newest first, max 100). Read-only.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await adminOps.listReports(principal, deps)),
      );
      registerTool(
        "unpublish_workflow",
        {
          description:
            "ADMIN ONLY (403 forbidden otherwise): suspend a published workflow (operator takedown, same effect as the admin panel's unpublish). It leaves the marketplace; the owner keeps read access but cannot run/copy/publish THAT workflow while suspended. The workflow record is NOT deleted; copies other users already made are separate workflows.",
          inputSchema: z.object({ workflowId: z.string() }),
        },
        async (a, principal, ip) => ok(await adminOps.unpublishWorkflow(principal, deps, a.workflowId)),
      );
      registerTool(
        "suspend_user",
        {
          description:
            "ADMIN ONLY (403 forbidden otherwise): suspend a user account with a required reason (max 500 chars), blocking their studio access (same effect as the admin panel). Re-running with a new reason updates the suspension.",
          inputSchema: z.object({ userId: z.string(), reason: z.string().min(1).max(500) }),
        },
        async (a, principal, ip) => ok(await adminOps.suspendUser(principal, deps, a.userId, { reason: a.reason })),
      );
      registerTool(
        "list_refund_attempts",
        {
          description:
            "ADMIN ONLY (403 forbidden otherwise): list refund attempts with durable states including pending/failed (same data as the admin billing view). Read-only.",
          inputSchema: z.object({}),
        },
        async (_args, principal, ip) => ok(await billing.listRefundAttemptsAdmin(principal, deps.nodeBilling)),
      );
      registerTool(
        "process_admin_refund",
        {
          description:
            "ADMIN ONLY (403 forbidden otherwise): issue a full refund for an order - REVERSES a real Stripe payment and revokes the buyer's credits/copies. Requires payment effects to be enabled on the server (503 stripe_effects_not_enabled otherwise) and fails with 400 invalid_request without an orderId. Same effect and safeguards as the admin refund endpoint.",
          inputSchema: z.object({ orderId: z.string().min(1) }),
        },
        async (a, principal, ip) => ok(await billing.processAdminRefundForUser(principal, deps.nodeBilling, a)),
      );

      return server;
    },
    { legacy: "stateless", maxRequestBodySize: MCP_REQUEST_MAX_BYTES }, // SDK negotiation serves standard clients through the same tool factory
  );

  // requireMcpAuth verifies the bearer token (signature, issuer, audience,
  // expiry, DPoP) and hands us the verified claims; unauthenticated requests
  // get the RFC 9728 401 challenge that starts the client's OAuth flow.
  const authorized = async (request: Request, accessTokenClaims: { sub?: unknown }, prepared?: PreparedMcpRequest) => {
    const sub = (accessTokenClaims as { sub?: unknown }).sub;
    if (typeof sub !== "string" || !sub) {
      return Response.json({ error: { code: "unauthorized", message: "ログインが必要です。" } }, { status: 401 });
    }

    // No body peek: authorization is per-tool inside registerTool, keyed by
    // the SDK-dispatched (parsed) tool name, so client headers cannot
    // downgrade the tier. Only the verified subject and the trusted
    // transport IP are carried; the body is parsed once, by the SDK.
    return mcpServerHandler.fetch(request, { authInfo: { sub, ip: prepared?.ip ?? "" } as never });
  };
  type PreparedMcpRequest = { claims: { sub?: unknown }; maxBodyBytes: number; ip: string; release: () => void };
  const prepare = async (request: Request, ip: string): Promise<PreparedMcpRequest | Response> => {
    let claims: { sub?: unknown } | undefined;
    const verifier = requireMcpAuth(
      auth,
      async (_request, verified) => {
        claims = verified;
        return new Response(null, { status: 204 });
      },
      { resource },
    );
    const response = await verifier(request);
    if (response.status !== 204 || !claims) return response;
    const sub = claims.sub;
    if (typeof sub !== "string" || !sub) return new Response(null, { status: 401 });
    // Sizing hint ONLY (untrusted client input): the class caps below are
    // enforced while the body streams, so a lied-low header still 413s and a
    // lied-high header only over-reserves against the sender's own budget.
    const method = request.headers.get("mcp-method");
    const tool = request.headers.get("mcp-name");
    const largeUpload = method === "tools/call" && (tool === "upload_asset" || tool === "save_annotation");
    const maxBodyBytes = largeUpload
      ? tool === "save_annotation"
        ? 41 * 1024 * 1024
        : MCP_REQUEST_MAX_BYTES
      : 12 * 1024 * 1024;
    const len = Number(request.headers.get("content-length"));
    if (Number.isFinite(len) && len > maxBodyBytes) return new Response(null, { status: 413 });
    // Reserve the buffered-memory budget BEFORE the body is read, parsed or
    // cloned (SCF 1564): decoded-bytes bound from the (capped) content-length,
    // aggregated per-principal and globally. Released on dispatch completion,
    // Released exactly once by the bridge (onResponse / onError / abort-
    // aware finally) or the bare handler's finally; the release fn itself
    // is idempotent.
    // Buffered-weight reservation: wire bytes x WEIGHT_MULTIPLIER (string +
    // buffers + decoded copies), capped per class; an absent/chunked length
    // reserves the full class weight.
    const wireCap = largeUpload
      ? tool === "save_annotation"
        ? 41 * 1024 * 1024
        : MCP_REQUEST_MAX_BYTES
      : 12 * 1024 * 1024;
    const reserveBytes = Math.min(wireCap, Number.isFinite(len) && len > 0 ? len : wireCap) * MCP_WEIGHT_MULTIPLIER;
    let release: () => void;
    try {
      release = acquireUploadBudget(sub, reserveBytes);
    } catch (e) {
      if (e instanceof StudioError)
        return Response.json({ error: { code: e.code, message: e.message } }, { status: e.statusCode });
      throw e;
    }

    return {
      claims,
      maxBodyBytes: Math.min(maxBodyBytes, Number.isFinite(len) && len > 0 ? len : maxBodyBytes),
      ip,
      release,
    };
  };
  // readCapped enforces the bare path's hard body ceiling on ACTUAL streamed
  // bytes (declared content-length is untrusted - a lied-low declaration
  // cannot smuggle an over-cap body through this path).
  const readCapped = async (request: Request, maxBytes: number): Promise<Buffer> => {
    if (!request.body) return Buffer.alloc(0);
    const reader = request.body.getReader();
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel("request body too large").catch(() => {});
        throw new StudioError(413, "payload_too_large", "リクエストが大きすぎます。");
      }

      parts.push(chunk);
    }

    return Buffer.concat(parts);
  };

  // Bare-handler ownership, stated exactly: the reservation covers
  // CALL-INTERNAL allocations only. The body is materialized and the
  // reservation released in the finally; the returned Buffer stays alive as
  // long as the CALLER retains it - that ownership transfers at return and
  // is not reservation-tracked. The bare path is bounded only by the
  // declared content-length at prepare(); the enforced streaming bound is
  // the Fastify bridge's preParsing gate, which is the production path.
  // terminal hooks (onResponse/onError/onRequestAbort), after the response
  // has actually been sent or the request has failed/aborted, so it can
  // never be returned to the pool while the callback still allocates.
  const dispatch = async (request: Request, prepared: PreparedMcpRequest) => {
    return authorized(request, prepared.claims, prepared);
  };
  // Standalone fetch-style entry. The Fastify bridge is the production path
  // and passes the trusted transport IP; a bare caller gets "".
  const handler = async (request: Request, ip = "") => {
    const prepared = await prepare(request, ip);
    if (prepared instanceof Response) return prepared;
    try {
      // Strict body cap for the bare path: materialize the REQUEST body with
      // a hard byte ceiling (actual streamed bytes, not the declared length)
      // before dispatch. Exceeding the reserved bound is a 413.
      const reqBody = await readCapped(request, prepared.maxBodyBytes);
      const capped = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: reqBody.length ? new Uint8Array(reqBody) : undefined,
      });
      const res = await dispatch(capped, prepared);
      // Materialize the body so the reservation lifetime is bounded HERE:
      // release happens only after the callback settled AND the response
      // bytes exist, exactly once (finally below; the release is idempotent).
      const body = Buffer.from(await res.arrayBuffer());
      const headers = new Headers(res.headers);
      headers.delete("content-length");
      return new Response(body, { status: res.status, headers });
    } finally {
      prepared.release();
    }
  };
  // The Fastify bridge authenticates and reserves before its JSON parser runs.
  // Prepared claims remain in process-local request state, never in headers.
  return Object.assign(handler, { prepare, dispatch });
}
