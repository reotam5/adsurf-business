// Dormant adapter factory for the contained media converter. Same socket and
// broker as the contained probe; the broker branches on op="convert". Reply
// is a bounded JSON report followed by exactly byteLength output bytes.
// Standalone use is not a bounded public entrypoint: callers must go through
// convertMediaBytes, which owns the per-target deadline + admission budget.
import net from "node:net";
import { randomUUID } from "node:crypto";
import { ConvertContentRejected, CONVERT_LIMITS, type ContainedMediaConverter } from "./media-convert.js";

export function containedMediaConverterClient(socketPath: string): ContainedMediaConverter {
  if (!socketPath.startsWith("/") || socketPath.includes("..")) throw new Error("absolute owned socket required");
  const convertFile: ContainedMediaConverter["convertFile"] = async (input) => {
    input.signal.throwIfAborted();
    const socket = net.createConnection(socketPath);
    const abort = () => socket.destroy(new Error("convert cancelled"));
    input.signal.addEventListener("abort", abort, { once: true });
    socket.setTimeout(10_000, () => socket.destroy(new Error("convert idle timeout")));
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
      });
      const head = Buffer.from(
        JSON.stringify({
          op: "convert",
          version: 1,
          requestId: randomUUID(),
          kind: input.kind,
          target: input.target,
          byteLength: input.byteLength,
          sha256: input.sha256,
        }),
      );
      const len = Buffer.alloc(4);
      len.writeUInt32BE(head.length);
      const write = (bytes: Buffer) =>
        new Promise<void>((resolve, reject) => {
          socket.write(bytes, (error) => (error ? reject(error) : resolve()));
        });
      await write(Buffer.concat([len, head]));
      let sent = 0;
      for await (const chunk of input.chunks) {
        input.signal.throwIfAborted();
        sent += chunk.length;
        if (sent > input.byteLength) throw new Error("convert stream grew");
        await write(chunk);
      }

      if (sent !== input.byteLength) throw new Error("convert stream short");
      // Long contained transcodes are legitimately silent; the caller's signal
      // owns the overall deadline, not the idle timeout.
      socket.setTimeout(0);
      let data = Buffer.alloc(0),
        length: number | null = null,
        report: Record<string, unknown> | null = null,
        need: number | null = null,
        body = Buffer.alloc(0);
      for await (const chunk of socket) {
        data = Buffer.concat([data, chunk as Buffer]);
        if (report === null) {
          if (length === null && data.length >= 4) {
            length = data.readUInt32BE(0);
            if (length < 1 || length > 4096) throw new Error("convert report length");
          }

          if (length === null && data.length > 4100) throw new Error("convert report cap");
          if (length !== null && data.length >= length + 4) {
            report = JSON.parse(data.subarray(4, 4 + length).toString("utf8"));
            if (report && typeof report === "object" && "error" in report) {
              if (Object.keys(report).length !== 1) throw new Error("invalid broker error");
              if (report.error === "content_rejected")
                throw new ConvertContentRejected("contained worker rejected content");
              throw new Error("broker unavailable");
            }

            need = (report as { byteLength?: unknown }).byteLength as number;
            if (
              typeof need !== "number" ||
              !Number.isSafeInteger(need) ||
              need < 1 ||
              need > CONVERT_LIMITS.maxOutputBytes
            )
              throw new Error("convert body length");
            body = data.subarray(4 + length);
          }
        } else {
          body = Buffer.concat([body, chunk as Buffer]);
        }

        if (report !== null && need !== null) {
          if (body.length > need) throw new Error("convert body overflow");
          if (body.length === need) {
            report.bytes = body;
            return report;
          }
        }
      }

      throw new Error("torn convert report");
    } finally {
      input.signal.removeEventListener("abort", abort);
      socket.destroy();
    }
  };
  return { implementation: "ffmpeg-contained", revision: "v2", convertFile };
}
