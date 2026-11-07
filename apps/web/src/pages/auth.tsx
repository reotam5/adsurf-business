import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { authClient } from "../auth";
import "../landing.css";

// Better Auth emailOTPClient plugin surface (explicit contract instead of any-casts)
type OtpResult = { error?: { message?: string } | null };
type OtpClient = {
  sendVerificationOtp: (a: { email: string; type: "email-verification" }) => Promise<OtpResult>;
  verifyEmail: (a: { email: string; otp: string }) => Promise<OtpResult>;
};
const emailOtp = (): OtpClient | null => (authClient as unknown as { emailOtp?: OtpClient }).emailOtp ?? null;

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.1h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.2-2.1 3.7-5.1 3.7-8.6z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5.1L1.3 17.2C3.3 21.2 7.3 24 12 24z"/><path fill="#FBBC05" d="M5.2 14.3c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3L1.3 6.8C.5 8.4 0 10.1 0 12s.5 3.6 1.3 5.2l3.9-2.9z"/><path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.3 2.8 1.3 6.8l3.9 2.9c.9-2.9 3.6-5 6.8-5z"/></svg>
  );
}

function AuthShell({ tag, title, lead, children }: { tag: string; title: string; lead: string; children: ReactNode }) {
  return (
    <div className="land land-auth">
      <div className="land-sheet land-auth-sheet">
        <header className="land-topbar">
          <Link to="/" className="land-brand" aria-label="AdSurf トップへ">ADS<span className="land-lo">U</span>RF<sup>®</sup></Link>
          <span className="land-tag land-auth-crumb">ACCOUNT / アカウント</span>
        </header>
        <main className="land-grid land-auth-grid">
          <section className="land-auth-intro land-dots">
            <p className="land-boxtag">{tag}</p>
            <h1>{title}</h1>
            <p className="land-auth-lead">{lead}</p>
            <ul className="land-auth-steps">
              <li><span className="land-tag">/01 BUILD</span><span>造る — ノードをつないで作品を造る</span></li>
              <li><span className="land-tag">/02 SHARE</span><span>共有する — 造り方を世界中に教える</span></li>
              <li><span className="land-tag">/03 EARN</span><span>受け取る — 共有した作品から報酬を受け取る</span></li>
            </ul>
          </section>
          <section className="land-auth-panel">{children}</section>
        </main>
        <div className="land-strip land-auth-strip"><b>///</b>想像力が、作品になる。</div>
        <footer className="land-footer">
          <span>ADSURF® © {new Date().getFullYear()}</span>
          <nav aria-label="フッター">
            <Link to="/">トップに戻る</Link>
          </nav>
        </footer>
      </div>
    </div>
  );
}

export function AuthPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { next?: string };
  const next = typeof search.next === "string" ? search.next : "/studio";
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [verifyEmail, setVerifyEmail] = useState<string | null>(null);
  const [otp, setOtp] = useState("");

  const callbackPath = next.startsWith("/") && !next.startsWith("//") ? next : "/studio";

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    const fd = new FormData(e.currentTarget);
    const email = String(fd.get("email") ?? "").trim();
    const password = String(fd.get("password") ?? "");
    try {
      if (mode === "signup") {
        const result = await authClient.signUp.email({ name: String(fd.get("name") ?? "").trim() || email.split("@")[0], email, password });
        if (result.error) {
          setError("登録できませんでした。メールアドレスを確認してください。");
        } else {
          // Better Auth sendOnSignup already sends the verification code; never send a second one (replaces the in-flight code / rate limits).
          setVerifyEmail(email);
        }
      } else {
        const result = await authClient.signIn.email({ email, password });
        if (result.error) setError("メールアドレスまたはパスワードが違います。");
        else navigate({ to: callbackPath });
      }
    } catch {
      setError("通信に失敗しました。時間をおいて試してください。");
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const otp2 = emailOtp();
      if (!otp2) { setError("確認コード機能を利用できません。"); setBusy(false); return; }
      const result = await otp2.verifyEmail({ email: verifyEmail as string, otp: otp.trim() });
      if (result?.error) setError("コードが正しくありません。");
      else navigate({ to: callbackPath });
    } catch {
      setError("通信に失敗しました。");
    } finally {
      setBusy(false);
    }
  };

  const google = async () => {
    setError("");
    const result = await authClient.signIn.social({ provider: "google", callbackURL: `${window.location.origin}${callbackPath}` });
    if (result.error) setError("Googleログインに失敗しました。");
  };

  if (verifyEmail) {
    return (
      <AuthShell tag="VERIFY / メール確認" title="メールを確認。" lead={`${verifyEmail} に確認コードを送信しました。メールに記載されたコードを入力してください。`}>
        <div className="land-auth-panelhead">
          <h2>メールアドレスの確認</h2>
          <span className="land-tag">VERIFY</span>
        </div>
        <form onSubmit={verify} className="land-auth-form">
          <div className="land-auth-field">
            <label htmlFor="otp">CODE / 確認コード</label>
            <input id="otp" className="land-input" value={otp} onChange={(e) => setOtp(e.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="確認コード" required />
          </div>
          {error && <p className="land-auth-error" role="alert">{error}</p>}
          <button className="land-btn" disabled={busy}>{busy ? "確認中…" : "確認して始める"}<ArrowRight size={16} aria-hidden="true" className="land-ar" /></button>
        </form>
        <button type="button" className="land-btn land-ghost land-btn-sm" disabled={busy} onClick={async () => {
          setError("");
          const c = emailOtp();
          if (!c) { setError("確認コード機能を利用できません。"); return; }
          const r = await c.sendVerificationOtp({ email: verifyEmail, type: "email-verification" });
          if (r?.error) setError("再送信できませんでした。時間をおいて試してください。");
        }}>コードを再送信</button>
        <button type="button" className="land-btn land-ghost land-btn-sm" onClick={() => setVerifyEmail(null)}>戻る</button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      tag={mode === "login" ? "LOGIN / ログイン" : "SIGN UP / 新規登録"}
      title={mode === "login" ? "おかえりなさい。" : "はじめよう。"}
      lead={mode === "login" ? "ログインして、つづきから。" : "無料でアカウントを作成して、最初のワークフローを動かそう。"}
    >
      <div className="land-auth-panelhead">
        <h2>{mode === "login" ? "ログイン" : "無料登録"}</h2>
        <span className="land-tag">{mode === "login" ? "LOGIN" : "SIGN UP"}</span>
      </div>
      <div className="land-auth-tabs" role="tablist" aria-label="ログインまたは新規登録">
        <button type="button" role="tab" aria-selected={mode === "login"} className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>ログイン</button>
        <button type="button" role="tab" aria-selected={mode === "signup"} className={mode === "signup" ? "active" : ""} onClick={() => setMode("signup")}>新規登録</button>
      </div>
      <button type="button" className="land-btn land-ghost land-auth-google" onClick={google}>
        <GoogleIcon />
        Googleで{mode === "login" ? "ログイン" : "登録"}
      </button>
      <div className="land-auth-or">OR / メールで</div>
      <form onSubmit={submit} className="land-auth-form">
        {mode === "signup" && (
          <div className="land-auth-field">
            <label htmlFor="name">NAME / 名前</label>
            <input id="name" className="land-input" name="name" placeholder="名前" autoComplete="name" />
          </div>
        )}
        <div className="land-auth-field">
          <label htmlFor="email">EMAIL / メールアドレス</label>
          <input id="email" className="land-input" name="email" type="email" required placeholder="you@example.com" autoComplete="email" />
        </div>
        <div className="land-auth-field">
          <label htmlFor="password">PASSWORD / パスワード</label>
          <input id="password" className="land-input" name="password" type="password" required minLength={8} placeholder="8文字以上" autoComplete={mode === "signup" ? "new-password" : "current-password"} />
        </div>
        {error && <p className="land-auth-error" role="alert">{error}</p>}
        <button className="land-btn" disabled={busy}>{busy ? "送信中…" : mode === "login" ? "ログイン" : "登録して始める"}<ArrowRight size={16} aria-hidden="true" className="land-ar" /></button>
      </form>
      {mode === "signup" && <p className="land-auth-note">登録にはメールアドレスの確認が必要です。</p>}
    </AuthShell>
  );
}
