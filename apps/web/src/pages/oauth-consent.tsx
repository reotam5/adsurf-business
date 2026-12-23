import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { authClient } from "../auth";
import { LanguageSelect } from "../language-select";
import "./oauth-consent.css";
type Context = { clientName: string | null; redirectUri: string; scopes: string[] };

type Phase = "loading" | "ready" | "submitting" | "invalid" | "restart" | "account" | "login";

const copy = {
  en: {
    loading: "Checking the request...",
    title: "Allow this app to connect to AdSurf?",
    unverified: 'This app calls itself "{{name}}". AdSurf has not verified this name.',
    unnamed: "This app has not provided a name.",
    account: "SIGNED IN AS",
    destination: "AFTER YOU CHOOSE, YOU RETURN TO",
    capability: "This app will have full access to your AdSurf account",
    within: "Within your existing account permissions, it can:",
    workflows: "View, create, edit and delete workflows.",
    generate: "Run generations using your credits.",
    assets: "Upload, download, manage and delete files and assets.",
    billing: "Start purchases and card setup, check orders, and cancel subscriptions.",
    creator: "View creator earnings and start payout account setup.",
    admin: "Use moderation and refund tools only if your account already has admin access.",
    scopes: "Requested sign-in permissions",
    openid: "Identify your account",
    profile: "Read your name and profile",
    email: "Read your email address",
    offline_access: "Continue access without repeated sign-in",
    unknown: "Unrecognized permission",
    trust: "Only allow apps you trust.",
    allow: "Allow",
    cancel: "Cancel",
    sending: "Submitting your choice...",
    invalid: "This connection request is not valid",
    invalidBody: "Start again from the app that sent you here. No connection details are shown for this request.",
    restart: "We could not confirm your choice",
    restartBody:
      "This request can only be used once. Your choice may have gone through. Start a new connection request from the app that sent you here; do not retry this page.",
    accountChanged: "Your account changed",
    accountBody: "Start a new connection request from the app so it matches the account you are using.",
    login: "Sign in to review this request",
    loginBody: "You need to sign in before you can review and allow this connection.",
    signIn: "Sign in",
    home: "Go to AdSurf",
  },
  ja: {
    loading: "リクエストを確認しています…",
    title: "このアプリのAdSurf連携を許可しますか？",
    unverified: "このアプリは「{{name}}」と名乗っています。AdSurfはこの名前を確認していません。",
    unnamed: "このアプリは名前を提供していません。",
    account: "ログイン中のアカウント",
    destination: "操作後の戻り先",
    capability: "このアプリはAdSurfアカウントのすべての機能を使えるようになります",
    within: "現在のアカウント権限の範囲で、次の操作ができます。",
    workflows: "ワークフローの閲覧・作成・編集・削除。",
    generate: "クレジットを使って生成を実行。",
    assets: "ファイルや素材のアップロード・ダウンロード・管理・削除。",
    billing: "購入やカード設定の開始、注文の確認、サブスクリプションの解約。",
    creator: "クリエイター収益の確認、振込先アカウントの設定開始。",
    admin: "アカウントに管理者権限がある場合のみ、モデレーションや返金の操作ができます。",
    scopes: "要求されているログイン権限",
    openid: "アカウントの識別",
    profile: "名前・プロフィールの読み取り",
    email: "メールアドレスの読み取り",
    offline_access: "繰り返しログインせずにアクセスを継続",
    unknown: "不明な権限",
    trust: "信頼できるアプリのみ許可してください。",
    allow: "許可する",
    cancel: "キャンセル",
    sending: "選択を送信しています…",
    invalid: "この連携リクエストは無効です",
    invalidBody: "連携元のアプリから、もう一度開始してください。このリクエストの詳細は表示しません。",
    restart: "選択の結果を確認できませんでした",
    restartBody:
      "このリクエストは1回限りです。選択が反映された可能性があります。このページでは再試行せず、連携元のアプリから新しいリクエストを開始してください。",
    accountChanged: "アカウントが変更されました",
    accountBody: "現在のアカウントで連携するには、連携元のアプリから新しいリクエストを開始してください。",
    login: "ログインしてリクエストを確認",
    loginBody: "この連携を確認・許可するには、ログインが必要です。",
    signIn: "ログイン",
    home: "AdSurfへ戻る",
  },
};

const knownScopes = new Set(["openid", "profile", "email", "offline_access"]);

export function safeConsentReturn(raw: string, target: string) {
  try {
    const a = new URL(raw),
      b = new URL(target);
    return (
      !["javascript:", "data:", "file:", "vbscript:", "blob:"].includes(a.protocol) &&
      a.protocol === b.protocol &&
      a.host === b.host &&
      a.pathname === b.pathname &&
      !a.username &&
      !a.password
    );
  } catch {
    return false;
  }
}

export function OAuthConsentPage() {
  const { i18n } = useTranslation(),
    c = copy[i18n.language === "en" ? "en" : "ja"];
  const [phase, setPhase] = useState<Phase>("loading"),
    [context, setContext] = useState<Context | null>(null),
    [email, setEmail] = useState("");
  const owner = useRef(""),
    pending = useRef(false),
    alive = useRef(true),
    query = useRef(window.location.search.slice(1));
  const base = import.meta.env.VITE_API_URL || "";
  const hide = (next: Phase) => {
    setContext(null);
    setPhase(next);
  };
  useEffect(() => {
    alive.current = true;
    let canceled = false;
    void (async () => {
      try {
        const s = await authClient.getSession({ query: { disableCookieCache: true } });
        if (canceled) return;
        if (s.error) throw Error();
        if (!s.data?.user) {
          hide("login");
          return;
        }

        owner.current = s.data.user.id;
        setEmail(s.data.user.email);
        const r = await fetch(`${base}/api/oauth/consent-context?${query.current}`, {
          credentials: "include",
          cache: "no-store",
        });
        const data = await r.json();
        if (canceled) return;
        if (!r.ok) {
          hide(["account_changed", "consent_bound_elsewhere"].includes(data?.error?.code) ? "account" : "invalid");
          return;
        }

        if (
          !Array.isArray(data.scopes) ||
          !data.scopes.every((x: unknown) => typeof x === "string") ||
          typeof data.redirectUri !== "string" ||
          !(data.clientName === null || typeof data.clientName === "string")
        )
          throw Error();
        setContext(data);
        setPhase("ready");
      } catch {
        if (!canceled) hide("invalid");
      }
    })();
    return () => {
      canceled = true;
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const check = async () => {
      if (pending.current || !owner.current) return;
      try {
        const s = await authClient.getSession({ query: { disableCookieCache: true } });
        if (!s.error && s.data?.user?.id !== owner.current) hide("account");
      } catch {
        /* Decision performs a fresh check too. */
      }
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, []);
  const decide = async (accept: boolean) => {
    if (pending.current || phase !== "ready" || !context) return;
    pending.current = true;
    setPhase("submitting");
    let posted = false;
    try {
      const s = await authClient.getSession({ query: { disableCookieCache: true } });
      if (s.error) throw Error();
      if (s.data?.user?.id !== owner.current) {
        hide("account");
        return;
      }

      posted = true;
      const r = await fetch(`${base}/api/oauth/consent-decision`, {
        method: "POST",
        credentials: "include",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oauth_query: query.current, accept }),
      });
      const data = await r.json();
      if (!alive.current) return;
      if (!r.ok) {
        hide(["account_changed", "consent_bound_elsewhere"].includes(data?.error?.code) ? "account" : "restart");
        return;
      }

      if (data?.redirect === true && typeof data.url === "string" && safeConsentReturn(data.url, context.redirectUri)) {
        window.location.assign(data.url);
        return;
      }

      hide("restart");
    } catch {
      if (alive.current) hide(posted ? "restart" : "invalid");
    } finally {
      pending.current = false;
    }
  };
  const login = () => {
    const next = "/oauth/consent?" + query.current;
    window.location.assign("/login?next=" + encodeURIComponent(next));
  };
  const terminal = phase === "invalid" || phase === "restart" || phase === "account" || phase === "login";
  return (
    <main className="oauth-page">
      <section className="oauth-card" aria-busy={phase === "loading" || phase === "submitting"}>
        <header>
          <img src="/brand-lockup.png" alt="AdSurf" />
          <LanguageSelect />
        </header>
        {phase === "loading" ? (
          <div className="oauth-loading" role="status">
            <h1>{c.loading}</h1>
            <span />
            <span />
            <span />
          </div>
        ) : terminal ? (
          <div className="oauth-terminal" role="alert">
            <h1>
              {phase === "restart"
                ? c.restart
                : phase === "account"
                  ? c.accountChanged
                  : phase === "login"
                    ? c.login
                    : c.invalid}
            </h1>
            <p>
              {phase === "restart"
                ? c.restartBody
                : phase === "account"
                  ? c.accountBody
                  : phase === "login"
                    ? c.loginBody
                    : c.invalidBody}
            </p>
            {phase === "login" ? (
              <button className="oauth-allow" onClick={login}>
                {c.signIn}
              </button>
            ) : (
              <a className="oauth-home" href="/studio">
                {c.home}
              </a>
            )}
          </div>
        ) : (
          context && (
            <>
              <h1>{c.title}</h1>
              <p className="oauth-client">
                {context.clientName ? c.unverified.replace("{{name}}", context.clientName) : c.unnamed}
              </p>
              <dl className="oauth-facts">
                <div>
                  <dt>{c.account}</dt>
                  <dd>{email}</dd>
                </div>
                <div>
                  <dt>{c.destination}</dt>
                  <dd>{context.redirectUri}</dd>
                </div>
              </dl>
              <section className="oauth-access">
                <h2>{c.capability}</h2>
                <p>{c.within}</p>
                <ul>
                  {(["workflows", "generate", "assets", "billing", "creator", "admin"] as const).map((k) => (
                    <li key={k}>{c[k]}</li>
                  ))}
                </ul>
                <p className="oauth-trust">{c.trust}</p>
              </section>
              <section className="oauth-scopes">
                <h2>{c.scopes}</h2>
                <ul>
                  {context.scopes.map((s, i) => (
                    <li key={s + i}>
                      <code>{s}</code>
                      <span>
                        {knownScopes.has(s) ? c[s as "openid" | "profile" | "email" | "offline_access"] : c.unknown}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
              <div className="oauth-actions">
                <button disabled={phase === "submitting"} onClick={() => void decide(false)}>
                  {c.cancel}
                </button>
                <button className="oauth-allow" disabled={phase === "submitting"} onClick={() => void decide(true)}>
                  {c.allow}
                </button>
              </div>
              {phase === "submitting" && (
                <p role="status" className="oauth-progress">
                  {c.sending}
                </p>
              )}
            </>
          )
        )}
      </section>
    </main>
  );
}
