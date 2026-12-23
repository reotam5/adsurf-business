// Server-only SHA256 wrapper around the browser-safe shared fragment codec.
import { createHash } from "node:crypto";
import { canonicalStringify, type Fragment } from "opencut-core/platform/history-fragments.js";
export * from "opencut-core/platform/history-fragments.js";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function hashFragments(fragments: Fragment[]): string {
  return sha256Hex(canonicalStringify(fragments.map((f) => ({ ...f, value: f.value === undefined ? null : f.value }))));
}

export function requestDigest(parts: {
  actionId: string;
  kind: string;
  afterFragments: Fragment[];
  payload: unknown;
}): string {
  return sha256Hex(
    canonicalStringify({
      actionId: parts.actionId,
      kind: parts.kind,
      afterFragments: parts.afterFragments.map((f) => ({ ...f, value: f.value === undefined ? null : f.value })),
      payload: parts.payload ?? null,
    }),
  );
}
