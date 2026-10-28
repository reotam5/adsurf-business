import { ja } from "./locales/ja";

export type MessageKey = keyof typeof ja;

export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  return ja[key].replace(/\{([a-zA-Z][\w]*)\}/g, (_, name: string) => String(values[name] ?? ""));
}
