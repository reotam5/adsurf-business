import { useEffect, useState } from "react";
import { studio, type AdminReport } from "../api";
import { toast } from "../toasts";

export function AdminPage() {
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => studio.adminReports().then((r) => { setReports(r.reports); setError(""); }).catch((e) => { setError(e.message); setReports([]); });
  useEffect(() => { load(); }, []);

  const unpublish = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try { await studio.adminUnpublish(id); toast("非公開にしました。"); await load(); }
    catch (e: any) { toast(e.message, true); }
    finally { setBusy(false); }
  };
  const suspend = async (userId?: string | null) => {
    if (!userId || busy) return;
    const reason = window.prompt("停止理由を入力してください");
    if (!reason) return;
    setBusy(true);
    try { await studio.adminSuspend(userId, reason); toast("アカウントを停止しました。"); await load(); }
    catch (e: any) { toast(e.message, true); }
    finally { setBusy(false); }
  };

  if (error) return <div className="empty-note">運営画面を開けません: {error}</div>;

  return (
    <>
      <h1 className="page-title">運営・通報対応</h1>
      <p className="page-sub">通報されたワークフローの確認、非公開化、アカウント停止を行います。</p>
      {reports === null ? <p className="muted">読み込み中…</p> : reports.length === 0 ? (
        <div className="empty-note">未対応の通報はありません。</div>
      ) : (
        <table className="table">
          <thead><tr><th>ワークフロー</th><th>理由</th><th>通報日時</th><th>状態</th><th></th></tr></thead>
          <tbody>
            {reports.map((r) => (
              <tr key={r.id}>
                <td>{r.workflowName ?? r.workflowId}</td>
                <td style={{ maxWidth: 260 }}>{r.reason}</td>
                <td>{new Date(r.createdAt).toLocaleString("ja-JP")}</td>
                <td><span className="badge">{r.status}</span><div className="muted">{r.workflowStatus === "active" ? "公開対象" : r.workflowStatus === "suspended" ? "非公開化済み" : r.workflowStatus == null ? "元のワークフローなし" : "状態を確認できません"}</div>{r.ownerSuspended === true && <div className="muted">作者は停止済み</div>}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <button className="btn btn-sm" disabled={busy || r.workflowStatus !== "active"} onClick={() => unpublish(r.workflowId)}>非公開化</button>{" "}
                  <button className="btn btn-sm btn-accent" disabled={busy || !r.ownerId || r.ownerSuspended !== false} onClick={() => suspend(r.ownerId)}>作者を停止</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
