// Synthetic source-level checks for the browser-local saved-sounds import
// (issue #5 parity review: synthetic tests only, NO real data migration).
// Runs against the pure planner/runner with fake collections - no browser,
// no IndexedDB, no server, no account data.
//
//   node --experimental-strip-types scripts/ved/saved-sounds-migration-source.mts
// NOTE: explicit .ts specifier so the harness runs under plain
// `node --experimental-strip-types` with no build step or package
// resolution. The module under test has only type-only imports, so nothing
// else resolves at runtime.
import {
	planLocalSavedSoundsImport,
	runLocalSavedSoundsImport,
	type LocalSavedSoundsImportPlan,
} from "../../packages/opencut-core/src/services/storage/saved-sounds-migration.ts";

type SavedSoundLike = {
	id: number;
	name: string;
	username: string;
	duration: number;
	tags: string[];
	license: string;
	savedAt: string;
};

const sound = (id: number, name = `sound-${id}`): SavedSoundLike => ({
	id,
	name,
	username: "tester",
	duration: 1,
	tags: [],
	license: "https://creativecommons.org/publicdomain/zero/1.0/",
	savedAt: "2026-11-15T00:00:00.000Z",
});

let failures = 0;
function check(label: string, condition: boolean) {
	if (!condition) {
		failures += 1;
		console.error(`FAIL: ${label}`);
	} else {
		console.log(`ok: ${label}`);
	}
}

const CATALOG = new Set([-3400000, -3400001, -3400002, -3400003]);
const isCatalogId = (id: number) => CATALOG.has(id);

// 1. Plan classification: candidates vs alreadyImported vs invalid.
{
	const plan = planLocalSavedSoundsImport({
		localSounds: [sound(-3400000), sound(-3400001), sound(-3400002), sound(42)],
		accountSounds: [sound(-3400001)],
		isCatalogId,
	});
	check(
		"candidates are valid + not in account",
		plan.candidates.map((s) => s.id).join(",") === "-3400000,-3400002",
	);
	check(
		"alreadyImported holds account overlap",
		plan.alreadyImported.map((s) => s.id).join(",") === "-3400001",
	);
	check(
		"invalid holds ids outside the pinned catalog",
		plan.invalid.map((s) => s.id).join(",") === "42",
	);
}

// 2. Import runs candidates only, sequentially, and never mutates local data.
{
	const local = [sound(-3400000), sound(-3400001), sound(42)];
	const localSnapshot = JSON.stringify(local);
	const plan = planLocalSavedSoundsImport({
		localSounds: local,
		accountSounds: [],
		isCatalogId,
	});
	const calls: number[] = [];
	const result = await runLocalSavedSoundsImport({
		plan,
		importOne: async (id) => {
			calls.push(id);
		},
	});
	check(
		"importOne called for exactly the candidates, in order",
		calls.join(",") === "-3400000,-3400001",
	);
	check(
		"result reports imported ids",
		result.importedIds.join(",") === "-3400000,-3400001",
	);
	check(
		"result reports invalid ids as skipped",
		result.skippedInvalidIds.join(",") === "42",
	);
	check(
		"local collection is byte-identical after import (never mutated)",
		JSON.stringify(local) === localSnapshot,
	);
}

// 3. One failure never stops the rest; the failure is recorded honestly.
{
	const plan = planLocalSavedSoundsImport({
		localSounds: [sound(-3400000), sound(-3400001), sound(-3400002)],
		accountSounds: [],
		isCatalogId,
	});
	const calls: number[] = [];
	const result = await runLocalSavedSoundsImport({
		plan,
		importOne: async (id) => {
			calls.push(id);
			if (id === -3400001) throw new Error("network down");
		},
	});
	check(
		"all candidates attempted despite the middle failure",
		calls.join(",") === "-3400000,-3400001,-3400002",
	);
	check(
		"failure recorded with its message",
		result.failed.length === 1 &&
			result.failed[0].id === -3400001 &&
			result.failed[0].error === "network down",
	);
	check(
		"successful ids still imported around the failure",
		result.importedIds.join(",") === "-3400000,-3400002",
	);
}

// 4. Idempotent re-run: after the account reflects the import, the re-planned
//    run imports nothing (server upsert makes any true duplicate a no-op too).
{
	const account = new Set<number>([-3400000, -3400001]);
	const importOne = async (id: number) => {
		account.add(id); // idempotent server add semantics
	};
	const firstPlan = planLocalSavedSoundsImport({
		localSounds: [sound(-3400000), sound(-3400001)],
		accountSounds: [],
		isCatalogId,
	});
	await runLocalSavedSoundsImport({ plan: firstPlan, importOne });
	const secondPlan = planLocalSavedSoundsImport({
		localSounds: [sound(-3400000), sound(-3400001)],
		accountSounds: [...account].map((id) => sound(id)),
		isCatalogId,
	});
	check(
		"re-plan after import leaves zero candidates",
		secondPlan.candidates.length === 0 &&
			secondPlan.alreadyImported.length === 2,
	);
}

// 5. Empty local collection is a no-op plan (section hides itself).
{
	const plan: LocalSavedSoundsImportPlan = planLocalSavedSoundsImport({
		localSounds: [],
		accountSounds: [sound(-3400000)],
		isCatalogId,
	});
	check(
		"empty local yields empty plan",
		plan.candidates.length === 0 &&
			plan.alreadyImported.length === 0 &&
			plan.invalid.length === 0,
	);
}

if (failures > 0) {
	console.error(`${failures} check(s) failed`);
	process.exit(1);
}
console.log("saved-sounds migration source checks: PASS");
