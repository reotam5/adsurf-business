import type { ModelInfo, ModelCapabilities, WireType } from "../api";
import i18n from "../i18n";
import type { Node, Edge } from "@xyflow/react";
// Required "prompt"/"text" params are authored in the node main prompt field or a
// connected text input; ParamControls never renders them (see nodes.tsx). Server
// compiledPromptFor resolves the same way, so the UI gates mirror it here.
export const requiredParamMissing=(key:string,spec:any,data:{parameters?:unknown;prompt?:unknown;connectedText?:{available:boolean}[]}):boolean=>{
  // referenceImages is bound through graph edges (targetHandle reference_images), never via
  // data.parameters - ParamControls excludes it for the same reason. The separate edge-based
  // check ("参照画像を1件以上接続してください") and the server-side run validation still enforce refs.
  if(key==="referenceImages")return false;
  if(!(spec&&typeof spec==="object"&&spec.required===true))return false;
  if(key==="prompt"||key==="text"){
    if(String(data.prompt??"").trim())return false;
    // satisfied only when a connected text source actually resolves content
    // (valid edge + non-empty static text / current succeeded LLM output)
    if((data.connectedText??[]).some(c=>c.available))return false;
  }
  const v=(data.parameters as any)?.[key];
  if(spec.type==="string")return !String(v??"").trim();
  return v===undefined;
};
// Stable sentinel reason (translated at display sites; editor.tsx maps it to a source-named variant).
export const SOURCE_OUTPUT_UNVERIFIED = "接続元の出力が未確認です。生成またはアップロードを完了してください";
export const roleLabel = (role: string) => i18n.t(({ first_frame: "開始画像", last_frame: "終了画像", reference_images: "参照画像", reference_videos: "参照動画", reference_audios: "参照音声", prompt_context: "テキスト", clips: "クリップ", source_image: "元画像", source_video: "元動画", speech_audio: "音声", reference_image: "参照画像" }[role] ?? role));
export function capabilities(n: Node, models: ModelInfo[]): ModelCapabilities | null {
  const d = n.data;
  if (d.kind === "text") return { inputs: [], output: { type: "text", doc: i18n.t("テキスト") } };
  if (d.kind === "upload") return { inputs: [], output: { type: "resolvable", resolvesFrom: "assetId", candidates: ["image", "video", "audio"], doc: i18n.t("選択したファイル") } };
  return models.find((m) => m.id === d.modelId || (d.kind === "preview" && m.kind === "preview"))?.capabilities ?? null;
}
export function outputType(n: Node, models: ModelInfo[]): WireType | null {
  const o = capabilities(n, models)?.output;
  if (!o) return null;
  const actual = ((n.data.outputRun === undefined ? n.data.run : n.data.outputRun) as any)?.output?.assets?.[0]?.kind ?? n.data.outputKind;
  if (o.type !== "resolvable") return actual && actual !== o.type ? null : o.type;
  const run=(n.data.outputRun === undefined ? n.data.run : n.data.outputRun) as any;
  const asset = run?.status==="succeeded" ? run.output?.assets?.[0] : undefined;
  if (n.data.runReadError || (asset?.expiresAt && (!Number.isFinite(Date.parse(asset.expiresAt)) || Date.parse(asset.expiresAt) <= Date.now()))) return null;
  const type = n.data.kind === "upload" ? n.data.outputKind : asset?.kind;
  return o.candidates.includes(type as WireType) ? type as WireType : null;
}
export function usableMedia(source: Node): boolean {
  const d=source.data;
  // Same user ruling: output-currency staleness (d.stale / run.stale) is a
  // display badge only, never a run blocker. Genuine unavailability stays
  // blocked: read failure, missing output, revoked/expired asset (asset.stale).
  if(d.runReadError)return false;
  if(d.kind==="upload")return !!d.assetId && d.uploadResolved===true && !!d.outputUrl && ["image","video","audio"].includes(String(d.outputKind));
  const run=(d.outputRun === undefined ? d.run : d.outputRun) as any,asset=run?.status==="succeeded"?run.output?.assets?.[0]:null;
  // runDto marks output assets stale when the RUN lost currency (display
  // badge); that is not unavailability. Genuine revocation pairs the row's
  // stale flag with expiresAt=now, so expiry is the client-visible blocker;
  // the server re-checks the row's stale flag and expiry at bind time.
  const expired=!!asset?.expiresAt && new Date(asset.expiresAt).getTime()<=Date.now();
  return !!asset && !expired && ["image","video","audio"].includes(asset.kind);
}
/** The input role a connection targets, resolved only from the target model's
 *  capabilities. Unknown or disabled handles have no intent. */
export function inputIntent(target: Node, handle: string, models: ModelInfo[]): { role: string; accepts: WireType[] } | null {
  const role = capabilities(target, models)?.inputs.find(r => r.role === handle);
  return role && role.enabled !== false ? { role: role.role, accepts: role.accepts } : null;
}
export type EdgeCheck = { edge: Edge; valid: boolean; reason?: string };
export function checkEdges(nodes: Node[], edges: Edge[], models: ModelInfo[], plannedSources: Set<string> = new Set()): EdgeCheck[] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const count = new Map<string, number>();
  const resolved: EdgeCheck[] = edges.map(e => {
    const src = byId.get(e.source), tgt = byId.get(e.target);
    if (!src || !tgt) return {edge:e,valid:false,reason: i18n.t("ノードがありません")};
    let type = outputType(src,models);
    const sourceOutput=capabilities(src,models)?.output;
    // For planning only, a resolvable source may repair a current-output
    // deficit. Preserve the user's explicit wire type; never invent one.
    if(!type && plannedSources.has(src.id) && e.sourceHandle && sourceOutput?.type==="resolvable" && sourceOutput.candidates.includes(e.sourceHandle as WireType))type=e.sourceHandle as WireType;
    const caps = capabilities(tgt,models);
    if (!type || !caps) return {edge:e,valid:false,reason: i18n.t("入出力の仕様またはファイル種類が未確認です")};
    if (e.sourceHandle && e.sourceHandle !== type) return {edge:e,valid:false,reason: i18n.t("出力の種類が変わりました。接続し直してください")};
    let role = e.targetHandle;
    if (!role) {
      // Legacy edges carry no input role. A role is inferred only when the
      // target's capabilities offer exactly one matching input; anything
      // ambiguous must be re-picked explicitly, never guessed.
      const matches=caps.inputs.filter(r=>r.accepts.includes(type));
      if(matches.length!==1) return {edge:e,valid:false,reason: i18n.t("入力の用途を選んで接続し直してください")};
      role=matches[0].role;
    }
    const r=caps.inputs.find(x=>x.role===role);
    if (r?.enabled === false) return {edge:e,valid:false,reason: r.disabledReason ?? i18n.t("この入力は現在利用できません")};
    if(!r || !r.accepts.includes(type)) return {edge:e,valid:false,reason: i18n.t("選択モデルの入力と種類が合いません")};
    const key=`${tgt.id}:${role}`, n=(count.get(key)??0)+1;count.set(key,n);
    return {edge:{...e,sourceHandle:type,targetHandle:role},valid:r.max===null || n<=r.max,reason: r.max!==null&&n>r.max ? i18n.t("{{role}}は{{max}}件までです", { role: roleLabel(role), max: r.max }) : undefined};
  });
  return resolved.map(c=>{
    if(!c.valid)return c;
    const tgt=byId.get(c.edge.target)!, caps=capabilities(tgt,models)!;
    const incoming=resolved.filter(x=>x.valid&&x.edge.target===tgt.id).map(x=>x.edge.targetHandle!);
    if(caps.exclusiveGroups && caps.exclusiveGroups.filter(g=>g.some(r=>incoming.includes(r))).length>1)return {...c,valid:false,reason: i18n.t("開始・終了画像とマルチ参照は同時に使えません")};
    if(c.edge.targetHandle==="last_frame"&&!incoming.includes("first_frame"))return {...c,valid:false,reason: i18n.t("終了画像には開始画像が必要です")};
    return c;
  });
}

export function nodePortErrors(node: Node, checks: EdgeCheck[], models: ModelInfo[], nodes: Node[] = [], repairedSources: Set<string> = new Set()): string[] {
  const caps=capabilities(node,models);
  const incoming=checks.filter(c=>c.edge.target===node.id);
  const errors=incoming.filter(c=>!c.valid).map(c=>c.reason ?? i18n.t("接続が無効です"));
  for(const c of incoming.filter(c=>c.valid && c.edge.targetHandle)) {
    const source=nodes.find(n=>n.id===c.edge.source);
    if(!source || repairedSources.has(source.id))continue;
    if(source.data.kind==="llm") {
      // User-ruled (2026-11-08): config-edit currency (data.stale / run.stale)
      // must NOT block downstream runs - the saved output stays bindable and
      // the server enforces genuinely unavailable/expired/revoked inputs.
      // Block only when there is nothing to bind: read failure or no output.
      if(source.data.runReadError || (!source.data.outputText && !(source.data.run as any)))errors.push(i18n.t("接続元のテキストは更新が必要です。先に再生成してください"));
      continue;
    }
    if(source.data.kind==="text")continue;
    const ready=usableMedia(source);
    if(!ready)errors.push(SOURCE_OUTPUT_UNVERIFIED);
  }
  if(!caps) errors.push(i18n.t("入力仕様を確認できません。モデルを選び直してください。"));
  for(const r of caps?.inputs??[]) {
    const count=incoming.filter(c=>c.valid&&c.edge.targetHandle===r.role).length;
    if(r.enabled!==false && r.required && count<r.min)errors.push(i18n.t("{{role}}を{{min}}件以上接続してください", { role: roleLabel(r.role), min: r.min }));
  }
  return errors;
}
