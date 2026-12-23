import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { studio } from "./api";

// CVS #83: one-time confetti screen after a creator's first settled incentive.
// Pure canvas confetti (no new dependency) over a centered card. Any close path
// acks exactly once; the server flag makes sure it never shows again.
type Piece = {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  vr: number;
  vx: number;
  vy: number;
  color: string;
};

const COLORS = ["#d9ff45", "#111111", "#ffffff", "#9ecb2d", "#45443f"];

export function IncentiveCelebration({
  amountUsdMicros,
  name,
  onClose,
}: {
  amountUsdMicros: number;
  name: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const acked = useRef(false);
  const [closing, setClosing] = useState(false);

  // CVS #83 tester review: ack when SHOWN, not on dismiss, so a reload before
  // the user taps anything never repeats the celebration.
  useEffect(() => {
    if (acked.current) return;
    acked.current = true;
    void studio.ackIncentiveCelebration().catch(() => {});
  }, []);

  const close = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 180);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
    };
    resize();
    window.addEventListener("resize", resize);
    const pieces: Piece[] = Array.from({ length: 160 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 * dpr - Math.random() * canvas.height * 0.5,
      w: (5 + Math.random() * 6) * dpr,
      h: (8 + Math.random() * 8) * dpr,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.25,
      vx: (Math.random() - 0.5) * 1.6 * dpr,
      vy: (2 + Math.random() * 2.5) * dpr,
      color: COLORS[(Math.random() * COLORS.length) | 0],
    }));
    let raf = 0;
    // CVS #83 designer review: honor prefers-reduced-motion — draw one static
    // burst (pieces scattered across the whole viewport) and never animate.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      for (const p of pieces) {
        p.y = Math.random() * canvas.height;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }

      return () => window.removeEventListener("resize", resize);
    }

    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = now - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      // New pieces stop entering after 3.5s; existing ones fall until gone.
      if (elapsed < 3500) {
        for (let i = 0; i < 3; i++) {
          const p = pieces[(Math.random() * pieces.length) | 0];
          if (p.y > canvas.height) {
            p.y = -20 * dpr;
            p.x = Math.random() * canvas.width;
          }
        }
      }

      for (const p of pieces) {
        p.x += p.vx + Math.sin((now / 400 + p.r) * 2) * 0.6 * dpr;
        p.y += p.vy;
        p.r += p.vr;
        if (p.y - p.h > canvas.height) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // Locale-appropriate currency format in both languages (USD amounts).
  const amount = new Intl.NumberFormat(i18n.resolvedLanguage?.startsWith("ja") ? "ja-JP" : "en-US", {
    style: "currency",
    currency: "USD",
  }).format(amountUsdMicros / 1_000_000);
  return (
    <div
      className={`dialog-veil incentive-celebration${closing ? " closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={t("おめでとうございます！")}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(17,17,17,.45)",
        opacity: closing ? 0 : 1,
        transition: "opacity .18s",
      }}
      onClick={close}
    >
      <canvas
        ref={canvasRef}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
        aria-hidden="true"
      />
      {/* CVS #83 user feedback: card styling lives in app-home.css (.shell
         .incentive-celebration) so the dialog matches the app design
         language - hairline border, sharp corners, display/mono type. */}
      <div className="dialog incentive-celebration-card" onClick={(e) => e.stopPropagation()}>
        {/* CVS #83 designer review: lime/black SVG mark, no emoji, matching the monochrome app. */}
        <svg
          width="44"
          height="44"
          viewBox="0 0 44 44"
          aria-hidden="true"
          style={{ display: "block", margin: "0 auto" }}
        >
          <rect
            x="12"
            y="12"
            width="20"
            height="20"
            fill="#d9ff45"
            stroke="#111"
            strokeWidth="2"
            transform="rotate(45 22 22)"
          />
          <rect x="19" y="19" width="6" height="6" fill="#111" transform="rotate(45 22 22)" />
        </svg>
        <h2>
          <span>{t("おめでとうございます！")}</span>
        </h2>
        {/* CVS #83 designer review: keep インセンティブ unsplit at any width
           (explicit no-break span + phrase-aware breaking where supported). */}
        <p style={{ wordBreak: "auto-phrase", lineBreak: "strict" }}>
          {(name
            ? t(
                "誰かがあなたのワークフローを使い、{{amount}}のインセンティブを受け取りました。{{name}}さん、すばらしい仕事です！",
                { amount, name },
              )
            : t("誰かがあなたのワークフローを使い、{{amount}}のインセンティブを受け取りました。すばらしい仕事です！", {
                amount,
              })
          )
            .split("インセンティブ")
            .flatMap((part, i, arr) =>
              i < arr.length - 1
                ? [
                    part,
                    <span key={i} style={{ whiteSpace: "nowrap" }}>
                      インセンティブ
                    </span>,
                  ]
                : [part],
            )}
        </p>
        <button className="btn btn-primary" onClick={close} autoFocus>
          {t("ありがとう")}
        </button>
      </div>
    </div>
  );
}
