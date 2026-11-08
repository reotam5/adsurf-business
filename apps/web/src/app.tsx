import { useEffect, useRef, useState } from "react";
import { createRootRoute, createRoute, createRouter, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { LayoutGrid, Compass, CreditCard, UserRound, ShieldCheck, LogOut, Coins, Menu } from "lucide-react";
import { authClient } from "./auth";
import { billing, studio } from "./api";
import { AuthPage } from "./pages/auth";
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
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "./language-select";

type Session = { user?: { id: string; name?: string; email?: string } } | null;

export function useSession() {
  const sess = authClient.useSession();
  return { session: (sess.data as Session) ?? null, pending: sess.isPending };
}

function Shell() {
  const { t, i18n } = useTranslation();
  const { session, pending } = useSession();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    const onLang = () => {
      if (path !== "/" && !path.startsWith("/login") && !path.startsWith("/legal")) window.location.reload();
    };
    i18n.on("languageChanged", onLang);
    return () => { i18n.off("languageChanged", onLang); };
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
  useEffect(() => { setNavOpen(false); }, [path]);
  useEffect(() => {
    if (!navOpen) return;
    firstNavRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setNavOpen(false); menuRef.current?.focus(); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [navOpen]);

  useEffect(() => {
    if (!session) return;
    billing.balance().then((b) => setCredits(b.balance?.balance ?? null)).catch(() => setCredits(null));
    studio.me().then((m) => setIsAdmin(m.isAdmin === true)).catch(() => setIsAdmin(false)); // fail closed
  }, [session, path]);

  useEffect(() => {
    if (!pending && !session) navigate({ to: "/login", search: { next: path } });
  }, [pending, session, path]);

  if (pending || !session) return <div className="auth-wrap"><span className="muted">{t("読み込み中…")}</span></div>;

  const nav = [
    { icon: LayoutGrid, label: t("マイワークフロー"), path: "/studio" },
    { icon: Compass, label: t("みんなのワークフロー"), path: "/explore" },
    { icon: CreditCard, label: t("料金・クレジット"), path: "/billing" },
    { icon: UserRound, label: t("アカウント"), path: "/account" },
  ];
  if (isAdmin) nav.push({ icon: ShieldCheck, label: t("運営"), path: "/admin" });

  return (
    <div className="shell">
      <div className="shell-topbar">
        <button ref={menuRef} type="button" className="nav-menu-btn" aria-label={t("メニュー")} aria-expanded={navOpen} aria-controls="app-sidebar" onClick={() => setNavOpen((v) => !v)}>
          <Menu size={18} />
        </button>
        <img src="/brand-lockup.png" alt="AdSurf" className="brand-img" />
      </div>
      {navOpen && <div className="nav-veil" aria-hidden="true" onClick={() => { setNavOpen(false); menuRef.current?.focus(); }} />}
      <aside id="app-sidebar" className={`sidebar${navOpen ? " open" : ""}`}>
        <div className="sidebar-brand"><img src="/brand-lockup.png" alt="AdSurf" className="brand-img" /></div>
        {nav.map((n, i) => (
          <button key={n.path} ref={i === 0 ? firstNavRef : undefined} className={`nav-item ${path === n.path || (n.path === "/studio" && path.startsWith("/studio")) ? "active" : ""}`} onClick={() => navigate({ to: n.path })}>
            <n.icon size={16} />{n.label}
          </button>
        ))}
        <div className="sidebar-foot">
          <LanguageSelect />
          <div className="credit-pill"><span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Coins size={14} />{t("残高")}</span><span>{credits === null ? "—" : credits.toLocaleString("ja-JP")} {t("クレジット")}</span></div>
          <button className="nav-item" onClick={async () => { await authClient.signOut(); navigate({ to: "/login", search: { next: "/" } }); }}>
            <LogOut size={16} />{t("ログアウト")}
          </button>
        </div>
      </aside>
      <main className="main"><div className="main-inner"><Outlet /></div></main>
    </div>
  );
}

function Root() {
  return (<><Outlet /><Toasts /></>);
}

const rootRoute = createRootRoute({ component: Root });

const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "/login", component: AuthPage,
  validateSearch: (s: Record<string, unknown>) => ({ next: typeof s.next === "string" ? s.next : "/" }) });

const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: "shell", component: Shell });
const libraryRoute = createRoute({ getParentRoute: () => shellRoute, path: "/studio", component: LibraryPage });
const exploreRoute = createRoute({ getParentRoute: () => shellRoute, path: "/explore", component: ExplorePage });
const billingRoute = createRoute({ getParentRoute: () => shellRoute, path: "/billing", component: BillingPage });
const accountRoute = createRoute({ getParentRoute: () => shellRoute, path: "/account", component: AccountPage });
const adminRoute = createRoute({ getParentRoute: () => shellRoute, path: "/admin", component: AdminPage });
const legalRoute = createRoute({ getParentRoute: () => shellRoute, path: "/legal/$page", component: LegalPage });

// full-screen routes (no shell)
const editorRoute = createRoute({ getParentRoute: () => rootRoute, path: "/studio/$workflowId", component: EditorPage });
const sharedRoute = createRoute({ getParentRoute: () => rootRoute, path: "/w/$workflowId", component: SharedPage });

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: LandingPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  shellRoute.addChildren([libraryRoute, exploreRoute, billingRoute, accountRoute, adminRoute, legalRoute]),
  editorRoute,
  sharedRoute,
  indexRoute,
]);

export const appRouter = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register { router: typeof appRouter }
}
