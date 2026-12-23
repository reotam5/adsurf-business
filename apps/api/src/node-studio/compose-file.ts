// Server-owned compose result only. No caller path or whole-file buffer.
import { open, type FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { MEDIA_PROBE_LIMITS } from "./media-metadata.js";
export type ComposeFile = {
  byteLength: number;
  sha256: string;
  chunks(signal: AbortSignal): AsyncGenerator<Buffer>;
  assertUnchanged(): Promise<void>;
  close(): Promise<void>;
};

export async function openComposeFile(path: string, signal: AbortSignal): Promise<ComposeFile> {
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const initial = await fh.stat({ bigint: true });
    if (
      !initial.isFile() ||
      initial.nlink !== 1n ||
      initial.uid !== BigInt(process.getuid!()) ||
      initial.size < 1n ||
      initial.size > BigInt(MEDIA_PROBE_LIMITS.maxBytes)
    )
      throw Error("invalid compose result file");
    const byteLength = Number(initial.size);
    const assertUnchanged = async () => {
      const now = await fh.stat({ bigint: true });
      if (
        now.dev !== initial.dev ||
        now.ino !== initial.ino ||
        now.size !== initial.size ||
        now.mtimeNs !== initial.mtimeNs ||
        now.ctimeNs !== initial.ctimeNs ||
        now.nlink !== 1n
      )
        throw Error("compose result changed");
    };
    async function* read(signal: AbortSignal): AsyncGenerator<Buffer> {
      await assertUnchanged();
      let offset = 0;
      while (offset < byteLength) {
        signal.throwIfAborted();
        const b = Buffer.allocUnsafe(Math.min(65536, byteLength - offset));
        const { bytesRead } = await fh.read(b, 0, b.length, offset);
        if (!bytesRead) throw Error("short compose result");
        offset += bytesRead;
        yield b.subarray(0, bytesRead);
      }

      await assertUnchanged();
    }

    const hash = createHash("sha256");
    for await (const chunk of read(signal)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    return {
      byteLength,
      sha256,
      assertUnchanged,
      close: () => fh.close(),
      async *chunks(signal) {
        const hash = createHash("sha256");
        for await (const b of read(signal)) {
          hash.update(b);
          yield b;
        }

        if (hash.digest("hex") !== sha256) throw Error("compose result digest changed");
      },
    };
  } catch (e) {
    await fh.close();
    throw e;
  }
}
