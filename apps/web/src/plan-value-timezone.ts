import { useEffect, useState } from "react";
import { api } from "./api";
// Capture once per authenticated session owner. The server is immutable and rejects invalid zones.
export function usePlanValueTimezone(owner: string) {
  const [state, setState] = useState<{ owner: string; error: boolean; pending: boolean; enabled: boolean }>({
    owner: "",
    error: false,
    pending: false,
    enabled: false,
  });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!owner) return;
    let alive = true;
    let enabled = false;
    setState({ owner, error: false, pending: true, enabled });
    void (async () => {
      const s = await api<{ enabled: boolean; timezoneRequired?: boolean }>("/api/studio/onboarding/timezone");
      enabled = s.enabled;
      if (s.enabled && s.timezoneRequired) {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (!timezone) throw Error("timezone unavailable");
        await api("/api/studio/onboarding/timezone", { method: "POST", body: JSON.stringify({ timezone }) });
      }

      if (alive) setState({ owner, error: false, pending: false, enabled });
    })().catch(() => {
      if (alive) setState({ owner, error: true, pending: false, enabled });
    });
    return () => {
      alive = false;
    };
  }, [owner, retry]);
  return {
    pending: !!owner && (state.owner !== owner || state.pending),
    error: state.owner === owner && state.error && state.enabled,
    retry: () => setRetry((n) => n + 1),
  };
}
