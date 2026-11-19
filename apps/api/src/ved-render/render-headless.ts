import {createTimelineAudioBuffer} from "opencut-core/media/audio.js";
import {mono16kWavStream} from "opencut-core/platform/transcription-pcm.js";
import {
	ensureAllBundledFontsReady,
	clearDeclaredFontFaces,
	ensureDeclaredFontsReady,
	ensureFontsReady,
	setFontNetworkAllowed,
} from "opencut-core/fonts/bundled-fonts.js";
import { getElementFontFamilies } from "opencut-core/timeline/element-utils.js";

// Headless font contract (HIS v12 area 3 + parity ruling): the GENERIC
// webfont path stays off in the worker. Families resolve from (a) bundled
// faces at /fonts/bundled, (b) fonts installed in the worker image, or (c)
// the document's DECLARED faces - durable identity + exact asset URL the UI
// recorded when it loaded the family - so a UI-applied family renders with
// the same real face. Anything else fails the job with an explicit error;
// it never renders with fallback metrics or a substituted family.
setFontNetworkAllowed({ allowed: false });

/**
 * apps/web/src/render-headless.ts (built as its own Vite entry,
 * VED-RENDER-WORKER.md sec.3: the SHARED render domain module - the same
 * renderProject/renderFrame semantics the browser export uses, never a forked
 * code path).
 *
 * Runs inside the render worker's Chromium page. The worker injects the
 * pinned input snapshot (document + media descriptors whose URLs point at
 * the header-token /media bridge), then calls renderProject/renderFrame.
 * This page never sees storage URLs and never saves: the projects adapter is
 * read-only.
 *
 * HIS worker review corrections in this revision:
 * - point 5: media binds by the DOCUMENT's OWN mediaAssets[].id (the id
 *   elements resolve through), never the guessed `ved-<assetId>` shape; an
 *   asset with no document ref fails closed. Frame times convert
 *   seconds -> MediaTime ticks through the SHARED media-time module (the
 *   renderer's `time` is MediaTime - renderer-manager.createSnapshot passes
 *   playback ticks directly). GPU renderer + font atlas init mirror
 *   EditorProvider's own load path.
 * - point 4: render bytes are POSTed back to the job server's /output sink
 *   as a stream, never returned as a JSON number array.
 * - point 6: the bridge token travels in the x-ved-token header (injected
 *   by the worker as window.__VED_TOKEN__), never in a URL.
 */
import { EditorCore } from "opencut-core/core/index.js";
import { storageService } from "opencut-core/services/storage/service.js";
import type { StorageAdapter } from "opencut-core/services/storage/types.js";
import type { SerializedProject } from "opencut-core/services/storage/types.js";
import { splitVedDocument } from "opencut-core/platform/project-document.js";
import { CanvasRenderer } from "opencut-core/services/renderer/canvas-renderer.js";
import { buildScene } from "opencut-core/services/renderer/scene-builder.js";
import { initializeGpuRenderer, isGpuAvailable } from "opencut-core/services/renderer/gpu-renderer.js";
import { loadFontAtlas } from "opencut-core/fonts/google-fonts.js";
import { getTextMeasurementContext } from "opencut-core/text/measure-element.js";
import { applyPendingTextLayout } from "opencut-core/subtitles/apply-pending-text-layout.js";
import { spoolResponseToOpfsFile, removeOpfsSpoolFile } from "opencut-core/platform/opfs-spool.js";
import { VED_MAX_MEDIA_BYTES, VED_MAX_OUTPUT_BYTES } from "opencut-core/platform/ved-render-bounds.js";
import { StreamTarget, type Target } from "mediabunny";
import { mediaTimeFromSeconds, type MediaTime } from "opencut-core/wasm/index.js";
import type { ExportOptions } from "opencut-core/export/index.js";

export interface HeadlessAssetDescriptor {
	assetId: string; // studio asset UUID; the document's mediaAssets map owns the fork media id
	url: string; // header-guarded bridge URL supplied by the worker
	name: string;
	mimeType: string;
	metadata?: { duration?: number; width?: number; height?: number } | null;
}
export interface HeadlessPayload {
	document: unknown; // pinned VedNodeDocument from input_snapshot
	assets: HeadlessAssetDescriptor[];
	outputUrl: string; // job server /output sink for the encoded bytes
}

let cancelled = false;
// Job-scope abort (HIS v10 point 10): cancel() tears down in-flight media
// fetches AND spool writes through this signal; the worker closing the
// browser context is the backstop, not the only cancellation path.
const jobAbort = new AbortController();
let loaded = false;
let currentOutputUrl: string | null = null;

function tokenHeaders(): Record<string, string> {
	return { "x-ved-token": (window as unknown as { __VED_TOKEN__?: string }).__VED_TOKEN__ ?? "" };
}

/** Read-only adapter over the injected snapshot. The headless page must never
 *  persist; set/remove throw loudly rather than silently dropping writes. */
function snapshotProjectsAdapter(project: SerializedProject): StorageAdapter<SerializedProject> {
	return {
		get: async (key: string) => (key === project.metadata.id ? project : null),
		set: async () => {
			throw new Error("headless render page is read-only");
		},
		remove: async () => {
			throw new Error("headless render page is read-only");
		},
		getAll: async () => [project],
		list: async () => [project.metadata.id],
		clear: async () => {},
	};
}

/** OPFS names this page spooled; removed on teardown AND swept at startup
 *  (crash leftovers). */
const spooledInputNames: string[] = [];

/** Remove every ved-spool entry left by a crashed page (HIS v11 area 9):
 *  OPFS survives page death, so without this each crashed job leaks up to
 *  the input bound per asset on the profile volume. Runs at page startup
 *  before any new spool file is created. */
async function sweepOpfsSpoolLeftovers(): Promise<void> {
	try {
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle("ved-spool", { create: true });
		for await (const name of dir.keys()) {
			await dir.removeEntry(name).catch(() => {});
		}
	} catch {
		// best-effort; a sweep failure never blocks job startup
	}
}

async function load(payload: HeadlessPayload): Promise<void> {
	const editor = EditorCore.getInstance();
	const { project, mediaAssets: docRefs, fonts: declaredFonts } = splitVedDocument(payload.document);
	storageService.setProjectsAdapter(snapshotProjectsAdapter(project));
	currentOutputUrl = payload.outputUrl;

	// GPU + font init mirror EditorProvider's load path (review point 5): the
	// headless page renders with the SAME renderer contract as the editor.
	await ensureAllBundledFontsReady();
				await initializeGpuRenderer();
	editor.renderer.setDegraded(!isGpuAvailable());
	await loadFontAtlas();

	// Declared faces first (parity): the exact pinned assets the UI loaded,
	// digest-verified HERE as well, fetched through the worker's loopback
	// font bridge (the page is network-contained; the bridge fetches
	// upstream and verifies the pin too). Identity comes from the durable
	// document - never the mutable css2 path.
	clearDeclaredFontFaces(); // this render session starts with a clean registry (HIS v13 area 1)
	const bridgeBase = new URL(payload.outputUrl).origin;
	await ensureDeclaredFontsReady({
		faces: declaredFonts,
		source: {
			assetUrlFor: (faceIndex, assetIndex) => `${bridgeBase}/fonts/declared/${faceIndex}/${assetIndex}`,
			headers: () => tokenHeaders(),
		},
	});

	// Document-family gate (HIS v12 area 3): every text family the document
	// actually uses must have its REAL face loaded before any frame is
	// measured or drawn - not only the bundled default faces. With the
	// generic network path disallowed above, a family that is neither
	// bundled, installed in the worker image, nor declared throws here and
	// the job fails closed.
	const documentFamilies = [
		...new Set(
			(project.scenes ?? []).flatMap((scene) =>
				getElementFontFamilies({ tracks: scene.tracks }),
			),
		),
	];
	await ensureFontsReady({
		requirements: documentFamilies.flatMap((family) => [
			{ family, weight: 400, style: "normal" as const },
			{ family, weight: 700, style: "normal" as const },
		]),
	});

	// Font-aware layout pass (HIS v9 subtitle parity): captions imported
	// without a font-capable context (server/MCP) carry a layout.pending
	// marker and would render unwrapped - the renderer does not wrap at draw
	// time. Converge them HERE with the same helpers a UI import uses, after
	// the font atlas is ready and before the editor hydrates the project.
	// Font readiness is bundled + confirmed inside the pass (HIS v10 point 2);
	// a failure rejects the render job rather than rendering fallback-measured
	// captions. Fonts are served by the loopback server at /fonts/bundled.
	await applyPendingTextLayout({
		scenes: project.scenes,
		canvasSize: project.settings.canvasSize,
		ctx: getTextMeasurementContext(),
	});

	// Hydrate first (ProjectManager.loadProject clears + reloads media), THEN
	// merge the authoritative media map (HIS v7 point 6 ordering): assets are
	// fetched through the bridge and registered into the loaded project.
	editor.project.setPersistenceEnabled({ enabled: false }); // read-only render page
	await editor.project.loadProject({ id: project.metadata.id });
	cancelled = false;

	// assetId -> the document's OWN mediaAssets[].id (review point 5): the id
	// every element's media reference resolves through. Unmapped assets fail
	// closed - binding under a guessed id would leave elements unresolvable.
	// Per-mediaId registration (HIS v9 point 8): several document media refs
	// can share one assetId - registering by assetId collapsed them and left
	// the other timeline ids unbound. Bytes are fetched ONCE per asset; each
	// mediaId gets its own registration.
	const assetById = new Map(payload.assets.map((a) => [a.assetId, a]));
	const fileByAssetId = new Map<string, File>();
	for (const ref of docRefs) {
		if (!ref.assetId || !ref.id) continue;
		const asset = assetById.get(ref.assetId);
		if (!asset) throw new Error(`payload.assets has no asset for document ref ${ref.id} (asset ${ref.assetId})`);
		let file = fileByAssetId.get(asset.assetId);
		if (!file) {
			// Bounded spool (HIS v10 point 10): bytes stream through the job
			// abort signal into OPFS - DISK-backed - instead of an in-memory
			// Blob, so N assets x the per-asset bound never live in page
			// memory. The spool counts bytes mid-stream against the same
			// per-asset bound the bridge enforces.
			const response = await fetch(asset.url, { cache: "no-store", headers: tokenHeaders(), signal: jobAbort.signal });
			if (!response.ok) throw new Error(`media fetch failed for ${asset.assetId}: ${response.status}`);
			file = await spoolResponseToOpfsFile({
				response,
				fileName: `in-${asset.assetId}`,
				contentType: asset.mimeType,
				maxBytes: VED_MAX_MEDIA_BYTES,
				signal: jobAbort.signal,
			});
			spooledInputNames.push(`in-${asset.assetId}`);
			fileByAssetId.set(asset.assetId, file);
		}
		const kind = asset.mimeType.startsWith("video/")
			? "video"
			: asset.mimeType.startsWith("audio/")
				? "audio"
				: "image";
		// Registered url is a same-origin blob: URL of the OPFS File (HIS v9
		// point 8): the protected http URL would be re-fetched by downstream
		// decoders WITHOUT the x-ved-token header and 403. Blob URLs need no
		// token; they read from DISK, not memory, and are revoked by
		// MediaManager.clearProjectMedia on teardown.
		editor.media.registerServerMediaAsset({
			asset: {
				id: ref.id,
				name: asset.name,
				type: kind,
				file,
				url: URL.createObjectURL(file),
				ephemeral: false,
				duration: asset.metadata?.duration,
				width: asset.metadata?.width,
				height: asset.metadata?.height,
			},
		});
	}
	loaded = true;
}

/** OPFS-backed mux target (HIS v10 point 10): the exporter's StreamTarget
 *  seeks+writes each muxed chunk into a spool file, so the encoded output
 *  (up to the 1GiB bound) is DISK-backed; backpressure through the
 *  WritableStream throttles the encoders. */
const OUTPUT_SPOOL_NAME = "ved-output.bin";

function opfsOutputTarget(): Target {
	let writablePromise: Promise<FileSystemWritableFileStream> | null = null;
	const writable = () => {
		writablePromise ??= navigator.storage
			.getDirectory()
			.then((root) => root.getDirectoryHandle("ved-spool", { create: true }))
			.then((dir) => dir.getFileHandle(OUTPUT_SPOOL_NAME, { create: true }))
			.then((handle) => handle.createWritable());
		return writablePromise;
	};
	return new StreamTarget(
		new WritableStream<{ data: Uint8Array; position: number }>({
			async write(chunk) {
				// Position+length cap (HIS v11 area 9): OPFS has no hard
				// quota signal until it fails, so the page enforces the SAME
				// output bound the worker sink enforces - a runaway muxer
				// dies here instead of filling the volume.
				const end = chunk.position + chunk.data.byteLength;
				if (!Number.isSafeInteger(chunk.position) || chunk.position < 0 || !Number.isSafeInteger(end) || end > VED_MAX_OUTPUT_BYTES) {
					throw new Error("render output exceeded the worker output bound");
				}
				const w = await writable();
				await w.seek(chunk.position);
				// Copy into a fresh view: FileSystemWriteChunkType wants
				// ArrayBufferView<ArrayBuffer>, mediabunny types its chunks as
				// Uint8Array<ArrayBufferLike>.
				await w.write(new Uint8Array(chunk.data));
			},
			async close() {
				if (writablePromise) await (await writablePromise).close();
			},
			async abort() {
				if (writablePromise) await (await writablePromise).abort().catch(() => {});
			},
		}),
	);
}

async function readSpooledOutput(): Promise<File> {
	const root = await navigator.storage.getDirectory();
	const dir = await root.getDirectoryHandle("ved-spool", { create: true });
	const handle = await dir.getFileHandle(OUTPUT_SPOOL_NAME);
	const file = await handle.getFile();
	if (file.size === 0) throw new Error("export produced no output bytes");
	// Keep the OPFS entry alive until fetch has read its File snapshot.
	return file;
}

/** Stream the encoded bytes to the job server's bounded /output sink
 *  (review point 4): never a JSON number array through evaluate. */
async function postOutput(buffer: ArrayBuffer): Promise<void> {
	if (!currentOutputUrl) throw new Error("load() must complete before output");
	const res = await fetch(currentOutputUrl, {
		method: "POST",
		headers: { ...tokenHeaders(), "content-type": "application/octet-stream" },
		body: buffer,
	});
	if (!res.ok) throw new Error(`output sink rejected the render: ${res.status}`);
}

async function renderProject(options: ExportOptions): Promise<{
	success: boolean;
	error?: string;
	cancelled?: boolean;
}> {
	if (!loaded) return { success: false, error: "load() must complete before renderProject" };
	const editor = EditorCore.getInstance();
	const result = await editor.renderer.exportProject({
		options,
		onCancel: () => cancelled,
		targetFactory: opfsOutputTarget, // disk-backed; result.buffer is empty by contract
	});
	if (!result.success || !result.buffer) {
		return { success: false, error: result.error ?? "export produced no output", cancelled: result.cancelled };
	}
	try {
		const outputFile = await readSpooledOutput();
		// fetch streams the File body from disk - the output never becomes an
		// in-memory ArrayBuffer on this path.
		const res = await fetch(currentOutputUrl!, {
			method: "POST",
			headers: { ...tokenHeaders(), "content-type": "application/octet-stream" },
			body: outputFile,
			signal: jobAbort.signal,
			// @ts-expect-error chromium streaming upload flag
			duplex: "half",
		});
		if (!res.ok) throw new Error(`output post failed: ${res.status}`);
		await removeOpfsSpoolFile({fileName:OUTPUT_SPOOL_NAME});
	} catch (error) {
		return { success: false, error: error instanceof Error ? error.message : String(error) };
	}
	return { success: true, cancelled: result.cancelled };
}

/** Single frame at an arbitrary time. Mirrors RendererManager.createSnapshot
 *  (scene graph + CanvasRenderer + PNG encode) but explicit-time and
 *  explicit-size, and never touches the interactive playback/renderer state -
 *  the headless page has none. Time converts seconds -> MediaTime ticks via
 *  the SHARED media-time module (review point 5: renderToCanvas's `time` is
 *  MediaTime, as createSnapshot's playback-tick pass-through proves). */
async function renderFrame({
	timeSeconds,
	width,
	height,
}: {
	timeSeconds: number;
	width?: number;
	height?: number;
}): Promise<{ success: boolean; error?: string }> {
	if (!loaded) return { success: false, error: "load() must complete before renderFrame" };
	try {
		const editor = EditorCore.getInstance();
		const tracks = editor.scenes.getActiveScene().tracks;
		const mediaAssets = editor.media.getAssets();
		const activeProject = editor.project.getActive();
		if (!activeProject) return { success: false, error: "No active project" };
		const duration = editor.timeline.getTotalDuration();
		if (duration === 0) return { success: false, error: "Project is empty" };

		const canvasSize = activeProject.settings.canvasSize;
		const w = Math.max(1, Math.round(width ?? canvasSize.width));
		const h = Math.max(1, Math.round(height ?? canvasSize.height));
		// Clamp against the last frame EXACTLY as createSnapshot clamps
		// (getLastFrameTime), after converting into tick space.
		const requested: MediaTime = mediaTimeFromSeconds({ seconds: Math.max(0, timeSeconds) });
		const time: MediaTime = requested > editor.timeline.getLastFrameTime()
			? editor.timeline.getLastFrameTime()
			: requested;

		const scene = buildScene({
			tracks,
			mediaAssets,
			duration,
			canvasSize,
			background: activeProject.settings.background,
		});
		// Scene coordinates use the project canvas. Composite at that size, then
		// renderToCanvas downsamples into the requested inspection target.
		const renderer = new CanvasRenderer({ width: canvasSize.width, height: canvasSize.height, fps: activeProject.settings.fps });
		const target = document.createElement("canvas");
		target.width = w;
		target.height = h;
		await renderer.renderToCanvas({ node: scene, time, targetCanvas: target });

		const blob = await new Promise<Blob | null>((resolve) => target.toBlob((b) => resolve(b), "image/png"));
		if (!blob) return { success: false, error: "PNG encode failed" };
		await postOutput(await blob.arrayBuffer());
		return { success: true };
	} catch (error) {
		return { success: false, error: error instanceof Error ? error.message : "Unknown frame render error" };
	}
}

/** Audio-only composition for the separately gated ASR adapter. Uses the
 * actual final timeline mix (trim/speed/mute/volume/mastering), never a second
 * ffmpeg timeline interpretation. No model/ASR runs inside this page. */
const TRANSCRIPTION_OUTPUT_SPOOL_NAME = "ved-transcription.wav";
let transcriptionInProgress = false;
async function renderTranscriptionAudio({sceneId,maxDurationSeconds,maxBytes}:{sceneId:string;maxDurationSeconds:number;maxBytes:number}):Promise<{success:boolean;byteLength?:number;error?:string}>{
 if(!loaded||!currentOutputUrl)return {success:false,error:"Pinned input must load before audio composition"};
 if(!Number.isFinite(maxDurationSeconds)||maxDurationSeconds<=0||maxDurationSeconds>1800)return {success:false,error:"Unqualified audio duration bound"};
 if(transcriptionInProgress)return {success:false,error:"Transcription audio composition is already running"};
 transcriptionInProgress=true;
 let context:AudioContext|undefined;
 try{
  context=new AudioContext({sampleRate:16000});
  const editor=EditorCore.getInstance();const scene=editor.scenes.getActiveScene();const duration=editor.timeline.getTotalDuration();
  if(scene.id!==sceneId||duration<=0||duration>mediaTimeFromSeconds({seconds:maxDurationSeconds}))throw new Error("Pinned transcription scene/duration mismatch");
  if(context.sampleRate!==16000)throw new Error("Audio context does not support qualified16k output");
  const mixed=await createTimelineAudioBuffer({tracks:scene.tracks,mediaAssets:editor.media.getAssets(),duration,sampleRate:16000,audioContext:context,onCancel:()=>cancelled||jobAbort.signal.aborted});
  if(cancelled||jobAbort.signal.aborted)throw new DOMException("Audio canceled","AbortError");
  // Compare in media-time without inventing a timebase. Silence is bounded
  // by the same scene duration, not an empty/unqualified output shortcut.
  const seconds=duration/mediaTimeFromSeconds({seconds:1});
  const {stream,byteLength}=mono16kWavStream(mixed,{durationSeconds:seconds,maxBytes,signal:jobAbort.signal});
  // Chromium cannot POST a ReadableStream to the worker's HTTP/1 loopback
  // sink. Finish the bounded WAV to OPFS, then POST its disk-backed File,
  // exactly as renderProject does. Keep the entry until fetch is finished.
  const file=await spoolResponseToOpfsFile({response:new Response(stream),fileName:TRANSCRIPTION_OUTPUT_SPOOL_NAME,contentType:"audio/wav",maxBytes:byteLength,signal:jobAbort.signal});
  if(file.size!==byteLength)throw new Error("Transcription PCM spool length mismatch");
  const response=await fetch(currentOutputUrl,{method:"POST",headers:{...tokenHeaders(),"content-type":"audio/wav","x-ved-output-bytes":String(byteLength)},body:file,signal:jobAbort.signal});
  if(!response.ok)throw new Error(`Audio output rejected (${response.status})`);
  return {success:true,byteLength};
 }catch(error){return {success:false,error:error instanceof Error?error.message:"Audio composition failed"};}
 finally{
  await removeOpfsSpoolFile({fileName:TRANSCRIPTION_OUTPUT_SPOOL_NAME});
  try{await context?.close();}finally{transcriptionInProgress=false;}
 }
}

/** Release OPFS input spool files (HIS v11 area 9). Called on cancel AND
 *  after a successful render; the startup sweep covers crashes. */
async function releaseInputSpool(): Promise<void> {
	const names = spooledInputNames.splice(0);
	for (const fileName of names) {
		await removeOpfsSpoolFile({ fileName });
	}
}

// Crash-leftover sweep must complete before load() can create new spool
// files sharing names with leftovers.
const startupSweep = sweepOpfsSpoolLeftovers();

const loadAfterSweep: typeof load = async (payload) => {
	await startupSweep;
	return load(payload);
};

(window as unknown as Record<string, unknown>).__vedRender = {
	ready: true,
	load: loadAfterSweep,
	renderProject,
	renderFrame,
 renderTranscriptionAudio,
	cancel: () => {
		cancelled = true;
		jobAbort.abort();
		void releaseInputSpool();
	},
	releaseInputSpool,
};
