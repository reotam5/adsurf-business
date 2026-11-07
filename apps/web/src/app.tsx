import { useEffect, useState } from "react";
import { createRootRoute, createRoute, createRouter, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { LayoutGrid, Compass, CreditCard, UserRound, ShieldCheck, LogOut, Coins, Languages } from "lucide-react";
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
    { icon: CreditCard, label: t("クレジット・プラン"), path: "/billing" },
    { icon: UserRound, label: t("アカウント"), path: "/account" },
  ];
  if (isAdmin) nav.push({ icon: ShieldCheck, label: t("運営"), path: "/admin" });

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sidebar-brand"><img src="/brand-lockup.png" alt="AdSurf" className="brand-img" /></div>
        {nav.map((n) => (
          <button key={n.path} className={`nav-item ${path === n.path || (n.path === "/studio" && path.startsWith("/studio")) ? "active" : ""}`} onClick={() => navigate({ to: n.path })}>
            <n.icon size={16} />{n.label}
          </button>
        ))}
        <div className="sidebar-foot">
          <button className="nav-item" onClick={() => i18n.changeLanguage(i18n.language === "en" ? "ja" : "en")} title="Language / 言語">
            <Languages size={16} />{i18n.language === "en" ? "日本語" : "English"}
          </button>
          <div className="credit-pill"><span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Coins size={14} />{t("残高")}</span><span>{credits === null ? "—" : credits.toLocaleString("ja-JP")} cr</span></div>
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
