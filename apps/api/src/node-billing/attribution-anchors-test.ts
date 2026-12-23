// Golden fixtures for the attribution anchor resolution.
// These pin the settlement walk semantics against the reviewed precedence:
// the run's non-null entitlement id wins outright; otherwise immediate source
// edges are walked (intermediate entitlement ids are NOT consulted) to the
// true root; a missing anchor, a cycle, or an exhausted bound is UNRESOLVED,
// never no_creator. Run from the API test harness; each failure throws.
import { resolveAttributionRoot, ANCHOR_WALK_BOUND, type AttributionAnchorRow } from "./creator-rewards.js";

const row = (
  id: string,
  owner: string,
  source: string | null,
  entitlement: string | null,
  reward = false,
): AttributionAnchorRow => ({
  workflow_id: id,
  owner_id: owner,
  source_workflow_id: source,
  entitlement_workflow_id: entitlement,
  usage_reward: reward,
});

const reader = (rows: AttributionAnchorRow[]) => (id: string) =>
  Promise.resolve(rows.find((r) => r.workflow_id === id) ?? null);

export async function runAttributionAnchorFixtures(): Promise<void> {
  const cases: { name: string; rows: AttributionAnchorRow[]; start: string; expect: string | null }[] = [
    {
      name: "run entitlement id wins outright",
      rows: [row("run", "u2", "src", "orig"), row("src", "u1", null, null, true), row("orig", "u9", null, null, true)],
      start: "run",
      expect: "orig",
    },
    {
      name: "free copy walks its source edge",
      rows: [row("copy", "u2", "orig", null), row("orig", "u1", null, null, true)],
      start: "copy",
      expect: "orig",
    },
    {
      name: "copy of a copy chains to the true root; intermediate entitlement ignored",
      rows: [
        row("c2", "u3", "c1", null),
        row("c1", "u2", "orig", "intermediate-ent"),
        row("orig", "u1", null, null, true),
      ],
      start: "c2",
      expect: "orig",
    },
    { name: "missing anchor is unresolved, never no_creator", rows: [], start: "gone", expect: null },
    { name: "missing mid-chain anchor is unresolved", rows: [row("c2", "u3", "c1", null)], start: "c2", expect: null },
    {
      name: "a lineage cycle is unresolved",
      rows: [row("a", "u1", "b", null), row("b", "u2", "a", null)],
      start: "a",
      expect: null,
    },
    {
      name: "entitlement target missing is unresolved",
      rows: [row("run", "u2", null, "orig")],
      start: "run",
      expect: null,
    },
    {
      name: "a root with no source resolves to itself",
      rows: [row("orig", "u1", null, null, true)],
      start: "orig",
      expect: "orig",
    },
  ];
  for (const c of cases) {
    const root = await resolveAttributionRoot(reader(c.rows), c.start);
    const got = root ? String(root.workflow_id) : null;
    if (got !== c.expect) throw new Error(`attribution fixture "${c.name}": expected ${c.expect}, got ${got}`);
  }

  // Bound: a chain longer than ANCHOR_WALK_BOUND is unresolved, never a
  // truncated guess at the root.
  const long: AttributionAnchorRow[] = [];
  for (let i = 0; i < ANCHOR_WALK_BOUND + 2; i++)
    long.push(row("w" + i, "u" + (i % 3), i === 0 ? null : "w" + (i - 1), null));
  const deep = await resolveAttributionRoot(reader(long), "w" + (ANCHOR_WALK_BOUND + 1));
  if (deep) throw new Error('attribution fixture "bound": expected unresolved beyond ANCHOR_WALK_BOUND');
}
