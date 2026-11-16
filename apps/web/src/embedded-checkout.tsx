import {useCallback,useEffect,useRef,useState} from "react";
import {loadStripe} from "@stripe/stripe-js";
import {useTranslation} from "react-i18next";
import {notifyCreditsRefresh} from "./credits-refresh";
import {confirmPackCheckout,outcomeMessage,type CheckoutOutcome} from "./checkout-completion";
import {toast} from "./toasts";
// EMB: Shared Stripe embedded checkout. Onboarding supplies inline + onCompleted;
// that callback waits for active subscription entitlement before allowing continuation.
// Other callers retain existing pack/card-setup behavior.
// Stripe embedded checkout (inline styles only - keeps this component independent of
// shared stylesheets owned by other work lanes). Completing payment usually redirects to
// ?checkout=success via the session return_url; with redirect_on_completion "if_required"
// a payment can instead complete inline, which fires onComplete - that path notifies the
// shared credit-balance refresh (CBR) and closes, since a completed session is not
// "abandoned". Closing without completing abandons the session (the next purchase reuses
// the same open session server-side).
export function EmbeddedCheckoutModal({ clientSecret, publishableKey, packSessionId, onClose, inline=false, onCompleted, onMountLoading }: { inline?:boolean; onMountLoading?:(loading:boolean)=>void; onCompleted?:()=>void; clientSecret: string; publishableKey: string; packSessionId?: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const mountLoadingRef=useRef(onMountLoading);mountLoadingRef.current=onMountLoading;
  const [frameReady,setFrameReady]=useState(false);
  const completedRef=useRef(onCompleted);completedRef.current=onCompleted;
  const [mountError,setMountError]=useState(false),[mountAttempt,setMountAttempt]=useState(0);
  // CRD: for a PACK purchase (packSessionId set) completion is confirmed server-side before
  // success is claimed. Plans and free card setup pass no id and keep the old behavior.
  // attemptRef is a generation token: close/unmount/session change/new attempt invalidate
  // any in-flight confirmation so a stale one can never toast, refresh or close.
  const [settle, setSettle] = useState<"idle" | "checking" | Exclude<CheckoutOutcome, "fulfilled" | "cancelled" | "unsupported">>("idle");
  // genRef is the session generation: the effect bumps it on setup AND unconditionally on
  // cleanup (close / unmount / packSessionId change), so any confirmation started under an
  // older generation sees genRef !== its captured value and drops its result.
  const genRef = useRef(0);
  const checkingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    genRef.current++;
    checkingRef.current = false;
    setSettle("idle");
    return () => { genRef.current++; checkingRef.current = false; };
  }, [packSessionId]);
  const confirm = useCallback(async () => {
    if (!packSessionId) { if(completedRef.current){completedRef.current();return} notifyCreditsRefresh(); onCloseRef.current(); return; }
    if (checkingRef.current) return; // in-flight guard (retry button is also hidden while checking)
    checkingRef.current = true;
    const my = genRef.current;
    setSettle("checking");
    const o = await confirmPackCheckout(packSessionId, () => genRef.current !== my);
    if (genRef.current !== my) return; // obsolete: closed, unmounted or session changed; touch nothing
    checkingRef.current = false;
    if (o === "fulfilled" || o === "unsupported") {
      notifyCreditsRefresh();
      if (o === "fulfilled") toast(outcomeMessage(o));
      onCloseRef.current();
      return;
    }
    if (o !== "cancelled") setSettle(o);
  }, [packSessionId]);
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  const mountRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let cancelled = false;
    setMountError(false);setFrameReady(false);mountLoadingRef.current?.(true);
    let loaded=false,frame:HTMLIFrameElement|null=null,stableTimer:ReturnType<typeof setTimeout>|undefined;
    const ready=()=>{if(cancelled||!loaded||!frame||frame.getBoundingClientRect().height<=0)return;clearTimeout(stableTimer);stableTimer=setTimeout(()=>{if(!cancelled){setFrameReady(true);mountLoadingRef.current?.(false)}},120)};
    const onLoad=()=>{loaded=true;ready()};
    const ro=new ResizeObserver(ready);
    const mo=new MutationObserver(()=>{const next=mountRef.current?.querySelector('iframe');if(next&&next!==frame){frame?.removeEventListener('load',onLoad);frame=next;loaded=false;frame.addEventListener('load',onLoad);ro.observe(frame)}});
    if(mountRef.current)mo.observe(mountRef.current,{childList:true,subtree:true});
    let checkout: { destroy: () => void } | null = null;
    (async () => {
      const stripe = await loadStripe(publishableKey);
      if(cancelled)return;if(!stripe)throw new Error("Stripe unavailable");
      const ec = await stripe.initEmbeddedCheckout({ clientSecret, onComplete: () => { if(!cancelled)void confirmRef.current(); } });
      if (cancelled) { ec.destroy(); return; }
      checkout = ec;
      if (mountRef.current) ec.mount(mountRef.current);
    })().catch(()=>{if(!cancelled){setMountError(true);mountLoadingRef.current?.(false)}});
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { cancelled = true;mo.disconnect();ro.disconnect();clearTimeout(stableTimer);frame?.removeEventListener('load',onLoad); window.removeEventListener("keydown", onKey); checkout?.destroy(); };
  }, [clientSecret, publishableKey, onClose,mountAttempt]);
  return (
    <div role={inline?"region":"dialog"} aria-modal={inline?undefined:true} aria-label={t("お支払い")}
      style={inline?{width:"100%"}: { position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: 8, overflowY: "auto" }}>
      <div style={inline?{position:"relative",background:"#fff",color:"#000",padding:4}: { position: "relative", width: "100%", maxWidth: 480, maxHeight: "calc(100dvh - 16px)", overflowY: "auto", WebkitOverflowScrolling: "touch", margin: "auto", background: "#fff", border: "2px solid #000", borderRadius: 0, padding: 4 }}>
        {!inline&&<button type="button" ref={closeRef} onClick={onClose} aria-label={t("決済を閉じる")}
          style={{ position: "absolute", top: 6, right: 8, zIndex: 2, border: "2px solid #000", background: "#fff", width: 30, height: 30, fontSize: 18, lineHeight: 1, cursor: "pointer", color: "#000" }}>
          ×
        </button>}
        <div ref={mountRef} style={inline&&!frameReady&&!mountError?{visibility:"hidden"}:undefined} />
        {mountError&&<div role="alert" style={{padding:20}}><p>{t("auth.errNet")}</p><button className="btn" onClick={()=>setMountAttempt(a=>a+1)}>{t("srv.retry")}</button></div>}
        {settle !== "idle" && (
          // The card is always white with black ink (existing checkout look), so the status
          // block uses the same fixed ink and does not follow the app theme.
          <div role="status" aria-live="polite" style={{ borderTop: "2px solid #000", marginTop: 4, padding: "10px 12px", fontSize: 13, lineHeight: 1.6, color: "#000", background: "#fff" }}>
            {settle === "checking" ? t("クレジットの反映を確認しています…") : outcomeMessage(settle)}
            {settle !== "checking" && settle !== "expired" && (
              <div><button type="button" onClick={() => void confirm()} style={{ marginTop: 6, border: "2px solid #000", background: "#fff", color: "#000", padding: "4px 10px", fontSize: 12, cursor: "pointer" }}>{t("もう一度確認する")}</button></div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

