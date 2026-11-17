import{PackCard}from"../pack-card";
import{authClient}from"../auth";
import{onboarding}from"../onboarding-api";
import{SurveyPages}from"../onboarding-survey";
import{readCanvasDestination,rememberCanvasDestination,clearCanvasDestination,safeCanvasDestination}from"../onboarding-continuation";
import { useCallback, useEffect, useRef, useState } from "react";
import { billing, type BillingBalance, type BillingCatalog } from "../api";
import { toast } from "../toasts";
import { onCreditsRefresh, refetchBalanceThroughSettle, creditsRefreshSignaledRecently, loadBalanceOnce } from "../credits-refresh";
import { afterCheckoutReturn } from "../checkout-completion";
import { useTranslation } from "react-i18next";



// Display tier names by catalog key (server nameJa stays the admin-facing label).
export {PLAN_LABELS,RECOMMENDED_PLAN} from "../plan-card";
import {PlanCard,PLAN_LABELS,RECOMMENDED_PLAN} from "../plan-card";
export const PACK_LABELS: Record<string, string> = { pack_small: "SMALL", pack_medium: "MEDIUM", pack_large: "LARGE" };


import {EmbeddedCheckoutModal} from "../embedded-checkout";
export {EmbeddedCheckoutModal} from "../embedded-checkout";
import {PlanChangeDialog} from "../plan-change";

export function BillingPage() {
  const session=authClient.useSession(),userId=session.data?.user?.id??"";
  const [needsSurvey,setNeedsSurvey]=useState(false);
  const intended=safeCanvasDestination(new URLSearchParams(window.location.search).get("next"))??readCanvasDestination(userId);

  const { t, i18n } = useTranslation();
  const ja = i18n.language.startsWith("ja");
  const [selectedPlan] = useState(()=>new URLSearchParams(window.location.search).get("plan"));

  const [balance, setBalance] = useState<BillingBalance | null>(null);
  const [interval,setInterval]=useState<"month"|"year">("year");
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  // Plan carousel (ported from subscription-access.tsx, billing controls): at <=767px the
  // plan grid is a horizontal scroll-snap track; prev/next, dots and a position label make
  // every plan - including the current one - reachable and off-screen cards discoverable.
  const [carousel, setCarousel] = useState(0);
  const planGridRef = useRef<HTMLDivElement>(null);
  const goToPlan = (index: number) => { const el = planGridRef.current; if (!el || !catalog) return; const i = Math.max(0, Math.min(catalog.plans.length - 1, index)); const card = el.children[i] as HTMLElement | undefined; if (card) { el.scrollTo({ left: card.offsetLeft - el.offsetLeft - (el.clientWidth - card.clientWidth) / 2, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" }); setCarousel(i); } };
  useEffect(()=>{if(!catalog?.plans.some(p=>p.key===selectedPlan))return;const timer=setTimeout(()=>{document.getElementById(`plan-${selectedPlan}`)?.scrollIntoView({block:"center",behavior:"smooth"})},100);return()=>clearTimeout(timer)},[catalog,selectedPlan]);
  const [catalogErr, setCatalogErr] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const catalogReadRef = useRef(0);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const billingHeadingRef = useRef<HTMLHeadingElement>(null);
  const retryFocusRef = useRef<{ owner: string; moved: boolean; stop: () => void } | null>(null);
  const retainRetryFocus = () => {
    retryFocusRef.current?.stop();
    const button = retryButtonRef.current;
    if (!button || document.activeElement !== button) { retryFocusRef.current = null;return; }
    const intent = { owner: userId, moved: false, stop: () => {} };
    const moved = () => { intent.moved = true; };
    const focused = (event: FocusEvent) => { if (event.target !== button && event.target !== document.body) moved(); };
    document.addEventListener("keydown", moved, true);
    document.addEventListener("pointerdown", moved, true);
    document.addEventListener("focusin", focused, true);
    intent.stop = () => {
      document.removeEventListener("keydown", moved, true);
      document.removeEventListener("pointerdown", moved, true);
      document.removeEventListener("focusin", focused, true);
    };
    retryFocusRef.current = intent;
  };
  useEffect(() => {
    if (catalogLoading) return;
    const intent = retryFocusRef.current;
    if (!intent) return;
    intent.stop();retryFocusRef.current = null;
    if (intent.owner !== userId || intent.moved || (document.activeElement !== document.body && document.activeElement !== retryButtonRef.current)) return;
    const target = retryButtonRef.current ?? billingHeadingRef.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [catalogLoading, userId]);
  useEffect(() => () => { retryFocusRef.current?.stop();retryFocusRef.current = null; }, [userId]);
  const catalogOwnerRef = useRef(userId);
  catalogOwnerRef.current = userId;
  const catalogMountedRef = useRef(false);
  const loadCatalog = useCallback(async () => {
    const owner = userId, read = ++catalogReadRef.current;
    const current = () => catalogMountedRef.current && catalogOwnerRef.current === owner && read === catalogReadRef.current;
    if (!current()) return;
    setCatalogErr(false);setCatalogLoading(true);
    try { const next = await billing.catalog();if (current()) setCatalog(next); }
    catch { if (current()) setCatalogErr(true); }
    finally { if (current()) setCatalogLoading(false); }
  }, [userId]);
  const [busy, setBusy] = useState("");
  const [embedded, setEmbedded] = useState<{ clientSecret: string; publishableKey: string; packSessionId?: string | null; planSession?: { sessionId: string; itemKey: string } | null; opener?: HTMLElement | null } | null>(null);
  // Stable identity: the modal effect depends on onClose; an inline arrow would re-run
  // initEmbeddedCheckout on every parent render and thrash the Stripe mount.
  const closeEmbedded = useCallback(() => setEmbedded(null), []);

  useEffect(() => {
    catalogMountedRef.current = true;
    setCatalog(null);
    setBalance(null);loadBalanceOnce(setBalance);
    void loadCatalog();
    return () => { catalogMountedRef.current = false;catalogReadRef.current++; };
  }, [userId, loadCatalog]);

  // CBR: another surface's purchase (editor purchase modal, checkout return while this
  // page is mounted) refreshes this page's balance through the same settle window.
  useEffect(() => {
    let cancel: (() => void) | null = null;
    const refresh = () => {
      cancel?.();
      cancel = refetchBalanceThroughSettle(setBalance);
    };
    const off = onCreditsRefresh(refresh);
    if (creditsRefreshSignaledRecently()) refresh();
    return () => { off(); cancel?.(); };
  }, []);

  // EMB: return from an embedded checkout completion (?checkout=success). The credit
  // grant arrives via webhook, which can lag the redirect by a moment, so every balance
  // surface refetches through the settle window (shared CBR invalidation).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    const returnedSession = params.get("session_id");
    window.history.replaceState({}, "", "/billing");
    toast(t("購入ありがとうございます。クレジットを反映しています…"));
    afterCheckoutReturn(returnedSession); // CRD: notifies, then server-verified confirm + honest result
  }, []);

  const buy = async (itemKey: string, invoker?: HTMLElement | null) => {
    // Focus-restore handoff: setBusy below disables the invoking
    // CTA while it still holds focus, dropping focus to BODY before the modal mounts.
    // Prefer the explicit invoker (click event currentTarget): document.activeElement is
    // unreliable here (Safari / non-focusing mouse buttons); BODY and the root element are
    // rejected, never claimed - null keeps the existing no-restore behavior.
    const ae=document.activeElement;
    const checkoutOpener=invoker??(ae instanceof HTMLElement&&ae!==document.body&&ae!==document.documentElement?ae:null);
    setBusy(itemKey);
    try {
      const survey=await onboarding.read();
      if(!survey.completed){setNeedsSurvey(true);return;}
      if(intended)rememberCanvasDestination(userId,intended);
      const r = await billing.checkout(itemKey,intended??undefined,interval);
      if (r.checkout?.clientSecret && r.checkout.publishableKey) {
        setEmbedded({ clientSecret: r.checkout.clientSecret, publishableKey: r.checkout.publishableKey, packSessionId: catalog?.packs.some((p) => p.key === itemKey) ? r.checkout.id : null, planSession: catalog?.packs.some((p) => p.key === itemKey) ? null : { sessionId: r.checkout.id, itemKey }, opener: checkoutOpener });
        return;
      }
      if (r.checkout?.url) {
        window.location.href = r.checkout.url;
        return;
      }
      toast(t("決済の準備がまだできていません。"), true);
    } catch (e: any) {
      toast(e.message ?? t("購入手続きを開始できませんでした"), true);
    } finally {
      setBusy("");
    }
  };

  useEffect(()=>{
    if(!userId||!intended||!balance?.plan?.planKey)return;
    let live=true;
    billing.balance().then(fresh=>{if(!live)return;const until=fresh.plan?.activeUntil?Date.parse(fresh.plan.activeUntil):0;if(fresh.plan?.planKey&&until>Date.now()){clearCanvasDestination(userId);window.location.assign(intended)}}).catch(()=>{});
    return()=>{live=false};
  },[userId,intended,balance]);
  if(needsSurvey)return <SurveyPages key={userId} onComplete={()=>setNeedsSurvey(false)}/>;

  const credits = balance?.balance?.balance ?? null;
  const currentPlanKey = balance?.plan?.planKey ?? null;
  // Plan change: server-declared only (absent flag = no controls, fail-closed for money).
  // Cross-interval contract (BIL candidate vs 3047): any (plan, interval) pair different
  // from the current subscription's pair may be offered. planChangeInterval now serves
  // ONLY as the advertisement of the current subscription's interval (month/year/null);
  // null/absent = current pair unknown = no change controls (fail-closed: without the
  // current pair the UI cannot tell a change from a re-purchase of the same pair).
  const planChangesEnabled = catalog?.planChangesEnabled === true;
  // Server-declared reason plan changes are off for THIS account (billing state).
  // Absent/unknown token renders nothing - fail-closed, never an inferred state.
  const planChangeUnavailable = catalog?.planChangeUnavailable;
  const pendingChange = catalog?.planChangePending;
  // Billing dates are UTC-anchored server truth; label the zone explicitly (billing controls).
  const fmtBillDate = (unix: number) => new Intl.DateTimeFormat(ja ? "ja-JP" : "en-US", { dateStyle: "medium", timeZone: "UTC" }).format(unix * 1000) + " UTC";
  // Server effective date only when present and valid; never invent one (billing controls).
  const pendingDate = pendingChange && Number.isSafeInteger(pendingChange.effectiveAt) && pendingChange.effectiveAt > 0 ? fmtBillDate(pendingChange.effectiveAt) : null;
  // current in-flight dismiss race (billing controls): closing the dialog while a confirm is
  // in flight must NOT re-enable change controls off a refetch that can beat the server's
  // status flip - and absent catalog reads alone cannot prove an in-transit confirm never
  // lands. FAIL-CLOSED by identity (billing controls): reconcile the ORIGINAL request id
  // (reconcile only re-fetches status; it never re-confirms - no provider write) until a
  // definitive outcome for THAT request: any status other than still-'prepared' (pending
  // states, scheduled, finalized, expired are all identity-specific terminal/declared
  // outcomes). Still-prepared at the 15-read bound, unreadable payloads, or fetch
  // failures never re-enable: they keep controls disabled with an explicit unknown state
  // and a read-only recheck affordance that re-runs the same bounded reconcile.
  const [changeSettling, setChangeSettling] = useState(false);
  const [changeSettleUnknown, setChangeSettleUnknown] = useState(false);
  const [settleRequestId, setSettleRequestId] = useState<string | null>(null);
  const settlePlanChange = (requestId: string) => {
    setChangeSettling(true);
    setChangeSettleUnknown(false);
    setSettleRequestId(requestId);
    let tries = 0;
    const tick = () => {
      billing.planChangeReconcile(requestId).then((r) => {
        tries++;
        const st = String(r?.result?.status ?? r?.change?.status ?? "");
        // Recognized identity-specific outcomes only (billing controls): a malformed or
        // absent status never settles; it keeps polling to the bounded fail-closed unknown.
        if (["provider_pending","held","verified","verified_awaiting_fulfillment","scheduled","finalized","expired"].includes(st)) {
          setChangeSettling(false);
          setSettleRequestId(null);
          billing.catalog().then(setCatalog).catch(() => {}); // render the declared state
          return;
        }
        if (tries >= 15) { setChangeSettleUnknown(true); return; } // fail closed, stays disabled
        setTimeout(tick, 1000);
      }).catch(() => {
        tries++;
        if (tries >= 15) { setChangeSettleUnknown(true); return; } // fail closed, stays disabled
        setTimeout(tick, 1000);
      });
    };
    tick();
  };
  const activePlan = !!currentPlanKey && !!balance?.plan?.activeUntil && Date.parse(balance.plan.activeUntil) > Date.now();
  const currentInterval = catalog?.planChangeInterval === "month" || catalog?.planChangeInterval === "year" ? catalog.planChangeInterval : null;
  // Initial carousel position: the current plan card when known, else the recommended one,
  // so the current subscription is on screen first at <=767px (billing controls).
  useEffect(() => { const el = planGridRef.current; if (!el || !catalog || !window.matchMedia("(max-width:767px)").matches) return; const idx = Math.max(0, catalog.plans.findIndex(p => p.key === (currentPlanKey ?? RECOMMENDED_PLAN))); const raf = requestAnimationFrame(() => { const card = el.children[idx] as HTMLElement | undefined; if (!card) return; const left = el.scrollLeft + (card.getBoundingClientRect().left - el.getBoundingClientRect().left) - (el.clientWidth - card.clientWidth) / 2; el.scrollLeft = left; setCarousel(idx); }); return () => cancelAnimationFrame(raf); }, [catalog, currentPlanKey]);
  // Center once more when the viewport ENTERS the <=767px carousel layout via resize or
  // browser zoom (billing controls: load-at-desktop then zoom-in left the track on the first
  // card). Entry-only, so deliberate swipes within the mobile layout are never overridden.
  useEffect(() => {
    const mq = window.matchMedia("(max-width:767px)");
    const onEnter = (e: MediaQueryListEvent) => { if (!e.matches) return; const el = planGridRef.current; if (!el || !catalog) return; const idx = Math.max(0, catalog.plans.findIndex(p => p.key === (currentPlanKey ?? RECOMMENDED_PLAN))); const raf = requestAnimationFrame(() => { const card = el.children[idx] as HTMLElement | undefined; if (!card) return; const left = el.scrollLeft + (card.getBoundingClientRect().left - el.getBoundingClientRect().left) - (el.clientWidth - card.clientWidth) / 2; el.scrollLeft = left; setCarousel(idx); }); return () => cancelAnimationFrame(raf); };
    mq.addEventListener("change", onEnter);
    return () => mq.removeEventListener("change", onEnter);
  }, [catalog, currentPlanKey]);
  const planRank: Record<string, number> = { plan_intro: 0, plan_mid: 1, plan_pro: 2 };
  // A change target is the exact (plan, interval) pair the dialog acts on. The explicit
  // cadence control on the current-plan surface targets the OTHER interval of the current
  // plan directly (billing controls: the global catalog toggle is a secondary path, never
  // the sole entry); plan cards keep targeting the toggled interval.
  const [changeTarget, setChangeTarget] = useState<{ key: string; interval: "month" | "year" } | null>(null);
  // Availability is server-declared only: purchases render active ONLY when the catalog
  // payload explicitly says purchasesEnabled === true. Absent means not declared, which
  // renders as unavailable (fail-closed for money). No client-side assumption.
  const purchasesEnabled = catalog?.purchasesEnabled === true;
  const purchaseNote = typeof catalog?.purchaseNote === "string" && catalog.purchaseNote.trim() ? catalog.purchaseNote : null;

  const catalogReady = !catalogLoading && !catalogErr && catalog !== null;
  const bothEmpty = catalogReady && catalog.plans.length === 0 && catalog.packs.length === 0;
  const actionablePlan = catalogReady && purchasesEnabled && catalog.plans.some(p => p.available !== false && (p.currency !== "usd" || p.intervals?.[interval]?.available === true));
  const showPackPrerequisite = catalogReady && catalog.packs.length > 0 && balance !== null && !balance.plan?.planKey && actionablePlan;
  const planNote = catalog?.plans.find((p) => p.available === false && typeof p.purchaseNote === "string" && p.purchaseNote.trim())?.purchaseNote ?? null;
  // Server fail-closed notes stay the source of truth; known reasons are localized in
  // presentation, unknown reasons surface verbatim.
  // Server-declared 準備中 notes this page can render; each must have an EN bundle entry
  // (onboarding-copy.ts) or EN shows raw JA (billing controls).
  const KNOWN_PREP_NOTES = ["プラン購入は準備中です。", "購入手続きは準備中です。", "追加クレジットの購入は準備中です。"];
  // Locale-aware plan parentheses: full-width for JA, ASCII with a leading space for EN (billing controls).
  const paren = (label: string) => (i18n.language?.startsWith("ja") ? `（${label}）` : ` (${label})`);
  const localizeNote = (note: string) =>
    KNOWN_PREP_NOTES.includes(note) ? t(note) : note;

  const faq: {q:string;a:string}[] = [
    {q:t("クレジットパックは返金できますか？"),a:t("pack.refundPolicy")},
    {q:t("生成にはいくらかかりますか？"),a:t("必要なクレジットはモデルと設定で変わります。見積もりが表示されるモデルでは、実行前に必要なクレジットを確認できます。課金は実際の使用量に基づいて確定し、失敗がサーバーで確定した生成は返却対象です。最終的な課金・返却は履歴と残高で確認できます。")},
    {q:t("クレジットに有効期限はありますか？"),a:t("クレジットパックで購入したクレジットに有効期限はありません。プランのクレジットは毎月の付与でリセットされます。")},
    {q:t("プランのクレジットは繰り越せますか？"),a:t("繰り越されず、次の付与でプランの付与数にリセットされます。残高がマイナスの場合は、新しい付与がマイナス分の相殺にあてられます。")},
    {q:t("クレジットはいつ付与されますか？"),a:t("月払い・年払いどちらも、お支払い開始日を基準に毎月付与されます。年払いは12か月分を最初にまとめてお支払いいただき、クレジットは毎月の付与です。")},
    {q:t("プランはいつでも解約できますか？"),a:t("はい。お支払い済みの期間の終わりまでプランを利用できます。月払いは次の更新日以降、年払いは翌年の更新の請求が止まります。")},
    {q:t("クレジットが足りないときは？"),a:t("残高がマイナスの場合は、追加クレジットの購入や次のプラン付与で残高が戻ると、新しい生成を開始できます。")},
  ];

  return (
    <div className="billing">
      <style>{`.billing-catalog-status button:focus-visible{outline:2px solid var(--ap-ink);outline-offset:3px}`}</style>
      <h1 ref={billingHeadingRef} tabIndex={-1} className="page-title">{t("料金・クレジット")}</h1>
      {catalogReady && catalog.plans.length > 0 && <p className="billing-sub">{t("制作スタイルに合わせて、お好きなプランをお選びください。")}</p>}

      <div className="billing-balance">
        <span className="bal-label">{t("現在の残高")}</span>
        <span className="bal-num">{credits === null ? "—" : credits.toLocaleString("ja-JP")}</span>
        <span className="bal-unit">{t("クレジット")}</span>
      </div>

      {(catalogErr || catalogLoading) && <div className="billing-catalog-status">
        <p role={catalogErr ? "alert" : "status"}>{t(catalogErr ? "価格情報を読み込めませんでした。" : "価格情報を読み込んでいます…")}</p>
        <button ref={retryButtonRef} type="button" className="btn" disabled={catalogLoading} aria-busy={catalogLoading} onClick={() => { retainRetryFocus();void loadCatalog(); }} style={{ opacity: catalogLoading ? 0.55 : 1, cursor: catalogLoading ? "wait" : "pointer" }}>{t("もう一度読み込む")}</button>
      </div>}
      {bothEmpty && <p className="billing-note" role="status">{t("表示できるプランやクレジットパックはありません。")}</p>}

      {catalogReady && !purchasesEnabled && (
        <p className="billing-note">
          {purchaseNote ? localizeNote(purchaseNote) : t("現在、購入手続きは準備中です。")}
        </p>
      )}

      {catalogReady && !bothEmpty && <section className="billing-section">
        <h2 className="section-title">{t("クレジットを追加")}</h2>
        <p className="billing-section-desc">{t("必要な分だけ、クレジットを追加。")}</p>
        {catalog.packs.length === 0 ? (
          <p className="billing-note" role="status">{t("表示できるクレジットパックはありません。")}</p>
        ) : (
          <>{showPackPrerequisite && <p style={{ color: "var(--ap-mute)" }}>{t("プランの登録後に購入できます。")} <a href="#billing-plans">{t("プランを見る")}</a></p>}
          
          <div className="pack-grid">
            {catalog.packs.map((p) => {
              const available = purchasesEnabled && p.available !== false && !!balance?.plan?.planKey && !!balance.plan.activeUntil && Date.parse(balance.plan.activeUntil)>Date.now();
              return (
                <PackCard key={p.key} pack={p} baseline={catalog.packs.find(x=>x.key==="pack_small")} available={available} busy={!!busy} processing={busy===p.key} onSelect={e=>void buy(p.key,e.currentTarget)}/>
              );
            })}
          </div>
            
          </>
        )}
      </section>}

      {catalogReady && (!bothEmpty || activePlan) && <section className="billing-section" id="billing-plans">
        <h2 className="section-title">{t("プラン")}</h2>
        {catalog.plans.length > 0 && <p className="billing-section-desc">{t("継続的に制作する方におすすめ。クレジット単価がお得になります。")}</p>}
        {catalog && planNote && purchasesEnabled && <p className="billing-note">{localizeNote(planNote)}</p>}
        {/* Cadence control on the current-plan surface (billing controls). State comes ONLY
            from the server-declared contract - never inferred from a single null:
            - planChangesEnabled + interval: active control targeting the other interval.
            - planChangeUnavailable "no_subscription": verified absence of a stored paid
              subscription id (e.g. granted plan) - neutral fact, no error, no control.
            - "binding_unverified": a subscription id IS stored but unreadable - possible
              paid account, fail-closed disabled control + billing-state copy.
            - "disabled"/undeclared: capability rollout/ops state - silent fail-closed.
            - planChangesEnabled but interval null is NOT a normal state (currentBinding's
              interval is non-nullable): it means a malformed server payload. It fails
              closed VISIBLY (disabled control + reason), never silently suppressed and
              never inferred as a grant. */}
        {catalog && activePlan && currentPlanKey && Object.hasOwn(planRank, currentPlanKey) && pendingChange ? (
          <p className="billing-note">
            {t("現在のプラン")}: {PLAN_LABELS[currentPlanKey] ?? currentPlanKey}{paren(t(currentInterval === "year" ? "年払い" : "月払い"))}{" "}
            <button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 13 }} disabled>{t("支払い間隔の変更")}</button>{" "}
            {pendingChange.status === "scheduled"
              ? (pendingChange.targetPlan === currentPlanKey
                  ? (pendingDate
                      ? t(pendingChange.interval === "year" ? "年払いへの変更予定（{{date}}から）" : "月払いへの変更予定（{{date}}から）", { date: pendingDate })
                      : t(pendingChange.interval === "year" ? "年払いへの変更予定" : "月払いへの変更予定"))
                  : (pendingDate
                      ? t("次の更新で {{plan}} に変更されます（{{date}}から）", { plan: PLAN_LABELS[pendingChange.targetPlan] ?? pendingChange.targetPlan, date: pendingDate })
                      : t("次の更新で {{plan}} に変更されます。", { plan: PLAN_LABELS[pendingChange.targetPlan] ?? pendingChange.targetPlan })))
              : pendingChange.status === "unknown"
                ? t("変更の状態を確認できないため、間隔の変更は利用できません。")
                : t("変更は保留中です。確定までお待ちください。")}
          </p>
        ) : catalog && activePlan && currentPlanKey && Object.hasOwn(planRank, currentPlanKey) && (
          planChangesEnabled && currentInterval !== null ? (
            <p className="billing-note">
              {t("現在のプラン")}: {PLAN_LABELS[currentPlanKey] ?? currentPlanKey}{paren(t(currentInterval === "year" ? "年払い" : "月払い"))}{" "}
              <button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 13, cursor: "pointer" }} disabled={!!busy || changeSettling}
                onClick={() => setChangeTarget({ key: currentPlanKey, interval: currentInterval === "year" ? "month" : "year" })}>
                {t("支払い間隔の変更")}
              </button>{" "}{changeSettling && (changeSettleUnknown
                ? <>{t("変更の状態を確認できないため、間隔の変更は利用できません。")}{" "}<button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 13, cursor: "pointer" }} onClick={() => { if (settleRequestId) settlePlanChange(settleRequestId); }}>{t("状態を確認")}</button></>
                : t("変更を受け付けました。確定を確認しています…"))}
            </p>
          ) : planChangeUnavailable === "no_subscription" ? (
            <p className="billing-note">
              {t("現在のプラン")}: {PLAN_LABELS[currentPlanKey] ?? currentPlanKey}{paren(t("支払い間隔なし"))}
            </p>
          ) : planChangeUnavailable === "binding_unverified" || planChangesEnabled ? (
            <p className="billing-note">
              {t("現在のプラン")}: {PLAN_LABELS[currentPlanKey] ?? currentPlanKey}{" "}
              <button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 13 }} disabled>{t("支払い間隔の変更")}</button>{" "}
              {planChangeUnavailable === "binding_unverified"
              ? t("支払い状況を確認できないため、間隔の変更は利用できません。")
              : t("現在の支払い間隔を確認できないため、間隔の変更は利用できません。")}
            </p>
          ) : null
        )}
        {catalog.plans.length === 0 ? (
          bothEmpty ? null : <p className="billing-note" role="status">{t("表示できるプランはありません。")}</p>
        ) : (
          <>{catalog.plans.some(p=>p.currency==="usd")&&<div className="val-billing-toggle" role="group" aria-label={t("支払い間隔")}>{(["month","year"]as const).map(i=><button key={i} className={interval===i?"active":""} aria-pressed={interval===i} onClick={()=>setInterval(i)}>{t(i==="year"?"年払い":"月払い")}</button>)}</div>}{catalog.plans.some(p=>p.currency==="usd")&&<nav className="val-carousel-controls" aria-label={t("val.comparePlans")}><button type="button" disabled={carousel===0} aria-label={t("val.previousPlan")} onClick={()=>goToPlan(carousel-1)}>‹</button><span>{t("val.swipeCompare")}</span><button type="button" disabled={carousel===catalog.plans.length-1} aria-label={t("val.nextPlan")} onClick={()=>goToPlan(carousel+1)}>›</button></nav>}<div ref={planGridRef} onScroll={e=>{const el=e.currentTarget,center=el.getBoundingClientRect().left+el.clientWidth/2;let best=0,distance=Infinity;Array.from(el.children).forEach((child,i)=>{const box=child.getBoundingClientRect(),d=Math.abs(box.left+box.width/2-center);if(d<distance){best=i;distance=d}});setCarousel(best)}} className={`plan-grid${catalog.plans.some(p=>p.currency==="usd")?" val-usd-grid":""}`}>
            {catalog.plans.map((p) => {
              const available = purchasesEnabled && p.available !== false;
              // "Current" badge is pair-exact: same plan on the OTHER interval is a
              // change target (same-tier interval switch), not the current pair.
              // When the current interval is unknown (planChangeInterval absent), keep
              // the shipped plan-level badge; change controls stay off either way.
              const current = currentPlanKey === p.key && (currentInterval === null || interval === currentInterval);
              const recommended = p.key === RECOMMENDED_PLAN;
              // Change CTA replaces the purchase CTA for any available (plan, interval)
              // pair different from the current pair, while the subscription is active.
              const sameTier = currentPlanKey === p.key;
              // A recorded pending change (held/unknown/scheduled) disables every plan-switch
              // CTA page-wide: the server 409 backstop stays, but the UI must not invite a
              // competing action while one is already in flight (billing controls).
              const changeBlocked = !!pendingChange;
              const changeable = !changeBlocked && planChangesEnabled && activePlan && !current && !changeSettling && p.currency === "usd" && currentInterval !== null && p.intervals?.[interval]?.available === true && Object.hasOwn(planRank, p.key) && Object.hasOwn(planRank, currentPlanKey ?? "");
              // Timing lane is server-decided (year->month always scheduled; rank-down
              // scheduled; otherwise immediate). Card labels name the TIER direction
              // only; the dialog's server-quote copy carries the timing.
              const cta = sameTier ? t("切り替え") : planRank[p.key] > planRank[currentPlanKey ?? ""] ? t("アップグレード") : t("ダウングレード");
              return (
                <PlanCard key={p.key} plan={p} interval={interval} recommended={recommended} current={current} selected={selectedPlan===p.key} available={changeable || available} busy={!!busy || changeBlocked} processing={busy===p.key} ctaLabel={(changeable || changeBlocked) ? cta : undefined} onSelect={e=>{ if (changeable) { setChangeTarget({ key: p.key, interval }); } else if (!changeBlocked) { void buy(p.key, e.currentTarget); } }}/>
              );
            })}
          </div>{catalog.plans.some(p=>p.currency==="usd")&&<div className="val-carousel-position"><div className="val-carousel-dots">{catalog.plans.map((p,i)=><button type="button" key={p.key} className={carousel===i?"active":""} aria-label={t("val.showPlan",{plan:PLAN_LABELS[p.key]})} aria-pressed={carousel===i} onClick={()=>goToPlan(i)}><i/></button>)}</div><p aria-live="polite">{carousel+1} / {catalog.plans.length} · {PLAN_LABELS[catalog.plans[carousel]?.key??""]}</p></div>}</>
        )}
      </section>}



      {changeTarget && (
        <PlanChangeDialog
          targetKey={changeTarget.key}
          interval={changeTarget.interval}
          userId={userId}
          samePlanHint={changeTarget.key === currentPlanKey}
          onClose={(inFlight, requestId)=>{ setChangeTarget(null); if (inFlight && requestId) settlePlanChange(requestId); else billing.catalog().then(setCatalog).catch(()=>{}); }}
          onSettled={()=>{ loadBalanceOnce(setBalance); refetchBalanceThroughSettle(setBalance); billing.catalog().then(setCatalog).catch(()=>{}); }}
        />
      )}

      {embedded && (
        <EmbeddedCheckoutModal
          clientSecret={embedded.clientSecret}
          publishableKey={embedded.publishableKey}
          packSessionId={embedded.packSessionId}
          planSession={embedded.planSession}
          onClose={closeEmbedded}
          returnFocusTo={embedded.opener ?? null}
        />
      )}

      <section className="billing-section">
        <h2 id="billing-faq" className="section-title">{t("よくある質問")}</h2>
        <div className="faq">
          {faq.map((f, i) => (
            <details key={i}>
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
