#!/usr/bin/env python3
"""adsurf-dev-compose-supervisor: host-owned composition supervisor (REVIEW CANDIDATE).

STATUS: candidate implementation of the reviewed DEV compose containment
proposal (DESIGN.md). NOT installed, NOT activated, no Docker socket granted,
composition remains OFF. Lead owns independent VPS containment/crash/resource
qualification (QUALIFICATION.md) before any activation decision; activation is
not authorized by this delivery.

Trust boundary (DESIGN.md):
- This supervisor is the ONLY component allowed to use Docker. The API has no
  Docker socket, container IDs, shell commands or host-path arguments.
- The API submits a versioned closed descriptor (job UUID + lease UUID + plan
  data) over a dedicated Unix socket with peer-UID verification. UUIDs and the
  manifest are DATA, never shell syntax. Unknown fields are rejected. A
  descriptor cannot supply an image, command, pathname, flag, UID or limit.
- The API never writes the directory tree the supervisor bind-mounts: the
  supervisor alone creates job directories and writes input bytes from the
  bounded socket stream into dirfd-relative O_NOFOLLOW|O_EXCL files.
- ONE global CPU ownership record (sqlite, fsync'd), separate from run.status:
  run UUID, lease UUID, supervisor instance, host boot ID, full container ID,
  immutable image ID, timestamps, state. Unknown Docker/ack state keeps
  admission CLOSED and raises an operator alert.

Stdlib only. Runs as root (mount/tmpfs/docker); the socket is 0600 owned by the configured peer UID and every connection's peer UID must equal the configured API UID.
"""
import errno
import fcntl
import json
import os
import re
import shutil
import signal
import socket
import sqlite3
import stat
import struct
import subprocess
import sys
import threading
import time
import uuid

VERSION = 1
LABEL = "store.adsurf.dev.compose-supervisor=v1"
JOB_LABEL = "store.adsurf.dev.compose-job"
LEASE_LABEL = "store.adsurf.dev.compose-lease"
PROBE_LABEL = "store.adsurf.dev.compose-probe"

# Fixed production paths (overridable ONLY for the local stub mechanism test).
SPOOL = "/var/lib/adsurf-dev-compose"
JOBS = SPOOL + "/jobs"            # root-owned 0700; per-job dirs created atomically
RESULTS = SPOOL + "/results"      # bounded staging spool for validated outputs
STATE_DB = SPOOL + "/state.db"
ALERTS = SPOOL + "/ALERTS.log"
SOCKET_PATH = "/run/adsurf-dev-compose/submit.sock"
CONFIG_PATH = "/etc/adsurf-dev-media/supervisor.conf"

# Closed caps (descriptor cannot widen them).
MAX_HEADER_BYTES = 16 * 1024
MAX_INPUTS = 32
MAX_INPUT_FILE_BYTES = 512 * 1024 * 1024        # per input (== kie per-file cap)
MAX_INPUT_TOTAL_BYTES = 2 * 1024 * 1024 * 1024  # aggregate actual bytes
MAX_OUTPUT_BYTES = 512 * 1024 * 1024            # codec output cap
OUTPUT_TMPFS_BYTES = 600 * 1024 * 1024          # per-job tmpfs, independent of RAM limit
CONTAINER_TMP_TMPFS = "64m"
CONTAINER_CPUS = "2"
# Memory budget model (security v37 #5): tmpfs writes (/out up to 512MiB and
# the 64m /tmp) are charged to the WRITER's cgroup, so the container limit must
# cover base runtime + both tmpfs working sets + the encoder working set,
# which scales with frame size. Plans whose computed need exceeds
# max_container_memory_mb are REJECTED at submit (honest, never OOM-killed
# mid-encode). Working-set model: 48 buffered frames x 1.5 bytes/px (x264
# veryfast lookahead + filtergraph) - a conservative bound to be measured
# against the real image in qualification item 1.
BASE_MEMORY_MB = 256
TMP_TMPFS_MB = 64
MAX_OUTPUT_MB = MAX_OUTPUT_BYTES // (1024 * 1024)
def container_memory_mb(width, height):
    working_mb = -(-(width * height * 3 // 2 * 48) // (1024 * 1024))  # ceil
    return BASE_MEMORY_MB + TMP_TMPFS_MB + MAX_OUTPUT_MB + working_mb
CONTAINER_PIDS = "64"
RESULT_TTL_SECONDS = 6 * 3600   # unclaimed results are swept, run reconciles as failed
RESULT_SWEEP_INTERVAL_SECONDS = 300
MAX_RESULTS_TOTAL_BYTES = 2 * 1024 * 1024 * 1024  # total spool cap, oldest evicted
MIN_WALL_S, MAX_WALL_S = 600, 40 * 60
WALL_PER_OUTPUT_S = 5
MAX_OUTPUT_SECONDS = 30 * 60
STOP_TIMEOUT_S = 10

MOV_FAMILY = "mov,mp4,m4a,3gp,3g2,mj2"


def alert(msg):
    line = f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} ALERT {msg}"
    print(line, file=sys.stderr, flush=True)  # journald when unit-installed
    try:
        with open(ALERTS, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        pass


def canonical_uuid(v):
    if not isinstance(v, str) or str(uuid.UUID(v)) != v:
        raise ValueError("canonical lowercase UUID required")
    return v


class Config:
    """Root-owned key=value config. Only these keys exist; anything else fails."""

    KEYS = {"image_id", "peer_uid", "font_path", "host_memory_reserve_mb",
            "host_disk_reserve_mb", "max_container_memory_mb"}
    OPTIONAL = {"font_path": "/fonts/compose.ttf", "host_memory_reserve_mb": "1024",
                "host_disk_reserve_mb": "4096", "max_container_memory_mb": "3072"}

    def __init__(self, path):
        vals = dict(self.OPTIONAL)
        with open(path, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                k, _, v = line.partition("=")
                k, v = k.strip(), v.strip()
                if k not in self.KEYS:
                    raise ValueError(f"unknown config key: {k}")
                vals[k] = v
        image_id = vals.get("image_id", "")
        # Immutable image identity only: sha256 digest, never a mutable tag.
        if not (image_id.startswith("sha256:") and len(image_id) == 71
                and all(c in "0123456789abcdef" for c in image_id[7:])):
            raise ValueError("config image_id must be an immutable sha256: digest")
        self.image_id = image_id
        self.peer_uid = int(vals["peer_uid"])
        self.font_path = vals["font_path"]
        if not self.font_path.startswith("/") or ".." in self.font_path:
            raise ValueError("font_path must be a fixed absolute path")
        self.host_memory_reserve_mb = int(vals["host_memory_reserve_mb"])
        self.host_disk_reserve_mb = int(vals["host_disk_reserve_mb"])
        self.max_container_memory_mb = int(vals["max_container_memory_mb"])


# ---------------------------------------------------------------- state ----
class State:
    """Durable ownership record. sqlite FULL sync; the single lease row is the
    ONLY CPU semaphore (run.status is never consulted)."""

    def __init__(self, path):
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS lease ("
            " id INTEGER PRIMARY KEY CHECK (id = 1),"
            " state TEXT NOT NULL,"           # held | free | stuck
            " job_uuid TEXT, lease_uuid TEXT, supervisor_instance TEXT, boot_id TEXT,"
            " container_id TEXT, image_id TEXT, created_at REAL, updated_at REAL,"
            " detail TEXT)")
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS jobs ("
            " job_uuid TEXT PRIMARY KEY, lease_uuid TEXT NOT NULL, state TEXT NOT NULL,"
            " container_id TEXT, boot_id TEXT, created_at REAL, updated_at REAL,"
            " error TEXT, result_path TEXT, result_bytes INTEGER, acked INTEGER DEFAULT 0)")

    def _q(self, sql, args=()):
        with self.lock:
            return self.db.execute(sql, args)

    def lease(self):
        return self._q("SELECT state, job_uuid, lease_uuid, supervisor_instance, boot_id,"
                       " container_id, image_id FROM lease WHERE id = 1").fetchone()

    def try_take_lease(self, job_uuid, lease_uuid, instance, boot_id, image_id):
        """Atomically take the single global lease; False when held/stuck.
        BEGIN IMMEDIATE makes the check-and-set one transaction (singleton
        flock already guarantees one process; this closes the thread race
        without relying on the python lock's scope)."""
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                row = self.db.execute("SELECT state FROM lease WHERE id = 1").fetchone()
                if row and row[0] != "free":
                    self.db.execute("ROLLBACK")
                    return False
                now = time.time()
                self.db.execute(
                    "INSERT INTO lease (id, state, job_uuid, lease_uuid, supervisor_instance,"
                    " boot_id, container_id, image_id, created_at, updated_at)"
                    " VALUES (1,'held',?,?,?,?,NULL,?,?,?)"
                    " ON CONFLICT(id) DO UPDATE SET state='held', job_uuid=excluded.job_uuid,"
                    " lease_uuid=excluded.lease_uuid,"
                    " supervisor_instance=excluded.supervisor_instance,"
                    " boot_id=excluded.boot_id, container_id=NULL, image_id=excluded.image_id,"
                    " created_at=excluded.created_at, updated_at=excluded.updated_at",
                    (job_uuid, lease_uuid, instance, boot_id, image_id, now, now))
            except Exception:
                self.db.execute("ROLLBACK")
                raise
            self.db.execute("COMMIT")
            return True

    def set_container(self, container_id):
        self._q("UPDATE lease SET container_id = ?, updated_at = ? WHERE id = 1",
                (container_id, time.time()))

    def release_lease(self):
        self._q("UPDATE lease SET state='free', job_uuid=NULL, lease_uuid=NULL,"
                " container_id=NULL, updated_at=? WHERE id=1", (time.time(),))

    def mark_stuck(self, detail):
        # UPSERT: on a fresh DB there is no lease row, and a no-op UPDATE would
        # leave admission OPEN after a failed startup reconciliation.
        with self.lock:
            self.db.execute(
                "INSERT INTO lease (id, state, detail, updated_at) VALUES (1,'stuck',?,?)"
                " ON CONFLICT(id) DO UPDATE SET state='stuck', detail=excluded.detail,"
                " updated_at=excluded.updated_at",
                (detail, time.time()))

    def upsert_job(self, job_uuid, lease_uuid, state, **kw):
        cols = {"container_id", "boot_id", "error", "result_path", "result_bytes", "acked"}
        sets = ", ".join(f"{k} = ?" for k in kw if k in cols)
        args = [kw[k] for k in kw if k in cols]
        now = time.time()
        with self.lock:
            self.db.execute(
                "INSERT INTO jobs (job_uuid, lease_uuid, state, created_at, updated_at)"
                " VALUES (?,?,?,?,?) ON CONFLICT(job_uuid) DO UPDATE SET"
                f" state=excluded.state, updated_at=excluded.updated_at"
                + (f", {sets}" if sets else ""),
                (job_uuid, lease_uuid, state, now, now, *args))

    def job(self, job_uuid):
        return self._q("SELECT job_uuid, lease_uuid, state, container_id, boot_id,"
                       " created_at, updated_at, error, result_path, result_bytes, acked"
                       " FROM jobs WHERE job_uuid = ?", (job_uuid,)).fetchone()

    def unfinished_jobs(self):
        return self._q("SELECT job_uuid, lease_uuid, state, container_id, boot_id"
                       " FROM jobs WHERE state IN ('staged','running','succeeded_unfetched')").fetchall()


# ------------------------------------------------------------ descriptor ----
def read_exact(conn, n, cap):
    buf = b""
    while len(buf) < n:
        chunk = conn.recv(min(65536, n - len(buf)))
        if not chunk:
            raise ValueError("connection closed mid-message")
        buf += chunk
        if len(buf) > cap:
            raise ValueError("message exceeds cap")
    return buf


def read_json_message(conn, cap=MAX_HEADER_BYTES):
    raw_len = read_exact(conn, 4, 4)
    (n,) = struct.unpack(">I", raw_len)
    if n > cap:
        raise ValueError("header exceeds cap")
    msg = json.loads(read_exact(conn, n, cap))
    if not isinstance(msg, dict):
        raise ValueError("message is not an object")
    return msg


def validate_submit(msg):
    """Closed schema: reject unknown fields, canonical UUIDs, bounded values.
    The descriptor supplies NO image, command, pathname, flag, UID or limit."""
    if set(msg) - {"op", "version", "jobUuid", "leaseUuid", "width", "height",
                   "audioMode", "outputSeconds", "clips", "inputs"}:
        raise ValueError("unknown descriptor fields")
    if msg.get("op") != "submit" or msg.get("version") != VERSION:
        raise ValueError("unsupported op/version")
    job_uuid = canonical_uuid(msg.get("jobUuid"))
    lease_uuid = canonical_uuid(msg.get("leaseUuid"))
    w, h = msg.get("width"), msg.get("height")
    if not (isinstance(w, int) and isinstance(h, int) and 2 <= w <= 8192 and 2 <= h <= 8192):
        raise ValueError("invalid output dimensions")
    if msg.get("audioMode", "simultaneous") not in ("simultaneous", "sequential"):
        raise ValueError("invalid audioMode")
    out_s = msg.get("outputSeconds")
    if not (isinstance(out_s, (int, float)) and 0.1 <= out_s <= MAX_OUTPUT_SECONDS):
        raise ValueError("invalid outputSeconds")
    clips = msg.get("clips")
    if not isinstance(clips, list) or not 1 <= len(clips) <= MAX_INPUTS:
        raise ValueError("clips must be 1..32")
    media_slots = []
    for c in clips:
        if not isinstance(c, dict):
            raise ValueError("clip is not an object")
        kind = c.get("kind")
        if kind == "text":
            if set(c) - {"kind", "text"}:
                raise ValueError("unknown text clip fields")
            if not isinstance(c.get("text"), str) or len(c["text"]) > 4000:
                raise ValueError("invalid text clip")
        elif kind in ("video", "image", "audio"):
            if set(c) - {"kind", "slot", "volume", "muted"}:
                raise ValueError("unknown media clip fields")
            slot = c.get("slot")
            if not (isinstance(slot, int) and 0 <= slot < MAX_INPUTS):
                raise ValueError("invalid slot")
            vol = c.get("volume", 1)
            if not (isinstance(vol, (int, float)) and 0 <= vol <= 1):
                raise ValueError("invalid volume")
            media_slots.append(slot)
        else:
            raise ValueError("invalid clip kind")
    if len(set(media_slots)) != len(media_slots):
        raise ValueError("duplicate slot")
    inputs = msg.get("inputs")
    if not isinstance(inputs, list) or sorted(i.get("slot") for i in inputs
                                              if isinstance(i, dict)) != sorted(media_slots):
        raise ValueError("inputs must match media slots exactly")
    total = 0
    for i in inputs:
        if set(i) - {"slot", "bytes"}:
            raise ValueError("unknown input fields")
        b = i.get("bytes")
        if not (isinstance(b, int) and 1 <= b <= MAX_INPUT_FILE_BYTES):
            raise ValueError("invalid input byte count")
        total += b
    if total > MAX_INPUT_TOTAL_BYTES:
        raise ValueError("aggregate inputs exceed cap")
    return {"jobUuid": job_uuid, "leaseUuid": lease_uuid, "width": w, "height": h,
            "audioMode": msg.get("audioMode", "simultaneous"), "outputSeconds": float(out_s),
            "clips": clips, "inputs": sorted(inputs, key=lambda i: i["slot"])}


# ------------------------------------------------------------- fs helpers ----
def dirfd_open(dir_fd, name, flags, mode=0o600):
    """dirfd-relative open that refuses symlinks in the final component."""
    return os.open(name, flags | os.O_NOFOLLOW | os.O_CLOEXEC, mode, dir_fd=dir_fd)


def stage_inputs(job_dir, desc, conn):
    """Supervisor-owned staging: create the job tree atomically, write manifest
    + numbered inputs from the bounded stream. The API never touches this tree."""
    input_dir = os.path.join(job_dir, "input")
    os.mkdir(job_dir, 0o700)          # atomic; EEXIST = replay/attack, reject
    os.mkdir(input_dir, 0o700)
    dfd = os.open(input_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        manifest = {"version": VERSION, "jobUuid": desc["jobUuid"],
                    "leaseUuid": desc["leaseUuid"], "width": desc["width"],
                    "height": desc["height"], "audioMode": desc["audioMode"],
                    "clips": desc["clips"]}
        fd = dirfd_open(dfd, "manifest.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        with os.fdopen(fd, "wb") as fh:
            fh.write(json.dumps(manifest).encode())
            fh.flush()
            os.fsync(fh.fileno())
        total = 0
        stage_deadline = time.monotonic() + 600  # absolute bound across all inputs
        for i in desc["inputs"]:
            name = f"in{i['slot']:02d}"   # numbered basenames, host-generated
            fd = dirfd_open(dfd, name, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
            remaining = i["bytes"]
            with os.fdopen(fd, "wb") as fh:
                while remaining:
                    if time.monotonic() > stage_deadline:
                        raise ValueError("input staging exceeded its absolute deadline")
                    chunk = conn.recv(min(65536, remaining))
                    if not chunk:
                        raise ValueError("connection closed mid-input")
                    remaining -= len(chunk)
                    total += len(chunk)
                    if total > MAX_INPUT_TOTAL_BYTES:
                        raise ValueError("aggregate inputs exceed cap")
                    fh.write(chunk)
                fh.flush()
                os.fsync(fh.fileno())
    finally:
        os.close(dfd)


def verify_output_mount(job_dir):
    """The output mount must be a NEWLY mounted per-job tmpfs with the exact
    options/cap, verified by mount identity before container creation."""
    out = os.path.join(job_dir, "output")
    found = None
    with open("/proc/self/mountinfo", "r", encoding="utf-8") as fh:
        for line in fh:
            parts = line.split(" ")
            if len(parts) > 9 and parts[4] == out:
                sep = parts.index("-")
                # mount opts = field 6; tmpfs size= lives in the super options
                found = (parts[0], parts[sep + 1], parts[5], parts[sep + 3])
    if not found:
        raise RuntimeError("output tmpfs not mounted")
    _, fstype, opts, superopts = found
    if fstype != "tmpfs":
        raise RuntimeError(f"output mount is not tmpfs: {fstype}")
    need_opts = {"nodev", "nosuid", "noexec"}
    if not need_opts.issubset(set(opts.split(","))):
        raise RuntimeError(f"output tmpfs options wrong: {opts}")
    size_k = OUTPUT_TMPFS_BYTES // 1024
    if f"size={size_k}k" not in superopts.split(","):
        raise RuntimeError(f"output tmpfs size wrong: {superopts}")


def validate_output(job_dir):
    """Open the expected output O_NOFOLLOW|O_NONBLOCK, fstat for regular type,
    nlink == 1 and size cap; validate and read ONLY from the opened FD."""
    out_dir = os.path.join(job_dir, "output")
    dfd = os.open(out_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        entries = os.listdir(dfd)
        if entries != ["result.mp4"]:
            raise RuntimeError(f"unexpected output entries: {sorted(entries)[:5]}")
        fd = dirfd_open(dfd, "result.mp4", os.O_RDONLY | os.O_NONBLOCK)
    finally:
        os.close(dfd)
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode):
        os.close(fd)
        raise RuntimeError("output is not a regular file")
    if st.st_nlink != 1:
        os.close(fd)
        raise RuntimeError("output has extra hardlinks")
    if not 0 < st.st_size <= MAX_OUTPUT_BYTES:
        os.close(fd)
        raise RuntimeError(f"output size out of bounds: {st.st_size}")
    return fd, st.st_size


def host_headroom_ok(cfg, input_bytes, container_mem_mb, spool_path=SPOOL):
    """Fail closed unless the ACTUAL computed container limit (which already
    includes both tmpfs working sets) + input spool fit the host budget."""
    with open("/proc/meminfo", "r", encoding="utf-8") as fh:
        mem = {k: int(v.split()[0]) * 1024 for k, v in
               (l.split(":", 1) for l in fh if ":" in l)}
    need_mem = (container_mem_mb + cfg.host_memory_reserve_mb) * 1024 * 1024
    if mem.get("MemAvailable", 0) < need_mem:
        return False
    free = shutil.disk_usage(spool_path).free
    if free < input_bytes + MAX_OUTPUT_BYTES + cfg.host_disk_reserve_mb * 1024 * 1024:
        return False
    return True


# ------------------------------------------------------------- docker ------
def boot_id():
    with open("/proc/sys/kernel/random/boot_id", "r", encoding="utf-8") as fh:
        return fh.read().strip()


def docker_t(*args, timeout=60):
    """List-form docker CLI, typed outcome: (rc, stdout, stderr). Never shell.
    A docker-client timeout is NOT proof of container state (lead v39): the
    caller must re-inspect. rc/stderr are NEVER discarded - empty stdout with
    a daemon error is indistinguishable from 'absent' unless rc/stderr are
    examined."""
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin"}
    if os.environ.get("DOCKER_HOST"):
        env["DOCKER_HOST"] = os.environ["DOCKER_HOST"]  # fixed daemon endpoint, never job data
    try:
        proc = subprocess.run(["docker"] + list(args), capture_output=True,
                              timeout=timeout, env=env)
    except subprocess.TimeoutExpired as e:
        raise RuntimeError(f"docker client timeout: {args[0]}") from e
    return (proc.returncode, proc.stdout.decode("utf-8", "replace").strip(),
            proc.stderr.decode("utf-8", "replace").strip())


def docker(*args, timeout=60, check=True):
    rc, out, err = docker_t(*args, timeout=timeout)
    if check and rc != 0:
        raise RuntimeError(f"docker {args[0]} failed (rc={rc}): {err[-300:]}")
    return out


def container_confirmed_absent(cid):
    # Prove absence through a successful full-ID inventory, not localized
    # Docker stderr text. A daemon error or malformed inventory stays unknown.
    if not re.fullmatch(r"[a-f0-9]{64}", cid):
        raise RuntimeError("full container identity required")
    rc, out, err = docker_t("ps", "-a", "--no-trunc", "--format", "{{.ID}}", timeout=30)
    if rc != 0:
        raise RuntimeError(f"container inventory unknown: rc={rc} {err[-200:]}")
    ids = out.splitlines() if out else []
    if any(not re.fullmatch(r"[a-f0-9]{64}", item) for item in ids):
        raise RuntimeError("container inventory malformed")
    return cid not in ids


def inspect_running(cid):
    """True/False = known; None = confirmed absent. Unknown never releases."""
    rc, out, err = docker_t("inspect", "--format", "{{.State.Running}}", cid, timeout=30)
    if rc != 0:
        if container_confirmed_absent(cid): return None
        raise RuntimeError(f"inspect state unknown for {cid}: rc={rc} {err[-200:]}")
    if out not in ("true", "false"):
        raise RuntimeError("container state malformed")
    return out == "true"


def ensure_container_gone(cid):
    """Confirmed-exit then confirmed-removal. Any unknown state RAISES - the
    caller marks stuck and keeps admission closed; the CPU lease is never
    released against an unverified container."""
    st = inspect_running(cid)
    if st is None:
        return  # already absent
    if st:
        docker("stop", "--time", str(STOP_TIMEOUT_S), cid, timeout=60, check=False)
        docker("kill", cid, timeout=30, check=False)
        docker("wait", cid, timeout=120, check=False)
        st = inspect_running(cid)
        if st is None:
            return
    if st is not False:
        raise RuntimeError(f"container {cid} not confirmed exited")
    docker("rm", "-f", cid, timeout=30, check=False)
    if not container_confirmed_absent(cid):
        raise RuntimeError(f"container {cid} still exists after rm")


def build_create_command(cfg, job_uuid, lease_uuid, input_dir, output_dir, mem_mb, jobs_root=JOBS):
    """Fixed command (extends the reviewed fixed-command.py scaffold with the
    10:59 amendments). Jobs cannot influence any of this."""
    expected = os.path.join(jobs_root, job_uuid)
    if input_dir != expected + "/input" or output_dir != expected + "/output":
        raise ValueError("unexpected job path")
    return [
        "create", "--name", f"adsurf-dev-compose-{job_uuid}",
        "--label", LABEL, "--label", f"{JOB_LABEL}={job_uuid}",
        "--label", f"{LEASE_LABEL}={lease_uuid}",
        "--pull", "never",                    # never pull at job time
        "--no-healthcheck",
        "--network", "none", "--read-only", "--user", "65532:65532",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true",
         "--cgroupns", "private", "--ipc", "private",
        "--pids-limit", CONTAINER_PIDS,
        "--memory", f"{mem_mb}m", "--memory-swap", f"{mem_mb}m",
        "--cpus", CONTAINER_CPUS,
        "--ulimit", "nofile=256:256",
        "--ulimit", f"fsize={MAX_OUTPUT_BYTES + 128 * 1024 * 1024}:{MAX_OUTPUT_BYTES + 128 * 1024 * 1024}",
        "--ulimit", "core=0:0",
        "--init", "--restart", "no", "--stop-timeout", str(STOP_TIMEOUT_S),
        "--log-driver", "json-file", "--log-opt", "max-size=1m", "--log-opt", "max-file=1",
        "--tmpfs", f"/tmp:rw,noexec,nosuid,nodev,size={CONTAINER_TMP_TMPFS},mode=1777",
        "--mount", f"type=bind,src={input_dir},dst=/input,readonly,"
                   f"bind-propagation=rprivate,bind-recursive=disabled",
        "--mount", f"type=bind,src={output_dir},dst=/out,"
                   f"bind-propagation=rprivate,bind-recursive=disabled",
        # default maintained seccomp/AppArmor kept (no unconfined flags);
        # no devices, no docker socket, no host namespaces, no extra env.
        "--entrypoint", "/usr/local/bin/adsurf-compose-job", cfg.image_id,
        "/input/manifest.json", "/out/result.mp4",
    ]


def prepare_renderer_perms(job_dir, stub):
    """The fixed container UID 65532 must read /input and write /out; the
    supervisor (root) owns the tree, so grant explicitly (input read-only)."""
    in_dir = os.path.join(job_dir, "input")
    for name in os.listdir(in_dir):
        p = os.path.join(in_dir, name)
        os.chmod(p, 0o644)
        if not stub:
            os.chown(p, 65532, 65532)
    os.chmod(in_dir, 0o755)
    if not stub:
        os.chown(in_dir, 65532, 65532)


def build_probe_command(cfg, job_uuid, out_dir, jobs_root=JOBS):
    """Throwaway probe container (security v39 #2): the SAME pinned image and
    the SAME sandbox class as the renderer, the output mount READ-ONLY, no
    host ffprobe anywhere. Exit 0 = the entrypoint's --probe checks passed."""
    expected = os.path.join(jobs_root, job_uuid) + "/output"
    if out_dir != expected:
        raise ValueError("unexpected output path")
    return [
        "create", "--name", f"adsurf-dev-compose-probe-{job_uuid}",
        "--label", LABEL, "--label", f"{PROBE_LABEL}={job_uuid}",
        "--pull", "never", "--no-healthcheck",
        "--network", "none", "--read-only", "--user", "65532:65532",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true",
         "--cgroupns", "private", "--ipc", "private",
        "--pids-limit", "32", "--memory", "256m", "--memory-swap", "256m",
        "--cpus", "1",
        "--ulimit", "nofile=128:128", "--ulimit", "fsize=33554432:33554432",
        "--ulimit", "core=0:0",
        "--init", "--restart", "no", "--stop-timeout", "5",
        "--log-driver", "json-file", "--log-opt", "max-size=256k", "--log-opt", "max-file=1",
        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777",
        "--mount", f"type=bind,src={out_dir},dst=/out,readonly,"
                   f"bind-propagation=rprivate,bind-recursive=disabled",
        "--entrypoint", "/usr/local/bin/adsurf-compose-job", cfg.image_id,
        "--probe", "/out/result.mp4",
    ]


def probe_output_contained(cfg, job_uuid, out_dir, stub, track, jobs_root=JOBS):
    """Run the trusted output probe INSIDE a throwaway container. A probe
    timeout/OOM/unknown state FAILS THE JOB (never wedges the worker). The
    probe container IDENTITY is handed to the caller via track() the moment it
    is known (including the lost-create recovery path) and the CALLER owns the
    reap: security v40 - a probe cleanup failure must gate the lease release
    exactly like the renderer's, never degrade to a bare job failure while a
    possibly-live container stays untracked."""
    if stub:
        return  # stub output is not an mp4; mechanism-only, documented
    cid = None
    try:
        cid = docker(*build_probe_command(cfg, job_uuid, out_dir, jobs_root))
    except Exception:
        found = docker("ps", "-a", "--no-trunc", "--filter", f"label={PROBE_LABEL}={job_uuid}",
                       "--format", "{{.ID}}", timeout=30)  # check=True: unknown raises
        cid = found.splitlines()[0].strip() if found.strip() else None
        if not cid:
            raise
    track(cid)  # durable caller-side identity BEFORE start, like the renderer
    docker("start", cid)
    deadline = time.monotonic() + 90
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError("probe exceeded its deadline")
        docker("wait", cid, timeout=min(remaining, 90), check=False)
        st = inspect_running(cid)
        if st is False:
            break
        if st is None:
            raise RuntimeError("probe container vanished")
    code = docker("inspect", "--format", "{{.State.ExitCode}}", cid, timeout=30)
    if code.strip() != "0":
        log = docker("logs", "--tail", "10", cid, timeout=30, check=False)
        raise RuntimeError(f"output probe rejected the result: {log[-300:]}")


# ------------------------------------------------------------ lifecycle ----
class Supervisor:
    def __init__(self, cfg, spool=JOBS, results=RESULTS, state_path=STATE_DB,
                 socket_path=SOCKET_PATH, stub_renderer=False):
        self.cfg = cfg
        self.jobs_root = spool
        self.results = results
        self.socket_path = socket_path
        self.state = State(state_path)
        self.instance = str(uuid.uuid4())
        self.boot = boot_id() if os.path.exists("/proc/sys/kernel/random/boot_id") else "stub-boot"
        self.stub = stub_renderer
        self.worker = None
        self.worker_lock = threading.Lock()
        for d in (self.jobs_root, self.results):
            os.makedirs(d, exist_ok=True)
            os.chmod(d, 0o700)

    # ---- startup reconciliation: no new admission until the host is known ----
    def reconcile_startup(self):
        ok = True
        labeled = []
        if not self.stub:
            try:
                out = docker("ps", "-a", "--no-trunc", "--filter", f"label={LABEL}",
                             "--format", "{{.ID}}", timeout=30)
                labeled = [c.strip() for c in out.splitlines() if c.strip()]
            except Exception as e:
                self.state.mark_stuck(f"docker unreachable at startup: {e}")
                alert(f"startup reconciliation failed: {e}; admission CLOSED")
                return
        # Reconcile durable records FIRST (containers still exist): a missing
        # container is NOT proof a job ended safely, and a killed partial
        # encode is NOT a valid output - acceptance requires the recorded
        # container's verified exit 0, label identity matching the recorded
        # job+lease, and a fully validated output file.
        for job_uuid, lease_uuid, jstate, cid, jboot in self.state.unfinished_jobs():
            try:
                if jboot != self.boot:
                    # Previous boot: nothing from then can still run; the
                    # output tmpfs is gone with it.
                    self.state.upsert_job(job_uuid, lease_uuid, "failed",
                                          error="supervisor/host restarted before delivery")
                    continue
                if jstate == "running" and cid and not self.stub:
                    self._reconcile_running_job(job_uuid, lease_uuid, cid)
                else:
                    self.state.upsert_job(job_uuid, lease_uuid, "failed",
                                          error="supervisor restarted mid-job")
            except Exception as e:
                alert(f"startup: job {job_uuid} reconcile failed: {e}; admission CLOSED")
                ok = False
        # Remove every labeled container (known-job ones are already exited;
        # unknown ones are stopped), verifying each is actually gone.
        if not self.stub:
            for cid in labeled:
                try:
                    ensure_container_gone(cid)
                except Exception as e:
                    alert(f"startup: cannot reconcile container {cid}: {e}; admission CLOSED")
                    ok = False
        # Unmount leftover output tmpfs mounts and remove leftover job dirs
        # BEFORE the lease can be released.
        try:
            self._cleanup_leftovers()
        except Exception as e:
            alert(f"startup: leftover cleanup failed: {e}; admission CLOSED")
            ok = False
        lease = self.state.lease()
        if not ok:
            self.state.mark_stuck("startup reconciliation incomplete")
        elif lease and lease[0] == "held":
            self.state.release_lease()
        self.sweep_results()

    def sweep_results(self, now=None):
        """TTL + total-cap spool sweep (security v37 #7). A swept UNFETCHED
        result transitions its job to failed honestly - status never keeps
        promising a result that is gone."""
        now = now or time.time()
        try:
            names = os.listdir(self.results)
        except OSError:
            return
        entries = []
        for n in names:
            if not n.endswith(".mp4"):
                continue
            p = os.path.join(self.results, n)
            try:
                st = os.stat(p)
            except OSError:
                continue
            entries.append((st.st_mtime, st.st_size, n, p))
        for mtime, size, n, p in entries:
            if now - mtime > RESULT_TTL_SECONDS:
                self._expire_result(n, p, "result expired unfetched")
        entries = [e for e in entries if os.path.exists(e[3])]
        total = sum(e[1] for e in entries)
        for mtime, size, n, p in sorted(entries):  # oldest first
            if total <= MAX_RESULTS_TOTAL_BYTES:
                break
            self._expire_result(n, p, "result spool over total cap")
            total -= size

    def _expire_result(self, name, path, why):
        job_uuid = name[:-4]
        try:
            os.unlink(path)
        except OSError:
            return
        job = self.state.job(job_uuid)
        if job and job[2] == "succeeded_unfetched":
            self.state.upsert_job(job_uuid, job[1], "failed", error=why)

    def _reconcile_running_job(self, job_uuid, lease_uuid, cid):
        """Same-boot job recorded as running with a durable container identity.
        Accept output ONLY on verified exit 0 + exact label identity + full
        output validation; anything else fails the job honestly."""
        st = inspect_running(cid)
        if st is None:
            self.state.upsert_job(job_uuid, lease_uuid, "failed",
                                  error="recorded container absent at restart")
            return
        if st:
            docker("stop", "--time", str(STOP_TIMEOUT_S), cid, timeout=60, check=False)
            docker("kill", cid, timeout=30, check=False)
            docker("wait", cid, timeout=60, check=False)
            st = inspect_running(cid)
        if st is not False:
            raise RuntimeError(f"container {cid} not confirmed exited")
        exit_s = docker("inspect", "--format", "{{.State.ExitCode}}", cid, timeout=30)
        labels = docker("inspect", "--format",
                        "{{index .Config.Labels \"" + JOB_LABEL + "\"}}"
                        " {{index .Config.Labels \"" + LEASE_LABEL + "\"}}", cid, timeout=30)
        if labels.split() != [job_uuid, lease_uuid]:
            raise RuntimeError("container labels do not match the recorded job/lease")
        job_dir = os.path.join(self.jobs_root, job_uuid)
        out_dir = os.path.join(job_dir, "output")
        accepted = False
        if exit_s == "0" and os.path.ismount(out_dir):
            probe_cids = []
            try:
                fd, size = validate_output(job_dir)
                os.close(fd)
                probe_output_contained(self.cfg, job_uuid, out_dir, self.stub,
                                       probe_cids.append, self.jobs_root)
                fd, size = validate_output(job_dir)
                try:
                    dest = self._spool_result(job_uuid, fd=fd, size=size)
                finally:
                    os.close(fd)
                self.state.upsert_job(job_uuid, lease_uuid, "succeeded_unfetched",
                                      result_path=dest, result_bytes=size)
                accepted = True
            except Exception:
                accepted = False
            # Probe reap OUTSIDE the acceptance gate: an unknown probe cleanup
            # propagates to reconcile_startup (startup fails closed, admission
            # CLOSED/stuck) instead of being swallowed into accepted=False
            # while a possibly-live container stays untracked - same invariant
            # as the normal path's finally.
            for probe_cid in probe_cids:
                ensure_container_gone(probe_cid)
        if not accepted:
            self.state.upsert_job(job_uuid, lease_uuid, "failed",
                                  error="no verified exit-0 output at supervisor restart")

    def _cleanup_leftovers(self):
        """Unmount any output tmpfs under the jobs root and remove every
        leftover job directory; a failure keeps admission CLOSED."""
        if not self.stub:
            with open("/proc/self/mountinfo", "r", encoding="utf-8") as fh:
                mounts = [l.split(" ")[4] for l in fh
                          if l.split(" ")[4].startswith(self.jobs_root + "/")]
            for mp in sorted(mounts, reverse=True):  # children before parents
                subprocess.run(["umount", mp], capture_output=True, timeout=30, check=True)
        if os.path.isdir(self.jobs_root):
            for name in os.listdir(self.jobs_root):
                shutil.rmtree(os.path.join(self.jobs_root, name))
                if os.path.exists(os.path.join(self.jobs_root, name)):
                    raise RuntimeError(f"leftover job dir still exists: {name}")

    # ---- job lifecycle (single worker thread; lease held end to end) ----
    def run_job(self, desc):
        job_uuid, lease_uuid = desc["jobUuid"], desc["leaseUuid"]
        job_dir = os.path.join(self.jobs_root, job_uuid)
        out_dir = os.path.join(job_dir, "output")
        container_id = None
        mounted = False
        probe_cids = []  # probe identities: caller-owned, reaped in finally
        try:
            os.mkdir(out_dir, 0o700)
            if self.stub:
                mounted = True
                prepare_renderer_perms(job_dir, stub=True)
            else:
                mem_mb = container_memory_mb(desc["width"], desc["height"])
                if not host_headroom_ok(self.cfg, sum(i["bytes"] for i in desc["inputs"]), mem_mb, self.jobs_root):
                    raise RuntimeError("host headroom below budget")
                subprocess.run(["mount", "-t", "tmpfs", "-o",
                                f"size={OUTPUT_TMPFS_BYTES // 1024}k,nodev,nosuid,noexec,mode=0700",
                                "tmpfs", out_dir], check=True, capture_output=True, timeout=30)
                mounted = True
                verify_output_mount(job_dir)
                prepare_renderer_perms(job_dir, stub=False)
                # The output mount root must be writable by the renderer UID.
                os.chmod(out_dir, 0o755)
                os.chown(out_dir, 65532, 65532)
                try:
                    cid = docker(*build_create_command(self.cfg, job_uuid, lease_uuid,
                                                       job_dir + "/input", out_dir, mem_mb, self.jobs_root))
                except Exception:
                    # A lost create response may still have created: recover by
                    # the exact job label, never by name guess or PID.
                    # check=True: a daemon error raises (job fails honestly
                    # and the label janitor reaps) instead of conflating
                    # "unavailable" with "no container" and leaking it.
                    found = docker("ps", "-a", "--no-trunc", "--filter", f"label={JOB_LABEL}={job_uuid}",
                                   "--format", "{{.ID}}", timeout=30)
                    cid = found.splitlines()[0].strip() if found.strip() else None
                    if cid:
                        container_id = cid
                        self.state.set_container(cid)
                    raise
                container_id = cid  # durable identity BEFORE start
                self.state.set_container(cid)
                self.state.upsert_job(job_uuid, lease_uuid, "running", container_id=cid,
                                      boot_id=self.boot)
                docker("start", cid)
            deadline = time.monotonic() + min(
                max(MIN_WALL_S, desc["outputSeconds"] * WALL_PER_OUTPUT_S + 120), MAX_WALL_S)
            if self.stub:
                self._stub_render(job_dir)
            else:
                self._wait_container(cid, deadline)
            fd, size = validate_output(job_dir)
            os.close(fd)
            probe_output_contained(self.cfg, job_uuid, out_dir, self.stub,
                                   probe_cids.append, self.jobs_root)
            fd, size = validate_output(job_dir)  # re-validate after the probe
            try:
                dest = self._spool_result(job_uuid, fd=fd, size=size)
            finally:
                os.close(fd)
            self.state.upsert_job(job_uuid, lease_uuid, "succeeded_unfetched",
                                  result_path=dest, result_bytes=size)
        except Exception as e:
            self.state.upsert_job(job_uuid, lease_uuid, "failed", error=str(e)[:400])
        finally:
            # Cleanup is VERIFIED step by step; the CPU lease is released only
            # when every step is known done. Any unknown state -> stuck +
            # operator alert, admission stays CLOSED. Never guessed.
            cleanup_error = None
            if container_id and not self.stub:
                try:
                    ensure_container_gone(container_id)
                except Exception as e:
                    cleanup_error = f"container cleanup: {e}"
            for probe_cid in probe_cids:
                try:
                    ensure_container_gone(probe_cid)
                except Exception as e:
                    cleanup_error = cleanup_error or f"probe cleanup: {e}"
            if mounted and not self.stub:
                try:
                    subprocess.run(["umount", out_dir], capture_output=True,
                                   timeout=30, check=True)
                except Exception as e:
                    cleanup_error = cleanup_error or f"umount: {e}"
            try:
                shutil.rmtree(job_dir)
                if os.path.exists(job_dir):
                    raise RuntimeError("job dir still exists after rmtree")
            except Exception as e:
                cleanup_error = cleanup_error or f"rmtree: {e}"
            if cleanup_error:
                self.state.mark_stuck(f"cleanup failed for job {job_uuid}: {cleanup_error}")
                alert(f"cleanup failed for job {job_uuid}: {cleanup_error}; admission CLOSED")
            else:
                self.state.release_lease()
            with self.worker_lock:
                self.worker = None

    def _wait_container(self, cid, deadline):
        """External deadline on the host monotonic clock: API SIGSTOP/death,
        codec process-group tricks and paused JavaScript cannot stop it."""
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                docker("stop", "--time", str(STOP_TIMEOUT_S), cid, timeout=60, check=False)
                docker("kill", cid, timeout=30, check=False)
                docker("wait", cid, timeout=60, check=False)
                raise RuntimeError("job exceeded its wall-clock deadline")
            out = docker("wait", cid, timeout=min(remaining, 3600), check=False)
            running = docker("inspect", "--format", "{{.State.Running}}", cid, timeout=30)
            if running.strip() == "false":
                code = docker("inspect", "--format", "{{.State.ExitCode}}", cid, timeout=30)
                if code.strip() != "0":
                    log = docker("logs", "--tail", "20", cid, timeout=30, check=False)
                    raise RuntimeError(f"codec exited {code.strip()}: {log[-300:]}")
                return
            # docker wait returned but container still runs: keep waiting.

    def _spool_result(self, job_uuid, fd, size=0):
        """Copy the validated output into the bounded staging spool by FD,
        without a pathname re-open of the validated file."""
        dest = os.path.join(self.results, f"{job_uuid}.mp4")
        tmp = dest + ".tmp"
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as out:
            copied = 0
            while True:
                chunk = os.read(fd, 1 << 20)
                if not chunk:
                    break
                copied += len(chunk)
                if copied > MAX_OUTPUT_BYTES:
                    raise RuntimeError("result exceeds cap mid-copy")
                out.write(chunk)
            out.flush()
            os.fsync(out.fileno())
        os.rename(tmp, dest)
        return dest

    def _stub_render(self, job_dir):
        """LOCAL MECHANISM TEST ONLY (requires --stub-renderer): replaces the
        docker lifecycle with a deterministic fake output. Never for host use;
        refuses when ADSURF_SUPERVISOR_STUB != '1'."""
        if os.environ.get("ADSURF_SUPERVISOR_STUB") != "1":
            raise RuntimeError("stub renderer refused: not in stub mode")
        with open(os.path.join(job_dir, "output", "result.mp4"), "wb") as fh:
            fh.write(b"STUB-RESULT " + open(os.path.join(job_dir, "input", "manifest.json"), "rb").read()[:64])

    # ---- socket service ----
    def _sweeper(self):
        while True:
            time.sleep(RESULT_SWEEP_INTERVAL_SECONDS)
            try:
                self.sweep_results()
            except Exception as e:
                alert(f"result sweep failed: {e}")

    def serve(self):
        self.reconcile_startup()
        threading.Thread(target=self._sweeper, daemon=True).start()
        if os.path.exists(self.socket_path):
            os.unlink(self.socket_path)
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(self.socket_path)
        os.chown(self.socket_path, self.cfg.peer_uid, -1)
        os.chmod(self.socket_path, 0o600)
        srv.listen(8)
        while True:
            conn, _ = srv.accept()
            threading.Thread(target=self.handle, args=(conn,), daemon=True).start()

    def _reply(self, conn, msg):
        data = json.dumps(msg).encode()
        conn.sendall(struct.pack(">I", len(data)) + data)

    def handle(self, conn):
        conn.settimeout(120)
        try:
            # Peer-UID verification: only the configured API UID may speak.
            creds = conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
            pid, uid, gid = struct.unpack("3i", creds)
            # Peer-UID verification is NEVER bypassed, stub included (security
            # v37 #10): stub mode exists for local mechanism tests and still
            # requires the configured UID.
            if uid != self.cfg.peer_uid:
                self._reply(conn, {"error": "peer uid not allowed"})
                return
            msg = read_json_message(conn)
            op = msg.get("op")
            if op == "submit":
                self._handle_submit(conn, msg)
            elif op in ("status", "ack"):
                self._handle_query(conn, msg, op)
            elif op == "fetch":
                self._handle_fetch(conn, msg)
            else:
                self._reply(conn, {"error": "unknown op"})
        except (ValueError, KeyError, json.JSONDecodeError) as e:
            try:
                self._reply(conn, {"error": f"descriptor rejected: {e}"})
            except OSError:
                pass
        except OSError:
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass

    def _handle_submit(self, conn, msg):
        desc = validate_submit(msg)
        need_mb = container_memory_mb(desc["width"], desc["height"])
        if need_mb > self.cfg.max_container_memory_mb:
            return self._reply(conn, {"state": "rejected",
                                      "detail": f"plan needs {need_mb}MiB, over the {self.cfg.max_container_memory_mb}MiB container budget"})
        # Durable replay handling (security v37 #6): the jobs table, not the
        # ephemeral job dir, is the record. Same job+lease pair -> report the
        # recorded state honestly (the original submission may still own it).
        # Same job UUID with a different lease -> rejected forever.
        existing = self.state.job(desc["jobUuid"])
        if existing:
            if existing[1] == desc["leaseUuid"]:
                resp = {"state": existing[2], "replay": True}
                if existing[9]:
                    resp["resultBytes"] = existing[9]
                return self._reply(conn, resp)
            return self._reply(conn, {"state": "rejected",
                                      "detail": "job UUID already used with a different lease"})
        lease = self.state.lease()
        if lease and lease[0] == "stuck":
            return self._reply(conn, {"state": "stuck",
                                      "detail": "supervisor requires operator recovery"})
        if lease and lease[0] == "held":
            return self._reply(conn, {"state": "busy"})
        job_dir = os.path.join(self.jobs_root, desc["jobUuid"])
        if os.path.exists(job_dir):
            return self._reply(conn, {"state": "rejected", "detail": "job dir exists"})
        if not self.state.try_take_lease(desc["jobUuid"], desc["leaseUuid"],
                                         self.instance, self.boot, self.cfg.image_id):
            return self._reply(conn, {"state": "busy"})
        try:
            self._reply(conn, {"state": "ready"})     # lease held; stream inputs
            stage_inputs(job_dir, desc, conn)
            self.state.upsert_job(desc["jobUuid"], desc["leaseUuid"], "staged",
                                  boot_id=self.boot)
            self._reply(conn, {"state": "accepted", "jobUuid": desc["jobUuid"]})
        except Exception as e:
            shutil.rmtree(job_dir, ignore_errors=True)
            self.state.release_lease()
            return self._reply(conn, {"state": "rejected", "detail": str(e)[:200]})
        with self.worker_lock:
            self.worker = threading.Thread(target=self.run_job, args=(desc,), daemon=True)
            self.worker.start()

    def _handle_query(self, conn, msg, op):
        if set(msg) - {"op", "jobUuid", "leaseUuid"}:
            return self._reply(conn, {"error": "unknown fields"})
        job_uuid = canonical_uuid(msg.get("jobUuid"))
        lease_uuid = canonical_uuid(msg.get("leaseUuid"))
        job = self.state.job(job_uuid)
        # Lease binding: a mismatched pair reveals nothing.
        if not job or job[1] != lease_uuid:
            return self._reply(conn, {"state": "unknown"})
        _, _, jstate, _, _, _, _, error, _, result_bytes, _ = job
        if op == "ack":
            if jstate in ("succeeded_unfetched", "failed"):
                self.state.upsert_job(job_uuid, lease_uuid, jstate + "_acked", acked=1)
                p = job[8]
                if p:
                    try:
                        os.unlink(p)
                    except OSError:
                        pass
            return self._reply(conn, {"state": "ok"})
        # A terminal job row is written BEFORE finally cleanup. Only a free
        # global lease proves that all host cleanup completed. A concurrent
        # different job can conservatively delay recovery, never free it early.
        lease = self.state.lease()
        quiescent = bool(lease and lease[0] == "free")
        resp = {"state": jstate, "quiescent": quiescent}
        if error:
            resp["detail"] = error
            resp["reasonCode"] = "host_capacity" if error == "host headroom below budget" else "compose_execution_failed"
        if jstate == "succeeded_unfetched":
            resp["resultBytes"] = result_bytes
        return self._reply(conn, resp)

    def _handle_fetch(self, conn, msg):
        if set(msg) - {"op", "jobUuid", "leaseUuid"}:
            return self._reply(conn, {"error": "unknown fields"})
        job_uuid = canonical_uuid(msg.get("jobUuid"))
        lease_uuid = canonical_uuid(msg.get("leaseUuid"))
        job = self.state.job(job_uuid)
        if not job or job[1] != lease_uuid:
            return self._reply(conn, {"error": "unknown job"})
        if job[2] != "succeeded_unfetched":
            return self._reply(conn, {"state": job[2]})
        path, size = job[8], job[9]
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        except OSError:
            return self._reply(conn, {"state": "gone"})
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size != size or st.st_size > MAX_OUTPUT_BYTES:
            os.close(fd)
            self.state.upsert_job(job_uuid, lease_uuid, "failed", error="result spool corrupted")
            return self._reply(conn, {"state": "gone"})
        self._reply(conn, {"state": "data", "bytes": size})
        sent = 0
        with os.fdopen(fd, "rb") as fh:
            while True:
                chunk = fh.read(1 << 20)
                if not chunk:
                    break
                sent += len(chunk)
                conn.sendall(chunk)


def acquire_singleton(state_path):
    """ONE supervisor instance owns the lease records: exclusive flock before
    any reconciliation or socket bind (lead v39: fcntl was imported but
    unused). A second daemon exits instead of racing the sqlite state."""
    lock_path = os.path.join(os.path.dirname(state_path) or ".", "supervisor.lock")
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("another supervisor instance holds the lock; refusing to start",
              file=sys.stderr)
        sys.exit(2)
    return fd  # held for the process lifetime


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=CONFIG_PATH)
    ap.add_argument("--spool", default=JOBS)
    ap.add_argument("--results", default=RESULTS)
    ap.add_argument("--state", default=STATE_DB)
    ap.add_argument("--socket", default=SOCKET_PATH)
    ap.add_argument("--stub-renderer", action="store_true",
                    help="LOCAL MECHANISM TEST ONLY: no docker, no mounts.")
    args = ap.parse_args()
    if args.stub_renderer and (args.spool == JOBS or args.socket == SOCKET_PATH
                               or args.state == STATE_DB):
        print("stub renderer refuses the production fixed paths", file=sys.stderr)
        sys.exit(2)
    cfg = Config(args.config)
    os.makedirs(os.path.dirname(args.socket) or "/", exist_ok=True)
    os.makedirs(os.path.dirname(args.state) or "/", exist_ok=True)
    acquire_singleton(args.state)
    sup = Supervisor(cfg, spool=args.spool, results=args.results,
                     state_path=args.state, socket_path=args.socket,
                     stub_renderer=args.stub_renderer)
    print(f"supervisor up: instance={sup.instance} stub={args.stub_renderer}", flush=True)
    sup.serve()


if __name__ == "__main__":
    main()
