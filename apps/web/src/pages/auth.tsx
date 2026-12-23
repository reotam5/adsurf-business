import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { authClient } from "../auth";
import "../i18n";
import "../landing.css";
import { LanguageSelect } from "../language-select";

// Better Auth emailOTPClient plugin surface (explicit contract instead of any-casts)
const OTP_LENGTH = 6;

type OtpResult = { error?: { message?: string } | null };

type OtpClient = {
  sendVerificationOtp: (
    a: { email: string; type: "email-verification" },
    options: { headers: Record<string, string> },
  ) => Promise<OtpResult>;
  verifyEmail: (a: { email: string; otp: string }) => Promise<OtpResult>;
};

const emailOtp = (): OtpClient | null => (authClient as unknown as { emailOtp?: OtpClient }).emailOtp ?? null;

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.1h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.2-2.1 3.7-5.1 3.7-8.6z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5.1L1.3 17.2C3.3 21.2 7.3 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.2 14.3c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3L1.3 6.8C.5 8.4 0 10.1 0 12s.5 3.6 1.3 5.2l3.9-2.9z"
      />
      <path
        fill="#EA4335"
        d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.3 2.8 1.3 6.8l3.9 2.9c.9-2.9 3.6-5 6.8-5z"
      />
    </svg>
  );
}

function BrandMark() {
  return (
    <>
      <img src="/brand-lockup.png" alt="AdSurf" className="brand-img land-brand-full" />
      <img src="/brand-mark.png" alt="" className="brand-img land-brand-mark" />
    </>
  );
}

function AuthShell({ tag, title, lead, children }: { tag: string; title: string; lead: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="land land-auth">
      <div className="land-sheet land-auth-sheet">
        <header className="land-topbar">
          <Link to="/" className="land-brand" aria-label={t("auth.brandTop")}>
            <BrandMark />
          </Link>
          <span className="land-tag land-auth-crumb">{t("auth.crumb")}</span>
          <LanguageSelect />
        </header>
        <main className="land-grid land-auth-grid">
          <section className="land-auth-intro land-dots">
            <p className="land-boxtag">{tag}</p>
            <h1>{title}</h1>
            <p className="land-auth-lead">{lead}</p>
            <ul className="land-auth-steps">
              <li>
                <span className="land-tag">/01 BUILD</span>
                <strong>{t("auth.stepBuild")}</strong>
                <span>{t("auth.stepBuildD")}</span>
              </li>
              <li>
                <span className="land-tag">/02 SHARE</span>
                <strong>{t("auth.stepShare")}</strong>
                <span>{t("auth.stepShareD")}</span>
              </li>
              <li>
                <span className="land-tag">/03 EARN</span>
                <strong>{t("auth.stepEarn")}</strong>
                <span>{t("auth.stepEarnD")}</span>
              </li>
            </ul>
          </section>
          <section className="land-auth-panel">{children}</section>
        </main>
        <div className="land-strip land-auth-strip">
          <b>///</b>
          {t("auth.strip")}
        </div>
        <footer className="land-footer">
          <span>ADSURF® © {new Date().getFullYear()}</span>
          <nav aria-label={t("auth.footerLabel")}>
            <Link to="/">{t("auth.backHome")}</Link>
          </nav>
        </footer>
      </div>
    </div>
  );
}

export function AuthPage() {
  const { t, i18n } = useTranslation();
  const emailOptions = { headers: { "Accept-Language": i18n.language === "en" ? "en" : "ja" } };
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { next?: string };
  const next = typeof search.next === "string" ? search.next : "/studio";
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [verifyEmail, setVerifyEmail] = useState<string | null>(null);
  const [otp, setOtp] = useState("");

  const callbackPath =
    next !== "/" &&
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.includes("\\") &&
    !/^\/login(?:[/?#]|$)/.test(next)
      ? next
      : "/studio";
  const session = authClient.useSession();
  useEffect(() => {
    if (!session.isPending && session.data?.user && !verifyEmail) navigate({ to: callbackPath, replace: true });
  }, [session.isPending, session.data?.user?.id, verifyEmail, callbackPath, navigate]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    const fd = new FormData(e.currentTarget);
    const email = String(fd.get("email") ?? "").trim();
    const password = String(fd.get("password") ?? "");
    try {
      if (mode === "signup") {
        const result = await authClient.signUp.email(
          { name: String(fd.get("name") ?? "").trim() || email.split("@")[0], email, password },
          emailOptions,
        );
        if (result.error) {
          setError(t("auth.errSignup"));
        } else {
          // Better Auth sendOnSignup already sends the verification code; never send a second one (replaces the in-flight code / rate limits).
          setVerifyEmail(email);
        }
      } else {
        const result = await authClient.signIn.email({ email, password }, emailOptions);
        if (result.error) setError(t("auth.errCred"));
        else window.location.replace(callbackPath);
      }
    } catch {
      setError(t("auth.errNet"));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    if (!verifyEmail || otp.length !== OTP_LENGTH) return;
    setError("");
    setBusy(true);
    try {
      const otp2 = emailOtp();
      if (!otp2) {
        setError(t("auth.errNoOtp"));
        setBusy(false);
        return;
      }

      const result = await otp2.verifyEmail({ email: verifyEmail, otp });
      if (result?.error) setError(t("auth.errCode"));
      else window.location.replace(callbackPath);
    } catch {
      setError(t("auth.errNetShort"));
    } finally {
      setBusy(false);
    }
  };

  const google = async () => {
    setError("");
    const result = await authClient.signIn.social({
      provider: "google",
      callbackURL: `${window.location.origin}${callbackPath}`,
    });
    if (result.error) setError(t("auth.errGoogle"));
  };

  if (verifyEmail) {
    return (
      <AuthShell
        tag={t("auth.tagVerify")}
        title={t("auth.verifyHead")}
        lead={t("auth.verifyLead", { email: verifyEmail })}
      >
        <div className="land-auth-panelhead">
          <h2>{t("auth.verifyHead")}</h2>
          <span className="land-tag">VERIFY</span>
        </div>
        <form onSubmit={verify} className="land-auth-form">
          <div className="land-auth-field">
            <label htmlFor="otp">{t("auth.labelCode")}</label>
            <div className="land-otp">
              <div className="land-otp-slots" aria-hidden="true">
                {Array.from({ length: OTP_LENGTH }, (_, index) => (
                  <span key={index} data-active={index === Math.min(otp.length, OTP_LENGTH - 1)}>
                    {otp[index]}
                  </span>
                ))}
              </div>
              <input
                id="otp"
                className="land-otp-input"
                value={otp}
                onChange={(e) =>
                  setOtp(
                    e.target.value
                      .normalize("NFKC")
                      .replace(/[^0-9]/g, "")
                      .slice(0, OTP_LENGTH),
                  )
                }
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern={`[0-9]{${OTP_LENGTH}}`}
                required
              />
            </div>
          </div>
          {error && (
            <p className="land-auth-error" role="alert">
              {error}
            </p>
          )}
          <button className="land-btn" disabled={busy || otp.length !== OTP_LENGTH}>
            {busy ? t("auth.verifying") : t("auth.verifySubmit")}
            <ArrowRight size={16} aria-hidden="true" className="land-ar" />
          </button>
        </form>
        <button
          type="button"
          className="land-btn land-ghost land-btn-sm"
          disabled={busy}
          onClick={async () => {
            setError("");
            const c = emailOtp();
            if (!c) {
              setError(t("auth.errNoOtp"));
              return;
            }

            const r = await c.sendVerificationOtp({ email: verifyEmail, type: "email-verification" }, emailOptions);
            if (r?.error) setError(t("auth.errResend"));
          }}
        >
          {t("auth.resend")}
        </button>
        <button
          type="button"
          className="land-btn land-ghost land-btn-sm"
          onClick={() => {
            setVerifyEmail(null);
            setOtp("");
            setError("");
          }}
        >
          {t("auth.back")}
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      tag={mode === "login" ? t("auth.tagLogin") : t("auth.tagSignup")}
      title={mode === "login" ? t("auth.titleLogin") : t("auth.titleSignup")}
      lead={mode === "login" ? t("auth.leadLogin") : t("auth.leadSignup")}
    >
      <div className="land-auth-panelhead">
        <h2>{mode === "login" ? t("auth.headLogin") : t("auth.headSignup")}</h2>
        <span className="land-tag">{mode === "login" ? "LOGIN" : "SIGN UP"}</span>
      </div>
      <div className="land-auth-tabs" role="tablist" aria-label={t("auth.tablist")}>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "login"}
          className={mode === "login" ? "active" : ""}
          onClick={() => setMode("login")}
        >
          {t("auth.tabLogin")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signup"}
          className={mode === "signup" ? "active" : ""}
          onClick={() => setMode("signup")}
        >
          {t("auth.tabSignup")}
        </button>
      </div>
      <button type="button" className="land-btn land-ghost land-auth-google" onClick={google}>
        <GoogleIcon />
        {mode === "login" ? t("auth.googleLogin") : t("auth.googleSignup")}
      </button>
      <div className="land-auth-or">{t("auth.orEmail")}</div>
      <form onSubmit={submit} className="land-auth-form">
        {mode === "signup" && (
          <div className="land-auth-field">
            <label htmlFor="name">{t("auth.labelName")}</label>
            <input id="name" className="land-input" name="name" placeholder={t("auth.phName")} autoComplete="name" />
          </div>
        )}
        <div className="land-auth-field">
          <label htmlFor="email">{t("auth.labelEmail")}</label>
          <input
            id="email"
            className="land-input"
            name="email"
            type="email"
            required
            placeholder="you@example.com"
            autoComplete="email"
          />
        </div>
        <div className="land-auth-field">
          <label htmlFor="password">{t("auth.labelPassword")}</label>
          <input
            id="password"
            className="land-input"
            name="password"
            type="password"
            required
            minLength={8}
            placeholder={t("auth.phPassword")}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
          />
        </div>
        {error && (
          <p className="land-auth-error" role="alert">
            {error}
          </p>
        )}
        <button className="land-btn" disabled={busy}>
          {busy ? t("auth.sending") : mode === "login" ? t("auth.submitLogin") : t("auth.submitSignup")}
          <ArrowRight size={16} aria-hidden="true" className="land-ar" />
        </button>
      </form>
      {mode === "signup" && <p className="land-auth-note">{t("auth.signupNote")}</p>}
    </AuthShell>
  );
}
