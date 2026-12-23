import { useEffect, useRef, useState } from "react";
import { ChevronDown, Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Lang } from "./i18n";
import "./language-select.css";

const LANGS: { code: Lang; label: string }[] = [
  { code: "ja", label: "日本語" },
  { code: "en", label: "English" },
];

// Shared language selector: landing pill + hairline dropdown.
// Single source used by the landing header, login header and app shell.
export function LanguageSelect() {
  const { i18n } = useTranslation();
  const lang: Lang = i18n.language === "en" ? "en" : "ja";
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const cur = LANGS.find((l) => l.code === lang) ?? LANGS[0];
  return (
    <div className="langsel" ref={boxRef}>
      <button
        type="button"
        className="langsel-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={lang === "en" ? "Language / region" : "言語・地域"}
        onClick={() => setOpen((o) => !o)}
      >
        <Globe size={14} aria-hidden="true" />
        {cur.label}
        <ChevronDown size={14} aria-hidden="true" className="langsel-ch" />
      </button>
      {open && (
        <ul className="langsel-menu" role="listbox">
          {LANGS.map((l) => (
            <li key={l.code} role="option" aria-selected={l.code === lang}>
              <button
                type="button"
                onClick={() => {
                  i18n.changeLanguage(l.code);
                  setOpen(false);
                }}
              >
                {l.label}
                {l.code === lang && <span aria-hidden="true">✓</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
