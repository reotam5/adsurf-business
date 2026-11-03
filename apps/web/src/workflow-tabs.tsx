import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Star, Upload, Wand2, Play, RefreshCw, ImagePlus, X } from "lucide-react";

// Workflow picker state survives tab switches within the session: tab
// components unmount on switch, so keep selections in a module-level cache
// keyed by project id instead of losing them.
const wfTabStateCache = new Map<string, unknown>();
function usePersistedState<T>(key: string, init: T, durable = false): [T, (nv: T | ((cur: T) => T)) => void] {
  const lsKey = `wfTab:${key}`;
  const [v, setV] = useState<T>(() => {
    if (durable) {
      try { const raw = localStorage.getItem(lsKey); if (raw != null) return JSON.parse(raw) as T; } catch { /* ignore */ }
    }
    return wfTabStateCache.has(key) ? (wfTabStateCache.get(key) as T) : init;
  });
  const set = useCallback((nv: T | ((cur: T) => T)) => {
    setV((cur) => {
      const next = typeof nv === "function" ? (nv as (cur: T) => T)(cur) : nv;
      wfTabStateCache.set(key, next);
      if (durable) { try { localStorage.setItem(lsKey, JSON.stringify(next)); } catch { /* ignore */ } }
      return next;
    });
  }, [key, lsKey, durable]);
  return [v, set];
}


const api = async (path: string, options: RequestInit = {}) => {
  const headers = new Headers(options.headers);
  const hasBody = options.body !== undefined && options.body !== null;
  if (options.body instanceof FormData) headers.delete("content-type");
  else if (hasBody && !headers.has("content-type")) headers.set("content-type", "application/json");
  const r = await fetch(`/api${path}`, { credentials: "include", cache: "no-store", ...options, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? "エラーが発生しました");
  return data;
};

type Asset = { id: string; fileName: string; contentType: string; url?: string | null; favorite?: boolean; kind?: string; createdAt?: string };

async function uploadAsset(projectId: string, file: File): Promise<string> {
  const fd = new FormData();
  fd.append("file", file);
  const result = await api(`/projects/${projectId}/assets`, { method: "POST", body: fd });
  return result.id as string;
}

function useModels() {
  const [models, setModels] = useState<any>(null);
  useEffect(() => { api("/workflow/models").then(setModels).catch(() => {}); }, []);
  return models;
}

function AssetPicker({ assets, selected, onChange, max, onUpload }: { assets: Asset[]; selected: string[]; onChange: (ids: string[]) => void; max: number; onUpload: (f: File) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const images = assets.filter((a) => a.contentType.startsWith("image/"));
  const toggle = (id: string) => {
    if (selected.includes(id)) onChange(selected.filter((x) => x !== id));
    else if (selected.length < max) onChange([...selected, id]);
  };
  return (
    <div>
      <div className="wf-ref-grid">
        {images.map((a) => {
          const idx = selected.indexOf(a.id);
          return (
            <button key={a.id} type="button" className={`wf-ref${idx >= 0 ? " selected" : ""}`} onClick={() => toggle(a.id)} title={a.fileName}>
              {a.url ? <img src={a.url} alt={a.fileName} loading="lazy" /> : <div className="wf-ref-empty" />}
              {idx >= 0 && <span className="wf-ref-index">@image{idx}</span>}
              {a.kind === "generated" && <span className="wf-ref-kind">生成</span>}
              <span className="wf-ref-name">{a.fileName}</span>
            </button>
          );
        })}
        <button type="button" className="wf-ref wf-ref-upload" onClick={() => fileInput.current?.click()}>
          <ImagePlus size={18} /><span>アップロード</span>
        </button>
      </div>
      <input ref={fileInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ""; }} />
    </div>
  );
}

function ModelConfigSelects({ model, config, onChange, kind }: { model: any; config: any; onChange: (c: any) => void; kind: "image" | "video" }) {
  if (!model) return null;
  const set = (k: string, v: any) => onChange({ ...config, [k]: v });
  return (
    <div className="wf-config-row">
      {model.sizes && <label>サイズ<select value={config.size ?? model.defaults.size} onChange={(e) => set("size", e.target.value)}>{model.sizes.map((s: string) => <option key={s}>{s}</option>)}</select></label>}
      {model.aspectRatios && <label>比率<select value={config.aspectRatio ?? model.defaults.aspectRatio} onChange={(e) => set("aspectRatio", e.target.value)}>{model.aspectRatios.map((s: string) => <option key={s}>{s}</option>)}</select></label>}
      {model.resolutions && <label>解像度<select value={config.resolution ?? model.defaults.resolution} onChange={(e) => set("resolution", e.target.value)}>{model.resolutions.map((s: string) => <option key={s}>{s}</option>)}</select></label>}
      {model.outputFormats && <label>形式<select value={config.outputFormat ?? model.defaults.outputFormat} onChange={(e) => set("outputFormat", e.target.value)}>{model.outputFormats.map((s: string) => <option key={s}>{s}</option>)}</select></label>}
      {kind === "video" && <label>長さ<select value={config.duration ?? model.defaults.duration} onChange={(e) => set("duration", Number(e.target.value))}>{Array.from({ length: model.maxDuration - model.minDuration + 1 }, (_, i) => model.minDuration + i).map((d: number) => <option key={d} value={d}>{d}秒</option>)}</select></label>}
    </div>
  );
}

function GenerationHistory({ generations, type }: { generations: any[]; type: string }) {
  const items = generations.filter((g) => g.type === type);
  if (!items.length) return null;
  return (
    <div className="wf-history">
      {items.map((g) => (
        <div key={g.id} className="wf-history-item">
          {g.state === "complete" && g.outputUrl ? (
            g.type === "video_scene" ? <video src={g.outputUrl} controls playsInline /> : <img src={g.outputUrl} alt="" />
          ) : (
            <div className="wf-history-pending">{g.state === "failed" ? "失敗" : `生成中… ${g.progress ?? 0}%`}</div>
          )}
          <div className="wf-history-meta"><span>{new Date(g.createdAt).toLocaleString("ja-JP")}</span><span>{g.model}</span></div>
          {g.state === "failed" && g.errorMessage && <div className="error-msg">{g.errorMessage}</div>}
          {(g.config as any)?.reconciliationPending && <div className="wf-drop-hint">実費の一部が未確定です。精算の確認が必要な項目があります。</div>}
        </div>
      ))}
    </div>
  );
}

function useGenerations(projectId: string, deps: any[] = []) {
  const [generations, setGenerations] = useState<any[]>([]);
  const load = useCallback(async () => {
    try { const data = await api(`/projects/${projectId}/workflow/generations`); setGenerations(data.generations ?? []); } catch {}
  }, [projectId]);
  useEffect(() => { void load(); }, [load, ...deps]);
  useEffect(() => {
    if (!generations.some((g) => g.state === "generating" || g.state === "queued")) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [generations, load]);
  return { generations, reload: load };
}

function Estimate({ models, kind, modelId, perScene }: { models: any; kind: "image" | "video"; modelId: string; perScene?: boolean }) {
  const est = models?.estimates?.[kind]?.[modelId];
  if (est == null) return null;
  return <div className="wf-estimate">{perScene ? "シーンあたり " : ""}推定 {est} クレジット <small>(完了時に実費のみ精算)</small></div>;
}

// ---------------------------------------------------------------------------
export function WorkflowAssetsTab({ project, onProjectUpdated }: { project: any; onProjectUpdated?: () => Promise<void> | void }) {
  const p = project.project;
  const [assets, setAssets] = useState<Asset[]>(project.assets ?? []);
  const [filter, setFilter] = useState("all");
  const [preview, setPreview] = useState<Asset | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => { setAssets(project.assets ?? []); }, [project.assets]);
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPreview(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview]);
  const toggleFav = async (a: Asset) => {
    setAssets((cur) => cur.map((x) => x.id === a.id ? { ...x, favorite: !a.favorite } : x));
    try { await api(`/projects/${p.id}/assets/${a.id}/favorite`, { method: "POST", body: JSON.stringify({ favorite: !a.favorite }) }); } catch {}
  };
  const uploadFiles = async (files: FileList | File[]) => {
    const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    setUploading((n) => n + images.length);
    for (const f of images) {
      try { await uploadAsset(p.id, f); } catch {}
      setUploading((n) => n - 1);
    }
    await onProjectUpdated?.();
  };
  const filtered = assets.filter((a) => filter === "all" ? true : filter === "fav" ? a.favorite : (a.kind ?? "upload") === filter);
  return (
    <div
      className={`detail-panel wf-panel${dragOver ? " wf-dropzone-active" : ""}`}
      onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer.types.includes("Files")) setDragOver(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); void uploadFiles(e.dataTransfer.files); }}
    >
      <div className="panel-heading"><div><h3>アセット</h3><p>アップロードと生成結果のライブラリ。お気に入りや生成物は各ワークフローの参照に使えます。</p></div>
        <button className="primary-button" onClick={() => fileInput.current?.click()}><Upload size={14} /> アップロード</button></div>
      <div className="wf-filter-row">
        {[["all", "すべて"], ["fav", "お気に入り"], ["upload", "アップロード"], ["generated", "生成"]].map(([id, label]) => (
          <button key={id} className={`wf-chip${filter === id ? " active" : ""}`} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      {dragOver && <div className="wf-drop-hint">ここに画像をドロップしてアップロード</div>}
      <div className="wf-asset-grid">
        {filtered.map((a) => (
          <div key={a.id} className="wf-asset wf-asset-clickable" onClick={() => a.url && setPreview(a)}>
            {a.url && a.contentType.startsWith("image/") ? <img src={a.url} alt={a.fileName} loading="lazy" /> : a.url && a.contentType.startsWith("video/") ? <video src={a.url} muted playsInline preload="metadata" /> : <div className="wf-ref-empty" />}
            <button type="button" className={`wf-fav${a.favorite ? " on" : ""}`} onClick={(e) => { e.stopPropagation(); void toggleFav(a); }} aria-label="お気に入り"><Star size={14} fill={a.favorite ? "currentColor" : "none"} /></button>
            {a.kind === "generated" && <span className="wf-ref-kind">生成</span>}
            <div className="wf-asset-name" title={a.fileName}>{a.fileName}</div>
          </div>
        ))}
        {!filtered.length && <div className="wf-empty">アセットがまだありません</div>}
      </div>
      {uploading > 0 && <div className="wf-uploading">アップロード中… ({uploading}件)</div>}
      <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={async (e) => { const files = e.target.files; e.target.value = ""; if (!files?.length) return; await uploadFiles(files); }} />
      {preview && (
        <div className="wf-lightbox" onClick={() => setPreview(null)}>
          <button type="button" className="wf-lightbox-close" onClick={() => setPreview(null)} aria-label="閉じる"><X size={20} /></button>
          <div className="wf-lightbox-body" onClick={(e) => e.stopPropagation()}>
            {preview.contentType.startsWith("video/")
              ? <video src={preview.url ?? undefined} controls autoPlay playsInline />
              : <img src={preview.url ?? undefined} alt={preview.fileName} />}
            <div className="wf-lightbox-name">{preview.fileName}</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Game-creator style character tab: big visual stage, numbered visual steps,
// technical settings tucked into an advanced section.
export function CharacterSheetTab({ project, onProjectUpdated }: { project: any; onProjectUpdated?: () => Promise<void> | void }) {
  const p = project.project;
  const models = useModels();
  const comfy = models?.comfy === true;
  const [modelId, setModelId] = usePersistedState(`char:${p.id}:modelId`, "nano-banana-pro");
  const [config, setConfig] = usePersistedState<any>(`char:${p.id}:config`, {});
  const [face, setFace] = usePersistedState<string[]>(`char:${p.id}:face`, []);
  const [outfit, setOutfit] = usePersistedState<string[]>(`char:${p.id}:outfit`, []);
  const [outfitMode, setOutfitMode] = usePersistedState<"image" | "text">(`char:${p.id}:outfitMode`, "image");
  const [outfitText, setOutfitText] = usePersistedState(`char:${p.id}:outfitText`, "", true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { generations, reload } = useGenerations(p.id, []);
  const model = models?.imageModels?.find((m: any) => m.id === modelId);
  const imageAssets = (project.assets ?? []).filter((a: Asset) => a.contentType?.startsWith("image/"));
  const latestDone = generations.find((g: any) => g.type === "character_sheet" && g.state === "complete" && g.outputUrl);
  const faceAsset = imageAssets.find((a: Asset) => a.id === face[0]);
  const outfitAsset = imageAssets.find((a: Asset) => a.id === outfit[0]);
  const effOutfitMode: "image" | "text" = comfy ? "image" : outfitMode;
  const ready = face.length === 1 && (effOutfitMode === "image" ? outfit.length === 1 : outfitText.trim().length > 0);

  const submit = async () => {
    setBusy(true); setError("");
    try {
      await api(`/projects/${p.id}/workflow/character-sheet`, { method: "POST", body: JSON.stringify({ faceAssetId: face[0], outfitAssetId: effOutfitMode === "image" ? outfit[0] : undefined, outfitText: effOutfitMode === "text" ? outfitText : undefined, model: modelId, config }) });
      await reload(); await onProjectUpdated?.();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="detail-panel wf-panel wf-creator">
      <div className="wf-stage">
        {latestDone ? (
          <img className="wf-stage-img" src={latestDone.outputUrl} alt="最新のキャラクターシート" />
        ) : (
          <div className="wf-stage-duo">
            <div className={`wf-stage-slot${faceAsset ? " filled" : ""}`}>
              {faceAsset ? <img src={faceAsset.url} alt="顔" /> : <span>顔</span>}
            </div>
            <div className={`wf-stage-slot${outfitAsset ? " filled" : ""}`}>
              {outfitAsset ? <img src={outfitAsset.url} alt="衣装" /> : <span>{effOutfitMode === "text" && outfitText.trim() ? "衣装(説明文)" : "衣装"}</span>}
            </div>
          </div>
        )}
        <div className="wf-stage-caption">{latestDone ? "最新のキャラクターシート" : "選択するとここにプレビューされます"}</div>
      </div>

      <div className="wf-step">
        <div className="wf-step-head"><span className="wf-step-num">1</span><h4>顔を選ぶ</h4></div>
        <AssetPicker assets={project.assets ?? []} selected={face} onChange={(ids) => setFace(ids.slice(-1))} max={1} onUpload={async (f) => { const id = await uploadAsset(p.id, f); await onProjectUpdated?.(); setFace([id]); }} />
      </div>

      <div className="wf-step">
        <div className="wf-step-head"><span className="wf-step-num">2</span><h4>衣装を決める</h4></div>
        <div className="wf-filter-row">
          <button className={`wf-chip${effOutfitMode === "image" ? " active" : ""}`} onClick={() => setOutfitMode("image")}>画像で選ぶ</button>
          <button className={`wf-chip${effOutfitMode === "text" ? " active" : ""}`} disabled={comfy} title={comfy ? "現在のワークフローでは説明文指定に対応していません" : undefined} onClick={() => setOutfitMode("text")}>言葉で指定</button>
        </div>
        {comfy && <div className="wf-drop-hint">現在のワークフローでは衣装を画像で指定します（説明文の指定には未対応）。入力済みの文章は消えません。</div>}
        {effOutfitMode === "image" ? (
          <AssetPicker assets={project.assets ?? []} selected={outfit} onChange={(ids) => setOutfit(ids.slice(-1))} max={1} onUpload={async (f) => { const id = await uploadAsset(p.id, f); await onProjectUpdated?.(); setOutfit([id]); }} />
        ) : (
          <textarea className="wf-textarea" rows={3} placeholder="例: ネイビーのスリーピーススーツ、水色シャツ、ダークネクタイ" value={outfitText} onChange={(e) => setOutfitText(e.target.value)} />
        )}
      </div>

      <details className="wf-advanced">
        <summary>詳細設定（モデル・画質）</summary>
        <label className="wf-label">モデル</label>
        <div className="wf-config-row"><select value={modelId} onChange={(e) => setModelId(e.target.value)}>{models?.imageModels?.map((m: any) => <option key={m.id} value={m.id}>{comfy && m.id === "grok-imagine-image-2-0/image-edit" ? "Grok Imagine v1" : m.label}</option>)}</select></div>
        <ModelConfigSelects model={model} config={config} onChange={setConfig} kind="image" />
      </details>

      {error && <div className="error-msg">{error}</div>}
      <div className="wf-actions wf-actions-hero">
        <button className="primary-button wf-hero-button" disabled={!ready || busy} onClick={() => void submit()}><Wand2 size={16} /> {busy ? "開始しています…" : "キャラクターシートを生成"}</button>
        <Estimate models={models} kind="image" modelId={modelId} />
      </div>
      <GenerationHistory generations={generations} type="character_sheet" />
    </div>
  );
}
// Game-workbench style prop tab: the object is front and center, references
// are chosen visually, technical settings tucked away.
export function PropSheetTab({ project, onProjectUpdated }: { project: any; onProjectUpdated?: () => Promise<void> | void }) {
  const p = project.project;
  const models = useModels();
  const [modelId, setModelId] = usePersistedState(`prop:${p.id}:modelId`, "nano-banana-pro");
  const [config, setConfig] = usePersistedState<any>(`prop:${p.id}:config`, {});
  const [refs, setRefs] = usePersistedState<string[]>(`prop:${p.id}:refs`, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { generations, reload } = useGenerations(p.id, []);
  const model = models?.imageModels?.find((m: any) => m.id === modelId);
  const imageAssets = (project.assets ?? []).filter((a: Asset) => a.contentType?.startsWith("image/"));
  const latestDone = generations.find((g: any) => g.type === "prop_sheet" && g.state === "complete" && g.outputUrl);
  const refAssets = refs.map((id) => imageAssets.find((a: Asset) => a.id === id)).filter(Boolean) as Asset[];
  const ready = refs.length >= 1;

  const submit = async () => {
    setBusy(true); setError("");
    try {
      await api(`/projects/${p.id}/workflow/prop-sheet`, { method: "POST", body: JSON.stringify({ assetIds: refs, model: modelId, config }) });
      await reload(); await onProjectUpdated?.();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="detail-panel wf-panel wf-creator">
      <div className="wf-stage">
        {latestDone ? (
          <img className="wf-stage-img" src={latestDone.outputUrl} alt="最新のプロップシート" />
        ) : refAssets.length ? (
          <div className="wf-stage-duo">
            {refAssets.slice(0, 4).map((a) => <div key={a.id} className="wf-stage-slot filled"><img src={a.url ?? undefined} alt={a.fileName} /></div>)}
          </div>
        ) : (
          <div className="wf-stage-duo"><div className="wf-stage-slot"><span>プロップ</span></div></div>
        )}
        <div className="wf-stage-caption">{latestDone ? "最新のプロップシート" : refAssets.length ? "選んだ参照画像" : "参照画像を選ぶとここにプレビューされます"}</div>
      </div>

      <div className="wf-step">
        <div className="wf-step-head"><span className="wf-step-num">1</span><h4>プロップの画像を選ぶ{model ? `（最大${model.maxRefs}枚）` : ""}</h4><p className="wf-step-sub">いろいろな角度の画像を入れると、6面シートの精度が上がります</p></div>
        <AssetPicker assets={project.assets ?? []} selected={refs} onChange={setRefs} max={model?.maxRefs ?? 8} onUpload={async (f) => { const id = await uploadAsset(p.id, f); await onProjectUpdated?.(); setRefs((cur) => [...cur, id]); }} />
      </div>

      <details className="wf-advanced">
        <summary>詳細設定（モデル・画質）</summary>
        <label className="wf-label">モデル</label>
        <div className="wf-config-row"><select value={modelId} onChange={(e) => setModelId(e.target.value)}>{models?.imageModels?.map((m: any) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
        <ModelConfigSelects model={model} config={config} onChange={setConfig} kind="image" />
      </details>

      {error && <div className="error-msg">{error}</div>}
      <div className="wf-actions wf-actions-hero">
        <button className="primary-button wf-hero-button" disabled={!ready || busy} onClick={() => void submit()}><Wand2 size={16} /> {busy ? "開始しています…" : "プロップシートを生成"}</button>
        <Estimate models={models} kind="image" modelId={modelId} />
      </div>
      <GenerationHistory generations={generations} type="prop_sheet" />
    </div>
  );
}

// ---------------------------------------------------------------------------
function PromptPreview({ prompt }: { prompt: string }) {
  const [raw, setRaw] = useState(false);
  const sections = useMemo(() => {
    const known = ["THE SCRIPT", "ASSETS", "GEOMETRY MAP", "FIRST FRAME", "LENS", "CAMERA", "LIGHT", "COLOUR", "ATMOSPHERE", "ACTION TIMING", "PHYSICS", "ACTING", "AUDIO", "LOCKS", "Style", "Texture", "Skin", "Technical", "THE STAGING", "NO ON-SCREEN TEXT"];
    const lines = prompt.split("\n");
    const out: { title: string; body: string[] }[] = [];
    let cur = { title: "", body: [] as string[] };
    for (const line of lines) {
      const head = known.find((k) => line.startsWith(k));
      if (head) { if (cur.title || cur.body.length) out.push(cur); cur = { title: line.replace(/[:—].*$/, "").trim(), body: [line] }; }
      else cur.body.push(line);
    }
    if (cur.title || cur.body.length) out.push(cur);
    return out;
  }, [prompt]);
  if (raw) return <pre className="wf-prompt-raw">{prompt}</pre>;
  return (
    <div className="wf-prompt-structured">
      {sections.map((s, i) => (
        <details key={i}>
          <summary>{s.title || "導入"}</summary>
          <div className="wf-prompt-section-body">{s.body.join("\n")}</div>
        </details>
      ))}
      <button type="button" className="text-button" onClick={() => setRaw(true)}>原文を表示</button>
    </div>
  );
}

function SceneCard({ project, story, scene, onChanged }: { project: any; story: any; scene: any; onChanged: () => Promise<void> | void }) {
  const p = project.project;
  const [prompt, setPrompt] = useState(scene.prompt);
  const [refIds, setRefIds] = useState<string[]>((scene.refAssetIds ?? []).map(String));
  const [config, setConfig] = useState<any>(scene.config ?? {});
  const [instruction, setInstruction] = useState("");
  const [showFix, setShowFix] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setPrompt(scene.prompt); setRefIds((scene.refAssetIds ?? []).map(String)); setConfig(scene.config ?? {}); }, [scene.id, scene.updatedAt]);
  const model = story.videoModelInfo;
  const gen = scene.generation;
  const generating = scene.state === "generating" || scene.state === "queued";

  const save = async (patch: any) => {
    setBusy("save"); setError("");
    try { await api(`/projects/${p.id}/workflow/scenes/${scene.id}`, { method: "PATCH", body: JSON.stringify(patch) }); setEditing(false); await onChanged(); }
    catch (e: any) { setError(e.message); } finally { setBusy(""); }
  };
  const redraft = async () => {
    if (!instruction.trim()) return;
    setBusy("redraft"); setError("");
    try { await api(`/projects/${p.id}/workflow/scenes/${scene.id}/redraft`, { method: "POST", body: JSON.stringify({ instruction }) }); setInstruction(""); setShowFix(false); await onChanged(); }
    catch (e: any) { setError(e.message); } finally { setBusy(""); }
  };
  const generate = async () => {
    setBusy("generate"); setError("");
    try {
      await save({ prompt, refAssetIds: refIds, config });
      await api(`/projects/${p.id}/workflow/scenes/${scene.id}/generate`, { method: "POST", body: JSON.stringify({}) });
      await onChanged();
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  };
  const dirty = prompt !== scene.prompt || JSON.stringify(refIds) !== JSON.stringify((scene.refAssetIds ?? []).map(String));
  const summary = scene.prompt.split("\n").filter((l: string) => l.trim()).slice(0, 2).join(" / ");
  return (
    <section className="wf-scene">
      <header className="wf-scene-head">
        <span className="wf-scene-index">{scene.sequence + 1}</span>
        <b>{scene.title || `シーン ${scene.sequence + 1}`}</b>
        <span className={`wf-state wf-state-${scene.state}`}>{scene.state === "complete" ? "完了" : scene.state === "generating" ? "生成中" : scene.state === "failed" ? "失敗" : "下書き"}</span>
        {(scene.promptVersions?.length ?? 0) > 0 && <span className="wf-versions">v{(scene.promptVersions?.length ?? 0) + 1}</span>}
      </header>
      {!editing && <p className="wf-prompt-summary">{summary}</p>}
      {editing && (
        <>
          <textarea className="wf-textarea wf-prompt-edit" rows={6} maxLength={8000} value={prompt} disabled={generating} onChange={(e) => setPrompt(e.target.value)} />
          <PromptPreview prompt={prompt} />
        </>
      )}
      {error && <div className="error-msg">{error}</div>}
      <div className="wf-actions">
        {!editing && !generating && <button className="text-button" onClick={() => setEditing(true)}>プロンプトを編集</button>}
        {editing && !generating && <button className="secondary-button" disabled={busy === "save" || !dirty} onClick={() => void save({ prompt, refAssetIds: refIds, config })}>{busy === "save" ? "保存中…" : "保存"}</button>}
        {editing && !generating && <button className="text-button" onClick={() => { setPrompt(scene.prompt); setEditing(false); }}>やめる</button>}
        <button className="primary-button" disabled={generating || !!busy || !prompt.trim()} onClick={() => void generate()}><Play size={14} /> {generating ? `生成中… ${gen?.progress ?? 0}%` : "このシーンを生成"}</button>
        {!generating && !editing && <button className="secondary-button" onClick={() => setShowFix(!showFix)}><RefreshCw size={13} /> 修正</button>}
      </div>
      {!editing && (
        <details className="wf-sub">
          <summary>参照アセット・画角/長さ</summary>
          <label className="wf-label">参照アセット(選択順 = @image0, @image1…)</label>
          <AssetPicker assets={project.assets ?? []} selected={refIds} onChange={setRefIds} max={model?.maxRefs ?? 9} onUpload={async (f) => { const id = await uploadAsset(p.id, f); await onChanged(); setRefIds((cur) => [...cur, id]); }} />
          <ModelConfigSelects model={model} config={config} onChange={setConfig} kind="video" />
          {!generating && <button className="secondary-button" disabled={busy === "save" || !dirty} onClick={() => void save({ prompt, refAssetIds: refIds, config })}>変更を保存</button>}
        </details>
      )}
      {showFix && !generating && (
        <div className="wf-fixbox">
          <textarea className="wf-textarea" rows={2} placeholder="このシーンだけ修正したい内容(例: セリフを関西弁に、夜景を夕景に)" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
          <button className="secondary-button" disabled={busy === "redraft" || !instruction.trim()} onClick={() => void redraft()}>{busy === "redraft" ? "書き直しています…" : "このシーンだけ書き直す"}</button>
        </div>
      )}
      {gen?.state === "complete" && gen.outputUrl && <video className="wf-scene-video" src={gen.outputUrl} controls playsInline />}
      {gen?.state === "failed" && <div className="error-msg">{gen.errorMessage || "生成に失敗しました"}</div>}
    </section>
  );
}

export function VideoScenesTab({ project, onProjectUpdated }: { project: any; onProjectUpdated?: () => Promise<void> | void }) {
  const p = project.project;
  const models = useModels();
  const [stories, setStories] = useState<any[]>([]);
  const [storyId, setStoryId] = useState("");
  const [videoModel, setVideoModel] = useState("bytedance/seedance-2-5");
  const [config, setConfig] = useState<any>({});
  const [messages, setMessages] = useState<{ role: "user" | "agent"; text: string }[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chatEnd = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api(`/projects/${p.id}/workflow/stories`);
      const enriched = (data.stories ?? []).map((st: any) => ({ ...st, videoModelInfo: models?.videoModels?.find((m: any) => m.id === st.videoModel) }));
      setStories(enriched);
      if (!storyId && enriched.length) setStoryId(enriched[enriched.length - 1].id);
    } catch {}
  }, [p.id, models, storyId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!stories.some((st) => st.scenes?.some((sc: any) => sc.state === "generating" || sc.state === "queued"))) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [stories, load]);
  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [messages, busy]);

  const activeStory = stories.find((st) => st.id === storyId) ?? null;
  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput(""); setBusy(true); setError("");
    setMessages((m) => [...m, { role: "user", text }]);
    try {
      const data = await api(`/projects/${p.id}/workflow/chat`, {
        method: "POST",
        body: JSON.stringify({ message: text, storyId: storyId || undefined, videoModel: storyId ? undefined : videoModel, config: storyId ? undefined : config }),
      });
      if (data.story?.id && data.story.id !== storyId) setStoryId(data.story.id);
      setMessages((m) => [...m, { role: "agent", text: data.reply ?? "シーン案を更新しました。" }]);
      await load();
      await onProjectUpdated?.();
    } catch (e: any) {
      setMessages((m) => [...m, { role: "agent", text: `エラー: ${e.message}` }]);
    } finally { setBusy(false); }
  };
  const model = models?.videoModels?.find((m: any) => m.id === videoModel);

  return (
    <div className="detail-panel wf-panel">
      <div className="panel-heading"><div><h3>動画シーン</h3><p>監督AIとチャットしながらシーンを作ります。話しかけると横のShotcallerカードが育っていきます。気に入ったシーンから順に「生成」できます。</p></div></div>
      <div className="wf-chat-layout">
        <div className="wf-chat">
          <div className="wf-chat-messages">
            {!messages.length && (
              <div className="wf-chat-msg agent">
                <div className="wf-chat-bubble">どんな動画を作りましょうか?物語やシーンのイメージを教えてください。シーン案は右にカードとして並びます。</div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`wf-chat-msg ${m.role}`}><div className="wf-chat-bubble">{m.text}</div></div>
            ))}
            {busy && <div className="wf-chat-msg agent"><div className="wf-chat-bubble wf-chat-thinking">考えています…</div></div>}
            <div ref={chatEnd} />
          </div>
          {!storyId && (
            <details className="wf-advanced">
              <summary>詳細設定(モデル・尺・画角)</summary>
              <label className="wf-label">モデル</label>
              <div className="wf-config-row"><select value={videoModel} onChange={(e) => setVideoModel(e.target.value)}>{models?.videoModels?.map((m: any) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
              <ModelConfigSelects model={model} config={config} onChange={setConfig} kind="video" />
              <Estimate models={models} kind="video" modelId={videoModel} perScene />
            </details>
          )}
          {error && <div className="error-msg">{error}</div>}
          <div className="wf-chat-input-row">
            <textarea
              className="wf-textarea wf-chat-input"
              rows={2}
              maxLength={4000}
              placeholder={storyId ? "シーンの変更・追加・物語の続きなどを話しかけてください" : "物語を話しかけてください。シーン案を作ります"}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(); }}
            />
            <button className="primary-button wf-chat-send" disabled={!input.trim() || busy} onClick={() => void send()}><Wand2 size={14} /> 送信</button>
          </div>
        </div>
        <div className="wf-scenes-side">
          {stories.length > 1 && (
            <div className="wf-config-row">
              <select value={storyId} onChange={(e) => setStoryId(e.target.value)}>
                {stories.map((st) => <option key={st.id} value={st.id}>{st.story.slice(0, 24)}… ({st.videoModelInfo?.label ?? st.videoModel})</option>)}
              </select>
            </div>
          )}
          {activeStory?.scenes?.map((sc: any) => <SceneCard key={sc.id} project={project} story={activeStory} scene={sc} onChanged={async () => { await load(); await onProjectUpdated?.(); }} />)}
          {!activeStory && <div className="wf-empty">まだシーン案がありません。左のチャットで物語を話しかけると、ここにシーンカードが並びます。</div>}
          {activeStory && !activeStory.scenes?.length && <div className="wf-empty">チャットで指示するとシーンカードがここに育ちます。</div>}
        </div>
      </div>
    </div>
  );
}
