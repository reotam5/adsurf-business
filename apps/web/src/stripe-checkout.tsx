import { useEffect, useRef, useState } from "react";
import { loadStripe } from "@stripe/stripe-js";
import { LoaderCircle, X } from "lucide-react";
import { t } from "./i18n";

type CheckoutDetails = {
  clientSecret: string;
  publishableKey: string;
  completionUrl: string;
};

export function openStripeCheckout(checkout: any) {
  if (checkout?.url) {
    window.location.assign(checkout.url);
    return true;
  }
  if (checkout?.clientSecret && checkout?.publishableKey) {
    window.dispatchEvent(new CustomEvent("adsurf:open-stripe-checkout", { detail: checkout as CheckoutDetails }));
    return true;
  }
  throw new Error(t("stripe.loadError"));
}

export function StripeCheckoutHost() {
  const [checkout, setCheckout] = useState<CheckoutDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<CheckoutDetails>).detail;
      if (!detail?.clientSecret || !detail?.publishableKey) return;
      setError("");
      setLoading(true);
      setCheckout(detail);
    };
    window.addEventListener("adsurf:open-stripe-checkout", open);
    return () => window.removeEventListener("adsurf:open-stripe-checkout", open);
  }, []);

  useEffect(() => {
    if (!checkout) return;
    let active = true;
    let embedded: { mount: (element: string | HTMLElement) => void; destroy: () => void } | null = null;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCheckout(null);
    };
    document.addEventListener("keydown", closeOnEscape);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    void loadStripe(checkout.publishableKey)
      .then(async (stripe) => {
        if (!stripe) throw new Error(t("stripe.loadError"));
        return stripe.initEmbeddedCheckout({
          clientSecret: checkout.clientSecret,
          onComplete: () => window.location.assign(checkout.completionUrl),
        });
      })
      .then((instance) => {
        if (!active) {
          instance.destroy();
          return;
        }
        embedded = instance;
        if (!mountRef.current) throw new Error(t("stripe.loadError"));
        instance.mount(mountRef.current);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (active) {
          setError(failure instanceof Error ? failure.message : t("stripe.loadError"));
          setLoading(false);
        }
      });

    return () => {
      active = false;
      document.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = previousOverflow;
      embedded?.destroy();
    };
  }, [checkout]);

  if (!checkout) return null;
  return <div className="stripe-checkout-scrim" onMouseDown={(event) => event.target === event.currentTarget && setCheckout(null)}>
    <section className="stripe-checkout-dialog" role="dialog" aria-modal="true" aria-labelledby="stripe-checkout-title">
      <header className="stripe-checkout-header">
        <div><span>{t("stripe.eyebrow")}</span><h2 id="stripe-checkout-title">{t("stripe.title")}</h2></div>
        <button type="button" className="icon-button" aria-label={t("app.3da5c185")} onClick={() => setCheckout(null)}><X size={18}/></button>
      </header>
      <div className="stripe-checkout-content" aria-busy={loading}>
        {loading && <div className="stripe-checkout-loading" role="status"><LoaderCircle size={20} className="spin"/>{t("stripe.loading")}</div>}
        {error && <div className="stripe-checkout-error" role="alert">{error}</div>}
        <div className="stripe-checkout-mount" ref={mountRef}/>
      </div>
    </section>
  </div>;
}
