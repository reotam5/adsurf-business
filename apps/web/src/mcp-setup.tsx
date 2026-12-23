import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { billing } from "./api";
export function McpSetup() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("claude");
  const [copied, setCopied] = useState(false);
  const [entitled, setEntitled] = useState<boolean | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const url = window.location.origin + "/mcp";
  useEffect(() => {
    if (!open) return;
    let active = true;
    billing
      .balance()
      .then((b) => {
        if (active)
          setEntitled(
            ["plan_mid", "plan_pro"].includes(b.plan?.planKey ?? "") &&
              !!b.plan?.activeUntil &&
              Date.parse(b.plan.activeUntil) > Date.now(),
          );
      })
      .catch(() => {});
    dialog.current?.focus();
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      if (e.key === "Tab") {
        const a = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button,a[href],[tabindex="0"]') ?? []);
        const first = a[0],
          last = a[a.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      active = false;
      document.body.style.overflow = oldOverflow;
      document.removeEventListener("keydown", onKey);
      trigger.current?.focus();
    };
  }, [open]);
  const guide =
    tab === "claude"
      ? "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp"
      : "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt";
  return (
    <>
      <button ref={trigger} className="btn mcp-entry" onClick={() => setOpen(true)}>
        {t("mcpSetup.entry")}
      </button>
      {open && (
        <div className="shell-modal-veil" onClick={() => setOpen(false)}>
          <div
            ref={dialog}
            tabIndex={-1}
            className="shell-modal mcp-setup"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mcp-setup-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mcp-setup-body">
              <h2 id="mcp-setup-title" className="shell-modal-title">
                {t("mcpSetup.title")}
              </h2>
              <p className="shell-modal-text">{t("mcpSetup.lead")}</p>
              {entitled === false && (
                <p className="mcp-plan">
                  {t("mcpSetup.plan")} <a href="/billing">{t("mcpSetup.plans")}</a>
                </p>
              )}
              <label className="mcp-label" htmlFor="mcp-url">
                {t("mcpSetup.url")}
              </label>
              <div className="mcp-url-row">
                <input id="mcp-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
                <button
                  className="btn"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(url);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    } catch {
                      document.querySelector<HTMLInputElement>("#mcp-url")?.select();
                    }
                  }}
                >
                  {t(copied ? "mcpSetup.copied" : "mcpSetup.copy")}
                </button>
              </div>
              <span className="mcp-copy-status" aria-live="polite">
                {copied ? t("mcpSetup.copied") : ""}
              </span>
              <div className="mcp-tabs" role="tablist" aria-label={t("mcpSetup.assistant")}>
                {["claude", "chatgpt", "other"].map((x, i) => (
                  <button
                    key={x}
                    id={"mcp-tab-" + x}
                    role="tab"
                    tabIndex={tab === x ? 0 : -1}
                    aria-selected={tab === x}
                    aria-controls="mcp-instructions"
                    className={tab === x ? "active" : ""}
                    onClick={() => setTab(x)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                        e.preventDefault();
                        const next = ["claude", "chatgpt", "other"][(i + (e.key === "ArrowRight" ? 1 : 2)) % 3];
                        setTab(next);
                        document.getElementById("mcp-tab-" + next)?.focus();
                      }
                    }}
                  >
                    {x === "other" ? t("mcpSetup.other") : x === "claude" ? "Claude" : "ChatGPT"}
                  </button>
                ))}
              </div>
              <div id="mcp-instructions" role="tabpanel" aria-labelledby={"mcp-tab-" + tab}>
                <ol>
                  {[1, 2, 3].map((n) => (
                    <li key={n}>{t("mcpSetup." + tab + n)}</li>
                  ))}
                </ol>
                {tab !== "other" && (
                  <a href={guide} target="_blank" rel="noreferrer">
                    {t("mcpSetup.guide")} ↗
                  </a>
                )}
                {tab === "chatgpt" && <p className="mcp-detail">{t("mcpSetup.chatgptNote")}</p>}
              </div>
              <p className="mcp-detail">{t("mcpSetup.credits")}</p>
            </div>
            <div className="shell-modal-actions">
              <button className="btn btn-primary" onClick={() => setOpen(false)}>
                {t("mcpSetup.done")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
