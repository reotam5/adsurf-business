import { useSurveyPointer } from "./onboarding-motion";
import "./onboarding-motion.css";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation, Trans } from "react-i18next";
import { authClient, signOutWithConnect } from "./auth";
import { onboarding, type SurveyAnswers } from "./onboarding-api";
import { clearCanvasDestination } from "./onboarding-continuation";
import "./onboarding-copy";
import "./onboarding-survey.css";
const QUESTIONS = [
  { key: "discovery", values: ["google_search", "social_media", "youtube", "referral", "other"] },
  { key: "experience", values: ["first_time", "some_experience", "regular_user"] },
  { key: "goal", values: ["video", "image", "audio", "undecided"] },
] as const;

export function SurveyPages({ onComplete }: { onComplete: () => void }) {
  const { t } = useTranslation(),
    session = authClient.useSession();
  const [phase, setPhase] = useState(""),
    [direction, setDirection] = useState(1),
    [step, setStep] = useState(0),
    [answers, setAnswers] = useState<Partial<SurveyAnswers>>({}),
    [busy, setBusy] = useState(false),
    [moving, setMoving] = useState(false),
    [error, setError] = useState(false);
  const root = useRef<HTMLElement>(null);
  useSurveyPointer(root, `${step}:${phase}`);
  const heading = useRef<HTMLHeadingElement>(null),
    advance = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    alive = useRef(true),
    locked = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (advance.current) clearTimeout(advance.current);
    };
  }, []);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  const q = QUESTIONS[step];
  const go = (next: number) => {
    if (locked.current || busy || next === step || next < 0 || next > 2) return;
    locked.current = true;
    setMoving(true);
    setDirection(next > step ? 1 : -1);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setPhase(reduced ? "" : "srv-leave");
    advance.current = setTimeout(
      () => {
        if (!alive.current) return;
        setStep(next);
        setPhase(reduced ? "" : "srv-enter");
        advance.current = setTimeout(
          () => {
            if (!alive.current) return;
            setPhase("");
            setMoving(false);
            locked.current = false;
          },
          reduced ? 0 : 550,
        );
      },
      reduced ? 0 : 170,
    );
  };
  const pick = (value: string) => {
    if (locked.current || busy) return;
    setAnswers((a) => ({ ...a, [q.key]: value }));
    setError(false);
    if (step < 2) {
      locked.current = true;
      setMoving(true);
      advance.current = setTimeout(
        () => {
          if (!alive.current) return;
          locked.current = false;
          go(step + 1);
        },
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180,
      );
    }
  };
  const save = async () => {
    if (busy || locked.current || !answers.discovery || !answers.experience || !answers.goal) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    try {
      const saved = await onboarding.save(answers as SurveyAnswers);
      if (!saved.completed) throw new Error("Not saved");
      if (alive.current) onComplete();
    } catch {
      if (alive.current) {
        setError(true);
        setBusy(false);
        locked.current = false;
      }
    }
  };
  return (
    <section
      ref={root}
      style={{ "--tdir": `${-16 * direction}px`, "--tdir2": `${16 * direction}px` } as CSSProperties}
      className={`srv-survey ${phase}${moving ? " srv-moving" : ""}`}
      aria-label={t("srv.label")}
    >
      <div className="srv-intro">
        <div className="srv-top">
          <button
            type="button"
            className={`srv-back${step > 0 ? " on" : ""}`}
            aria-label={t("srv.back")}
            disabled={step === 0 || moving || busy}
            onClick={() => {
              go(step - 1);
            }}
          >
            ←
          </button>
          <span className="srv-eyebrow" aria-live="polite">
            STEP <b>0{step + 1}</b> / 03
          </span>
          <span className="srv-spacer" />
        </div>
        <div className="srv-prog" aria-hidden="true">
          {QUESTIONS.map((_, i) => (
            <i key={i} className={i <= step ? "done" : ""} />
          ))}
        </div>
        <div className="srv-mid">
          <div className="srv-num" aria-hidden="true">
            0{step + 1}
          </div>
          <h1 className="srv-q" tabIndex={-1} ref={heading}>
            <span className="srv-qq">
              <Trans i18nKey={`srv.q.${q.key}`} components={{ mark: <span className="mk" />, br: <br /> }} />
            </span>
          </h1>
          <div className="srv-sub">
            <span>{step === 0 ? t("srv.sub") : ""}</span>
          </div>
        </div>
        <footer className="srv-foot">
          <span className="srv-links">
            <button
              type="button"
              onClick={async () => {
                const id = session.data?.user?.id;
                await signOutWithConnect();
                if (id) clearCanvasDestination(id);
                window.location.assign("/login");
              }}
            >
              {t("srv.logout")}
            </button>
          </span>
        </footer>
      </div>
      <div className="srv-panel">
        <div className="srv-opts" role="group" aria-label={t(`srv.qLabel.${q.key}`)}>
          {q.values.map((value) => (
            <button
              type="button"
              key={value}
              className={`srv-opt${answers[q.key] === value ? " selected" : ""}`}
              style={{
                animationDelay: phase === "srv-enter" ? `${q.values.indexOf(value as never) * 50}ms` : undefined,
              }}
              aria-pressed={answers[q.key] === value}
              disabled={moving || busy}
              onClick={() => pick(value)}
            >
              <span className="srv-lbl">{t(`srv.option.${value}`)}</span>
            </button>
          ))}
        </div>
        {step === 2 && answers.goal && (
          <button type="button" className="srv-submit" disabled={busy} onClick={() => void save()}>
            {t(busy ? "srv.saving" : "srv.submit")}
          </button>
        )}
        {error && (
          <p className="srv-err" role="alert">
            {t("srv.error")}
          </p>
        )}
      </div>
    </section>
  );
}
