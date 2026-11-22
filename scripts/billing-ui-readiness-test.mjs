// Browser-only billing UI coverage for issue #45. All API responses and the Stripe
// embedded surface are TEST fixtures; this script never contacts a payment endpoint.
// Start the web app first, then run with BILLING_UI_QA_BASE_URL if the port differs.
import { chromium } from "playwright";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

const baseUrl = process.env.BILLING_UI_QA_BASE_URL ?? "http://127.0.0.1:4175";
const outDir = process.env.BILLING_UI_QA_OUT ?? "/tmp/adsurf-issue45-evidence";
await mkdir(outDir, { recursive: true });

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const waitForQuote = (dialog) => dialog.locator("dl").waitFor({ state: "visible" });
const json = (value, status = 200, cors = false) => ({
  status,
  contentType: "application/json",
  headers: cors ? { "access-control-allow-origin": baseUrl, "access-control-allow-credentials": "true" } : undefined,
  body: JSON.stringify(value),
});

const money = [
  { month: 1900, year: 18000, equivalent: 1500, credits: 500, storage: 10 },
  { month: 4900, year: 46800, equivalent: 3900, credits: 1100, storage: 50 },
  { month: 7900, year: 94800, equivalent: 7900, credits: 2500, storage: 200 },
];
const sale = (i, interval) => ({
  saleId: "qa-ui-sale",
  currency: "usd",
  interval,
  amountMinor: money[i][interval],
  monthlyEquivalentMinor: interval === "month" ? money[i].month : money[i].equivalent,
  compareMonthlyMinor: null,
  monthlyCredits: money[i].credits,
  available: true,
  imageExample: { model: "Seedream 4", settings: "1K", count: 5 },
  videoExample: { model: "Runway Gen4", settings: "720p · 5s", count: 2 },
});
const makeCatalog = (state = {}) => {
  const plans = ["plan_intro", "plan_mid", "plan_pro"].map((key, i) => ({
    key,
    nameJa: key,
    creditsPerMonth: money[i].credits,
    storageQuotaBytes: money[i].storage * 1024 ** 3,
    currency: "usd",
    available: true,
    intervals: { month: sale(i, "month"), year: sale(i, "year") },
  }));
  const catalog = {
    packs: [
      { key: "pack_small", nameJa: "Small", credits: 350, currency: "usd", priceUsdCents: 1999, available: true },
      { key: "pack_medium", nameJa: "Medium", credits: 900, currency: "usd", priceUsdCents: 4999, available: true },
      { key: "pack_large", nameJa: "Large", credits: 1800, currency: "usd", priceUsdCents: 9999, available: true },
    ],
    plans,
    purchasesEnabled: true,
    planChangesEnabled: state.planChangesEnabled ?? false,
    ...(state.planChangesEnabled
      ? { planChangeInterval: state.planChangeInterval ?? "month" }
      : { planChangeUnavailable: state.planChangeUnavailable ?? "no_subscription" }),
    ...(state.pendingChange ? { planChangePending: state.pendingChange } : {}),
  };
  if (state.malformedCatalog) catalog.planChangeInterval = null;
  return catalog;
};

const activeBalance = (credits = 1100) => ({
  balance: { balance: credits, canGenerate: true },
  plan: { planKey: "plan_mid", activeUntil: new Date(Date.now() + 45 * 86400_000).toISOString() },
});
const noPlanBalance = (credits = 0) => ({ balance: { balance: credits, canGenerate: false }, plan: null });
const sessionBody = {
  user: { id: "qa-user", name: "Billing UI QA", email: "billing-ui-qa@example.com", emailVerified: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  session: { id: "qa-session", userId: "qa-user", expiresAt: new Date(Date.now() + 86400_000).toISOString(), token: "qa-session-token", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
};

function fakeStripeScript() {
  return `window.Stripe = function () { return { initEmbeddedCheckout: async function (opts) { let frame; return { mount: function (el) { frame=document.createElement('iframe'); frame.title='Stripe TEST embedded checkout'; frame.srcdoc='<html><body style="font:16px sans-serif;padding:18px"><h1>Stripe TEST Checkout</h1><p>TEST CARD · no real payment</p><label for="qa-customer-email">Email</label><input id="qa-customer-email" type="email" value="billing-ui-qa@example.com" readonly aria-readonly="true"><button id="complete">Complete TEST checkout</button></body></html>'; el.appendChild(frame); frame.addEventListener('load', function(){ frame.contentDocument.querySelector('#complete').addEventListener('click', function(){ opts.onComplete(); }); }); }, destroy: function(){ frame?.remove(); } }; } }; };`;
}

async function setup({ lang = "en", theme = "light", viewport = { width: 1440, height: 1000 }, state = {}, video = false } = {}) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport,
    locale: lang === "ja" ? "ja-JP" : "en-US",
    colorScheme: theme,
    isMobile: state.isMobile ?? false,
    hasTouch: state.hasTouch ?? false,
    deviceScaleFactor: state.deviceScaleFactor ?? 1,
    ...(video ? { recordVideo: { dir: outDir, size: { width: 1280, height: 800 } } } : {}),
  });
  await context.addInitScript(({ lang, theme }) => {
    localStorage.setItem("adsurf-lang", lang);
    localStorage.setItem("adsurf-theme-preference", theme);
  }, { lang, theme });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const apiLog = [];
  const unknownApi = [];
  const current = {
    catalog: makeCatalog(state),
    balance: state.balance ?? noPlanBalance(),
    checkoutQueue: [...(state.checkoutQueue ?? [])],
    checkoutOutcomes: state.checkoutOutcomes ?? {},
    quoteStatus: state.quoteStatus ?? "prepared",
    confirmStatus: state.confirmStatus ?? "finalized",
    reconcileStatus: state.reconcileStatus ?? state.confirmStatus ?? "finalized",
    currentInterval: state.currentInterval ?? "month",
    checkoutCount: 0,
    quoteCount: 0,
    confirmCount: 0,
    reconcileCount: 0,
    stripeScriptDelayMs: state.stripeScriptDelayMs ?? 0,
    state,
  };
  const cors = new URL(baseUrl).origin !== "http://localhost" && new URL(baseUrl).origin !== "http://127.0.0.1";
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === "js.stripe.com") {
      if (current.stripeScriptDelayMs) await new Promise((resolve) => setTimeout(resolve, current.stripeScriptDelayMs));
      return route.fulfill({ status: 200, contentType: "application/javascript", body: fakeStripeScript() });
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    apiLog.push({ method: request.method(), path: url.pathname });
    const reply = (body, status = 200) => route.fulfill(json(body, status, cors));

    if (url.pathname.includes("/api/auth/get-session")) return reply(sessionBody);
    if (url.pathname === "/api/me") return reply({ isAdmin: false, user: { id: "qa-user" } });
    if (url.pathname === "/api/studio/onboarding/timezone") return reply({ enabled: false });
    if (url.pathname === "/api/studio/onboarding/survey") return reply({ completed: true, answers: null, completedAt: null });
    if (url.pathname === "/api/studio/billing/balance") return reply(current.balance);
    if (url.pathname === "/api/studio/billing/catalog") return reply(current.catalog);
    if (url.pathname === "/api/studio/billing/checkout/reconcile-pending") return reply({ recover: { checked: 0, fulfilled: 0, newlyGranted: 0, pending: 0, expired: 0, unverified: 0, remaining: 0, processing: 0 } });
    if (url.pathname === "/api/studio/billing/public-offers") return reply({ currency: "usd", taxInclusive: false, plans: [], packs: [] });

    if (url.pathname === "/api/studio/billing/checkout" && request.method() === "POST") {
      current.checkoutCount++;
      const payload = request.postDataJSON();
      const checkout = current.checkoutQueue.shift() ?? { id: `cs_test_ui_${current.checkoutCount}`, clientSecret: `cs_test_ui_${current.checkoutCount}_secret_qa`, publishableKey: "pk_test_ui" };
      current.lastCheckout = { ...payload, ...checkout };
      return reply({ checkout: { id: checkout.id, url: null, clientSecret: checkout.clientSecret, publishableKey: checkout.publishableKey } });
    }
    if (url.pathname === "/api/studio/billing/checkout/reconcile" && request.method() === "POST") {
      current.reconcileCount++;
      const { sessionId } = request.postDataJSON();
      const outcome = current.checkoutOutcomes[sessionId] ?? "fulfilled";
      if (outcome === "fulfilled") current.balance = activeBalance(350);
      return reply({ reconcile: { status: outcome, kind: "pack", itemKey: "pack_small", sessionId, newlyGranted: outcome === "fulfilled" } });
    }
    if (url.pathname === "/api/studio/billing/checkout/reconcile-plan-session" && request.method() === "POST") {
      current.reconcileCount++;
      const { sessionId } = request.postDataJSON();
      const outcome = current.checkoutOutcomes[sessionId] ?? "fulfilled";
      if (outcome === "fulfilled") current.balance = activeBalance(1100);
      return reply({ reconcile: { status: outcome, itemKey: current.lastCheckout?.item ?? "plan_mid", sessionId } });
    }
    if (url.pathname === "/api/studio/billing/plan-change/quote" && request.method() === "POST") {
      current.quoteCount++;
      const body = request.postDataJSON();
      const ranks = { plan_intro: 0, plan_mid: 1, plan_pro: 2 };
      const kind = ranks[body.planKey] > ranks.plan_mid || body.planKey === "plan_mid" && body.interval === "year" ? "upgrade" : "downgrade";
      current.lastChange = { targetPlan: body.planKey, interval: body.interval, kind };
      if (current.state.malformedQuote) return reply({ change: { requestId: "", kind, status: "prepared", currentPlan: "plan_mid", targetPlan: body.planKey, currentInterval: current.currentInterval, interval: body.interval, effectiveAt: 0, currency: "usd", amountDueMinor: 4900 } });
      return reply({ change: {
        requestId: `qa-change-${current.quoteCount}`,
        kind,
        status: current.quoteStatus,
        currentPlan: "plan_mid",
        targetPlan: body.planKey,
        currentInterval: current.currentInterval,
        interval: body.interval,
        effectiveAt: Math.floor(Date.now() / 1000) + 86400 * 30,
        currency: "usd",
        amountDueMinor: current.quoteStatus === "expired" ? null : 4900,
      } });
    }
    if (url.pathname === "/api/studio/billing/plan-change/confirm" && request.method() === "POST") {
      current.confirmCount++;
      const body = request.postDataJSON();
      if (current.state.confirmHttpError) return reply({ error: { code: "provider_pending", message: "Pending" } }, 503);
      return reply({ change: { requestId: body.requestId, kind: current.lastChange?.kind ?? "upgrade", status: current.confirmStatus, currentPlan: "plan_mid", targetPlan: current.lastChange?.targetPlan ?? "plan_pro", currentInterval: current.currentInterval, interval: current.lastChange?.interval ?? "month", effectiveAt: Math.floor(Date.now() / 1000) + 86400 * 30, currency: "usd", amountDueMinor: 4900 }, result: { status: current.confirmStatus } });
    }
    if (url.pathname === "/api/studio/billing/plan-change/reconcile" && request.method() === "POST") {
      const body = request.postDataJSON();
      current.reconcileCount++;
      return reply({ change: { requestId: body.requestId, kind: current.lastChange?.kind ?? "upgrade", status: current.reconcileStatus, currentPlan: "plan_mid", targetPlan: current.lastChange?.targetPlan ?? "plan_pro", currentInterval: current.currentInterval, interval: current.lastChange?.interval ?? "month", effectiveAt: Math.floor(Date.now() / 1000) + 86400 * 30, currency: "usd", amountDueMinor: 4900 }, result: { status: current.reconcileStatus } });
    }
    if (url.pathname === "/api/studio/billing/plan-change/abandon" && request.method() === "POST") return reply({ change: { requestId: request.postDataJSON().requestId } });
    unknownApi.push(`${request.method()} ${url.pathname}`);
    return reply({ error: { code: "qa_unexpected_api", message: "Unexpected request in UI-only QA." } }, 500);
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  return { browser, context, page, current, apiLog, unknownApi, pageErrors };
}

async function openBilling(env) {
  await env.page.goto(`${baseUrl}/billing`, { waitUntil: "domcontentloaded" });
  await env.page.locator(".billing h1.page-title").waitFor({ timeout: 10000 });
  await env.page.locator(".plan-grid").waitFor({ timeout: 10000 }).catch(() => {});
  await env.page.waitForTimeout(250);
}

const viewports = [
  { name: "320", viewport: { width: 320, height: 800 } },
  { name: "512", viewport: { width: 512, height: 900 } },
  // A 1280 CSS-pixel desktop at 200% zoom exposes 640 CSS px at 2x device scale.
  { name: "zoom-200", viewport: { width: 640, height: 500 }, deviceScaleFactor: 2 },
  { name: "desktop", viewport: { width: 1440, height: 1000 } },
  { name: "ipad", viewport: { width: 1024, height: 1366 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
];

// Pricing content at every requested language/theme/device combination.
for (const lang of ["ja", "en"]) {
  for (const theme of ["light", "dark"]) {
    for (const size of viewports) {
      const env = await setup({ lang, theme, viewport: size.viewport, state: { isMobile: size.isMobile, hasTouch: size.hasTouch, deviceScaleFactor: size.deviceScaleFactor } });
      try {
        await openBilling(env);
        const text = await env.page.locator("body").innerText();
        const metrics = await env.page.evaluate(() => ({ width: innerWidth, doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, theme: document.documentElement.dataset.theme }));
        const localPrices = text.includes("US$") && (lang === "ja" ? text.includes("年額 $468") : text.includes("Billed $468 yearly"));
        const cadenceCopy = lang === "ja" ? "月払い・年払いを選べます。" : "Choose monthly or annual billing.";
        const truthfulCadenceCopy = text.includes(cadenceCopy) && !text.includes("Lower effective price per credit");
        check(`public billing matrix ${lang}/${theme}/${size.name}`, localPrices && truthfulCadenceCopy && metrics.doc <= metrics.width && metrics.body <= metrics.width && metrics.theme === theme, `viewport=${metrics.width} document=${metrics.doc} body=${metrics.body} cadenceCopy=${text.includes(cadenceCopy)}`);
        if (size.viewport.width <= 767) {
          const recommended = await env.page.locator(".val-usd-grid .plan-card.recommended").evaluate((card) => {
            const track = card.parentElement;
            const cta = card.querySelector(".plan-cta");
            if (!track || !cta) return { visible: false, reason: "missing track or CTA" };
            const trackRect = track.getBoundingClientRect();
            const cardRect = card.getBoundingClientRect();
            const ctaRect = cta.getBoundingClientRect();
            return {
              visible: cardRect.left >= trackRect.left - 1 && cardRect.right <= trackRect.right + 1
                && ctaRect.left >= trackRect.left - 1 && ctaRect.right <= trackRect.right + 1
                && cta.scrollWidth <= cta.clientWidth,
              card: [Math.round(cardRect.left), Math.round(cardRect.right)],
              track: [Math.round(trackRect.left), Math.round(trackRect.right)],
              ctaOverflow: cta.scrollWidth - cta.clientWidth,
            };
          });
          check(`recommended plan and purchase button are fully visible ${lang}/${theme}/${size.name}`, recommended.visible, JSON.stringify(recommended));
        }
        await env.page.screenshot({ path: path.join(outDir, `${lang}-${theme}-${size.name}-public.png`), fullPage: true });
        if (env.unknownApi.length) check(`unexpected API calls ${lang}/${theme}/${size.name}`, false, env.unknownApi.join(", "));
        if (env.pageErrors.length) check(`browser errors ${lang}/${theme}/${size.name}`, false, env.pageErrors.join("; "));
      } catch (error) {
        check(`public billing matrix ${lang}/${theme}/${size.name}`, false, String(error));
      } finally { await env.context.close(); await env.browser.close(); }
    }
  }
}

// Customer-facing subscription refund/dispute terms must render accurately in both locales.
for (const lang of ["ja", "en"]) {
  const env = await setup({ lang, theme: "light", viewport: { width: 1024, height: 900 } });
  try {
    await env.page.goto(`${baseUrl}/legal/terms`, { waitUntil: "domcontentloaded" });
    await env.page.locator("main.legal-body h1").waitFor();
    const text = await env.page.locator("main.legal-body").innerText();
    const required = lang === "ja"
      ? ["返金、支払取消または異議申し立て", "現在の利用権と保有クレジット残高を変更しません", "認証済みの管理者が書面で判断を記録するまで一時停止します"]
      : ["Subscription payment refunds, reversals, or disputes are reviewed individually", "current access and existing credit balances remain unchanged", "an authenticated administrator records a written decision"];
    check(`subscription refund/dispute terms ${lang}`, required.every((phrase) => text.includes(phrase)), required.filter((phrase) => !text.includes(phrase)).join(" | "));
    await env.page.screenshot({ path: path.join(outDir, `terms-policy-${lang}.png`), fullPage: true });
    if (env.pageErrors.length) check(`terms browser errors ${lang}`, false, env.pageErrors.join("; "));
  } catch (error) {
    check(`subscription refund/dispute terms ${lang}`, false, String(error));
  } finally { await env.context.close(); await env.browser.close(); }
}

// Fail-closed account states and the visible malformed-catalog state.
for (const state of [
  { name: "no-subscription", balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "no_subscription", expect: /支払い間隔なし|No billing interval/i },
  { name: "binding-unverified", balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "binding_unverified", expect: /支払い状況を確認できない|billing interval changes aren't available because your payment status couldn't be verified/i },
  { name: "disabled", balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "disabled", expect: /Change billing interval|支払い間隔の変更/i, absent: true },
  { name: "malformed", balance: activeBalance(), planChangesEnabled: true, malformedCatalog: true, expect: /価格情報を読み込めませんでした|Pricing information could not be loaded/i, alert: true },
]) {
  const env = await setup({ lang: "en", state });
  try {
    await openBilling(env);
    const text = await env.page.locator("body").innerText();
    const matched = state.alert
      ? await env.page.getByRole("alert").count() > 0 && state.expect.test(text)
      : state.absent
        ? !state.expect.test(text)
        : state.expect.test(text);
    check(`plan-change availability state ${state.name}`, matched);
    await env.page.screenshot({ path: path.join(outDir, `state-${state.name}.png`), fullPage: true });
  } catch (error) { check(`plan-change availability state ${state.name}`, false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

{
  const env = await setup({ lang: "en", state: { balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "disabled" } });
  try {
    await openBilling(env);
    const cards = await env.page.locator(".pack-card").allTextContents();
    const expected = [
      ["US$19.99", "350 credits"],
      ["US$49.99", "900 credits"],
      ["US$99.99", "1,800 credits"],
    ];
    const matches = cards.length === expected.length && expected.every(([price, credits], i) => cards[i].includes(price) && cards[i].includes(credits));
    check("USD credit packs match canonical price and credit quantities", matches, cards.map((x) => x.replace(/\s+/g, " ").trim()).join(" | "));
  } catch (error) { check("USD credit packs match canonical price and credit quantities", false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

// Checkout must identify the payment panel as loading while Stripe's embedded UI is
// still loading; an empty white panel is not a usable loading state.
{
  for (const lang of ["en", "ja"]) {
    const env = await setup({ lang, theme: "light", state: { balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "disabled", stripeScriptDelayMs: 1200 } });
  try {
    await openBilling(env);
    await env.page.locator(".pack-card .pack-cta").first().click();
    const loading = env.page.locator('[role="dialog"] [role="status"]');
    await loading.waitFor({ timeout: 2500 }).catch(() => {});
    const loaderText = await loading.innerText().catch(() => "");
    const loaderVisible = await loading.isVisible().catch(() => false) && /Preparing checkout|お支払いを準備しています/i.test(loaderText);
    const iframeBeforeReady = await env.page.locator('iframe[title="Stripe TEST embedded checkout"]').count();
    await env.page.screenshot({ path: path.join(outDir, `state-checkout-loader-${lang}.png`), fullPage: true });
    await env.page.frameLocator('iframe[title="Stripe TEST embedded checkout"]').getByRole("button", { name: /Complete TEST checkout/i }).waitFor({ timeout: 10000 });
    const loaderCleared = await loading.count() === 0;
    check(`embedded checkout loader ${lang}`, loaderVisible && iframeBeforeReady === 0 && loaderCleared, `visible=${loaderVisible} iframeBeforeReady=${iframeBeforeReady} cleared=${loaderCleared} text=${loaderText}`);
  } catch (error) { check(`embedded checkout loader ${lang}`, false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
  }
}

// Scheduled/held state must be server-sourced and block competing checkout buttons.
for (const status of ["scheduled", "held", "provider_pending"]) {
  const env = await setup({ lang: "en", state: {
    balance: activeBalance(), planChangesEnabled: true,
    pendingChange: { status, kind: "downgrade", currentPlan: "plan_mid", targetPlan: "plan_intro", interval: "month", effectiveAt: Math.floor(Date.now() / 1000) + 86400 * 30 },
  } });
  try {
    await openBilling(env);
    const disabledChange = await env.page.getByRole("button", { name: /Change billing interval/i }).isDisabled();
    const disabledCtas = await env.page.locator(".plan-cta:disabled").count();
    check(`pending plan-change state ${status}`, disabledChange && disabledCtas === 3, `disabled plan buttons=${disabledCtas}`);
    await env.page.screenshot({ path: path.join(outDir, `state-pending-${status}.png`), fullPage: true });
  } catch (error) { check(`pending plan-change state ${status}`, false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

// Dialog quote, keyboard containment, Escape and focus restoration.
{
  const env = await setup({ lang: "en", theme: "dark", viewport: { width: 320, height: 800 }, state: { balance: activeBalance(), planChangesEnabled: true, quoteStatus: "prepared" } });
  try {
    await openBilling(env);
    await env.page.getByRole("group", { name: /Billing interval/i }).getByRole("button", { name: /Monthly/i }).click();
    const opener = env.page.locator("#plan-plan_pro .plan-cta");
    await opener.click();
    const dialog = env.page.getByRole("dialog", { name: /Review plan change/i });
    await dialog.waitFor();
    await waitForQuote(dialog);
    const buttonContrast = await Promise.all([
      dialog.getByRole("button", { name: /upgrade now/i }).evaluate((node) => {
        const style = getComputedStyle(node);
        return { foreground: style.color, background: style.backgroundColor };
      }),
      dialog.getByRole("button", { name: /^back$/i }).evaluate((node) => {
        const style = getComputedStyle(node);
        return { foreground: style.color, background: style.backgroundColor };
      }),
    ]);
    const contrastRatio = (foreground, background) => {
      const luminance = (color) => {
        const channels = color.match(/[\d.]+/g).slice(0, 3).map((value) => {
          const channel = Number(value) / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
      };
      const a = luminance(foreground), b = luminance(background);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const contrast = buttonContrast.map(({ foreground, background }) => contrastRatio(foreground, background));
    check("plan-change dialog buttons have readable dark-theme contrast", contrast.every((ratio) => ratio >= 4.5), JSON.stringify({ buttonContrast, contrast }));
    await env.page.screenshot({ path: path.join(outDir, "interaction-plan-change-quote-320-dark.png"), fullPage: true });
    const initialFocus = await dialog.locator("button").first().evaluate((node) => node === document.activeElement);
    await env.page.keyboard.press("Tab");
    const secondFocus = await dialog.locator("button").nth(1).evaluate((node) => node === document.activeElement);
    await env.page.keyboard.press("Escape");
    const closed = await dialog.count() === 0;
    const restored = await opener.evaluate((node) => node === document.activeElement);
    check("plan-change quote keyboard focus, Escape, and focus return", initialFocus && secondFocus && closed && restored, `initial=${initialFocus} tab=${secondFocus} closed=${closed} restored=${restored}`);
    await env.page.screenshot({ path: path.join(outDir, "interaction-plan-change-320-dark.png"), fullPage: true });
  } catch (error) { check("plan-change quote keyboard focus, Escape, and focus return", false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

// Both cross-tier directions and both interval directions use server quote facts.
{
  const env = await setup({ lang: "en", state: { balance: activeBalance(), planChangesEnabled: true, quoteStatus: "prepared", confirmStatus: "finalized" } });
  try {
    await openBilling(env);
    await env.page.getByRole("group", { name: /Billing interval/i }).getByRole("button", { name: /Monthly/i }).click();
    await env.page.locator("#plan-plan_pro .plan-cta").click();
    const dialog = env.page.getByRole("dialog", { name: /Review plan change/i });
    await dialog.waitFor();
    await waitForQuote(dialog);
    const quote = await dialog.innerText();
    const correctQuote = quote.includes("MAX") && quote.includes("$49") && quote.includes("Monthly");
    await dialog.locator("button").nth(1).click();
    await dialog.getByText(/Your plan has changed/i).waitFor();
    check("upgrade quote and finalized state use server values", correctQuote && env.current.lastChange?.targetPlan === "plan_pro" && env.current.confirmCount === 1, `quote=${quote} change=${JSON.stringify(env.current.lastChange)} confirms=${env.current.confirmCount}`);
    await env.page.screenshot({ path: path.join(outDir, "state-upgrade-finalized.png"), fullPage: true });
  } catch (error) { check("upgrade quote and finalized state use server values", false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

{
  const env = await setup({ lang: "ja", state: { balance: activeBalance(), planChangesEnabled: true, quoteStatus: "prepared", confirmStatus: "scheduled" } });
  try {
    await openBilling(env);
    await env.page.getByRole("group", { name: /支払い間隔/ }).getByRole("button", { name: /月払い/ }).click();
    await env.page.locator("#plan-plan_intro .plan-cta").click();
    const dialog = env.page.getByRole("dialog", { name: /プラン変更の確認/i });
    await dialog.waitFor();
    await waitForQuote(dialog);
    const quote = await dialog.innerText();
    const correctQuote = quote.includes("STARTER") && quote.includes("$49");
    await dialog.locator("button").nth(1).click();
    await dialog.getByText(/次の更新で STARTER に変更されます/i).waitFor();
    check("downgrade schedules at the server date in Japanese", correctQuote && env.current.lastChange?.targetPlan === "plan_intro" && env.current.confirmCount === 1, `quote=${quote} change=${JSON.stringify(env.current.lastChange)} confirms=${env.current.confirmCount}`);
    await env.page.screenshot({ path: path.join(outDir, "state-downgrade-scheduled-ja.png"), fullPage: true });
  } catch (error) { check("downgrade schedules at the server date in Japanese", false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

for (const intervalCase of [
  { name: "monthly to yearly", currentInterval: "month", targetInterval: "year", currentLabel: /Monthly → Yearly/, terminal: "finalized" },
  { name: "yearly to monthly", currentInterval: "year", targetInterval: "month", currentLabel: /Yearly → Monthly/, terminal: "scheduled" },
]) {
  const env = await setup({ lang: "en", state: { balance: activeBalance(), planChangesEnabled: true, currentInterval: intervalCase.currentInterval, planChangeInterval: intervalCase.currentInterval, confirmStatus: intervalCase.terminal } });
  try {
    await openBilling(env);
    await env.page.locator(".billing-section .billing-note button").first().click();
    const dialog = env.page.locator(".purchase-dialog");
    await dialog.waitFor({ timeout: 5000 }).catch(async () => { throw new Error(`No interval dialog opened. Page=${(await env.page.locator("body").innerText()).slice(-900)}`); });
    await waitForQuote(dialog);
    const quote = await dialog.innerText();
    await dialog.locator("button").nth(1).click();
    const expectedState = intervalCase.terminal === "scheduled" ? /Switching to monthly billing from/i : /Your billing interval has changed/i;
    await dialog.getByText(expectedState).waitFor();
    check(`same-plan ${intervalCase.name} quote and result`, intervalCase.currentLabel.test(quote) && env.current.lastChange?.targetPlan === "plan_mid" && env.current.lastChange?.interval === intervalCase.targetInterval, `quote=${quote} change=${JSON.stringify(env.current.lastChange)} terminal=${intervalCase.terminal}`);
    await env.page.screenshot({ path: path.join(outDir, `state-interval-${intervalCase.currentInterval}-to-${intervalCase.targetInterval}.png`), fullPage: true });
  } catch (error) { check(`same-plan ${intervalCase.name} quote and result`, false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

for (const state of [
  { name: "pending", quoteStatus: "provider_pending", reconcileStatus: "provider_pending", expected: /Your change is pending/i },
  { name: "malformed", quoteStatus: "prepared", malformedQuote: true, expected: /verify the purchase details|purchase details|購入情報を確認できません/i },
  { name: "interrupted", quoteStatus: "prepared", confirmHttpError: true, reconcileStatus: "provider_pending", expected: /Your change is pending/i },
]) {
  const env = await setup({ lang: "en", state: { balance: activeBalance(), planChangesEnabled: true, ...state } });
  try {
    await openBilling(env);
    await env.page.getByRole("group", { name: /Billing interval/i }).getByRole("button", { name: /Monthly/i }).click();
    await env.page.locator("#plan-plan_pro .plan-cta").click();
    const dialog = env.page.getByRole("dialog", { name: /Review plan change/i });
    await dialog.waitFor();
    if (state.quoteStatus === "prepared" && !state.malformedQuote) {
      await waitForQuote(dialog);
      await dialog.locator("button").nth(1).click();
    }
    await dialog.getByText(state.expected).waitFor();
    check(`plan-change dialog state ${state.name}`, state.name !== "interrupted" || env.current.confirmCount === 1 && env.current.reconcileCount === 1);
    await env.page.screenshot({ path: path.join(outDir, `state-plan-change-${state.name}.png`), fullPage: true });
  } catch (error) { check(`plan-change dialog state ${state.name}`, false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

// Plan purchase also stays embedded and advances only after the session-bound server
// reconciliation echoes the completed TEST session and item.
{
  const env = await setup({ lang: "en", state: { balance: noPlanBalance(), planChangesEnabled: false, planChangeUnavailable: "no_subscription" } });
  try {
    await openBilling(env);
    await env.page.locator("#plan-plan_mid .plan-cta").click();
    await env.page.frameLocator('iframe[title="Stripe TEST embedded checkout"]').getByRole("button", { name: /Complete TEST checkout/i }).click();
    await env.page.getByRole("dialog", { name: /Payment/i }).waitFor({ state: "detached" });
    const payload = env.current.lastCheckout;
    check("plan purchase is embedded and completion is server-confirmed", payload?.item === "plan_mid" && payload?.interval === "year" && env.current.reconcileCount === 1 && env.current.balance.plan?.planKey === "plan_mid");
    await env.page.screenshot({ path: path.join(outDir, "state-plan-checkout-confirmed.png"), fullPage: true });
  } catch (error) { check("plan purchase is embedded and completion is server-confirmed", false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

// Embedded checkout lifecycle: modal remains same-origin, browser back stays on AdSurf,
// abandon/reopen reuses the same server session, then TEST completion is server-confirmed.
{
  const session = { id: "cs_test_ui_reused", clientSecret: "cs_test_ui_reused_secret_qa", publishableKey: "pk_test_ui" };
  const env = await setup({ lang: "en", theme: "light", viewport: { width: 1280, height: 800 }, state: {
    balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "disabled",
    checkoutQueue: [session, session],
  }, video: true });
  try {
    await env.page.goto(`${baseUrl}/legal/terms`, { waitUntil: "domcontentloaded" });
    await env.page.waitForTimeout(1000);
    await openBilling(env);
    await env.page.waitForTimeout(1000);
    const packButton = env.page.locator(".pack-card .pack-cta").first();
    await packButton.click();
    const dialog = env.page.getByRole("dialog", { name: /Payment/i });
    await dialog.waitFor();
    await env.page.frameLocator('iframe[title="Stripe TEST embedded checkout"]').getByRole("button", { name: /Complete TEST checkout/i }).waitFor();
    await env.page.waitForTimeout(1200);
    const sameOrigin = new URL(env.page.url()).origin === new URL(baseUrl).origin;
    const embedded = await env.page.locator('iframe[title="Stripe TEST embedded checkout"]').count() === 1;
    const customerEmail = env.page.frameLocator('iframe[title="Stripe TEST embedded checkout"]').locator("#qa-customer-email");
    const emailLocked = await customerEmail.getAttribute("readonly") !== null
      && await customerEmail.getAttribute("value") === "billing-ui-qa@example.com";
    check("embedded checkout locks the prefilled customer email", emailLocked);
    await env.page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await env.page.waitForTimeout(1000);
    const focusRestored = await packButton.evaluate((node) => node === document.activeElement);
    await packButton.click();
    await env.page.getByRole("dialog", { name: /Payment/i }).waitFor();
    await env.page.waitForTimeout(1000);
    const reusedSession = env.current.checkoutCount === 2 && env.current.lastCheckout.id === session.id;
    check("embedded checkout, Escape, focus return, and reopen uses same TEST session", sameOrigin && embedded && emailLocked && focusRestored && reusedSession, `sameOrigin=${sameOrigin} embedded=${embedded} emailLocked=${emailLocked} focus=${focusRestored} requests=${env.current.checkoutCount}`);
    const historyBack = await env.page.goBack({ waitUntil: "domcontentloaded" }).catch(() => null);
    const backStayedOnApp = new URL(env.page.url()).origin === new URL(baseUrl).origin;
    check("browser Back from embedded checkout stays on AdSurf", Boolean(historyBack) && backStayedOnApp, `url=${env.page.url()}`);
    await env.page.waitForTimeout(1200);
    await env.page.screenshot({ path: path.join(outDir, "interaction-checkout-back.png"), fullPage: true });
  } catch (error) { check("embedded checkout lifecycle", false, String(error)); }
  finally {
    await env.context.close();
    const video = env.page.video();
    await env.browser.close();
    if (video) console.log(`VIDEO ${await video.path()}`);
  }
}

// Expired session replacement and server-confirmed pack credit refresh.
{
  const oldSession = { id: "cs_test_ui_expired", clientSecret: "cs_test_ui_expired_secret_qa", publishableKey: "pk_test_ui" };
  const newSession = { id: "cs_test_ui_replacement", clientSecret: "cs_test_ui_replacement_secret_qa", publishableKey: "pk_test_ui" };
  const env = await setup({ lang: "ja", theme: "dark", viewport: { width: 512, height: 900 }, state: {
    balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "disabled",
    checkoutQueue: [oldSession, newSession], checkoutOutcomes: { [oldSession.id]: "expired" },
  } });
  try {
    await openBilling(env);
    const packButton = env.page.locator(".pack-card .pack-cta").first();
    await packButton.click();
    await env.page.frameLocator('iframe[title="Stripe TEST embedded checkout"]').getByRole("button", { name: /Complete TEST checkout/i }).click();
    await env.page.getByText(/期限切れ|expired/i).waitFor();
    await env.page.getByRole("button", { name: /決済を閉じる|Close payment/i }).click();
    await packButton.click();
    await env.page.getByRole("dialog", { name: /お支払い|Payment/i }).waitFor();
    check("expired embedded session is replaced on retry", env.current.checkoutCount === 2 && env.current.lastCheckout.id === newSession.id, `first=${oldSession.id} replacement=${env.current.lastCheckout.id}`);
    await env.page.screenshot({ path: path.join(outDir, "state-expired-session-replacement.png"), fullPage: true });
  } catch (error) { check("expired embedded session is replaced on retry", false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

{
  const env = await setup({ lang: "en", theme: "light", viewport: { width: 512, height: 900 }, state: { balance: activeBalance(), planChangesEnabled: false, planChangeUnavailable: "disabled" } });
  try {
    await openBilling(env);
    await env.page.locator(".pack-card .pack-cta").first().click();
    await env.page.frameLocator('iframe[title="Stripe TEST embedded checkout"]').getByRole("button", { name: /Complete TEST checkout/i }).click();
    await env.page.getByRole("dialog", { name: /Payment/i }).waitFor({ state: "detached" });
    await env.page.getByText("350", { exact: true }).waitFor();
    check("server-confirmed pack completion refreshes displayed balance", env.current.reconcileCount === 1 && env.current.balance.balance.balance === 350);
    await env.page.screenshot({ path: path.join(outDir, "state-server-confirmed-credit-refresh.png"), fullPage: true });
  } catch (error) { check("server-confirmed pack completion refreshes displayed balance", false, String(error)); }
  finally { await env.context.close(); await env.browser.close(); }
}

const failed = checks.filter((item) => !item.ok);
console.log(`RESULT ${checks.length - failed.length}/${checks.length} passed; artifacts=${outDir}`);
const artifactFiles = await readdir(outDir);
await writeFile(path.join(outDir, "summary.json"), JSON.stringify({ candidate: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), baseUrl, result: { passed: checks.length - failed.length, total: checks.length }, checks, artifacts: artifactFiles }, null, 2));
if (failed.length) process.exitCode = 1;
