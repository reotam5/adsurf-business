import { useEffect, useState } from "react";
import { Check, CreditCard, LoaderCircle, Sparkles, X } from "lucide-react";
import { t } from "./i18n";
import { openStripeCheckout } from "./stripe-checkout";

type Props = {
  shortage: any;
  onClose: () => void;
  onRefresh: () => void;
};

const api = async (path: string, options: RequestInit = {}) => {
  const response = await fetch(`/api${path}`, {
    credentials: "include",
    cache: "no-store",
    ...options,
    headers: { "content-type": "application/json", ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? t("credits.5fe35839"));
  return data;
};

function returnPath() {
  const url = new URL(window.location.href);
  url.searchParams.delete("creditResult");
  url.searchParams.delete("creditCard");
  return `${url.pathname}${url.search}`;
}

export function CreditShortageModal({ shortage, onClose, onRefresh }: Props) {
  const [catalog, setCatalog] = useState<any>(null);
  const [packKey, setPackKey] = useState("credits_2000");
  const [threshold, setThreshold] = useState(500);
  const [autoReload, setAutoReload] = useState(false);
  const [savingAuto, setSavingAuto] = useState(false);
  const [openingCheckout, setOpeningCheckout] = useState(false);
  const [openingCard, setOpeningCard] = useState(false);
  const [autoReloadStatus, setAutoReloadStatus] = useState<"idle" | "checking" | "complete" | "unconfirmed">("idle");
  const [reloadCheckToken, setReloadCheckToken] = useState(0);
  const busy = savingAuto || openingCheckout || openingCard;
  const [error, setError] = useState("");

  useEffect(() => {
    if (!shortage) return;
    setError("");
    const checkingAutoReload = !!shortage.autoReloadStarted;
    const startingBalance = Number(shortage.balance ?? 0);
    setAutoReloadStatus(checkingAutoReload ? "checking" : "idle");
    if (shortage.creditResult === "success" || shortage.creditCard === "ready") void onRefresh();
    let active = true;
    const updateCatalog = (data: any) => {
      if (!active) return;
      setCatalog(data);
      setAutoReload(!!data.settings?.autoReloadEnabled);
      setThreshold(Number(data.settings?.reloadThreshold ?? 500));
      setPackKey(data.settings?.packKey ?? "credits_2000");
    };
    void (async () => {
      try {
        let data = await api("/billing/plans");
        updateCatalog(data);
        if (!checkingAutoReload) return;
        if (Number(data.balance ?? 0) > startingBalance) {
          setAutoReloadStatus("complete");
          void onRefresh();
          return;
        }
        for (let attempt = 0; attempt < 30 && active; attempt++) {
          await new Promise((resolve) => window.setTimeout(resolve, 2000));
          if (!active) return;
          try {
            data = await api("/billing/plans");
            updateCatalog(data);
            if (Number(data.balance ?? 0) > startingBalance) {
              setAutoReloadStatus("complete");
              void onRefresh();
              return;
            }
          } catch {
            // A transient balance lookup error should not interrupt checking the payment webhook.
          }
        }
        if (active) setAutoReloadStatus("unconfirmed");
      } catch (reason: any) {
        if (active) setError(reason.message ?? t("credits.57e668ff"));
        if (active && checkingAutoReload) setAutoReloadStatus("unconfirmed");
      }
    })();
    return () => { active = false; };
  }, [shortage, reloadCheckToken]);

  if (!shortage) return null;
  const purchased = shortage.creditResult === "success";
  const cardReady = shortage.creditCard === "ready";
  const hasSubscription = !!catalog?.currentPlan?.hasAccess;
  const hasPaymentMethod = !!catalog?.settings?.hasPaymentMethod;
  const packs = (catalog?.packs ?? []).filter((item: any) => item.available);
  const selectedPack = packs.find((item: any) => item.key === packKey);
  const balance = Number(catalog?.balance ?? shortage.balance ?? 0);
  const required = Number(shortage.required ?? 0);

  const saveAutoReload = async (enabled: boolean, nextThreshold = threshold, nextPack = packKey) => {
    setSavingAuto(true);
    setError("");
    try {
      const result = await api("/billing/auto-reload", {
        method: "PUT",
        body: JSON.stringify({ enabled, threshold: nextThreshold, packKey: nextPack, armAfterPurchase: enabled }),
      });
      setAutoReload(enabled);
      setCatalog((current: any) => current ? { ...current, settings: { ...current.settings, autoReloadEnabled: enabled, autoReloadArmed: !!result.armed, reloadThreshold: nextThreshold, packKey: nextPack } } : current);
    } catch (reason: any) {
      setError(reason.message ?? t("credits.cd984085"));
    } finally {
      setSavingAuto(false);
    }
  };

  const purchase = async () => {
    if (!selectedPack) return;
    setOpeningCheckout(true);
    setError("");
    try {
      const data = await api("/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ key: selectedPack.key, returnPath: returnPath() }),
      });
      openStripeCheckout(data);
      if (!data.url) setOpeningCheckout(false);
    } catch (reason: any) {
      setError(reason.message ?? t("credits.0e112977"));
      setOpeningCheckout(false);
    }
  };

  const addPaymentMethod = async () => {
    setOpeningCard(true);
    setError("");
    try {
      const data = await api("/billing/payment-method", {
        method: "POST",
        body: JSON.stringify({ returnPath: returnPath() }),
      });
      openStripeCheckout(data);
      if (!data.url) setOpeningCard(false);
    } catch (reason: any) {
      setError(reason.message ?? t("credits.b00723aa"));
      setOpeningCard(false);
    }
  };

  return <div className="modal-scrim credit-shortage-scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="credit-shortage-modal" role="dialog" aria-modal="true" aria-labelledby="credit-shortage-title">
      <button className="icon-button credit-shortage-close" aria-label={t("credits.3da5c185")} onClick={onClose}><X size={18}/></button>
      <div className="credit-shortage-heading">
        <div className="credit-shortage-icon"><Sparkles size={19}/></div>
        <div className="credit-shortage-heading-copy">
          <div className="page-eyebrow">{t("credits.2c18a65a")}</div>
          <h2 id="credit-shortage-title">{purchased ? t("credits.05f17e91") : t("credits.0dc92142")}</h2>
        </div>
      </div>
      {purchased ? <p className="credit-shortage-intro">{t("credits.7f20f2e7")}</p> : <p className="credit-shortage-intro">{t("credits.shortage.detail",{required:required.toLocaleString(),balance:balance.toLocaleString()})}</p>}
      {shortage.autoReloadStarted && autoReloadStatus === "checking" && <div className="credit-shortage-status"><LoaderCircle size={16} className="spin"/>{t("credits.20f0ebbc")}</div>}
      {shortage.autoReloadStarted && autoReloadStatus === "complete" && <div className="credit-shortage-status success"><Check size={16}/>{t("credits.508c5182")}</div>}
      {shortage.autoReloadStarted && autoReloadStatus === "unconfirmed" && <div className="credit-shortage-status">{t("credits.9e7e0d3c")}<button type="button" className="text-button" onClick={() => { setAutoReloadStatus("checking"); setReloadCheckToken((value) => value + 1); }}>{t("credits.ec87d1ef")}</button></div>}
      {cardReady && <div className="credit-shortage-status success"><Check size={16}/>{t("credits.e617c886")}</div>}
      {!purchased && <>
        {catalog === null ? <div className="credit-shortage-status"><LoaderCircle size={16}/>{t("credits.7e0e4fe8")}</div> : hasSubscription ? <>
          <div className="credit-shortage-packs" aria-label={t("credits.811b763b")}>
            {packs.map((item: any) => <button key={item.key} type="button" className={`credit-shortage-pack ${packKey === item.key ? "selected" : ""}`} onClick={() => { setPackKey(item.key); if (autoReload) void saveAutoReload(true, threshold, item.key); }} aria-pressed={packKey === item.key} disabled={busy}>
              <span className="credit-shortage-radio"/>
              <span><b>{Number(item.credits).toLocaleString()} {t("credits.2c18a65a")}</b><small>¥{Number(item.price).toLocaleString()} {t("credits.1cbfe63e")}</small></span>
            </button>)}
          </div>
          <div className="credit-shortage-auto">
            <label className={`credit-shortage-auto-toggle ${autoReload ? "enabled" : ""}`}>
              <input type="checkbox" checked={autoReload} disabled={busy || (!hasPaymentMethod && !autoReload)} onChange={(event) => void saveAutoReload(event.target.checked)}/>
              <span><b>{t("credits.d8c3105c")}</b><small>{t("credits.0bfffb60")}</small></span>
            </label>
            <div className="credit-shortage-auto-controls">
              <label>{t("credits.ea3eff0e")}<select value={threshold} disabled={busy || !hasPaymentMethod} onChange={(event) => { const value = Number(event.target.value); setThreshold(value); if (autoReload) void saveAutoReload(true, value); }}>
                {[500, 1000, 2000, 5000, 10000].map((value) => <option key={value} value={value}>{value.toLocaleString()} {t("credits.2c18a65a")}</option>)}
              </select></label>
              {!hasPaymentMethod && <button type="button" className="text-button" onClick={addPaymentMethod} disabled={busy}><CreditCard size={14}/>{busy ? t("credits.2e03daed") : t("credits.f7eb05a6")}</button>}
            </div>
            {!hasPaymentMethod && <small className="credit-shortage-card-note">{t("credits.07f37fe5")}</small>}
          </div>
        </> : <div className="credit-shortage-status">{t("credits.b45e1faf")}</div>}
      </>}
      {error && <div className="error-msg" role="alert">{error}</div>}
      <div className="credit-shortage-actions">
        <button type="button" className="secondary-button" onClick={onClose}>{purchased ? t("credits.13838d86") : t("credits.df045200")}</button>
        {!purchased && catalog && hasSubscription && <button type="button" className="primary-button" onClick={purchase} disabled={openingCheckout || openingCard || autoReloadStatus === "checking" || !selectedPack}>
          {openingCheckout ? <><LoaderCircle size={16} className="spin"/>{t("credits.a651f3e8")}</> : autoReloadStatus === "checking" ? t("credits.8ee68507") : t("credits.b0ee14fe")}
        </button>}
        {!purchased && catalog && !hasSubscription && <a className="primary-button" href="/billing">{t("credits.7182c1ad")}</a>}
      </div>
    </section>
  </div>;
}
