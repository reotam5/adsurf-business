// Fresh provider account gate for creator payouts (BIL #8/#12).
// Implements the CreatorPayoutAccountGate contract in creator-payouts.ts with
// the exact evidence that contract names (HIS detachedConnect2867 boundary):
//   v2: identity.country + full service agreement evidence + recipient
//       stripe_transfers capability + livemode (the v2 object IS the mode DTO
//       source; the v1 Account object has no livemode field).
//   v1: payouts_enabled + details_submitted + no disabled_reason + id match.
// Every ambiguity, unreachable provider, or missing proof fails closed with a
// diagnostic detail; payoutsReady is never asserted from a cached snapshot.
//
// Full-agreement evidence for v2 accounts: Stripe auto-determines the service
// agreement type for v2 Accounts (docs.stripe.com/connect/service-agreement-types,
// fetched 2026-11-15). A recipient-agreement account cannot hold the
// card_payments capability ("can't process payments or request the
// card_payments capability"), and the create path requests merchant
// card_payments + recipient stripe_transfers together (stripe.ts
// createConnectRecipientAccountV2). So the account's `configurations` array
// containing "merchant" AND a present merchant card_payments capability is the
// full-agreement proof. This matters financially: cross-border CA<->US
// transfers are supported only for full-service-agreement accounts
// (docs.stripe.com/connect/connect-cross-border-payouts; stripe-transfers.ts).
// v2 Account object fields per docs.stripe.com/api/v2/core/accounts/object
// (fetched 2026-11-15): configurations[], identity, configuration, livemode.
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import type Stripe from "stripe";
import type { CreatorPayoutAccountGate, CreatorPayoutAccountStatus, PayoutLaneEvidence } from "./creator-payouts.js";
import { getLiveStripeKey, getTestStripeKey, STRIPE_MOCK_LANE_KEY } from "./stripe.js";

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const asNonemptyString = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

// v2 retrieval is a raw fetch mirroring stripe.ts createConnectRecipientAccountV2
// (the SDK version pinned here predates v2). Injectable for test lanes.
export type V2AccountFetcher = (accountId: string) => Promise<unknown>;

/** v2 retrieve with an explicitly supplied credential. The commit lane passes
 * the key of its BOUND execution credential so country/mode/capability
 * evidence and the executing transport derive from ONE credential
 * resolution (HIS R3 review: closes the rotation boundary). */
export const fetchV2AccountWithKey = async (accountId: string, key: string): Promise<unknown> => {
  // Mock lane (HIS R3 review): the sentinel key means NO real credential
  // exists for this lane - serve the deterministic mock v2 evidence instead
  // of a raw api.stripe.com request. Mirrors stripe.ts's render-mock
  // "registered" account posture; test-mode; launch-scope country.
  if (key === STRIPE_MOCK_LANE_KEY) {
    return {
      id: accountId,
      object: "v2.core.account",
      livemode: false,
      configurations: ["merchant", "recipient"],
      configuration: {
        merchant: { capabilities: { card_payments: { status: "active" } } },
        recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } } },
      },
      identity: { country: "us" },
    };
  }

  const res = await fetch(
    `https://api.stripe.com/v2/core/accounts/${encodeURIComponent(accountId)}?include[]=identity&include[]=configuration`,
    {
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": "2026-10-28.endive" },
    },
  );
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`v2 account retrieve failed: HTTP ${res.status}`);
  return json;
};

export const fetchV2Account: V2AccountFetcher = async (accountId) => {
  // Mock early-return BEFORE any secret access (HIS R3 review): mock lanes
  // (render or clone-capture; both require STUDIO_STRIPE_MOCK_LOCAL=1) never
  // resolve a real key or touch the network.
  if (process.env.NODE_ENV === "development" && process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") {
    return fetchV2AccountWithKey(accountId, STRIPE_MOCK_LANE_KEY);
  }

  const key = process.env.NODE_ENV === "development" ? await getTestStripeKey() : await getLiveStripeKey();
  return fetchV2AccountWithKey(accountId, key);
};

export type CreatorPayoutAccountGateDeps = {
  /** ONE credential resolution covering the v1 client AND the v2 key: the
   * default (request-time) path reads both evidence surfaces through the
   * same key, mock-isolated (HIS R3 review). */
  getCredential: () => Promise<{ client: Stripe; key: string }>;
  fetchV2?: V2AccountFetcher; // test-lane override
};

export function createCreatorPayoutAccountGate(deps: CreatorPayoutAccountGateDeps): CreatorPayoutAccountGate {
  return {
    async getStatus(creatorId: string, lane?: PayoutLaneEvidence): Promise<CreatorPayoutAccountStatus> {
      const rows = await db.execute(sql`
        SELECT stripe_connect_account_id FROM studio_creator_balances WHERE creator_id = ${creatorId} LIMIT 1`);
      const boundId = (rows as any[])[0]?.stripe_connect_account_id ?? null;
      if (typeof boundId !== "string" || !boundId) {
        return {
          connectAccountId: null,
          livemode: null,
          country: null,
          payoutsReady: false,
          detail: "no_bound_account",
        };
      }

      // When the caller supplies a bound lane (commit path), BOTH reads go
      // through that lane's credential - one key resolution covers the v1
      // account evidence, the v2 identity and the executing transport.
      let acctRaw: unknown;
      let v2: unknown;
      try {
        if (lane) {
          acctRaw = await lane.accounts.retrieve(boundId);
          v2 = await lane.fetchV2(boundId);
        } else {
          // Default path: ONE credential resolution for both evidence reads.
          const cred = await deps.getCredential();
          acctRaw = await cred.client.accounts.retrieve(boundId);
          v2 = await (deps.fetchV2 ?? ((id: string) => fetchV2AccountWithKey(id, cred.key)))(boundId);
        }
      } catch {
        return {
          connectAccountId: boundId,
          livemode: null,
          country: null,
          payoutsReady: false,
          detail: "provider_status_unreadable",
        };
      }

      const acct = asRecord(acctRaw);
      // v1 interop evidence (documented for v2 account ids; stripe.ts note).
      if (asNonemptyString(acct?.id) !== boundId) {
        return {
          connectAccountId: boundId,
          livemode: null,
          country: null,
          payoutsReady: false,
          detail: "account_id_mismatch",
        };
      }

      if (acct?.details_submitted !== true) {
        return {
          connectAccountId: boundId,
          livemode: null,
          country: null,
          payoutsReady: false,
          detail: "details_not_submitted",
        };
      }

      if (acct?.payouts_enabled !== true) {
        return {
          connectAccountId: boundId,
          livemode: null,
          country: null,
          payoutsReady: false,
          detail: "payouts_not_enabled",
        };
      }

      if (asNonemptyString(asRecord(acct?.requirements)?.disabled_reason)) {
        return { connectAccountId: boundId, livemode: null, country: null, payoutsReady: false, detail: "restricted" };
      }

      // v2 evidence. Identity binding (HIS R3 review): the response must name
      // the exact account we asked for - foreign or unbound v2 identity
      // evidence fails closed before any country/mode/capability is trusted.
      const v2r = asRecord(v2);
      if (asNonemptyString(v2r?.id) !== boundId) {
        return {
          connectAccountId: boundId,
          livemode: null,
          country: null,
          payoutsReady: false,
          detail: "account_id_mismatch",
        };
      }

      const livemode = typeof v2r?.livemode === "boolean" ? v2r.livemode : null;
      if (livemode === null) {
        return {
          connectAccountId: boundId,
          livemode: null,
          country: null,
          payoutsReady: false,
          detail: "livemode_unreadable",
        };
      }

      const rawCountry = asRecord(v2r?.identity)?.country;
      const country = typeof rawCountry === "string" ? rawCountry.toLowerCase() : "";
      // Launch scope is US/CA creators by owner decision (2026-11-14); JP stays
      // blocked at the connect-country boundary and here. Track connect-country.ts.
      if (country !== "us" && country !== "ca") {
        return { connectAccountId: boundId, livemode, country, payoutsReady: false, detail: "country_not_payable" };
      }

      const configurations = Array.isArray(v2r?.configurations) ? (v2r.configurations as unknown[]) : [];
      const merchant = asRecord(asRecord(v2r?.configuration)?.merchant);
      const cardPayments = asRecord(asRecord(merchant?.capabilities)?.card_payments);
      if (!configurations.includes("merchant") || !cardPayments) {
        return { connectAccountId: boundId, livemode, country, payoutsReady: false, detail: "full_agreement_unproven" };
      }

      const recipient = asRecord(asRecord(v2r?.configuration)?.recipient);
      const stripeTransfers = asRecord(asRecord(asRecord(recipient?.capabilities)?.stripe_balance)?.stripe_transfers);
      if (stripeTransfers?.status !== "active") {
        return {
          connectAccountId: boundId,
          livemode,
          country,
          payoutsReady: false,
          detail: "stripe_transfers_inactive",
        };
      }

      return { connectAccountId: boundId, livemode, country, payoutsReady: true, detail: "ok" };
    },
  };
}
