// Durable consent display binding (see node-studio/oauth-consent-routes.ts).
// Additive table; joins the OAuth-schema synthetic migration run.
//
// SQL equivalent for the migration:
//   CREATE TABLE oauth_consent_display (
//     sig text PRIMARY KEY,
//     user_id text NOT NULL,
//     created_at timestamptz NOT NULL DEFAULT now(),
//     expires_at timestamptz NOT NULL,
//     consumed_at timestamptz
//   );
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const oauthConsentDisplay = pgTable("oauth_consent_display", {
  // The signed authorization query's sig value; one row per signed request.
  sig: text("sig").primaryKey(),
  userId: text("user_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // The signed query's OWN exp claim (unix seconds), not an assumed TTL.
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  // Tombstone: set exactly once, atomically, by the deciding account. A
  // consumed row BLOCKS re-binding of the same signed request forever.
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});
