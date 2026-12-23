import { useEffect, useRef, type RefObject } from "react";

type RetryFocus = {
  owner: string;
  moved: boolean;
  stop: () => void;
};

/**
 * Keeps keyboard focus on the catalog retry button across a reload. The admin's focus is
 * handed back only when they did not move it in the meantime, and only to a button (or the
 * page heading) that is still on the page.
 */
export function useRetryFocus(input: {
  owner: string;
  loading: boolean;
  retryButtonRef: RefObject<HTMLButtonElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { owner, loading, retryButtonRef, headingRef } = input;
  const intentRef = useRef<RetryFocus | null>(null);

  const retainRetryFocus = () => {
    intentRef.current?.stop();
    const button = retryButtonRef.current;
    if (!button || document.activeElement !== button) {
      intentRef.current = null;
      return;
    }

    const intent: RetryFocus = { owner, moved: false, stop: () => {} };
    const moved = () => {
      intent.moved = true;
    };
    const focused = (event: FocusEvent) => {
      if (event.target !== button && event.target !== document.body) moved();
    };
    document.addEventListener("keydown", moved, true);
    document.addEventListener("pointerdown", moved, true);
    document.addEventListener("focusin", focused, true);
    intent.stop = () => {
      document.removeEventListener("keydown", moved, true);
      document.removeEventListener("pointerdown", moved, true);
      document.removeEventListener("focusin", focused, true);
    };
    intentRef.current = intent;
  };

  useEffect(() => {
    if (loading) return;
    const intent = intentRef.current;
    if (!intent) return;
    intent.stop();
    intentRef.current = null;
    if (
      intent.owner !== owner ||
      intent.moved ||
      (document.activeElement !== document.body && document.activeElement !== retryButtonRef.current)
    )
      return;
    const target = retryButtonRef.current ?? headingRef.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [loading, owner]);

  useEffect(
    () => () => {
      intentRef.current?.stop();
      intentRef.current = null;
    },
    [owner],
  );

  return retainRetryFocus;
}
