import {installVedTranscriptionHost} from "opencut-core/platform/transcription-host.js";
import {createLocalCaptionController,type LocalCaptionSnapshot} from './video-edit-local-transcription.js';
import {vedPersistence,VedApiError} from 'opencut-core/platform/persistence-client.js';
import type {VedTranscriptionJob,VedTranscriptionLanguage} from "opencut-core/platform/transcription-jobs.js";
import {VedHistorySession} from "opencut-core/platform/history-session.js";
import "../ved-generated/fork.css";
import "./video-edit-node.css";
import { ensureAllBundledFontsReady, ensureDeclaredFontsReady, clearDeclaredFontFaces, setDeclaredFontAcquisition } from "opencut-core/fonts/bundled-fonts.js";
// video-edit-editor.tsx - maximized VED editor shell (AdSurf web side).
//
// Full-screen overlay (media-preview-modal idiom: veil + dialog, Escape to
// close) mounting the opencut-core editor against the node's server entity.
//
// Session lifecycle (HIS v5 review points 2-5):
//   - The session claim happens BEFORE anything mounts: a refused claim
//     renders only an error + plain close that NEVER touches the editor
//     singleton or the other session's save path.
//   - EditorProvider mounts only after the entity adapter is installed and
//     the previous session's save work is drained/disposed (no incidental
//     timing: the adapter-ready gate is explicit state).
//   - Close = editor.save.drain() (awaits in-flight + pending debounce,
//     rejects on failure) -> adapter.flush() (rejects on queued failure) ->
//     dispose/restore -> onClose. A failure NEVER closes silently: conflict
//     surfaces the conflict UI; anything else surfaces a save-error state
//     with explicit retry / discard.
//   - Reload = explicit discard lifecycle: stop the save manager (fences the
//     debounce and requeue), drain/discard the old session, dispose its
//     adapter, then install a fresh one.
//
// SINGLE INSTANCE: EditorCore is a singleton. Opening a second VED editor is
// refused here; the compact node checks this before mounting.
//
// Author packet for HIS integration (2026-11-15). Not compiled against the
// canonical tree.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X, AlertTriangle, RefreshCw, PanelLeft, PanelRight } from "lucide-react";
import { EditorProvider } from "opencut-core/components/providers/editor-provider.js";
import { Toaster } from "opencut-core/components/ui/sonner.js";
import { TooltipProvider } from "opencut-core/components/ui/tooltip.js";
import { ExportButton } from "opencut-core/components/editor/export-button.js";
import { initializeGpuRenderer, isGpuAvailable } from "opencut-core/services/renderer/gpu-renderer.js";
import { loadFontAtlas } from "opencut-core/fonts/google-fonts.js";
import {
	cancelVedRender,
	startVedRender,
	subscribeVedRenderJob,
	vedRenderJobKey,
	type VedRenderHooks,
	type VedRenderJob,
} from "./video-edit-render.js";
import { getTextMeasurementContext } from "opencut-core/text/measure-element.js";
import { applyPendingTextLayout } from "opencut-core/subtitles/apply-pending-text-layout.js";
import type { StorageAdapter, SerializedProject } from "opencut-core/services/storage/types.js";
import { EditorCore } from "opencut-core/core/index.js";
import { storageService } from "opencut-core/services/storage/service.js";
import { createVedMediaPersistenceOverride, type VedMediaPersistenceHandle } from "./video-edit-media-upload.js";
import { createVedSoundFavoritesOverride, resolveVedAccount } from "./video-edit-sound-favorites.js";
import { useSoundsStore } from "opencut-core/sounds/sounds-store.js";
import type { SavedSoundsSessionHandle } from "opencut-core/services/storage/service.js";
import { EntityProjectsAdapter, VedVersionConflictError } from "opencut-core/platform/entity-projects-adapter.js";
import { Timeline } from "opencut-core/timeline/components/index.js";
import { AssetsPanel } from "opencut-core/components/editor/panels/assets/index.js";
import { usePropertiesStore } from "opencut-core/components/editor/panels/properties/stores/properties-store.js";
import { PropertiesPanel } from "opencut-core/components/editor/panels/properties/index.js";
import { PreviewPanel } from "opencut-core/preview/components/index.js";
import { vedProjectKey, type VedProjectRef } from "./video-edit-entity.js";
import { collectVedIntakeSources, intakeVedSources, type VedIntakeSource } from "./video-edit-intake.js";
import { setStarterSoundImporter, loadStarterSoundFile } from "opencut-core/sounds/starter-catalog.js";
import { AddMediaAssetCommand } from "opencut-core/commands/media/add-media-asset.js";
import { InsertElementCommand } from "opencut-core/commands/timeline/element/insert-element.js";
import { BatchCommand } from "opencut-core/commands/batch-command.js";
import { buildElementFromMedia } from "opencut-core/timeline/element-utils.js";
import { mediaTimeFromSeconds } from "opencut-core/platform/time-core.js";


// Single instance, period (3156 blocker 4): a second overlay is refused even
// for the SAME key - two live sessions of one entity would dispatch into
// each other's save queues.
let openSession: string | null = null;
export function isVedEditorSessionOpen(): boolean { return openSession !== null; }
const sessionListeners = new Set<() => void>();
export function subscribeVedEditorSession(listener: () => void): () => void {
 sessionListeners.add(listener); return () => { sessionListeners.delete(listener); };
}
// Teardown chain: session N fully drains + disposes before session N+1 sets up.
let vedSessionChain: Promise<void> = Promise.resolve();
// Unique session token (HIS v7 blocker 5): every async stage of setup AND
// teardown compare-guards against the live token, so a cancelled or
// superseded session can never touch the singleton's globals.
let vedLiveSessionToken = 0;
export function claimVedEditorSession(key: string): boolean {
	if (openSession) return false;
	openSession = key;
	return true;
}
export function releaseVedEditorSession(key: string): void {
	if (openSession === key) { openSession = null; for (const listener of sessionListeners) listener(); }
}

// Client mirror of the server's isCompleteFontNoticeArtifact schema check
// (HIS v20 integrated finding 1): the open-time migration must re-acquire
// OWNED faces whose persisted notice is a legacy/truncated value, not only
// faces without a contentId. Digest is bound to the pin's sha256; the
// server's predicate is the authority at save/render/copy/publish.
const COMPLETE_NOTICE_HEADER_RE = /^Font: [^\n]+\nAcquired content SHA-256: ([0-9a-f]{64})\nOriginal font bytes are distributed unchanged\.\nLicense: (OFL-1\.1|Apache-2\.0|UFL-1\.0)\nSource: https:\/\/fonts\.gstatic\.com\/[^\n]+\nGoogle Fonts revision: [0-9a-f]{40}\nDirectory: (?:ofl|apache|ufl)\/[^\n]+$/;
function isCompletePersistedNotice(license: unknown, sha256: unknown): boolean {
	if (typeof license !== "string" || typeof sha256 !== "string") return false;
	const headerEnd = license.indexOf("\n\n");
	const m = COMPLETE_NOTICE_HEADER_RE.exec(headerEnd === -1 ? license : license.slice(0, headerEnd));
	return !!m && m[1] === sha256 && license.includes(`\n\n===== ${m[2]}.txt =====\n`);
}

export function VideoEditEditor({
	reference,
	fetchFn,
	apiBase,
	intakeSources = [],
	onClose,
	renderHooks,
}: {
	reference: VedProjectRef;
	fetchFn: typeof fetch;
	apiBase: string;
	intakeSources?: VedIntakeSource[]; // wired media inputs (compact node derives via collectVedIntakeSources)
	onClose: () => void;
	/** Node-owned render lifecycle hooks (HIS v14 arch C). The shell flushes
	 *  the document, then queues through the keyed node-owned store. */
	renderHooks?: VedRenderHooks;
}) {
	const { t } = useTranslation();
	const key = vedProjectKey(reference);
	// Claim BEFORE any singleton subtree can mount (HIS v5 review point 4).
	const [claimed] = useState(() => claimVedEditorSession(key));
	const [ready, setReady] = useState(false);
	const [conflict, setConflict] = useState<number | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [historyBlocked, setHistoryBlocked] = useState(false);
 const historySessionRef = useRef<VedHistorySession | null>(null);
 const [closing, setClosing] = useState(false); // close-drain UI admission freeze (HIS arch A rev3)
	const closingRef = useRef(false); // command/admission freeze read by gates (HIS v15)
	// SETUP errors (project load / intake / pending-layout) are NOT save
	// failures (HIS v10 point 4): their retry must RERUN setup, not flush a
	// save manager that has nothing to do with the failure.
	const [setupError, setSetupError] = useState<string | null>(null);
	const [reloadNonce, setReloadNonce] = useState(0);
	const adapterRef = useRef<EntityProjectsAdapter | null>(null);
	const mediaOverrideRef = useRef<VedMediaPersistenceHandle | null>(null);
	const soundFavoritesHandleRef = useRef<SavedSoundsSessionHandle | null>(null);
	// Server render state (HIS v14 arch C): the job record is owned by the
	// node-keyed module store; the overlay only subscribes. Config parity
	// with the export contract: format/quality/includeAudio are user choices
	// (server sets mp4|webm + low|medium|high); fps stays the document's.
	const [renderJob, setRenderJob] = useState<VedRenderJob | null>(null);
	const [renderConfigOpen, setRenderConfigOpen] = useState(false);
	const [renderFormat, setRenderFormat] = useState<"mp4" | "webm">("mp4");
	const [renderQuality, setRenderQuality] = useState<"low" | "medium" | "high">("medium");
	const [renderIncludeAudio, setRenderIncludeAudio] = useState(true);
	const [renderFlushError, setRenderFlushError] = useState<string | null>(null);
	const renderJobKey = vedRenderJobKey(reference);
	useEffect(
		() => subscribeVedRenderJob(renderJobKey, (job) => setRenderJob(job.jobId ? job : null)),
		[renderJobKey],
	);
	const renderLive = renderJob !== null && (renderJob.status === "queued" || renderJob.status === "running" || renderJob.status === "cancel_requested");
	const handleRenderToOutput = async () => {
		if (!renderHooks || renderLive) return;
		const editor = EditorCore.getInstance();
		setRenderFlushError(null);
		try {
			// The server renders the SAVED document: drain uploads + flush the
			// save queue first, same order as the close path. A failed import
			// REJECTS the drain (HIS arch A) and blocks the render honestly.
			await mediaOverrideRef.current?.drain();
			await editor.save.drain();
			await adapterRef.current?.flush();
		} catch (e) {
			setRenderFlushError(e instanceof Error ? e.message : t("保存を完了できませんでした。再試行してください。"));
			return;
		}
		await startVedRender({
			reference,
			params: { format: renderFormat, quality: renderQuality, includeAudio: renderIncludeAudio },
			hooks: renderHooks,
		});
	};

	// SESSION COORDINATOR (HIS v6 blockers 5/6, v7 blocker 5): React cleanup
	// cannot await, so teardown is chained module-level: session N's
	// drain+dispose ALWAYS completes before session N+1's setup begins.
	// A unique token guards EVERY async stage - a cancelled setup returns
	// before installing anything, and its cleanup then touches nothing
	// (cleanup only tears down what THIS session actually installed).
	// ready drops synchronously during render on a key/nonce change (below),
	// never via a lagging effect.
	const [renderSession, setRenderSession] = useState(() => ({ key, nonce: reloadNonce }));
	if (renderSession.key !== key || renderSession.nonce !== reloadNonce) {
		// React-sanctioned synchronous transition during render: the provider
		// below remounts under the new key WITHOUT a stale ready=true frame.
		setRenderSession({ key, nonce: reloadNonce });
		setReady(false);
	}
	useEffect(() => {
		if (!claimed) return;
		let cancelled = false;
		let restoringHistory = false;
		let installed = false; // set only after this session owns the globals
		let unregisterTranscription:(()=>void)|null=null;
		let unregisterStarterImporter: (() => void) | null = null;
		let unregisterImportBarrier: (() => void) | null = null; // this session's serialize barrier (HIS arch A)
		const token = ++vedLiveSessionToken;
		const alive = () => !cancelled && token === vedLiveSessionToken;
		const adapter = new EntityProjectsAdapter({ apiBase, fetchFn }, reference, key);
		const onConflict = (e: Event) => {
			const detail = (e as CustomEvent<{ key?: string; sessionId?: string; currentVersion?: number }>).detail;
			if (detail?.key === key && detail?.sessionId === adapter.sessionId) {
				setConflict(detail.currentVersion ?? null);
			}
		};
		void (async () => {
			await vedSessionChain; // previous session FULLY drained + disposed
			if (!alive()) return;
			// Ownership starts BEFORE the first global mutation (HIS v16 group
			// 7): every stage below installs globals (faces, adapters, gates,
			// barriers), so a failure or early return at ANY of them must meet
			// an owning cleanup. The previous late installed=true let partial
			// setups leak registered faces, a stale serialize barrier and a
			// live acquisition hook into the next session. The teardown chain
			// is null-safe at every handle, so owning early is safe.
			installed = true;
			const editor = EditorCore.getInstance();
			editor.project.cancelLoads(); // stale async loads never mutate this session
			await editor.save.reset(); // async: settles any inherited in-flight save first (HIS v10 point 4)
			adapterRef.current = adapter;
			// Session-scoped declarations (HIS v16 group 1 ordering): the
			// registry is cleared BEFORE this session preloads/registers its
			// pinned faces - the previous order (preload, then clear) wiped
			// the very faces and tracking the session had just established.
			clearDeclaredFontFaces();
			// Server-owned declared-font acquisition (HIS arch B): a family beyond
			// the bundled set is acquired by the SERVER into this user's owned
			// contents; the document pins contentId + digest and every surface
			// (this session included) registers THE OWNED bytes, never a parallel
			// provider fetch. Installed BEFORE the preload so the legacy
			// migration below can use the same closure.
			const resolveDeclaredAssetUrl = (u: string) => (u.startsWith("/") ? `${apiBase}${u}` : u);
			const acquireDeclaredFace = async ({ family, weight, style }: { family: string; weight: number; style: "normal" | "italic" }) => {
				const res = await fetchFn(`${apiBase}/api/studio/workflows/${reference.workflowId}/video-edit/${encodeURIComponent(reference.nodeId)}/fonts`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ family, weight, style }),
				});
				if (!res.ok) throw new Error(`font acquisition failed (${res.status})`);
				const dto = await res.json();
				return {
					family: dto.family,
					weight: dto.weight,
					style: dto.style,
					assets: (dto.assets ?? []).map((a: any) => ({
						// Persist the server's RELATIVE owned-route path
						// (environment-independent identity); the fetch URL
						// is generated per surface via assetUrlFor below.
						url: a.url,
						sha256: a.sha256,
						contentId: a.contentId,
						subset: a.subset,
						...(a.unicodeRange ? { unicodeRange: a.unicodeRange } : {}),
					})),
					// Notice artifact travels with the face: every subset asset of
					// one acquisition carries the same verified license text, so
					// the first non-null one is the face's applicable terms.
					...(dto.assets?.find?.((a: any) => typeof a.license === "string" && a.license.length > 0)
						? { license: dto.assets.find((a: any) => typeof a.license === "string" && a.license.length > 0).license }
						: {}),
				};
			};
			setDeclaredFontAcquisition({
				assetUrlFor: resolveDeclaredAssetUrl,
				acquire: acquireDeclaredFace,
			});
			// Prime + register the document's declared fonts BEFORE any
			// hydration/layout path (HIS v14 closeout): pending captions are
			// measured during loadProject's applyPendingTextLayout, so the pinned
			// faces must already be registered. Failure is sticky here, never a
			// substituted measurement.
			try {
				await adapter.prepare();
				if (!alive()) return;
				const persistedFaces = adapter.getDeclaredFaces();
				// A face is render-ready only when every asset is owned content
				// AND carries a complete server-qualified notice artifact (HIS v20
				// finding 1): an owned pin whose row still holds a legacy/truncated
				// notice is re-acquired below exactly like a provider-URL pin - the
				// server dedup migrates the row's artifact under owner locks.
				const isRenderReadyFace = (f: (typeof persistedFaces)[number]) =>
					Array.isArray(f.assets) && f.assets.length > 0 &&
					f.assets.every((a) => a.contentId) &&
					f.assets.every((a) => isCompletePersistedNotice((a as { license?: unknown }).license, (a as { sha256?: unknown }).sha256));
				const ownedFaces = persistedFaces.filter(isRenderReadyFace);
				const legacyFaces = persistedFaces.filter((f) => !isRenderReadyFace(f));
				await ensureDeclaredFontsReady({
					faces: ownedFaces,
					source: { assetUrlFor: (_fi, ai, face) => resolveDeclaredAssetUrl(face.assets[ai]?.url ?? "") },
				});
				if (!alive()) return;
				// EXPLICIT legacy migration (HIS v16 group 5 + v20 finding 1):
				// provider-URL declarations render in this editor but the worker
				// refuses them, and owned pins with a legacy/incomplete notice
				// fail the server's complete-artifact gate, so both are re-pinned
				// onto SERVER-OWNED content at open - the acquired faces override
				// the legacy entries in the session registry and the NEXT SAVE
				// persists the owned pins + migrated notices. A family the server
				// cannot acquire is a sticky load failure naming the family, never
				// a silent edit-but-cannot-render state.
				for (const legacy of legacyFaces) {
					let acquired;
					try {
						acquired = await acquireDeclaredFace({ family: legacy.family, weight: legacy.weight, style: legacy.style });
					} catch {
						throw new Error(`declared font cannot be re-acquired as owned content: ${legacy.style} ${legacy.weight} "${legacy.family}"`);
					}
					if (!alive()) return;
					await ensureDeclaredFontsReady({
						faces: [acquired],
						source: { assetUrlFor: (_fi, ai, face) => resolveDeclaredAssetUrl(face.assets[ai]?.url ?? "") },
					});
					if (!alive()) return;
				}
			} catch (e) {
				console.error("VED declared-font registration failed", e);
				if (alive()) setSetupError(t("編集プロジェクトを読み込めませんでした。再試行するか、破棄して閉じてください。"));
				return;
			}
			// Font-aware layout pass (HIS v9 subtitle parity): server/MCP-imported
			// captions carry a layout.pending marker (the renderer does not wrap
			// at draw time). The FIRST font-capable open converges them with the
			// same helpers a UI import uses; the atlas MUST be loaded before
			// measuring. The laid-out params enter the editor state at load and
			// remain a session-only projection. Both logical capture and autosave
			// restore unchanged caption params to their durable pending form; only
			// a real caption-param action commits resolution, without phantom edits.
			const layoutAdapter: StorageAdapter<SerializedProject> = {
				get: async (k) => {
					const project = await adapter.get(k);
					if (project && alive()) {
                        if(restoringHistory){
                            clearDeclaredFontFaces();
                            await ensureDeclaredFontsReady({faces:adapter.getDeclaredFaces(),source:{assetUrlFor:(_fi,ai,face)=>resolveDeclaredAssetUrl(face.assets[ai]?.url ?? "")}});
                            if(!alive()) throw new Error("History restore was disposed");
                        }
						// FAIL CLOSED (HIS v10 points 2-3): the pass confirms real
						// font readiness and THROWS with markers intact when it
						// cannot measure with the actual faces. Letting the doc
						// load anyway would silently render/export unwrapped or
						// fallback-measured captions - so a layout failure is a
						// LOAD failure (setup error, not-ready, retry = reload),
						// never a degraded ready state.
						await adapter.resolvePendingTextLayout(project, () => applyPendingTextLayout({
							scenes: project.scenes,
							canvasSize: project.settings.canvasSize,
							ctx: getTextMeasurementContext(),
						}));
						// Liveness AFTER the slow font/layout await (HIS v10 point 4):
						// a torn-down session never hands its project to the editor.
						if (!alive()) throw new Error("VED session disposed during font/layout readiness");
					}
					return project;
				},
				getAll: () => adapter.getAll(),
				set: (args) => adapter.set(args),
				remove: (k) => adapter.remove(k),
				list: () => adapter.list(),
				clear: () => adapter.clear(),
			};
			storageService.setProjectsAdapter(layoutAdapter);
			// Durable local-media imports (HIS scope: the media-bin picker and
			// file drops bind OWNED AdSurf assets like wired intake; nothing
			// persists browser-only).
			const mediaOverride = createVedMediaPersistenceOverride({
				apiBase,
				fetchFn,
				workflowId: reference.workflowId,
				adapter,
				seedBindings: adapter.getMediaAssets(), // undo restores EXISTING bindings (HIS v14 area 4)
			});
			mediaOverrideRef.current = mediaOverride;
			storageService.setMediaPersistenceOverride({ override: mediaOverride });
			// Account-scoped sound favorites (issue #5 parity): the Saved sounds
			// tab / heart toggles / Clear all persist per account on the server
			// (MCP parity). The sticky backend requirement means favorites NEVER
			// fall back to this browser's local collection in AdSurf - absent a
			// live session they are explicitly unavailable. An identity failure
			// leaves favorites unavailable without blocking editor open.
			storageService.requireSavedSoundsBackend();
			try {
				const hostCfg = { apiBase, fetchFn };
				const account = await resolveVedAccount(hostCfg);
				if (!alive()) throw new Error("VED session disposed during sound favorites setup");
				const override = createVedSoundFavoritesOverride({ ...hostCfg, accountId: account.accountId });
				soundFavoritesHandleRef.current = storageService.acquireSavedSoundsSession({
					override,
					accountId: account.accountId,
					accountLabel: account.accountLabel,
				});
				useSoundsStore.getState().beginSavedSoundsSession({
					accountId: account.accountId,
					accountLabel: account.accountLabel,
				});
			} catch (error) {
				console.error("Sound favorites account session unavailable:", error);
			}
            unregisterStarterImporter = setStarterSoundImporter(async (item) => {
              const admit = () => alive() && !closingRef.current && !mediaOverride.isDisposed() && !adapter.isDisposed();
              if (!admit()) throw new Error("Sound import session is unavailable");
              const project = editor.project.getActiveOrNull();
              if (!project || project.metadata.id !== key) throw new Error("Sound import project changed");
              const file = await loadStarterSoundFile(item);
              if (!admit() || editor.project.getActiveOrNull()?.metadata.id !== key) return false;
              const add = new AddMediaAssetCommand({ projectId: key, asset: { file, name: item.name, type: "audio", duration: item.durationSeconds, url: URL.createObjectURL(file) } });
              const element = buildElementFromMedia({ mediaId: add.getAssetId(), mediaType: "audio", name: item.name, duration: mediaTimeFromSeconds({ seconds: item.durationSeconds }), startTime: editor.playback.getCurrentTime() });
              // One undo entry. Existing upload override owns persistence and
              // failed-upload rollback removes every element using this ID.
              editor.command.execute({ command: new BatchCommand([add, new InsertElementCommand({element, placement: {mode: "auto", trackType: "audio"}})]) });
              await mediaOverride.drain();
              return admit() && editor.media.getAssets().some(asset => asset.id === add.getAssetId());
            });

			// Session gates (HIS v15): the media manager's post-save ratchet
			// and the command manager's execute/undo/redo all check THIS
			// session's liveness + closing state, not membership/UI inertness.
			editor.media.setSessionGate({ gate: () => alive() && !closingRef.current });
			editor.media.setSessionOwnershipGate({ gate: () => alive() && !mediaOverride.isDisposed() && !adapter.isDisposed() });
			editor.command.setSessionFreeze({ freeze: () => alive() && !closingRef.current });
			// Import barrier (HIS arch A): every save - autosave, flush, close -
			// awaits pending import transactions BEFORE serializing, so the
			// persisted document never references unbound media. Covers paste
			// BatchCommand imports too: they share this override's queue.
			unregisterImportBarrier = editor.save.registerSerializeBarrier(async () => {await mediaOverride.drain();await historySessionRef.current?.flush();});
			window.addEventListener("ved-version-conflict", onConflict);
			if (!alive()) return;
			// HYDRATE FIRST, intake second (HIS v7 blocker 6): the provider is
			// mounted with skipInitialLoad, so THIS coordinator owns the only
			// loadProject of the session; intake merges the authoritative media
			// map after it, and nothing later can wipe registered server media.
			// GPU/font init mirrors what EditorProvider's own load path did.
			try {
				await ensureAllBundledFontsReady();
				await initializeGpuRenderer();
				if (!alive()) return; // liveness after the SLOW GPU init, before load (HIS v8 blocker 7)
				editor.renderer.setDegraded(!isGpuAvailable());
				await editor.project.loadProject({ id: key });
			} catch (e) {
				console.error("VED project load failed", e);
				if (alive()) setSetupError(t("編集プロジェクトを読み込めませんでした。再試行するか、破棄して閉じてください。"));
				return;
			}
			if (!alive()) return;
			// Media intake (REAL wiring): wired node inputs are fetched through
			// the media proxy, registered in the fork media store in memory,
			// and bound into the document's mediaAssets map via the adapter.
			if (intakeSources.length) {
				try {
					await intakeVedSources({ sources: intakeSources, workflowId: reference.workflowId, adapter, editor, fetchFn, alive }); // cancellation between registrations (HIS v8 blocker 7)
					// Re-seed the undo-restore cache AFTER wired intake (HIS arch A):
					// intake-added bindings were not in the primed document at
					// override creation; a later remove+undo restores them as
					// existing bindings, never a re-upload.
					mediaOverride.seed(adapter.getMediaAssets());
				} catch (e) {
					console.error("VED media intake failed", e);
					// The error is STICKY (HIS v7 blocker 6): setup stops here;
					// ready never sets, and nothing clears it but an explicit
					// retry (reload) or discard (close).
					if (alive()) setSetupError(t("接続されたメディアを読み込めませんでした。再試行するか、破棄して閉じてください。"));
					return;
				}
			}
			if (!alive()) return;
			void loadFontAtlas(); // warm the text atlas; failure is non-fatal (provider idiom)
			const historySession = new VedHistorySession({
                editor, adapter, settleMedia:()=>mediaOverride.drain(),
                restore:async()=>{
                    restoringHistory=true;
                    try {
                        await editor.project.loadProject({id:key});
                        if(!alive()) throw new Error("History restore was disposed");
                        const sources=collectVedIntakeSources({graph:{nodes:[],edges:[]},nodeId:reference.nodeId,uploadAssets:{},documentRefs:adapter.getMediaAssets(),resolvedMedia:adapter.getResolvedMedia()});
                        await intakeVedSources({sources,workflowId:reference.workflowId,adapter,editor,fetchFn,alive});
                        mediaOverride.seed(adapter.getMediaAssets());
                    } finally {restoringHistory=false;}
                },
                isLive:()=>alive(), isAdmitted:()=>!closingRef.current,
                onState:(blocked)=>{if(alive())setHistoryBlocked(blocked);},
                onError:(error)=>{if(alive())setSaveError(error instanceof Error ? error.message : t("保存を完了できませんでした。再試行してください。"));},
            });
            historySessionRef.current=historySession;
            editor.command.setSharedHistory(historySession);
            const transcriptionBase=`${apiBase}/api/studio/workflows/${reference.workflowId}/video-edit/${encodeURIComponent(reference.nodeId)}/transcription`;
            const transcriptionRequest=async<T,>(path:string,body?:unknown):Promise<T>=>{
                if(!alive())throw new Error("Editor session closed");
                const response=await fetchFn(transcriptionBase+path,body===undefined?{}:{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
                const value=await response.json();
                if(!response.ok){const error=new Error(t(value?.error?.message??value?.message??"字幕生成に失敗しました"));(error as Error&{safeNoMutation:boolean}).safeNoMutation=response.status>=400&&response.status<500;throw error;}
                if(!alive())throw new Error("Editor session closed; transcription result remains available when reopened");
                return value;
            };
            let startAttempt:{requestId:string;expectedVersion:number;expectedEditRevision:string;sceneId:string;language:VedTranscriptionLanguage}|null=null;
            const localClient=vedPersistence({apiBase,fetchFn});
            const localSnapshot=():LocalCaptionSnapshot=>{const state=adapter.historyState();return {...adapter.savedRevision(),sessionId:adapter.sessionId,historyHead:state.historyHead,historyCursor:state.historyCursor};};
            const staleLocal=()=>{const error=new Error('local_caption_stale');(error as Error&{safeNoMutation:boolean}).safeNoMutation=true;return error;};
            const sameSnapshot=(a:LocalCaptionSnapshot,b:LocalCaptionSnapshot)=>a.sessionId===b.sessionId&&a.version===b.version&&a.editRevision===b.editRevision&&a.sceneId===b.sceneId&&a.historyHead===b.historyHead&&a.historyCursor===b.historyCursor;
            const localController=createLocalCaptionController({
                alive:()=>alive()&&!closingRef.current&&!adapter.isDisposed(),
                capture:run=>historySession.remoteAction(async()=>{const snapshot=localSnapshot();return run({editor,snapshot});},false,false),
                apply:async(snapshot,content)=>{await historySession.remoteAction(async()=>{
                    if(!sameSnapshot(snapshot,localSnapshot()))throw staleLocal();
                    const current=await localClient.load(reference);
                    if(!alive()||closingRef.current||!sameSnapshot(snapshot,localSnapshot())||current.version!==snapshot.version||current.editRevision!==snapshot.editRevision||(current.document as {currentSceneId?:string}).currentSceneId!==snapshot.sceneId)throw staleLocal();
                    // Ordinary canonical subtitle op. The server derives its one
                    // history action; an empty client fragment envelope is invalid.
                    try{await localClient.applyOps(reference,[{op:'subtitle.import',content,format:'srt'}],snapshot.version,undefined,undefined,snapshot.historyHead);}
                    catch(error){if (error instanceof VedVersionConflictError) throw staleLocal();if(error instanceof VedApiError&&error.status>=400&&error.status<500)(error as VedApiError&{safeNoMutation:boolean}).safeNoMutation=true;throw error;}
                },true,false);},
            });
            const unregisterHost=installVedTranscriptionHost({
                local:localController,
                list:async()=>(await transcriptionRequest<{jobs:VedTranscriptionJob[]}>("")).jobs,
                start:language=>historySession.remoteAction(async()=>{
                    const saved=adapter.savedRevision();
                    if(!startAttempt || startAttempt.language!==language || startAttempt.expectedVersion!==saved.version)startAttempt={requestId:crypto.randomUUID(),expectedVersion:saved.version,expectedEditRevision:saved.editRevision,sceneId:saved.sceneId,language};
                    const result=await transcriptionRequest<VedTranscriptionJob>("",startAttempt);startAttempt=null;return result;
                },false),
                cancel:jobId=>transcriptionRequest<VedTranscriptionJob>(`/${jobId}/cancel`,{}),
                discard:jobId=>transcriptionRequest<VedTranscriptionJob>(`/${jobId}/discard`,{}),
                apply:async jobId=>{await historySession.remoteAction(()=>transcriptionRequest(`/${jobId}/apply`,{expectedVersion:adapter.currentVersion(),expectedHistoryHead:adapter.historyState().historyHead}),true);},
            });
            unregisterTranscription=()=>{localController.dispose();unregisterHost();};

            setHistoryBlocked(false);
			editor.save.start();
			setSetupError(null); // cleared only AFTER a successful intake+setup (HIS v7 blocker 6), never to mask a failure
			setSaveError(null);
			setReady(true);
		})();
		return () => {
			cancelled = true;
            unregisterTranscription?.();unregisterTranscription=null;
			if (vedLiveSessionToken === token) vedLiveSessionToken++; // invalidate every in-flight stage
			if (!installed) {
				// Setup never took ownership: do NOT stop/drain/dispose the
				// globals - a previous session's cleanup may still own them.
				return;
			}
			const editor = EditorCore.getInstance();
            historySessionRef.current?.dispose();
            historySessionRef.current=null;
            editor.command.setSharedHistory(null);
			editor.save.stop(); // sync fence: no new dirty/timer from this session
			editor.project.cancelLoads();
			window.removeEventListener("ved-version-conflict", onConflict);
			// Dispose fences FIRST, synchronously AT CLEANUP ENTRY (HIS v16
			// group 7): from this instant - not from whenever the chained
			// teardown runs - no late upload binds, no queued save writes,
			// and no serialize barrier fires for this session. The chain
			// below only SETTLES work already in flight; the dispose calls
			// there are idempotent repeats.
			unregisterStarterImporter?.();
			unregisterStarterImporter = null;
			mediaOverrideRef.current?.dispose();
			adapter.dispose();
			unregisterImportBarrier?.();
			unregisterImportBarrier = null;
			// Chain AFTER the previous teardown: cleanups never overlap.
			vedSessionChain = vedSessionChain.then(async () => {
				mediaOverrideRef.current?.dispose();
				adapter.dispose();
				// Reload/unmount is the EXPLICIT DISCARD lifecycle (file header):
				// no drain and no flush - both SAVE pending edits, which would
				// contradict the discard. reset() awaits the in-flight save's
				// settle (a mid-write save completes or fences on the disposed
				// adapter) and fences its completion from the next session.
				await editor.save.reset().catch(() => {});
				// In-flight uploads settle before unregistration; their late
				// successes drop on the disposed fences above (HIS v13 area 3).
				await mediaOverrideRef.current?.drain().catch(() => {});
				if (adapterRef.current === adapter) adapterRef.current = null;
				mediaOverrideRef.current = null;
				clearDeclaredFontFaces(); // the session's registry dies with it
				setDeclaredFontAcquisition(null); // and so does the acquisition hook
				editor.media.setSessionGate({ gate: null });
				editor.media.setSessionOwnershipGate({ gate: null });
				editor.command.setSessionFreeze({ freeze: null });
				storageService.setMediaPersistenceOverride({ override: null });
				// Handle-checked release: never nulls a NEWER session's override.
				if (soundFavoritesHandleRef.current) {
					storageService.releaseSavedSoundsSession(soundFavoritesHandleRef.current);
					soundFavoritesHandleRef.current = null;
				}
				useSoundsStore.getState().endSavedSoundsSession();
				storageService.setProjectsAdapter(null);
			});
		};
	}, [claimed, key, reloadNonce]);

	// Release the claim only on final unmount.
	useEffect(() => {
		if (!claimed) return;
		return () => releaseVedEditorSession(key);
	}, [claimed, key]);

	// Close (HIS v5 review point 2): a REAL awaited drain - in-flight save,
	// pending debounce, adapter queue - then teardown. Nothing closes on a
	// failed save unless the user explicitly discards.
	// Explicit retry (HIS v9 point 3): retry the FAILED SAVE IN PLACE -
	// re-arm the save manager and force a flush of the pending edits. NO
	// reload nonce bump: reloading from the server would LOSE the unsaved
	// edits this button exists to keep.
	const retrySave = useCallback(() => {
		const editor = EditorCore.getInstance();
		setSaveError(null);
		editor.save.start();
		void editor.save.flush().catch((e) => {
			console.error("VED save retry failed", e);
			setSaveError(t("保存を完了できませんでした。再試行するか、変更を破棄して閉じてください。"));
		});
	}, [t]);
	// Setup retry RERUNS setup (HIS v10 point 4): same lifecycle as the
	// conflict reload - a save flush can never fix a failed load/intake.
	const retrySetup = useCallback(() => {
		setSetupError(null);
		setReloadNonce((n) => n + 1);
	}, []);
	// Explicit discard (HIS v8 blocker 7) - the actual NO-SAVE path, grounded
	// in SaveManager's real API (inspected: stop() fences the debounce, the
	// timer and every requeue; reset() clears the pending flag and in-flight
	// bookkeeping WITHOUT saving). No flush and no drain: both SAVE, which
	// would contradict the discard. The unsaved edit is intentionally lost.
	// Dismiss a FAILED IMPORT record and continue (HIS arch A rev2): the
	// command layer already rolled the failed import out of the document
	// (asset + orphaned timeline elements + FPS restore), so this clears
	// only the failure bookkeeping that would otherwise poison every later
	// save. Retry of the import itself means re-importing the file.
	const dismissFailedImports = useCallback(() => {
		mediaOverrideRef.current?.dismissFailures();
		setSaveError(null);
		const editor = EditorCore.getInstance();
		editor.save.start();
		void editor.save.flush().catch((e) => {
			console.error("VED save after import-dismiss failed", e);
			setSaveError(t("保存を完了できませんでした。再試行するか、変更を破棄して閉じてください。"));
		});
	}, [t]);
	const discardAndClose = useCallback(() => {
		const editor = EditorCore.getInstance();
		editor.save.stop();
		// reset() is async (settles the in-flight save before clearing); the
		// adapter stays alive until that settle so a late write still lands on
		// a live session, then everything tears down and closes.
		void (async () => {
			// Dispose fences FIRST, synchronously, before any await (HIS arch
			// A): the awaits below only settle work already in flight.
			mediaOverrideRef.current?.dispose();
			adapterRef.current?.dispose();
			await editor.save.reset().catch(() => {});
			await mediaOverrideRef.current?.drain().catch(() => {});
			onClose();
		})();
	}, [onClose]);
	const closeAfterFlush = useCallback(async () => {
		// Stop FIRST (HIS v6 blocker 6): no edits may be queued while the
		// close drain runs. A failed close re-arms the session for retry.
		const editor = EditorCore.getInstance();
		const adapter = adapterRef.current;
		editor.save.stop();
		// Admission freezes (HIS arch A + rev2): NEW imports AND new timeline
		// edit saves reject from this instant; the drains below settle the
		// in-flight ones onto a STABLE serialized snapshot. Both freezes are
		// lifted on the retry path.
		mediaOverrideRef.current?.beginClose();
		// UI admission freeze (HIS arch A rev3): the canvas and panels stop
		// accepting edits from this instant, so nothing mutates in memory
		// during the close drains below. Edits already made are IN the
		// snapshot the drains serialize - nothing is silently lost.
		closingRef.current = true;
		setClosing(true);
		try {
			// Drain in-flight uploads BEFORE the final document flush (HIS v13
			// area 3): their mediaAssets bindings must be part of the saved doc.
			await mediaOverrideRef.current?.drain();
			// Final snapshot serialize. The adapter's set() must STILL be open
			// here - this close-owned save IS the snapshot. After save.stop()
			// above, SaveManager is the only set() caller, so the freeze comes
			// AFTER this drain, not before it (HIS arch A rev3 ordering).
			await editor.save.drain();
			// NOW freeze the adapter: no save can ever be admitted again by
			// this session; flush() below just confirms the queue is empty.
			adapter?.beginClose();
			await adapter?.flush();
		} catch (e) {
			if (e instanceof VedVersionConflictError) return; // conflict UI is already up via the session event
			console.error("VED editor close flush failed", e);
			setSaveError(t("保存を完了できませんでした。再試行するか、変更を破棄して閉じてください。"));
			mediaOverrideRef.current?.cancelClose(); // re-armed session admits imports again
			adapterRef.current?.cancelClose();
			closingRef.current = false;
			setClosing(false); // UI admits edits again
			editor.save.start(); // retry path: re-arm this session
			return; // never close silently on a failed save
		}
		onClose();
	}, [onClose, t]);

	// Escape closes (same idiom as the media preview modal).
	useEffect(() => {
		if (!claimed) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") void closeAfterFlush();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [claimed, closeAfterFlush]);

	const reload = useCallback(() => {
		setConflict(null);
		setSaveError(null);
		setReloadNonce((n) => n + 1);
	}, []);

	// Small-screen panel toggles (HIS v12 area 4): on narrow viewports the
	// side panels become overlays the user opens explicitly; on wide
	// viewports the buttons are hidden by CSS and both panels stay inline.
	const [assetsOpen, setAssetsOpen] = useState(false);
	const [propertiesOpen, setPropertiesOpen] = useState(false);
 const assetsOpenRequest = usePropertiesStore((s) => s.assetsOpenRequest);
 const seenAssetsRequest = useRef(assetsOpenRequest);
 useEffect(() => { if (assetsOpenRequest !== seenAssetsRequest.current) { seenAssetsRequest.current = assetsOpenRequest; setAssetsOpen(true); setPropertiesOpen(false); } }, [assetsOpenRequest]);
 const inspectorOpenRequest = usePropertiesStore((s) => s.openRequest);
 const seenInspectorRequest = useRef(inspectorOpenRequest);
 useEffect(() => {
   if (inspectorOpenRequest !== seenInspectorRequest.current) { seenInspectorRequest.current = inspectorOpenRequest; setPropertiesOpen(true); setAssetsOpen(false); }
 }, [inspectorOpenRequest]);

	if (!claimed) {
		// Refused claim: close ONLY this overlay; never touch the singleton or
		// the active session's save path (HIS v5 review point 4).
		return (
			<div className="veil" role="dialog" aria-modal="true">
				<div className="ved-editor-error">
					<AlertTriangle size={16} />
					<p>{t("別の動画編集エディターが開かれています。")}</p>
					<button type="button" onClick={onClose}>{t("閉じる")}</button>
				</div>
			</div>
		);
	}

	return (
		<div className="veil ved-editor-veil" role="dialog" aria-modal="true" aria-label={t("動画編集")}>
			<div className="ved-editor-shell">
				<header className="ved-editor-header">
					<button type="button" className="ved-editor-paneltoggle nodrag" aria-label={t("パネル")} aria-pressed={assetsOpen} onClick={() => { setAssetsOpen((v) => !v); setPropertiesOpen(false); }}>
						<PanelLeft size={16} />
					</button>
					<span className="ved-editor-title">{t("動画編集")}</span>
					{conflict !== null && (
						<div className="ved-editor-conflict" role="alert">
							<span>{t("他の場所で編集が行われました。最新の状態を読み込み直してください。")}</span>
							<button type="button" onClick={reload}>
								<RefreshCw size={12} /> {t("再読み込み")}
							</button>
						</div>
					)}
					{setupError !== null && conflict === null && (
						<div className="ved-editor-conflict" role="alert">
							<span>{setupError}</span>
							<button type="button" onClick={retrySetup}>{t("再試行")}</button>
							<button type="button" onClick={discardAndClose}>{t("破棄して閉じる")}</button>
						</div>
					)}
					{saveError !== null && conflict === null && setupError === null && (
						<div className="ved-editor-conflict" role="alert">
							<span>{saveError}</span>
							<button type="button" onClick={retrySave}>{t("再試行")}</button>
							{mediaOverrideRef.current?.hasFailures() && (
								<button
									type="button"
									title={t("失敗した取り込みは既に編集から除外されています。記録を閉じて保存を続けます")}
									onClick={dismissFailedImports}
								>
									{t("取り込み失敗を閉じる")}
								</button>
							)}
							<button type="button" onClick={discardAndClose}>{t("破棄して閉じる")}</button>
						</div>
					)}
					{ready && (
						<div className="ved-editor-export">
							<ExportButton />
							{renderHooks && (
								<div className="ved-editor-render nodrag" style={{ display: "flex", alignItems: "center", gap: 6 }}>
									<button
										type="button"
										className="btn btn-sm"
										title={t("レンダリング設定")}
										onClick={(e) => { e.stopPropagation(); setRenderConfigOpen((v) => !v); }}
									>
										{renderFormat.toUpperCase()}・{renderQuality}{renderIncludeAudio ? "" : `・${t("音声なし")}`}
									</button>
									<button
										type="button"
										className="btn btn-sm"
										disabled={renderLive}
										title={t("サーバーでレンダリングしてノード出力に公開")}
										onClick={(e) => { e.stopPropagation(); void handleRenderToOutput(); }}
									>
										{renderLive ? t("レンダリング中…") : t("レンダリング")}
									</button>
									{renderLive && (
										<button
											type="button"
											className="btn btn-sm"
											onClick={(e) => { e.stopPropagation(); void cancelVedRender(reference); }}
										>
											{t("キャンセル")}
										</button>
									)}
								</div>
							)}
						</div>
					)}
					{renderConfigOpen && renderHooks && (
						<div className="ved-editor-render-config nodrag" style={{ position: "absolute", top: 44, right: 120, zIndex: 40, background: "var(--background, #111)", border: "1px solid var(--border, #333)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
							<label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
								{t("形式")}
								<select value={renderFormat} onChange={(e) => setRenderFormat(e.target.value === "webm" ? "webm" : "mp4")}>
									<option value="mp4">MP4 (H.264)</option>
									<option value="webm">WebM (VP9)</option>
								</select>
							</label>
							<label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
								{t("品質")}
								<select value={renderQuality} onChange={(e) => setRenderQuality(e.target.value === "low" ? "low" : e.target.value === "high" ? "high" : "medium")}>
									<option value="low">{t("低")}</option>
									<option value="medium">{t("中")}</option>
									<option value="high">{t("高")}</option>
								</select>
							</label>
							<label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
								<input type="checkbox" checked={renderIncludeAudio} onChange={(e) => setRenderIncludeAudio(e.target.checked)} />
								{t("音声を含める")}
							</label>
						</div>
					)}
					{(renderFlushError || (renderJob && (renderJob.status === "failed" || renderJob.status === "publish_failed"))) && (
						<p className="err-line nodrag" role="alert" style={{ marginRight: 8 }}>
							<AlertTriangle size={12} aria-hidden="true" /> {renderFlushError ?? renderJob?.error ?? t("レンダリングに失敗しました。")}
						</p>
					)}
					<button type="button" className="ved-editor-paneltoggle nodrag" aria-label={t("プロパティ")} aria-pressed={propertiesOpen} onClick={() => { setPropertiesOpen((v) => !v); setAssetsOpen(false); }}>
						<PanelRight size={16} />
					</button>
					<button type="button" className="ved-editor-close nodrag" aria-label={t("閉じる")} onClick={() => void closeAfterFlush()}>
						<X size={16} />
					</button>
				</header>
				{ready && (
					<EditorProvider projectId={key} key={`${key}:${reloadNonce}`} skipInitialLoad>
					{/* Observable failure surface (AUD audio bound/errors and the
					    managers' existing toast contract): nothing else in the app
					    mounts the toaster, so without this every toast.error -
					    including the audio memory-bound refusal - was invisible. */}
					<Toaster />
					{/* App-level provider contract (HIS visual-capture blocker):
					    opencut-core surfaces use bare <Tooltip> (masks-tab,
					    draggable-item, ...) whose radix root throws without an
					    ancestor TooltipProvider; the upstream app mounts it globally
					    and this host never did. Same class as the Toaster mount:
					    the VED shell must provide the contract it renders under. */}
					<TooltipProvider>
						{/* Close-drain admission freeze (HIS arch A rev3): while the
						    close snapshot serializes, the editing surfaces are inert
						    so nothing mutates in memory mid-drain. */}
						<fieldset disabled={closing} style={{ display: "contents", border: 0, margin: 0, padding: 0 }}>
						{historyBlocked && saveError === null && <div role="status" className="px-3 py-2 text-xs">{t("この編集を確定しています。しばらくお待ちください。")}</div>}
						<div className="ved-editor-body" inert={closing || historyBlocked ? true : undefined}>
							<aside className={`ved-editor-assets${assetsOpen ? " open" : ""}`}><AssetsPanel /></aside>
							<main className="ved-editor-preview" onClick={() => { setAssetsOpen(false); setPropertiesOpen(false); }}>
								<PreviewPanel
									overlayControls={[]}
									overlayInstances={[]}
									onOverlayVisibilityChange={() => {}}
								/>
							</main>
							<aside className={`ved-editor-properties${propertiesOpen ? " open" : ""}`}><PropertiesPanel /></aside>
						</div>
						<footer className="ved-editor-timeline" inert={closing || historyBlocked ? true : undefined}><Timeline /></footer>
						</fieldset>
					</TooltipProvider>
					</EditorProvider>
				)}
			</div>
		</div>
	);
}
