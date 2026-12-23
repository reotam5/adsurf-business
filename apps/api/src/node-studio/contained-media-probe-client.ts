// Dormant adapter factory. Registration requires independent worker/container/
// peer/socket/resource qualification. No env auto-discovery or fallback.
// MUST be called via inspectMediaBytes: that wrapper owns the150s total
// deadline + process byte/admission budget. Standalone inspect only has idle
// timeout and caller signal; it is not a bounded public probe entrypoint.
import net from "node:net";
import { randomUUID } from "node:crypto";
import { ProbeUnavailable, ProbeContentRejected, type ContainedMediaProbe } from "./media-metadata.js";

export function containedMediaProbeClient(socketPath: string): ContainedMediaProbe {
  if (!socketPath.startsWith("/") || socketPath.includes("..")) throw new Error("absolute owned socket required");
  const inspectStream: NonNullable<ContainedMediaProbe["inspectFile"]> = async (input) => {
    input.signal.throwIfAborted();
    const socket = net.createConnection(socketPath);
    const abort = () => socket.destroy(new Error("probe cancelled"));
    input.signal.addEventListener("abort", abort, { once: true });
    socket.setTimeout(10_000, () => socket.destroy(new Error("probe idle timeout")));
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
      });
      // format:'svg' routes SVG bytes onto the contained admission path;
      // 'pdf'/'pptx' route documents to the contained page counter. The
      // worker still parses the bytes and rejects a mismatched hint.
      const head = Buffer.from(
        JSON.stringify({
          op: "probe",
          version: 1,
          requestId: randomUUID(),
          kind: input.expectedKind,
          byteLength: input.byteLength,
          sha256: input.sha256,
          ...(input.formatHint ? { format: input.formatHint } : {}),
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
        if (sent > input.byteLength) throw new Error("probe stream grew");
        await write(chunk);
      }

      if (sent !== input.byteLength) throw new Error("probe stream short");
      // The wrapper owns the 150s total deadline. A silent contained parser
      // can legitimately exceed the upload-idle timeout; do not abort at 10s.
      socket.setTimeout(0);
      let data = Buffer.alloc(0),
        length: number | null = null;
      for await (const chunk of socket) {
        data = Buffer.concat([data, chunk as Buffer]);
        if (data.length > 4100) throw new Error("probe report cap");
        if (length === null && data.length >= 4) {
          length = data.readUInt32BE(0);
          if (length < 1 || length > 4096) throw new Error("probe report length");
        }

        if (length !== null && data.length >= length + 4) {
          if (data.length !== length + 4) throw new Error("extra report bytes");
          const reply = JSON.parse(data.subarray(4).toString("utf8"));
          if (reply && typeof reply === "object" && "error" in reply) {
            if (Object.keys(reply).length !== 1) throw new ProbeUnavailable("invalid broker error");
            if (reply.error === "content_rejected") throw new ProbeContentRejected("contained worker rejected content");
            throw new ProbeUnavailable("broker unavailable");
          }

          return reply;
        }
      }

      throw new Error("torn probe report");
    } finally {
      input.signal.removeEventListener("abort", abort);
      socket.destroy();
    }
  };
  return {
    implementation: "ffprobe-contained",
    revision: "v3",
    inspectFile: inspectStream,
    inspect: (input) =>
      inspectStream({
        ...input,
        chunks: (async function* () {
          for (let p = 0; p < input.bytes.length; p += 65536) yield input.bytes.subarray(p, p + 65536);
        })(),
      }),
  };
}
