// DEL compares timestamp-without-timezone entitlement fields to UTC instants.
// Refuse unsupported local parsing rather than shift a paid service boundary.
export function requireDelProcessUtc(): void {
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== "UTC") {
    throw new Error("delete_timezone_unavailable");
  }
}

export function requireDelDatabaseUtc(zone: unknown): void {
  if (!["UTC", "Etc/UTC", "GMT", "Etc/GMT"].includes(String(zone))) {
    throw new Error("delete_timezone_unavailable");
  }
}
