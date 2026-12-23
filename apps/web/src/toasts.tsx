import { useEffect, useState } from "react";

type Toast = { id: number; text: string; err?: boolean };

type Listener = (t: Toast) => void;

const listeners = new Set<Listener>();
let seq = 1;

export function toast(text: string, err?: boolean) {
  const t = { id: seq++, text, err };
  listeners.forEach((l) => l(t));
}

export function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const l: Listener = (t) => {
      setItems((xs) => [...xs, t]);
      setTimeout(() => setItems((xs) => xs.filter((i) => i.id !== t.id)), 4200);
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return (
    <div className="toast-stack">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.err ? "err" : ""}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
