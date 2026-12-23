import { usePlanValueTimezone } from "./plan-value-timezone";
import { clearCanvasDestination } from "./onboarding-continuation";
import { SubscriptionBoundary } from "./subscription-access";
import { useEffect, useRef, useState } from "react";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { LayoutGrid, Compass, CreditCard, UserRound, ShieldCheck, LogOut, Coins, Menu } from "lucide-react";
import { authClient, signOutWithConnect } from "./auth";
import { IncentiveCelebration } from "./incentive-celebration";
import { studio } from "./api";
import { AuthPage } from "./pages/auth";
import { OAuthConsentPage } from "./pages/oauth-consent";
import { LibraryPage } from "./pages/library";
import { EditorPage } from "./editor/editor";
import { SharedPage } from "./pages/shared";
import { ExplorePage } from "./pages/explore";
import { BillingPage } from "./pages/billing";
import { AccountPage } from "./pages/account";
import { AdminPage } from "./pages/admin";
import { LegalPage } from "./pages/legal";
import { LandingPage } from "./pages/landing";
import { Toasts } from "./toasts";
import {
  onCreditsRefresh,
  refetchBalanceThroughSettle,
  creditsRefreshSignaledRecently,
  loadBalanceOnce,
} from "./credits-refresh";
import { AnalyticsRuntime, resetPendingOnAccountSwitch, trackSignupIfNewAccount } from "./analytics";
import { useTranslation } from "react-i18next";
import { useCheckoutRecovery } from "./checkout-recovery";

type Session = { user?: { id: string; name?: string; email?: string } } | null;

export function useSession() {
  const sess = authClient.useSession();
  return {
    session: (sess.data as Session) ?? null,
    pending: sess.isPending,
    refetching: sess.isRefetching,
    error: sess.error,
    refetch: sess.refetch,
  };
}

function Shell() {
  const { t, i18n } = useTranslation();
  const { session, pending, refetching, error: sessionError, refetch: refetchSession } = useSession();
  const [sessionCheck, setSessionCheck] = useState<"idle" | "checking" | "done">("idle");
  useCheckoutRecovery(pending, session?.user?.id ?? null); // CRD: cold-load recovery of this user's unconfirmed pack checkouts
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    const onLang = () => {
      if (path !== "/" && !path.startsWith("/login") && !path.startsWith("/legal")) window.location.reload();
    };
    i18n.on("languageChanged", onLang);
    return () => {
      i18n.off("languageChanged", onLang);
    };
  }, [i18n, path]);
  const [credits, setCredits] = useState<number | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  // NAV (user phonemsg-01M6W2XGENNPV0DRHZSAVPDHQW): page navigation lives in the left
  // sidebar on desktop; <=700px the sidebar is a drawer behind this menu button so the
  // top header no longer carries the nav. Shares the canvas popup dismissal policy:
  // Esc/veil-click close, focus into the drawer on open, focus restored on close.
  const [navOpen, setNavOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const firstNavRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setNavOpen(false);
  }, [path]);
  useEffect(() => {
    if (!navOpen) return;
    firstNavRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setNavOpen(false);
        menuRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [navOpen]);

  const [exploreEnabled, setExploreEnabled] = useState(false); // fail hidden: Explore stays out of the nav until the server says an admin enabled it (CVS #83)
  useEffect(() => {
    if (!session) return;
    loadBalanceOnce((b) => setCredits(b?.balance?.balance ?? null));
    studio
      .me()
      .then((m) => setIsAdmin(m.isAdmin === true))
      .catch(() => setIsAdmin(false)); // fail closed
    studio
      .navConfig()
      .then((c) => setExploreEnabled(c.exploreEnabled === true))
      .catch(() => setExploreEnabled(false)); // fail hidden
  }, [session, path]);

  // CVS #83: first-incentive confetti, once per creator across the app shell.
  const [celebration, setCelebration] = useState<{ amountUsdMicros: number } | null>(null);
  useEffect(() => {
    if (!session) return;
    let live = true;
    studio
      .incentiveCelebration()
      .then((r) => {
        if (live && r.pending) setCelebration({ amountUsdMicros: r.amountUsdMicros });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [session?.user?.id]);

  // CBR: a completed purchase anywhere (billing page, editor purchase modal, checkout
  // return) refetches the sidebar balance through the webhook settle window - no
  // browser reload, no path change required.
  useEffect(() => {
    if (!session) return;
    let cancel: (() => void) | null = null;
    const refresh = () => {
      cancel?.();
      cancel = refetchBalanceThroughSettle((b) => setCredits(b?.balance?.balance ?? null));
    };
    const off = onCreditsRefresh(refresh);
    if (creditsRefreshSignaledRecently()) refresh();
    return () => {
      off();
      cancel?.();
    };
  }, [session]);

  // LGN: a cached null or failed session fetch is not proof of logout.
  // Confirm against the server before leaving a protected page. Refetch updates
  // the shared session atom, so Landing, Shell, and the canvas gate agree.
  useEffect(() => {
    if (session) {
      if (sessionCheck !== "idle") setSessionCheck("idle");
      return;
    }

    if (pending || refetching) return;
    if (sessionCheck === "idle") {
      setSessionCheck("checking");
      void refetchSession({ query: { disableCookieCache: true } }).finally(() => setSessionCheck("done"));
      return;
    }

    if (sessionCheck === "done" && !sessionError && path !== "/login")
      navigate({ to: "/login", search: { next: path }, replace: true });
  }, [pending, refetching, session, sessionError, sessionCheck, path, navigate, refetchSession]);

  if (pending || !session)
    return (
      <div className="auth-wrap">
        {sessionCheck === "done" && sessionError ? (
          <div role="alert">
            <p>{t("auth.errNet")}</p>
            <button className="btn" onClick={() => setSessionCheck("idle")}>
              {t("srv.retry")}
            </button>
          </div>
        ) : (
          <span className="muted">{t("読み込み中…")}</span>
        )}
      </div>
    );

  const nav = [
    { icon: LayoutGrid, label: t("マイワークフロー"), path: "/studio" },
    ...(exploreEnabled ? [{ icon: Compass, label: t("みんなのワークフロー"), path: "/explore" }] : []),
    { icon: CreditCard, label: t("nav.billing"), path: "/billing" },
    { icon: UserRound, label: t("アカウント"), path: "/account" },
  ];
  if (isAdmin) nav.push({ icon: ShieldCheck, label: t("運営"), path: "/admin" });

  return (
    <div className="shell">
      <div className="shell-topbar">
        <button
          ref={menuRef}
          type="button"
          className="nav-menu-btn"
          aria-label={t("メニュー")}
          aria-expanded={navOpen}
          aria-controls="app-sidebar"
          onClick={() => setNavOpen((v) => !v)}
        >
          <Menu size={18} />
        </button>
        <img src="/brand-lockup.png" alt="AdSurf" className="brand-img" />
      </div>
      {navOpen && (
        <div
          className="nav-veil"
          aria-hidden="true"
          onClick={() => {
            setNavOpen(false);
            menuRef.current?.focus();
          }}
        />
      )}
      <aside id="app-sidebar" className={`sidebar${navOpen ? " open" : ""}`}>
        <div className="sidebar-brand">
          <img src="/brand-lockup.png" alt="AdSurf" className="brand-img" />
        </div>
        {nav.map((n, i) => (
          <button
            key={n.path}
            ref={i === 0 ? firstNavRef : undefined}
            className={`nav-item ${path === n.path || (n.path === "/studio" && path.startsWith("/studio")) ? "active" : ""}`}
            onClick={() => navigate({ to: n.path })}
          >
            <n.icon size={16} />
            {n.label}
          </button>
        ))}
        <div className="sidebar-foot">
          <div className="credit-pill">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Coins size={14} />
              {credits === null ? "—" : credits.toLocaleString("ja-JP")} {t("クレジット")}
            </span>
          </div>
          <button
            className="nav-item"
            onClick={async () => {
              await signOutWithConnect();
              if (session?.user?.id) clearCanvasDestination(session.user.id);
              window.location.assign("/login");
            }}
          >
            <LogOut size={16} />
            {t("ログアウト")}
          </button>
        </div>
      </aside>
      <main className="main">
        <div className="main-inner">
          <Outlet />
        </div>
      </main>
      {celebration && (
        <IncentiveCelebration
          amountUsdMicros={celebration.amountUsdMicros}
          name={String((session as any)?.user?.name ?? "")}
          onClose={() => setCelebration(null)}
        />
      )}
    </div>
  );
}

function Root() {
  const { session } = useSession(),
    zone = usePlanValueTimezone(session?.user?.id ?? ""),
    { t } = useTranslation();
  // TRK #58: sign_up conversion, once per new account (deduplicated inside). Also retry
  // when tags finish installing: the tracker refuses to mark before a destination exists,
  // so a slow analytics-config fetch never loses the signup.
  useEffect(() => {
    // Account switch on this browser: drop the previous account's queued events before
    // anything fires under the new session.
    resetPendingOnAccountSwitch(session?.user?.id);
    const fire = () => trackSignupIfNewAccount(session?.user as { id: string; createdAt?: string } | undefined);
    fire();
    window.addEventListener("adsurf:analytics-ready", fire);
    return () => window.removeEventListener("adsurf:analytics-ready", fire);
  }, [session?.user?.id]);
  return (
    <>
      {zone.error && (
        <div className="val-timezone-error" role="alert">
          <span>{t("週間無料枠のタイムゾーン設定を完了できませんでした。")}</span>
          <button type="button" className="btn" onClick={zone.retry}>
            {t("srv.retry")}
          </button>
        </div>
      )}
      <AnalyticsRuntime />
      <Outlet />
      <Toasts />
    </>
  );
}

const rootRoute = createRootRoute({ component: Root });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: AuthPage,
  validateSearch: (s: Record<string, unknown>) => ({ next: typeof s.next === "string" ? s.next : "/studio" }),
});

const oauthConsentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/oauth/consent",
  component: OAuthConsentPage,
});

const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: "shell", component: Shell });

const libraryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/studio",
  component: () => (
    <SubscriptionBoundary>
      <LibraryPage />
    </SubscriptionBoundary>
  ),
});

const exploreRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/explore",
  component: () => (
    <SubscriptionBoundary>
      <ExplorePage />
    </SubscriptionBoundary>
  ),
});

const billingRoute = createRoute({ getParentRoute: () => shellRoute, path: "/billing", component: BillingPage });
const accountRoute = createRoute({ getParentRoute: () => shellRoute, path: "/account", component: AccountPage });
const adminRoute = createRoute({ getParentRoute: () => shellRoute, path: "/admin", component: AdminPage });
const legalRoute = createRoute({ getParentRoute: () => rootRoute, path: "/legal/$page", component: LegalPage });

// full-screen routes (no shell)
const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/studio/$workflowId",
  component: () => (
    <SubscriptionBoundary>
      <EditorPage />
    </SubscriptionBoundary>
  ),
});

// CVS #83 items 3-4: the shared page is public — it renders the real canvas
// under a login blur for anonymous viewers and auto-copies for granted ones,
// so it must NOT sit behind the subscription gate (logged-out visitors and
// plan-less users are exactly who the locked preview is for).
const sharedRoute = createRoute({ getParentRoute: () => rootRoute, path: "/w/$workflowId", component: SharedPage });

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: LandingPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  oauthConsentRoute,
  legalRoute,
  createRoute({ getParentRoute: () => rootRoute, path: "/terms", component: () => <LegalPage pageOverride="terms" /> }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/privacy",
    component: () => <LegalPage pageOverride="privacy" />,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tokusho",
    component: () => <LegalPage pageOverride="tokusho" />,
  }),
  shellRoute.addChildren([libraryRoute, exploreRoute, billingRoute, accountRoute, adminRoute]),
  editorRoute,
  sharedRoute,
  indexRoute,
]);

export const appRouter = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof appRouter;
  }
}
