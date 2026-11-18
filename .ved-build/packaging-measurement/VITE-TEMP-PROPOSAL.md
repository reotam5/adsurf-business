# Exact optional empty Vite temp directory proposal

SOURCE ONLY. No execution, push or retry admitted. v8 remains FAILED with retained first failure at host directory-set comparison, line53. Its exact delta is one empty apps/web/node_modules/.vite-temp directory, no missing directories, complete exact regular/link set otherwise. No pre/post product custody or static URL graph is promoted.

## Classification grounded in pinned creator source

Actual v8 installer inventory pins node_modules/vite/dist/node/chunks/config.js at1,342,444B SHA2562e71344450b7c25a7fe0848d5ee474fb7342614d900ab9168588986150cbb9f9, Vite7.3.7. Included creator-source/vite-config.js.txt is the full static source byte-identical to that actual pin, copied as data only and never imported/executed. The evidence JSON records original path/pin and exact source ranges.

findNearestNodeModules (lines1733-1742) finds the nearest existing node_modules from config's directory. Actual source config is apps/web/vite.config.ts and actual stage has apps/web/node_modules. The ESM bundled config loader (lines36154-36172) creates .vite-temp there, writes its temporary .mjs, and finally unlinks the file without removing the directory. Observed exact empty directory fits this creator code. This is pinned-source plus observed-tree attribution, not a retained syscall trace or a classification from the familiar filename alone.

## Narrow semantics

Keep all complete-stage measurement rows unchanged. Existing lstat/FD/nofollow/same-device/UID/mode/nlink checks run first. The directory-policy function requires every existing expected directory and rejects any extra except exactly apps/web/node_modules/.vite-temp. That exact optional path, if present, must be a directory owned1000:1000,mode0755 and have zero descendants of ANY kind. Regular/link replacement, any child file/directory/link, other extra paths, wrong ownership/mode and duplicate paths fail. Missing existing expected directories fail. Absence of this optional directory is valid. No deletion, recursive ignore, prefix exclusion, glob or broad temp-folder exemption.

Record optional presence in host accepted-pre-removal report only after the policy passes. The directory stays in preliminary and final full measured manifests, globally sorted whole-stage vector, root/child metadata and exact paused/post-build-removal equality. Its disappearance, metadata change or content change between checkpoints fails the unchanged custody comparison. The accepted regular-source/core/asset set and dual-output vectors are unchanged. No file difference or source/reference normalization.

## Local checks and unchanged boundaries

vite-temp-regression.py BASELINE_V8_DIR ACTUAL_V8_ZIP runs retained-manifest tests only.37checks passed using actual v8data: exact directory present/absent, unmodified rows/vector, missing/duplicate/other extras, regular/link replacement, wrong uid/gid/mode, child file/dir/link rejection, production call on full measured rows, full creator-source bytes tied to actual installed pin, unchanged stage/custody/reference/resource code and AST/CJS parsing. No build, compiler, Docker, npm, source import or synthetic-mechanism replay.

All other production source byte-identical to v8. Original192MiB evidence,8MiB preliminary diagnostic, phase/outer/cleanup budgets unchanged. Creator source adds pinned control bytes, not runtime imports.3GiBstage remains sampled-not-hard-cap. No new privilege/quota/network/provider/runtime/read-import/DB effect. Independent review and separate main admission plus fresh live exact branch/head/pending commit/workflow/input/source/no-spend/main checks required before any finite run. Reo alone merges. Historical failed runs remain failed.
