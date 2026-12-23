// Provider configuration and verification evidence belong to the server.
// Keep the editor's settings, ports and admission schemas, not transport wiring.
export function publicModelData<T>(value: T): T {
  const copy = (v: any): any => {
    if (Array.isArray(v)) return v.map(copy);
    if (!v || typeof v !== "object") return v === "kie" ? "generation" : v;
    return Object.fromEntries(
      Object.entries(v)
        .filter(([key]) => !["doc", "sources", "sourceIdentity"].includes(key))
        .map(([key, item]) => [key, copy(item)]),
    );
  };
  const result = copy(value);
  const contract = result?.capabilities?.contract;
  if (contract) {
    for (const key of ["request", "requestsByMode", "transport", "qualifications"]) delete contract[key];
  }

  return result;
}

export function publicQuote<T extends { kieCredits?: unknown }>(quote: T): Omit<T, "kieCredits"> {
  const { kieCredits, ...result } = quote;
  return result;
}

export function publicEstimate<T extends { source: string; exact: boolean; basis?: string | null }>(estimate: T): T {
  return {
    ...estimate,
    source: "AdSurf generation pricing",
    ...(estimate.basis && /\bkie\b|kie\.ai/i.test(estimate.basis)
      ? { basis: estimate.exact ? "generation_credits" : "usage_based_actual_credits" }
      : {}),
  };
}
