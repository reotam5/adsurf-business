// saved-sounds-session-source.mts - source-contract checks for the
// account-session fencing added to the global sounds store and the storage
// service (review direction 2026-11-15: the global store must not leak one
// account's saved sounds into a later session, stale async completions must
// never overwrite a newer session, teardown of one editor session must not
// null another live session's override, and AdSurf never falls back to
// browser-local persistence). These are static checks over the real sources
// (the store imports zustand/react and cannot execute bare); the pure
// migration module is executed separately in saved-sounds-migration-source.mts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const store = readFileSync(join(root, "packages/opencut-core/src/sounds/sounds-store.ts"), "utf8");
const service = readFileSync(join(root, "packages/opencut-core/src/services/storage/service.ts"), "utf8");
const types = readFileSync(join(root, "packages/opencut-core/src/sounds/types.ts"), "utf8");
const section = readFileSync(join(root, "packages/opencut-core/src/sounds/components/browser-saved-section.tsx"), "utf8");
const appFns = readFileSync(join(root, "apps/api/src/node-studio/app/ved-sound-favorites.ts"), "utf8");
const appRoutes = readFileSync(join(root, "apps/api/src/node-studio/ved-sound-favorites-routes.ts"), "utf8");
const mcpEndpoint = readFileSync(join(root, "apps/api/src/node-studio/mcp/endpoint.ts"), "utf8");
const hostClient = readFileSync(join(root, "apps/web/src/editor/video-edit-sound-favorites.ts"), "utf8");

let failures = 0;
function check(name: string, ok: boolean) {
	if (ok) console.log(`ok: ${name}`);
	else { failures++; console.error(`FAIL: ${name}`); }
}
const count = (src: string, needle: string) => src.split(needle).length - 1;

// --- store: generation fencing ---
check("store has a savedSoundsSessionNonce counter", /savedSoundsSessionNonce:\s*number/.test(store));
check("begin session bumps the nonce", /beginSavedSoundsSession[\s\S]*?savedSoundsSessionNonce:\s*get\(\)\.savedSoundsSessionNonce \+ 1/.test(store));
check("end session bumps the nonce", /endSavedSoundsSession[\s\S]*?savedSoundsSessionNonce:\s*get\(\)\.savedSoundsSessionNonce \+ 1/.test(store));
check("begin session clears prior account's savedSounds and loaded flag", /beginSavedSoundsSession[\s\S]*?savedSounds:\s*\[\][\s\S]*?isSavedSoundsLoaded:\s*false/.test(store));
const fenceCount = count(store, "get().savedSoundsSessionNonce !== nonce");
check(`every async path fences on the nonce (found ${fenceCount}, need >= 6)`, fenceCount >= 6);
check("stale load result is dropped, not applied", store.includes("stale: a newer session owns the store"));

// --- store: browser-local review (never auto-import, never guess account) ---
check("browserSavedSounds state exists and starts null", /browserSavedSounds:\s*SavedSound\[\] \| null/.test(store) && store.includes("browserSavedSounds: null"));
check("begin session resets browser-saved review state", /beginSavedSoundsSession[\s\S]*?browserSavedSounds:\s*null[\s\S]*?browserSavedDismissed:\s*false/.test(store));
check("import plans through the pure planner with a catalog guard", /planLocalSavedSoundsImport\(\{[\s\S]*?isCatalogId/.test(store));
check("import re-reads browser collection after import", /importBrowserSavedSounds[\s\S]*?loadBrowserSavedSounds\(\)/.test(store));
check("import requires a live session (fenced)", /importBrowserSavedSounds[\s\S]*?savedSoundsSessionNonce !== nonce/.test(store));

// --- types: deterministic empty-list contract ---
check("SavedSoundsData.lastModified is nullable", /lastModified:\s*string \| null/.test(types));

// --- service: owned session handles, sticky requirement, no fallback ---
check("service exposes acquireSavedSoundsSession", service.includes("acquireSavedSoundsSession"));
check("service exposes releaseSavedSoundsSession", service.includes("releaseSavedSoundsSession"));
check("service exposes requireSavedSoundsBackend", service.includes("requireSavedSoundsBackend"));
check("service exposes loadLocalSavedSounds (read-only legacy read)", service.includes("loadLocalSavedSounds"));
check("release is handle-checked (stale teardown cannot clear a newer session)", /releaseSavedSoundsSession[\s\S]*?handle/.test(service) && /!==[\s\S]*?handle|handle[\s\S]*?!==/.test(service));
check("disposal admits no new writes", /SavedSoundsUnavailableError|SavedSoundsStaleSessionError/.test(service));
check("account label is carried on the session for the import review UI", /accountLabel/.test(service));

// --- browser-saved section: honest labeling, explicit actions only ---
check("section names the collection 'Saved on this browser' with account-unknown note", section.includes("Saved on this browser") && /account unknown/i.test(section));
check("section labels the target account on the import action", section.includes("savedSoundsAccountLabel"));
const effectBodies = [...section.matchAll(/useEffect\(\(\) => \{([\s\S]*?)\}, \[/g)].map((m) => m[1]);
check("section effects only load, never auto-import", effectBodies.length > 0 && effectBodies.every((b) => b.includes("loadBrowserSavedSounds") && !b.includes("importBrowserSavedSounds")));
check("section offers dismiss and import as explicit actions", section.includes("dismissBrowserSavedSounds") && section.includes("importBrowserSavedSounds"));

// --- server app functions: account binding + confirm, with arity contract ---
check("app has fail-closed requireExpectedAccount (409 account_mismatch)", /function requireExpectedAccount[\s\S]*?409, "account_mismatch"/.test(appFns));
for (const fn of ["listSoundFavorites", "addSoundFavorite", "removeSoundFavorite", "clearSoundFavorites"]) {
	check(`${fn} declares a second (user, source) parameter`, new RegExp(`export async function ${fn}\\(user: SessionUser, \\w+:`).test(appFns));
	check(`${fn} calls requireExpectedAccount`, new RegExp(`export async function ${fn}[\\s\\S]*?requireExpectedAccount\\(user,`).test(appFns));
}
check("clearSoundFavorites fails closed without confirm:true (400 confirm_required)", /clearSoundFavorites[\s\S]*?\?\.confirm !== true[\s\S]*?400, "confirm_required"/.test(appFns));
check("listSoundFavorites returns lastModified null on empty list", /lastModified \? lastModified\.toISOString\(\) : null/.test(appFns));

// --- REST routes pass the binding through on all four ---
check("GET route passes req.query", /listSoundFavorites\(await requireUser\(req\), \(req\.query \?\? \{\}\)/.test(appRoutes));
check("PUT route merges body + path soundId", /addSoundFavorite\(await requireUser\(req\), \{ \.\.\.\(\(req\.body/.test(appRoutes));
check("DELETE item route merges body + path soundId", /removeSoundFavorite\(await requireUser\(req\), \{ \.\.\.\(\(req\.body/.test(appRoutes));
check("DELETE collection route passes body", /clearSoundFavorites\(await requireUser\(req\), \(req\.body \?\? \{\}\)/.test(appRoutes));

// --- MCP tools bind the key principal on all four ---
check("all 4 MCP favorites tools bind expectedAccountId to principal.id", count(mcpEndpoint, "expectedAccountId: principal.id") === 4);

// --- host client sends the binding on every call and confirm on clear ---
check("client GET carries expectedAccountId query", /\?expectedAccountId=\$\{encodeURIComponent\(accountId\)\}/.test(hostClient));
check("client PUT/DELETE carry expectedAccountId body", count(hostClient, "expectedAccountId: accountId") >= 2);
check("client clear sends confirm:true with the binding", /confirm: true, expectedAccountId: accountId/.test(hostClient));
check("client factory requires accountId (no unbound construction)", /ClientConfig & \{ accountId: string \}/.test(hostClient));

if (failures > 0) { console.error(`saved-sounds session source checks: ${failures} FAILURES`); process.exit(1); }
console.log("saved-sounds session source checks: PASS");
