import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getThemePreference, onThemePreferenceChange, setThemePreference, type ThemePreference } from "./theme";
import "./theme-select.css";

const OPTIONS: { id: ThemePreference; labelKey: string; Icon: typeof Sun }[] = [
  { id: "light", labelKey: "ライト", Icon: Sun },
  { id: "dark", labelKey: "ダーク", Icon: Moon },
  { id: "system", labelKey: "システム", Icon: Monitor },
];

// THM: shared appearance selector (account settings). One shared component,
// one shared controller (./theme); writes the same storage key and html
// attributes the index.html startup script reads, so there is no flash.
export function ThemeSelect() {
  const { t } = useTranslation();
  const [preference, setPreference] = useState<ThemePreference>(() => getThemePreference());
  useEffect(() => onThemePreferenceChange(setPreference), []);
  return (
    <div className="themesel" role="group" aria-label={t("外観")}>
      {OPTIONS.map(({ id, labelKey, Icon }) => (
        <button
          key={id}
          type="button"
          className={"themesel-opt" + (preference === id ? " sel" : "")}
          aria-pressed={preference === id}
          onClick={() => setThemePreference(id)}
        >
          <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
          {t(labelKey)}
        </button>
      ))}
    </div>
  );
}
