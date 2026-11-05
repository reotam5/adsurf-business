import { useEffect, useState } from "react";
import { studio, type AdminReport } from "../api";
import { toast } from "../toasts";

export function AdminPage() {
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [error, setError] = useState("");
  const [refunds,setRefunds]=useState<Array<{id:string;orderId:string;status:string;failureReason:string|null;updatedAt:string}>>([]);
  const [orderId,setOrderId]=useState("");
  const [refundStatus,setRefundStatus]=useState("");
  const [busy, setBusy] = useState(false);

  const load = () => studio.adminReports().then((r) => { setReports(r.reports); setError(""); }).catch((e) => { setError(e.message); setReports([]); });
  useEffect(() => { load();studio.adminRefunds().then(r=>setRefunds(r.refunds)).catch(e=>setRefundStatus(e.message)); }, []);
  const refund=async()=>{
    if(busy||!orderId.trim())return;
    if(!window.confirm("注文 "+orderId.trim()+" を全額返金します。成功後は作者の売上を差し引き、購入者のアクセスを取り消します。実行しますか？"))return;
    setBusy(true);try{const r=await studio.adminRefund(orderId.trim());setRefundStatus(r.attempt.status==="completed"?"全額返金とアクセス取り消しが完了しました。":r.pending?"返金の結果を確認中です。完了ではありません。":"返金状態: "+r.attempt.status);}catch(e:any){setRefundStatus(e.message)}finally{try{setRefunds((await studio.adminRefunds()).refunds)}catch{/* Keep the immediate action result if the list refresh fails. */}setBusy(false)}
  };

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
      <section style={{marginBottom:28}}>
        <h2>ワークフロー購入の返金</h2>
        <p className="muted">運営が判断する全額返金です。返金期間は支払いから1週間。作者の出金は販売から2週間保留されます。</p>
        <div style={{display:"flex",gap:8,maxWidth:700}}><input className="input" aria-label="返金する注文ID" placeholder="注文ID" value={orderId} onChange={e=>setOrderId(e.target.value)}/><button className="btn" style={{whiteSpace:"nowrap",minWidth:112}} disabled={busy||!orderId.trim()} onClick={refund}>{busy?"確認中…":"全額返金"}</button></div>
        {refundStatus&&<p role="status">{refundStatus}</p>}
        {refunds.length>0&&<table className="table"><thead><tr><th>注文</th><th>返金状態</th><th>最終更新</th></tr></thead><tbody>{refunds.map(r=><tr key={r.id}><td><button className="btn btn-sm" onClick={()=>setOrderId(r.orderId)}>{r.orderId}</button></td><td>{r.status==="completed"?"完了":r.status==="failed"?"失敗":r.status==="merchant_succeeded"?"返金済み・アクセス処理中":"処理中・結果確認待ち"}{r.failureReason&&<div className="muted">{r.failureReason}</div>}</td><td>{new Date(r.updatedAt).toLocaleString("ja-JP")}</td></tr>)}</tbody></table>}
      </section>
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
