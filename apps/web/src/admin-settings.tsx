import { useEffect, useState } from "react";
import { Activity, AlertTriangle, Check, ChevronDown, Coins, KeyRound, LoaderCircle, Plus, RefreshCw, Search, Trash2, Users, X } from "lucide-react";
import { t } from "./i18n";

type Integration = {
  name: "kie-api-key" | "stripe-live-secret-key" | "stripe-publishable-key" | "stripe-test-secret-key" | "stripe-test-publishable-key" | "stripe-test-webhook-secret" | "google-analytics-id" | "microsoft-clarity-id";
  label: string;
  configured: boolean;
  source: "admin" | "environment" | null;
  maskedSuffix: string | null;
  updatedAt: string | null;
};
type AdminAccount = {
  id: string; name: string; email: string; createdAt: string; lastActiveAt: string | null;
  balance: number; usage: { lifetime: number; day: number; week: number; month: number };
  plan: { name: string; statusLabel: string; periodEnd: number | null; cancelAtPeriodEnd: boolean } | null;
  stats: { projects: number; generations: number; completedGenerations: number; failedGenerations: number; recentErrorCount: number };
  recentErrors: Array<{ source: string; state: string; projectName: string | null; message: string; occurredAt: string }>;
  recentCredits: Array<{ amount: number; kind: string; description: string; createdAt: string }>;
};

const api = async (path: string, options: RequestInit = {}) => {
  const response = await fetch(`/api${path}`, {
    credentials: "include",
    cache: "no-store",
    ...options,
    headers: { "content-type": "application/json", ...options.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? t("admin.1eda27c6"));
  return body;
};
const number = (value: number) => Number(value || 0).toLocaleString("ja-JP");
const date = (value: string | number | null | undefined) => value ? new Date(typeof value === "number" ? value * 1000 : value).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" }) : "—";

export function AdminSettings() {
  const [tab, setTab] = useState<"accounts" | "keys">("accounts");
  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [stripeMode, setStripeMode] = useState<"live" | "test">("live");
  const [stripeTestReady, setStripeTestReady] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [grantTarget, setGrantTarget] = useState<AdminAccount | null>(null);
  const [grantAmount, setGrantAmount] = useState("1000");
  const [grantReason, setGrantReason] = useState("");

  const loadAccounts = async (requestedPage = page, requestedSearch = search) => {
    setAccountsLoading(true); setError("");
    try {
      const params = new URLSearchParams({ page: String(requestedPage), pageSize: "20", ...(requestedSearch ? { search: requestedSearch } : {}) });
      const data = await api(`/admin/accounts?${params}`);
      setAccounts(data.accounts ?? []); setTotal(Number(data.total ?? 0));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("admin.0559d75c")); }
    finally { setAccountsLoading(false); }
  };
  useEffect(() => {
    if (tab !== "accounts") return;
    const timer = window.setTimeout(() => { setPage(1); void loadAccounts(1, search); }, 180);
    return () => window.clearTimeout(timer);
  }, [tab, search]);
  useEffect(() => {
    if (tab !== "keys") return;
    let alive = true;
    void Promise.all([api("/admin/integrations"), api("/admin/stripe-mode")]).then(([data, modeData]) => { if (alive) { setIntegrations(data.integrations ?? []); setStripeMode(modeData.mode === "test" ? "test" : "live"); setStripeTestReady(Boolean(modeData.testReady)); } }).catch((reason: Error) => { if (alive) setError(reason.message); });
    return () => { alive = false; };
  }, [tab]);

  const changeStripeMode = async (mode: "live" | "test") => {
    setBusy("stripe-mode"); setError(""); setNotice("");
    try {
      const data = await api("/admin/stripe-mode", { method: "PUT", body: JSON.stringify({ mode }) });
      setStripeMode(data.mode); setStripeTestReady(Boolean(data.testReady));
      setNotice(mode === "test" ? t("admin.stripe.testModeEnabled") : t("admin.stripe.liveModeEnabled"));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("admin.stripe.modeFailed")); }
    finally { setBusy(null); }
  };

  const save = async (integration: Integration) => {
    const value = String(drafts[integration.name] ?? "").trim();
    if (!value) return;
    setBusy(integration.name); setError(""); setNotice("");
    try {
      const data = await api(`/admin/integrations/${integration.name}`, { method: "PUT", body: JSON.stringify({ value }) });
      setIntegrations((current) => current.map((item) => item.name === integration.name ? data.integration : item));
      if (integration.name.startsWith("stripe-test-")) { const modeData = await api("/admin/stripe-mode"); setStripeTestReady(Boolean(modeData.testReady)); }
      setDrafts((current) => ({ ...current, [integration.name]: "" }));
      setNotice(t("admin.bb9434f4", {v0: (integration.label)}));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("admin.babde2ea")); }
    finally { setBusy(null); }
  };
  const remove = async (integration: Integration) => {
    setBusy(integration.name); setError(""); setNotice("");
    try {
      const data = await api(`/admin/integrations/${integration.name}`, { method: "DELETE" });
      setIntegrations((current) => current.map((item) => item.name === integration.name ? data.integration : item));
      if (integration.name.startsWith("stripe-test-")) { const modeData = await api("/admin/stripe-mode"); setStripeMode(modeData.mode === "test" ? "test" : "live"); setStripeTestReady(Boolean(modeData.testReady)); }
      setNotice(data.integration.configured ? t("admin.91944929") : t("admin.beae4511", {v0: (integration.label)}));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("admin.00f8c1f8")); }
    finally { setBusy(null); }
  };
  const grant = async (event: React.FormEvent) => {
    event.preventDefault(); if (!grantTarget) return;
    setBusy(`grant-${grantTarget.id}`); setError(""); setNotice("");
    try {
      const data = await api(`/admin/accounts/${encodeURIComponent(grantTarget.id)}/credits`, { method: "POST", body: JSON.stringify({ amount: Number(grantAmount), reason: grantReason }) });
      setAccounts((current) => current.map((account) => account.id === grantTarget.id ? { ...account, balance: Number(data.balance) } : account));
      setNotice(t("admin.0f88d4d5", {v0: (grantTarget.email), v1: (number(Number(grantAmount)))}));
      setGrantTarget(null); setGrantAmount("1000"); setGrantReason("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("admin.88ace310")); }
    finally { setBusy(null); }
  };

  return <div className="page-content admin-settings-page">
    <div className="page-eyebrow">{t("admin.9b4f1343")}</div>
    <h1>{t("admin.b8561219")}</h1>
    <p className="admin-settings-intro">{t("admin.2f815e71")}</p>
    <div className="admin-settings-tabs" role="tablist" aria-label={t("admin.b8561219")}>
      <button role="tab" aria-selected={tab === "accounts"} className={tab === "accounts" ? "active" : ""} onClick={() => { setTab("accounts"); setError(""); }}><Users size={15}/>{t("admin.7a36931a")}</button>
      <button role="tab" aria-selected={tab === "keys"} className={tab === "keys" ? "active" : ""} onClick={() => { setTab("keys"); setError(""); }}><KeyRound size={15}/>{t("admin.05f28dfa")}</button>
    </div>
    {error && <div className="admin-settings-message error" role="alert">{error}</div>}
    {notice && <div className="admin-settings-message success" role="status"><Check size={15}/>{notice}</div>}

    {tab === "accounts" ? <section className="admin-account-section">
      <div className="admin-account-toolbar">
        <div><h2>{t("admin.195ea6a0")}{" "}<span>{number(total)}</span></h2><p>{t("admin.46bd8459")}</p></div>
        <button className="secondary-button" onClick={() => void loadAccounts()} disabled={accountsLoading}>{accountsLoading ? <LoaderCircle size={14} className="spin"/> : <RefreshCw size={14}/>}{t("admin.d9db02d0")}</button>
      </div>
      <form className="admin-account-search" onSubmit={(event) => { event.preventDefault(); setSearch(searchDraft.trim()); }}><Search size={16}/><input value={searchDraft} onChange={(event) => setSearchDraft(event.target.value)} placeholder={t("admin.d67cb18c")}/><button type="submit">{t("admin.33d3427e")}</button>{search && <button type="button" className="admin-search-clear" onClick={() => { setSearchDraft(""); setSearch(""); }}>{t("admin.ec7ae06b")}</button>}</form>
      {accountsLoading && !accounts.length ? <div className="admin-settings-loading"><LoaderCircle size={17} className="spin"/>{t("admin.858a06b7")}</div> : <div className="admin-account-list">
        {accounts.map((account) => <article className="admin-account-card" key={account.id}>
          <div className="admin-account-main">
            <div className="admin-account-identity"><div className="admin-account-avatar">{(account.name || account.email).slice(0, 1).toUpperCase()}</div><div><h3>{account.name || t("admin.2565943a")}</h3><a href={`mailto:${account.email}`}>{account.email}</a><div className="admin-account-meta">{t("admin.d60a44f6")}{" "}{date(account.createdAt)} <span>・</span> {t("admin.841a5021")}{" "}{date(account.lastActiveAt)}</div></div></div>
            <div className="admin-account-plan"><small>{t("admin.8eec3c60")}</small><b>{account.plan?.name ?? t("admin.85a9720b")}</b><span>{account.plan?.statusLabel ?? "—"}{account.plan?.periodEnd ? t("admin.0e06c0a6", {v0: (date(account.plan.periodEnd))}) : ""}</span></div>
            <div className="admin-account-balance"><small>{t("admin.61ca3b9b")}</small><b>{number(account.balance)} <span>{t("admin.2c18a65a")}</span></b><button className="admin-credit-add" onClick={() => { setGrantTarget(account); setGrantAmount("1000"); setGrantReason(""); }}><Plus size={14}/>{t("admin.aec344de")}</button></div>
          </div>
          <div className="admin-account-stats">
            <div><small>{t("admin.32f48c31")}</small><b>{number(account.usage.lifetime)}</b></div><div><small>{t("admin.8447f5b5")}</small><b>{number(account.usage.day)}</b></div><div><small>{t("admin.10fcb8b9")}</small><b>{number(account.usage.week)}</b></div><div><small>{t("admin.e8a3767b")}</small><b>{number(account.usage.month)}</b></div><div><small>{t("admin.598ab783")}</small><b>{number(account.stats.projects)}</b></div><div><small>{t("admin.8560e16f")}</small><b>{number(account.stats.completedGenerations)} <span>/ {number(account.stats.generations)}</span></b></div>
          </div>
          <button className="admin-account-details-toggle" onClick={() => setExpanded(expanded === account.id ? null : account.id)} aria-expanded={expanded === account.id}><span><Activity size={14}/>{t("admin.fc99f4bf")}{account.stats.recentErrorCount > 0 && <em>{t("admin.b98ecdb7")}{account.stats.recentErrorCount}{t("admin.04d7e6fc")}</em>}</span><ChevronDown size={16} className={expanded === account.id ? "open" : ""}/></button>
          {expanded === account.id && <div className="admin-account-details">
            <section><h4><AlertTriangle size={14}/>{t("admin.65bf078d")}</h4>{account.recentErrors.length ? <div className="admin-error-list">{account.recentErrors.map((item, index) => <div className="admin-error-item" key={`${item.occurredAt}-${index}`}><div><b>{item.source}</b><span>{item.projectName ? `・${item.projectName}` : ""} ・ {item.state} ・ {date(item.occurredAt)}</span></div><pre>{item.message}</pre></div>)}</div> : <p className="admin-empty-detail">{t("admin.142876fd")}</p>}</section>
            <section><h4><Coins size={14}/>{t("admin.0fe75a58")}</h4>{account.recentCredits.length ? <div className="admin-ledger-list">{account.recentCredits.map((item, index) => <div key={`${item.createdAt}-${index}`}><span><b>{item.description}</b><small>{item.kind} ・ {date(item.createdAt)}</small></span><strong className={item.amount < 0 ? "debit" : "credit"}>{item.amount > 0 ? "+" : ""}{number(item.amount)}</strong></div>)}</div> : <p className="admin-empty-detail">{t("admin.ad45e141")}</p>}</section>
          </div>}
        </article>)}
        {!accountsLoading && !accounts.length && <div className="admin-settings-loading">{t("admin.8be6a9b4")}</div>}
      </div>}
      {total > 20 && <div className="admin-account-pagination"><span>{number((page - 1) * 20 + 1)}–{number(Math.min(page * 20, total))} / {number(total)}</span><div><button className="secondary-button" disabled={page <= 1 || accountsLoading} onClick={() => { const next = page - 1; setPage(next); void loadAccounts(next); }}>{t("admin.09eab561")}</button><button className="secondary-button" disabled={page * 20 >= total || accountsLoading} onClick={() => { const next = page + 1; setPage(next); void loadAccounts(next); }}>{t("admin.e572295b")}</button></div></div>}
      <p className="admin-account-footnote">{t("admin.77d7a2a0")}</p>
    </section> : <>
      <section className="admin-integration-card admin-stripe-mode-card">
        <div className="admin-integration-heading"><div className="admin-integration-icon"><KeyRound size={18}/></div><div><h2>{t("admin.stripe.modeTitle")}</h2><p>{t("admin.stripe.modeDescription")}</p></div><span className={`admin-key-status ${stripeMode === "test" ? "missing" : "configured"}`}>{stripeMode === "test" ? t("admin.stripe.modeTest") : t("admin.stripe.modeLive")}</span></div>
        <div className="admin-stripe-mode-control"><span>{stripeMode === "test" ? t("admin.stripe.modeTestCaption") : t("admin.stripe.modeLiveCaption")}</span><button type="button" role="switch" aria-checked={stripeMode === "test"} aria-label={t("admin.stripe.modeTitle")} className={`admin-stripe-mode-toggle ${stripeMode === "test" ? "enabled" : ""}`} disabled={busy !== null || (stripeMode === "live" && !stripeTestReady)} onClick={() => void changeStripeMode(stripeMode === "test" ? "live" : "test")}><span/></button></div>
        <p className="admin-stripe-mode-note">{stripeMode === "live" && !stripeTestReady ? t("admin.stripe.modeTestSetup") : t("admin.stripe.modeTestScope")}</p>
      </section>
      <div className="admin-integration-list">
        {integrations.map((integration) => {
          const isStripe = integration.name === "stripe-live-secret-key";
          const isStripePublishable = integration.name === "stripe-publishable-key";
          const isStripeTestSecret = integration.name === "stripe-test-secret-key";
          const isStripeTestPublishable = integration.name === "stripe-test-publishable-key";
          const isStripeTestWebhook = integration.name === "stripe-test-webhook-secret";
          const isGoogleAnalytics = integration.name === "google-analytics-id";
          const isClarity = integration.name === "microsoft-clarity-id";
          const isTracker = isGoogleAnalytics || isClarity;
          const isTextKey = isTracker || isStripePublishable || isStripeTestPublishable;
          const pending = busy === integration.name;
          return <section className="admin-integration-card" key={integration.name}>
            <div className="admin-integration-heading"><div className="admin-integration-icon"><KeyRound size={18}/></div><div><h2>{integration.label}</h2><p>{isStripe ? t("admin.stripe.description") : isStripePublishable ? t("admin.stripe.publishableDescription") : isStripeTestSecret ? t("admin.stripe.testSecretDescription") : isStripeTestPublishable ? t("admin.stripe.testPublishableDescription") : isStripeTestWebhook ? t("admin.stripe.testWebhookDescription") : isGoogleAnalytics ? t("admin.analytics.googleDescription") : isClarity ? t("admin.analytics.clarityDescription") : t("admin.88f42b5d")}</p></div><span className={`admin-key-status ${integration.configured ? "configured" : "missing"}`}>{integration.configured ? t("admin.d438a5e4") : t("admin.79aacc63")}</span></div>
            <div className="admin-key-current"><span>{integration.configured ? `••••••••${integration.maskedSuffix ?? ""}` : t("admin.6550b0f5")}</span>{integration.configured && <small>{integration.source === "admin" ? t("admin.f50dd167") : t("admin.36971f04")}{integration.updatedAt ? t("admin.438eaf42", {v0: (date(integration.updatedAt))}) : ""}</small>}</div>
            <div className="admin-key-edit"><label htmlFor={`secret-${integration.name}`}>{integration.configured ? t("admin.4d47059c") : isTracker ? t("admin.analytics.enterId") : t("admin.05f28dfa")}</label><div className="admin-key-entry"><input id={`secret-${integration.name}`} type={isTextKey ? "text" : "password"} autoComplete={isTextKey ? "off" : "new-password"} spellCheck={false} value={drafts[integration.name] ?? ""} onChange={(event) => setDrafts((current) => ({ ...current, [integration.name]: event.target.value }))} placeholder={integration.configured ? t("admin.076f97c5") : isGoogleAnalytics ? t("admin.analytics.googlePlaceholder") : isClarity ? t("admin.analytics.clarityPlaceholder") : isStripePublishable ? t("admin.stripe.publishablePlaceholder") : isStripeTestSecret ? t("admin.stripe.testSecretPlaceholder") : isStripeTestPublishable ? t("admin.stripe.testPublishablePlaceholder") : isStripeTestWebhook ? t("admin.stripe.testWebhookPlaceholder") : isStripe ? t("admin.stripe.placeholder") : t("admin.849fe99d", {v0: (integration.label)})}/><button className="primary-button" disabled={!String(drafts[integration.name] ?? "").trim() || pending} onClick={() => void save(integration)}>{pending ? <LoaderCircle size={15} className="spin"/> : t("admin.fadf24db")}</button></div></div>
            {integration.source === "admin" && <button className="admin-key-remove" onClick={() => void remove(integration)} disabled={busy !== null}><Trash2 size={14}/> {t("admin.3af3b986")}</button>}
          </section>;
        })}
        {!integrations.length && !error && <div className="admin-settings-loading"><LoaderCircle size={17} className="spin"/>{t("admin.2b494a54")}</div>}
      </div>
      <p className="admin-settings-footnote">{t("admin.0fca1c92")}</p>
    </>}

    {grantTarget && <div className="admin-grant-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setGrantTarget(null); }}><form className="admin-grant-dialog" onSubmit={(event) => void grant(event)} role="dialog" aria-modal="true" aria-labelledby="admin-grant-title"><button type="button" className="admin-grant-close" aria-label={t("admin.3da5c185")} onClick={() => setGrantTarget(null)}><X size={18}/></button><div className="admin-grant-icon"><Coins size={20}/></div><h2 id="admin-grant-title">{t("admin.b0ee14fe")}</h2><p>{grantTarget.name} ・ {grantTarget.email}<br/>{t("admin.61ca3b9b")}{" "}{number(grantTarget.balance)} {t("admin.2c18a65a")}</p><label>{t("admin.c9e1524e")}<input autoFocus type="number" min="1" max="1000000" step="1" required value={grantAmount} onChange={(event) => setGrantAmount(event.target.value)}/></label><label>{t("admin.b057e74e")}<input maxLength={200} value={grantReason} onChange={(event) => setGrantReason(event.target.value)} placeholder={t("admin.6561c19d")}/></label>{error && <div className="admin-grant-error" role="alert">{error}</div>}<div><button type="button" className="secondary-button" disabled={!!busy} onClick={() => setGrantTarget(null)}>{t("admin.269b0f92")}</button><button type="submit" className="primary-button" disabled={!!busy || !Number.isInteger(Number(grantAmount)) || Number(grantAmount) < 1}>{busy === `grant-${grantTarget.id}` ? <LoaderCircle size={15} className="spin"/> : <Plus size={15}/>}{t("admin.6d5cd758")}</button></div></form></div>}
  </div>;
}
