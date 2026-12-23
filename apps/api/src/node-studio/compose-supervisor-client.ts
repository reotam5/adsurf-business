// API-side contained supervisor transport. No local codec fallback.
import net from "node:net";
import { composeWorkspaceError } from "./compose-workspace.js";
import { open, rm, stat } from "node:fs/promises";
import {
  encodeMessage,
  validateSubmitDescriptor,
  validateJobQuery,
  SUPERVISOR_LIMITS,
  type SubmitDescriptor,
  type SupervisorState,
} from "./compose-supervisor-protocol.js";

export function supervisorSocketFromEnv(): string | null {
  const p = process.env.STUDIO_COMPOSE_SUPERVISOR_SOCKET;
  return p && p.startsWith("/") && !p.includes("..") ? p : null;
}

export class SupervisorNotAdmittedError extends Error {}

export class SupervisorUnknownError extends Error {
  constructor(op: string, cause: string) {
    super(`supervisor ${op} outcome UNKNOWN: ${cause}; reconcile via status() with the same job/lease`);
    this.name = "SupervisorUnknownError";
  }
}

export type ClientDeadlines = {
  connectMs?: number; // default 10s
  idleMs?: number; // per-read idle, default 120s
  totalMs?: number; // whole operation; defaults: submit 660s, fetch 600s, query 30s
};

type InputFile = { slot: number; path: string }; // server-owned UUID temp paths

// One persistent reader per connection (lead v37 finding): a single async
// iterator + carry buffer, so coalesced header+payload packets and successive
// replies never lose buffered bytes. The 16KiB cap applies to the DECLARED
// header length only, never to payload bytes riding in the same chunk.
class WireReader {
  private it: AsyncGenerator<Buffer<ArrayBufferLike>>;

  private pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  constructor(sock: net.Socket) {
    this.it = (async function* () {
      for await (const c of sock) yield c as Buffer<ArrayBufferLike>;
    })();
  }

  private async fill(need: number): Promise<void> {
    while (this.pending.length < need) {
      const { value, done } = await this.it.next();
      if (done) throw new Error("supervisor closed connection mid-reply");
      this.pending = Buffer.concat([this.pending, value]);
    }
  }

  async readHead(): Promise<SupervisorState> {
    await this.fill(4);
    const n = this.pending.readUInt32BE(0);
    if (n > SUPERVISOR_LIMITS.maxHeaderBytes) throw new Error("supervisor reply exceeds cap");
    await this.fill(4 + n);
    const head = this.pending.subarray(4, 4 + n);
    this.pending = this.pending.subarray(4 + n); // payload bytes survive
    try {
      return JSON.parse(head.toString("utf8"));
    } catch {
      throw new Error("supervisor reply is not JSON");
    }
  }

  async readPayloadTo(want: number, write: (b: Buffer) => Promise<void>): Promise<number> {
    let got = 0;
    while (got < want) {
      await this.fill(Math.min(1, want - got));
      const take = this.pending.subarray(0, Math.min(this.pending.length, want - got));
      got += take.length;
      await write(take as Buffer);
      this.pending = this.pending.subarray(take.length);
    }

    return got;
  }
}

export class ComposeSupervisorClient {
  constructor(
    private socketPath: string,
    private deadlines: ClientDeadlines = {},
  ) {}

  private connect(): Promise<net.Socket> {
    const ms = this.deadlines.connectMs ?? 10_000;
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.socketPath);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new SupervisorUnknownError("connect", `no connection after ${ms}ms`));
      }, ms);
      sock.setTimeout(this.deadlines.idleMs ?? 120_000);
      sock.once("connect", () => {
        clearTimeout(timer);
        resolve(sock);
      });
      sock.once("error", (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          e.code === "ENOENT" || e.code === "ECONNREFUSED"
            ? new SupervisorNotAdmittedError(`supervisor not connected: ${e.code}`)
            : new SupervisorUnknownError("connect", e.message),
        );
      });
      sock.on("timeout", () => {
        sock.destroy(new SupervisorUnknownError("read", `idle ${this.deadlines.idleMs ?? 120_000}ms`));
      });
    });
  }

  private async withTotal<T>(
    op: string,
    ms: number,
    run: (bind: (socket: net.Socket) => void) => Promise<T>,
  ): Promise<T> {
    let timer: NodeJS.Timeout;
    let socket: net.Socket | undefined;
    let expired = false;
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => {
        expired = true;
        socket?.destroy(new SupervisorUnknownError(op, "total deadline"));
        rej(new SupervisorUnknownError(op, `total deadline ${ms}ms exceeded`));
      }, ms);
    });
    try {
      return await Promise.race([
        run((sock) => {
          socket = sock;
          if (expired) sock.destroy();
        }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }

  private async query(op: "status" | "ack", jobUuid: string, leaseUuid: string): Promise<SupervisorState> {
    const q = validateJobQuery({ op, jobUuid, leaseUuid });
    return this.withTotal(op, this.deadlines.totalMs ?? 30_000, async (bind) => {
      const sock = await this.connect();
      bind(sock);
      try {
        const reader = new WireReader(sock);
        sock.write(encodeMessage({ op, ...q }));
        return await reader.readHead();
      } finally {
        sock.destroy();
      }
    });
  }

  // Submit a job and stream its inputs over ONE persistent reader (ready ->
  // accepted on the same connection). Declared byte counts are verified
  // against actual file sizes and actual streamed bytes; a mismatch aborts.
  async submit(desc: SubmitDescriptor, inputs: InputFile[]): Promise<SupervisorState> {
    let d: SubmitDescriptor;
    const bySlot = new Map(inputs.map((i) => [i.slot, i.path]));
    try {
      d = validateSubmitDescriptor(desc);
      for (const i of d.inputs) {
        const p = bySlot.get(i.slot);
        if (!p) throw new Error(`missing input file for slot ${i.slot}`);
        const st = await stat(p);
        if (st.size !== i.bytes) throw new Error(`input slot ${i.slot} size changed since declaration`);
      }
    } catch (e) {
      throw new SupervisorNotAdmittedError(`local admission validation: ${String(e)}`);
    }

    return this.withTotal("submit", this.deadlines.totalMs ?? 660_000, async (bind) => {
      const sock = await this.connect();
      bind(sock);
      try {
        const reader = new WireReader(sock);
        sock.write(encodeMessage(d));
        const first = await reader.readHead();
        if ("error" in first) return first;
        if (first.state !== "ready") return first; // busy | stuck | rejected | replay state
        for (const i of d.inputs) {
          const p = bySlot.get(i.slot)!;
          const fh = await open(p, "r");
          try {
            const stream = fh.createReadStream();
            let sent = 0;
            for await (const chunk of stream) {
              sent += (chunk as Buffer).length;
              if (sent > i.bytes) throw new Error(`input slot ${i.slot} grew during streaming`);
              if (!sock.write(chunk))
                await new Promise<void>((res, rej) => {
                  sock.once("drain", res);
                  sock.once("error", rej);
                });
            }

            if (sent !== i.bytes) throw new Error(`input slot ${i.slot} short: ${sent} != ${i.bytes}`);
          } finally {
            await fh.close();
          }
        }

        return await reader.readHead(); // accepted | rejected
      } finally {
        sock.destroy();
      }
    });
  }

  async status(jobUuid: string, leaseUuid: string): Promise<SupervisorState> {
    return this.query("status", jobUuid, leaseUuid);
  }

  // Fetch the validated result bytes into a caller-owned path. Writes to a
  // temp sibling then renames; a short/torn read never leaves a partial file.
  async fetch(jobUuid: string, leaseUuid: string, destPath: string): Promise<{ bytes: number } | SupervisorState> {
    const q = validateJobQuery({ op: "fetch", jobUuid, leaseUuid });
    return this.withTotal("fetch", this.deadlines.totalMs ?? 600_000, async (bind) => {
      const sock = await this.connect();
      bind(sock);
      try {
        const reader = new WireReader(sock);
        sock.write(encodeMessage({ op: "fetch", ...q }));
        const head = await reader.readHead();
        if (!("state" in head) || (head as any).state !== "data") return head;
        const want = (head as { bytes: number }).bytes;
        if (!Number.isSafeInteger(want) || want < 1 || want > SUPERVISOR_LIMITS.maxOutputBytes)
          throw new Error("result exceeds cap");
        const tmp = destPath + ".fetch-tmp";
        const fh = await open(tmp, "w", 0o600).catch(composeWorkspaceError);
        let got = 0;
        try {
          got = await reader.readPayloadTo(want, async (b) => {
            await fh.write(b).catch(composeWorkspaceError);
          });
          await fh.sync().catch(composeWorkspaceError);
        } finally {
          await fh.close();
        }

        if (got !== want) {
          await rm(tmp, { force: true });
          throw new SupervisorUnknownError("fetch", `short result read: ${got} != ${want}`);
        }

        const { rename } = await import("node:fs/promises");
        await rename(tmp, destPath).catch(composeWorkspaceError);
        return { bytes: got };
      } finally {
        sock.destroy();
      }
    });
  }

  // Acknowledge durable consumption; the supervisor drops its spool copy.
  // Sent ONLY after the fenced finalize committed (INTEGRATION.md); unknown
  // acknowledgements are never retried by the client.
  async ack(jobUuid: string, leaseUuid: string): Promise<SupervisorState> {
    return this.query("ack", jobUuid, leaseUuid);
  }
}
