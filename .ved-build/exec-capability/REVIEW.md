# Explicit exec workspace capability: SOURCE ONLY, not dispatched

The finite noexec diagnostic run44255572626 established /work effective rw,nosuid,nodev,noexec,relatime and two same-mode direct execution refusals, with base/interpreter controls passing. This packet proposes exactly one requested security-policy delta: add explicit exec to /work tmpfs, preserving rw,nosuid,nodev,size3221225472,uid1000,gid1000,mode0700. No remount, privilege, seccomp, cap, network, user, base or other requested mount option changes. No install or prefetch. Only authenticated existing base Node ELF and fixed benign script are executed.

## Requested and effective checks

Outer create and inspect require literal /work rw,nosuid,nodev,exec,size=3221225472,uid=1000,gid=1000,mode=0700. Raw effective mountinfo is exported. Inner requires /work tmpfs at canonical mountpoint, effective VFS exactly rw,nosuid,nodev,relatime (kernel mountinfo generally expresses exec by absence of noexec), noexec absent, nosuid+nodev present. Other tmpfs /tmp,/case/cache,/home/validator must still be rw,nosuid,nodev,noexec,relatime. Remaining4GiBmemory+swap/noextra,2CPU,256PID,ROroot,nonroot1000,capdropALL,no-newprivileges,networknone,noports/lognone,fd/fsize limits, same tmpfs sizes, controlled owner/timeout/exactnonce normal and fallback cleanup remain unchanged from accepted diagnostic.

Both copied ELF and script must be regular nonsymlinks0755 owner1000:1000 with executable access. Base ELF SHA must equal prior authenticated actual pinned-image receipt2c1b08c4132e2bbba6ea77b14eb8c6c0298f64cf7e78b6fddd1b84fc5dc8f270; copy SHA equal, fixedscript SHA recorded. Actual base Node version/directcopied ELF/directscript/explicit interpreter must all return0 with exact expected output; before/after mode/hash/mountinfo unchanged, PID1only. A discrepancy blocks. This tests filesystem execution capability only, never package native load or ABI.

## Custody and delivery

Proposed new .ved-build/exec-capability directory and exact workflow replacement. All2147 tracked files from clean0814ed5475179c5a53f15f9881d35cb1bdd5c278 remain pinned except replaced workflow, itself exact packet bytes. Complete fresh control manifest and safe tracked-set union required. No checkout edit/commit/push or external mutation during this preparation. Python AST and Node syntax checks only. No actual exec-enabled capability result exists yet.

## Future installation remains separate

future-install-workspace-exec-policy.patch proposes only the corresponding requested create+inspect option delta against accepted installv3. future-install-mount-evidence.patch is separately bound unchanged observability source: raw before+terminal mountinfo/identity/workmode. Neither is applied. A future coherent installer must also assert effective /work exec-capability/nosuid/nodev before npm and incorporate current custody, but no full installer is authorized by this source preparation. First obtain reviewed actual tiny diagnostic direct-success evidence, then separately reconsider finite offline installation admission. No automatic install, fallback, compiler or adoption follows.

## Timing and cleanup

Same5second/64KiB per-child SIGKILL bounds,30second progression gate, attach45sec, outer240+45cleanup, workflow330+20kill/fallback60+5/job8minutes.16MiBevidence cap,5GiBRAM/2GiBdisk one-shot host admission. Only exactbase image pull if absent; no registry tarball prefetch. Durable exactnonce cleanup changes only names/labels to isolate this run.

Source diff supplied. No visual artifact or capability execution is claimed.
