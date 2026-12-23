import { SubscriptionWall } from "../subscription-access";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { studio, type Graph, type SharedResponse } from "../api";
import { authClient } from "../auth";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";

// Public shared view. CVS #83: the locked view renders the REAL publication
// canvas (graph + media through the public proxy) under the wall's
// frontend-only blur - no more fake placeholder, and no share chrome: the
// whole screen is blurred behind the login prompt, which is the only usable
// control. A viewer who removes the blur can read the publication, which the
// owner already published; running it still takes their own login + plan +
// credits.
// Logged-in viewers with access never see a read-only canvas: owners land in
// their workflow, everyone else lands in an automatic copy (an earlier copy
// from the same link is reused, never duplicated - the server also dedupes
// reuseExisting copies, so a reload mid-copy cannot make two).
function hydrateGraph(
  graph: Graph | undefined,
  manifest: { id: string; kind: string; url: string }[] | undefined,
): Graph | undefined {
  if (!graph) return graph;
  const byId = new Map((manifest ?? []).map((a) => [a.id, a]));
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      const d: any = { ...n.data };
      const assetId = d.kind === "upload" ? d.assetId : (d.selectedAssetId ?? d.assetId);
      const asset = assetId ? byId.get(String(assetId)) : undefined;
      if (asset) {
        d.outputUrl = asset.url;
        d.outputKind = asset.kind;
        d.uploadResolved = true;
      }

      return { ...n, data: d };
    }),
  };
}

export function SharedPage() {
  const { t } = useTranslation();
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  const navigate = useNavigate();
  const [data, setData] = useState<SharedResponse | null>(null);
  const [error, setError] = useState("");
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState<{ code?: string; message?: string } | null>(null);
  const copyStarted = useRef(false);
  const session = authClient.useSession();

  const load = () =>
    studio
      .shared(workflowId)
      .then(setData)
      .catch((e) => setError(e.message ?? t("開けませんでした")));
  useEffect(() => {
    load();
  }, [workflowId, session.data]);

  const w = data?.workflow;
  const granted = data?.access === "granted";
  const userId = session.data?.user?.id ?? null;

  const doCopy = useCallback(() => {
    if (!w) return;
    setCopyError(null);
    setCopying(true);
    studio
      .copyWorkflow(w.id, { reuseExisting: true })
      .then(({ workflow }) => {
        toast(t("自分のアカウントにコピーしました。"));
        navigate({ to: "/studio/$workflowId", params: { workflowId: workflow.id }, replace: true });
      })
      .catch((e: any) => {
        setCopying(false);
        // copyStarted stays true: a failed auto-copy never re-fires on its own
        // (e.g. when the session refresh reloads the shared data). Only the
        // retry button calls doCopy directly.
        setCopyError({ code: e?.code, message: e?.message });
      });
  }, [w, navigate, t]);

  // CVS #83 item 4: a shared link opens the viewer's own copy automatically.
  useEffect(() => {
    if (!data || !w || !granted || !userId) return;
    if ((w as { ownerId?: string }).ownerId === userId) {
      navigate({ to: "/studio/$workflowId", params: { workflowId: w.id }, replace: true });
      return;
    }

    if (data.existingCopyId) {
      navigate({ to: "/studio/$workflowId", params: { workflowId: data.existingCopyId }, replace: true });
      return;
    }

    if (copyStarted.current) return;
    copyStarted.current = true;
    doCopy();
  }, [data, w, granted, userId, navigate, doCopy]);

  if (error)
    return (
      <div className="auth-wrap">
        <div className="card auth-card">
          <h2>{t("このワークフローは開けません")}</h2>
          <p className="muted">{error}</p>
        </div>
      </div>
    );
  if (!data || !w)
    return (
      <div className="auth-wrap">
        <span className="muted">読み込み中…</span>
      </div>
    );

  const graph = hydrateGraph(
    w.graph as Graph | undefined,
    (w as { assets?: { id: string; kind: string; url: string }[] }).assets,
  );

  // Auto-copy in flight (granted non-owner): brief interstitial while the copy lands.
  if (granted && userId && (w as { ownerId?: string }).ownerId !== userId && !copyError) {
    return (
      <div className="auth-wrap">
        <span className="muted" role="status">
          {copying ? t("ワークフローをコピーしています…") : t("読み込み中…")}
        </span>
      </div>
    );
  }

  // No plan: the copy endpoint requires a subscription, so land on the plan
  // picker over the real canvas; the next visit after subscribing copies.
  if (copyError?.code === "subscription_required") {
    return <SubscriptionWall canvasGraph={graph} />;
  }

  // Other copy failures (copy_refs_unavailable, network, ...): say so clearly
  // on the shared page with a retry, never a bare toast over the wall.
  if (copyError) {
    return (
      <div className="auth-wrap">
        <div className="card auth-card">
          <h2>{t("コピーできませんでした")}</h2>
          <p className="muted">{copyError.message ?? t("コピーに失敗しました")}</p>
          <button className="btn btn-primary" disabled={copying} onClick={() => void doCopy()}>
            {copying ? t("ワークフローをコピーしています…") : t("もう一度試す")}
          </button>
        </div>
      </div>
    );
  }

  // Locked view (logged out, or logged in without access): the whole screen is
  // the wall's blurred real canvas behind the login prompt.
  return <SubscriptionWall canvasGraph={graph} />;
}
