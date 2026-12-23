import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, Fragment } from "react";
/* Keep JA heading phrases whole so no lone character wraps (split after 、。, at spaces in EN) */
function phraseParts(text: string) {
  return text
    .split(/(?<=[。.、])\s*|\s+/)
    .filter(Boolean)
    .map((part, i) => (
      <Fragment key={i}>
        {i > 0 && /\s/.test(text) ? " " : null}
        <span style={{ display: "inline-block", maxWidth: "100%" }}>{part}</span>
      </Fragment>
    ));
}
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api, billing, type BillingCatalog } from "./api";
import { EmbeddedCheckoutModal } from "./embedded-checkout";
import { authClient, signOutWithConnect } from "./auth";
import { onCreditsRefresh } from "./credits-refresh";
import { afterCheckoutReturn } from "./checkout-completion";
import { GraphPreview } from "./editor/graph-preview";
import { PlanCard, RECOMMENDED_PLAN, PLAN_LABELS } from "./plan-card";
import { onboarding } from "./onboarding-api";
import { SurveyPages } from "./onboarding-survey";
import {
  clearCanvasDestination,
  readCanvasDestination,
  rememberCanvasDestination,
  safeCanvasDestination,
} from "./onboarding-continuation";
// Decorative dummy canvas only. No workflow, prompt, asset, or private API read.
function AnonymousCanvas() {
  return (
    <svg className="srv-anon-canvas" viewBox="0 0 1000 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id="srv-anon-dots" width="24" height="24" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="#999" />
        </pattern>
      </defs>
      <rect width="1000" height="800" fill="var(--ap-tile,#ececec)" />
      <rect width="1000" height="800" fill="url(#srv-anon-dots)" />
      <g fill="none" stroke="var(--ap-ink,#555)" strokeWidth="3">
        <path d="M330 260H430V465H520M330 260H410V120H680" />
      </g>
      {[
        [60, 150],
        [520, 360],
        [680, 40],
      ].map(([x, y], i) => (
        <g key={i} transform={`translate(${x},${y})`}>
          <rect width="270" height="250" fill="var(--ap-sheet,#fff)" stroke="var(--ap-ink,#555)" strokeWidth="2" />
          <rect width="270" height="30" fill="var(--ap-mute,#999)" />
          <rect x="18" y="48" width="234" height="142" fill={i === 1 ? "#c5c5c5" : "#dadada"} />
          <rect x="18" y="207" width="140" height="8" fill="var(--ap-mute,#888)" />
          <rect x="18" y="226" width="212" height="7" fill="var(--ap-mute,#bbb)" />
          <circle cx="270" cy="110" r="7" fill="var(--ap-ink,#555)" />
          <circle cy="110" r="7" fill="var(--ap-ink,#555)" />
        </g>
      ))}
    </svg>
  );
}

export function SubscriptionWall({
  returnedFromCheckout = false,
  canvasGraph,
}: {
  returnedFromCheckout?: boolean;
  canvasGraph?: import("./api").Graph;
}) {
  const { t } = useTranslation(),
    navigate = useNavigate(),
    session = authClient.useSession();
  const [carousel, setCarousel] = useState(1),
    grid = useRef<HTMLDivElement>(null);
  const [interval, setInterval] = useState<"month" | "year">("year");
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null),
    [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    if (session.data?.user)
      billing
        .catalog()
        .then((x) => {
          if (live) setCatalog(x);
        })
        .catch(() => {
          if (live) setError(true);
        });
    return () => {
      live = false;
    };
  }, [session.data?.user?.id]);
  const next = safeCanvasDestination(window.location.pathname) ?? "/studio";
  const owner = session.data?.user?.id ?? "",
    storageKey = `adsurf:onboarding-checkout:${owner}`;
  const [selected, setSelected] = useState<string>(() => {
    try {
      return sessionStorage.getItem(storageKey) ?? "";
    } catch {
      return "";
    }
  });
  const [mountLoading, setMountLoading] = useState(true);
  const [checkout, setCheckout] = useState<{
      clientSecret: string;
      publishableKey: string;
      planSession?: { sessionId: string; itemKey: string } | null;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [checkoutError, setCheckoutError] = useState(false),
    [confirming, setConfirming] = useState(false),
    [pending, setPending] = useState(returnedFromCheckout);
  const generation = useRef(0),
    alive = useRef(true),
    starting = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, [owner]);
  const confirmPlan = useCallback(async () => {
    const attempt = ++generation.current;
    setCheckout(null);
    setBusy(false);
    setConfirming(true);
    setPending(false);
    setCheckoutError(false);
    for (let i = 0; i < 10; i++) {
      try {
        if (i === 0 || i === 4)
          await api("/api/studio/billing/checkout/reconcile-plan", { method: "POST", body: "{}" }).catch(() => {});
        const fresh = await billing.balance();
        if (!alive.current || attempt !== generation.current) return;
        const until = fresh.plan?.activeUntil ? Date.parse(fresh.plan.activeUntil) : 0;
        if (fresh.plan?.planKey && until > Date.now()) {
          try {
            sessionStorage.removeItem(storageKey);
          } catch {}

          clearCanvasDestination(owner);
          window.location.replace(next);
          return;
        }
      } catch {}

      if (i < 9) await new Promise((r) => setTimeout(r, 1500));
      if (!alive.current || attempt !== generation.current) return;
    }

    setConfirming(false);
    setPending(true);
  }, [owner, next, storageKey]);
  useEffect(() => {
    if (returnedFromCheckout && owner) void confirmPlan();
  }, [returnedFromCheckout, owner, confirmPlan]);
  const back = useCallback(() => {
    if (starting.current) return;
    generation.current++;
    setCheckout(null);
    setBusy(false);
    setCheckoutError(false);
    setConfirming(false);
    setPending(false);
  }, []);
  const completed = useCallback(() => {
    void confirmPlan();
  }, [confirmPlan]);
  const start = async (plan: string) => {
    if (starting.current) return;
    starting.current = true;
    const attempt = ++generation.current;
    setSelected(plan);
    setMountLoading(true);
    setBusy(true);
    setCheckoutError(false);
    setPending(false);
    try {
      sessionStorage.setItem(storageKey, plan);
    } catch {}

    rememberCanvasDestination(owner, next);
    try {
      const r = await billing.checkout(plan, next, interval);
      if (!alive.current || attempt !== generation.current) return;
      if (!r.checkout?.clientSecret || !r.checkout.publishableKey) throw new Error("embedded checkout unavailable");
      setCheckout({
        clientSecret: r.checkout.clientSecret,
        publishableKey: r.checkout.publishableKey,
        planSession: r.checkout.id ? { sessionId: r.checkout.id, itemKey: plan } : null,
      });
    } catch (e: any) {
      if (alive.current && attempt === generation.current) {
        if (e?.code === "plan_checkout_in_progress" || e?.code === "plan_already_active") {
          void confirmPlan();
        } else setCheckoutError(true);
      }
    } finally {
      starting.current = false;
      if (alive.current && attempt === generation.current) setBusy(false);
    }
  };
  const paymentView = !!checkout || busy || checkoutError || confirming || pending;

  useLayoutEffect(() => {
    const el = grid.current;
    if (!el || !catalog || paymentView || !window.matchMedia("(max-width:767px)").matches) return;
    const index = catalog.plans.findIndex((p) => p.key === RECOMMENDED_PLAN),
      card = el.children[index] as HTMLElement | undefined;
    if (card) {
      el.scrollLeft = card.offsetLeft - el.offsetLeft - (el.clientWidth - card.clientWidth) / 2;
      setCarousel(index);
    }
  }, [catalog, paymentView]);
  const goToPlan = (index: number) => {
    const el = grid.current;
    if (!el) return;
    const i = Math.max(0, Math.min((catalog?.plans.length ?? 1) - 1, index)),
      card = el.children[i] as HTMLElement | undefined;
    if (card) {
      el.scrollTo({
        left: card.offsetLeft - el.offsetLeft - (el.clientWidth - card.clientWidth) / 2,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
      setCarousel(i);
    }
  };
  const annualSaving = catalog
    ? Math.min(
        ...catalog.plans.map((p) =>
          p.intervals?.month && p.intervals.year
            ? Math.floor(
                ((p.intervals.month.amountMinor * 12 - p.intervals.year.amountMinor) * 100) /
                  (p.intervals.month.amountMinor * 12),
              )
            : 0,
        ),
      )
    : 0;
  const login = () => navigate({ to: "/login", search: { next } });
  const select = (plan: string) => {
    void start(plan);
  };
  return (
    <div
      className={`locked-wrap sub-wall sub-wall-isolated${paymentView ? " chk-stage" : ""}${session.data?.user ? "" : " srv-anon-wall"}`}
    >
      <div className="locked-canvas" aria-hidden="true">
        {canvasGraph ? (
          <GraphPreview graph={canvasGraph} />
        ) : session.data?.user ? (
          <GraphPreview placeholder />
        ) : (
          <AnonymousCanvas />
        )}
      </div>
      <section
        className={`sub-wall-content${paymentView ? " chk-payment" : ""}`}
        aria-label={t(session.data?.user ? "プランを選んで、制作をはじめて、インセンティブを稼ぐ。" : "srv.login.lead")}
      >
        {paymentView ? (
          <>
            <header className="sub-wall-header">
              <span className="sub-wall-eyebrow">{t("sub.wall.eyebrow")}</span>
              <h1>
                <span className="sub-wall-title-accent">{t("お支払い")}</span>
              </h1>
              <button className="chk-back" disabled={busy || confirming || pending} onClick={back}>
                {t("chk.back")}
              </button>
            </header>
            {(busy || checkout || confirming || pending || checkoutError) && (
              <div className="chk-surface" aria-busy={busy || (!!checkout && mountLoading) || confirming}>
                {(busy || (checkout && mountLoading) || confirming) && (
                  <div className="chk-surface-loading" role="status">
                    <span className="chk-loading">
                      <span className="chk-loading-ticks" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span>{t(confirming ? "chk.confirming" : "chk.loading")}</span>
                    </span>
                  </div>
                )}
                {checkout && (
                  <EmbeddedCheckoutModal
                    {...checkout}
                    inline
                    onMountLoading={setMountLoading}
                    onClose={back}
                    onCompleted={completed}
                  />
                )}
                <div
                  className={`chk-state${pending || checkoutError ? " chk-surface-message" : ""}`}
                  role={checkoutError ? "alert" : "status"}
                >
                  {busy || confirming ? null : pending ? (
                    <>
                      <p>{t("chk.pending")}</p>
                      <button className="btn" onClick={completed}>
                        {t("もう一度確認する")}
                      </button>
                    </>
                  ) : checkoutError ? (
                    <>
                      <p>{t("auth.errNet")}</p>
                      <button className="btn" onClick={() => void start(selected)}>
                        {t("srv.retry")}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <header className="sub-wall-header">
              <span className="sub-wall-eyebrow">
                {t(session.data?.user ? "sub.wall.eyebrow" : "srv.login.eyebrow")}
              </span>
              <h1>
                {phraseParts(t(session.data?.user ? "sub.wall.titleLead" : "srv.login.lead"))} <br />
                <span className="sub-wall-title-accent">
                  {t(session.data?.user ? "sub.wall.titleAccent" : "srv.login.accent")}
                </span>
              </h1>
              {catalog?.plans.some((p) => p.valuePolicy) && <p className="val-capability">{t("val.capability")}</p>}
              {!session.data?.user && <p>{t("srv.login.sub")}</p>}
            </header>
            {session.data?.user ? (
              catalog ? (
                <>
                  {catalog.plans.some((p) => p.currency === "usd") && (
                    <div className="val-billing-toggle" role="group" aria-label={t("請求間隔")}>
                      {(["month", "year"] as const).map((i) => (
                        <button
                          key={i}
                          className={interval === i ? "active" : ""}
                          aria-pressed={interval === i}
                          onClick={() => setInterval(i)}
                        >
                          {t(i === "year" ? "年払い" : "月払い")}
                          {i === "year" && annualSaving > 0 && (
                            <span className="val-toggle-save">{annualSaving}%+ OFF</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                  {catalog.plans.some((p) => p.currency === "usd") && (
                    <nav className="val-carousel-controls" aria-label={t("val.comparePlans")}>
                      <button
                        type="button"
                        disabled={carousel === 0}
                        aria-label={t("val.previousPlan")}
                        onClick={() => goToPlan(carousel - 1)}
                      >
                        ‹
                      </button>
                      <span>{t("val.swipeCompare")}</span>
                      <button
                        type="button"
                        disabled={carousel === catalog.plans.length - 1}
                        aria-label={t("val.nextPlan")}
                        onClick={() => goToPlan(carousel + 1)}
                      >
                        ›
                      </button>
                    </nav>
                  )}
                  <div
                    ref={grid}
                    onScroll={(e) => {
                      const el = e.currentTarget,
                        center = el.getBoundingClientRect().left + el.clientWidth / 2;
                      let best = 0,
                        distance = Infinity;
                      Array.from(el.children).forEach((child, i) => {
                        const box = child.getBoundingClientRect(),
                          d = Math.abs(box.left + box.width / 2 - center);
                        if (d < distance) {
                          best = i;
                          distance = d;
                        }
                      });
                      setCarousel(best);
                    }}
                    className={`plan-grid${catalog.plans.some((p) => p.currency === "usd") ? " val-usd-grid" : ""}`}
                  >
                    {catalog.plans.map((p) => (
                      <PlanCard
                        key={p.key}
                        plan={p}
                        interval={interval}
                        recommended={p.key === RECOMMENDED_PLAN}
                        selected={selected === p.key}
                        busy={busy}
                        available={catalog.purchasesEnabled === true && p.available === true}
                        onSelect={() => select(p.key)}
                      />
                    ))}
                  </div>
                  {catalog.plans.some((p) => p.currency === "usd") && (
                    <div className="val-carousel-position">
                      <div className="val-carousel-dots">
                        {catalog.plans.map((p, i) => (
                          <button
                            type="button"
                            key={p.key}
                            className={carousel === i ? "active" : ""}
                            aria-label={t("val.showPlan", { plan: PLAN_LABELS[p.key] })}
                            aria-pressed={carousel === i}
                            onClick={() => goToPlan(i)}
                          >
                            <i />
                          </button>
                        ))}
                      </div>
                      <p aria-live="polite">
                        {carousel + 1} / {catalog.plans.length} · {PLAN_LABELS[catalog.plans[carousel]?.key ?? ""]}
                      </p>
                    </div>
                  )}
                </>
              ) : (
                <p className="muted" role="status">
                  {error ? t("価格情報を取得できません") : t("価格情報を読み込んでいます…")}
                </p>
              )
            ) : (
              <button className="btn btn-primary" onClick={login}>
                {t("ログイン / 新規登録")}
              </button>
            )}
            {catalog?.plans.some((p) => p.valuePolicy) && (
              <div className="val-footnotes">
                <p>{t("val.noteFree")}</p>
                <p>{t("val.noteReset")}</p>
                <p>{t("val.noteMonthly")}</p>
              </div>
            )}
          </>
        )}
        {session.data?.user && !paymentView && (
          <footer className="sub-wall-footer">
            <button
              onClick={async () => {
                const id = session.data?.user?.id;
                await signOutWithConnect();
                if (id) clearCanvasDestination(id);
                window.location.assign("/login");
              }}
            >
              {t("ログアウト")}
            </button>
          </footer>
        )}
      </section>
    </div>
  );
}

function GateLoading() {
  const { t } = useTranslation();
  return (
    <div className="srv-gate-loading" role="status">
      {t("読み込み中…")}
    </div>
  );
}

export function SubscriptionBoundary({ children }: { children: ReactNode }) {
  const [checkoutReturned] = useState(() => new URLSearchParams(window.location.search).get("checkout") === "success");
  const session = authClient.useSession(),
    { t } = useTranslation(),
    id = session.data?.user?.id ?? "";
  const [state, setState] = useState<{ id: string; stage: "survey" | "plan" | "allowed" | "error" }>(),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") === "success") {
      const returned = params.get("session_id");
      window.history.replaceState({}, "", window.location.pathname);
      afterCheckoutReturn(returned);
    }
  }, []);
  useEffect(() => {
    let live = true;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    setState(undefined);
    const check = async () => {
      if (!id) return;
      try {
        const survey = await onboarding.read();
        if (!live) return;
        if (!survey.completed) {
          setState({ id, stage: "survey" });
          return;
        }

        const b = await billing.balance();
        if (!live) return;
        const until = b.plan?.activeUntil ? Date.parse(b.plan.activeUntil) : 0,
          active = !!b.plan?.planKey && until > Date.now();
        if (active && readCanvasDestination(id) === window.location.pathname) clearCanvasDestination(id);
        setState({ id, stage: active ? "allowed" : "plan" });
        if (expiry) clearTimeout(expiry);
        if (active)
          expiry = setTimeout(
            () => {
              if (live) setState({ id, stage: "plan" });
            },
            Math.min(2147483647, until - Date.now()),
          );
      } catch {
        if (live) setState({ id, stage: "error" });
      }
    };
    void check();
    const off = onCreditsRefresh(check),
      timer = setInterval(check, 60000);
    window.addEventListener("focus", check);
    return () => {
      live = false;
      if (expiry) clearTimeout(expiry);
      off();
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [id, retry]);
  if (session.isPending) return <GateLoading />;
  if (!id) return <SubscriptionWall />;
  if (!state || state.id !== id) return <GateLoading />;
  if (state.stage === "error")
    return (
      <section className="card">
        <p>{t("利用状態を確認できませんでした。再読み込みしてください。")}</p>
        <button className="btn" onClick={() => setRetry((x) => x + 1)}>
          {t("srv.retry")}
        </button>
      </section>
    );
  if (state.stage === "survey") return <SurveyPages key={id} onComplete={() => setRetry((x) => x + 1)} />;
  return state.stage === "allowed" ? (
    <>{children}</>
  ) : (
    <SubscriptionWall key={id} returnedFromCheckout={checkoutReturned} />
  );
}
