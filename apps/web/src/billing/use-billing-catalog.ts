import { useCallback, useEffect, useRef, useState } from "react";
import { billing, type BillingCatalog } from "../api";

/**
 * The billing catalog, reloadable, with reads that belong to the current user only:
 * a response that arrives after the user changed or the page unmounted is dropped.
 */
export function useBillingCatalog(userId: string) {
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const readRef = useRef(0);
  const ownerRef = useRef(userId);
  ownerRef.current = userId;
  const mountedRef = useRef(false);

  const reload = useCallback(async () => {
    const owner = userId;
    const read = ++readRef.current;
    const isCurrent = () => mountedRef.current && ownerRef.current === owner && read === readRef.current;
    if (!isCurrent()) return;
    setFailed(false);
    setLoading(true);
    try {
      const next = await billing.catalog();
      if (isCurrent()) setCatalog(next);
    } catch {
      if (isCurrent()) setFailed(true);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    mountedRef.current = true;
    setCatalog(null);
    void reload();
    return () => {
      mountedRef.current = false;
      readRef.current++;
    };
  }, [userId, reload]);

  return { catalog, setCatalog, loading, failed, reload };
}
