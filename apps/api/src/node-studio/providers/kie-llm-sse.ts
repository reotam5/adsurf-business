// Server-sent-events consumption for Kie LLM streaming calls.
// Registry-gated: chat-models.ts sets `sse: true` only where the model's own
// docs.kie.ai page documents the stream. One generic bounded frame parser plus
// one assembler per documented wire shape (LlmApiShape); no model-id branching.
//
// Docs verified 2026-11-09/10:
//  - openai-responses (deepseek-v4-1-flash page): stream DEFAULTS true. Events
//    response.output_text.delta / response.reasoning_summary_text.delta /
//    response.function_call_arguments.delta; terminal response.completed whose
//    payload carries the full response object (status, output, usage,
//    credits_consumed), or response.failed / response.incomplete on failure.
//  - openai-chat (gemini family pages): stream default false; chunks carry
//    choices[].delta.content (+ optional reasoning_content), the final chunk
//    carries finish_reason, then a chunk with usage + credits_consumed, then
//    "data: [DONE]".
//  - claude-messages (claude pages): events message_start, content_block_start,
//    content_block_delta (text_delta), message_delta (delta.stop_reason +
//    usage), message_stop. tool_use blocks stream as input_json_delta and end
//    with stop_reason tool_use. Completed blocks remain inert retained data.
//
// Semantics preserved from the buffered path (kie.ts):
//  - Only a documented terminal event yields data. A connection that ends
//    first (the ~120s idle cutoff this fixes, or any other drop) throws
//    SseTransportLost: outcome unknown -> recovery_required, never publish,
//    never bill, never auto-resend.
//  - A mid-stream provider error envelope throws SseProviderEnvelope; the
//    caller classifies it through the same checkLlmEnvelope rules
//    (definite refusal codes -> KieRejected, 5xx/malformed -> unknown).
//  - First terminal event wins; the socket is cancelled immediately after,
//    so anything the provider sends later is ignored (once-only assembly).

export type LlmSseShape = "openai-chat" | "openai-responses" | "claude-messages";

export class SseTransportLost extends Error {} // no terminal event: outcome unknown

export class SseFrameTooLarge extends Error {} // bounded-framing guard tripped

export class SseProviderEnvelope extends Error {
  envelope: unknown;

  constructor(envelope: unknown) {
    super("provider error envelope inside stream");
    this.envelope = envelope;
  }
}

// Bounds: one buffered event and the whole stream. A publishable LLM answer is
// kilobytes; these caps only trip on hostile or broken streams.
const SSE_MAX_EVENT_BYTES = 8 * 1024 * 1024;
const SSE_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
// Stall guard: with stream:true the provider sends deltas/heartbeats while it
// works, so a long silence means a half-dead connection. Reset per frame.
const SSE_IDLE_MS_DEFAULT = 300_000;

type SseEvent = { event: string; data: string };

export async function* readSseEvents(body: ReadableStream<Uint8Array>, idleMs: number): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  // TextDecoder in stream mode: a multibyte UTF-8 sequence split across TCP
  // chunks reassembles exactly instead of producing replacement chars.
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let totalBytes = 0;
  let evName = "";
  let dataLines: string[] = [];
  let evBytes = 0;
  const flush = (): SseEvent | null => {
    if (!dataLines.length) {
      evName = "";
      return null;
    }

    const ev = { event: evName, data: dataLines.join("\n") };
    evName = "";
    dataLines = [];
    evBytes = 0;
    return ev;
  };
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stall = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SseTransportLost("LLM stream stalled (no frames)")), idleMs);
      });
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await Promise.race([reader.read(), stall]).finally(() => clearTimeout(timer));
      } catch (err) {
        // Caller-initiated abort (outer budget) propagates as-is; a stall
        // guard trip is already an SseTransportLost. Anything else here is an
        // abrupt connection loss (undici surfaces it as a TypeError) before a
        // terminal event: the outcome is unknown, so normalize it.
        if ((err as Error)?.name === "AbortError" || err instanceof SseTransportLost) throw err;
        throw new SseTransportLost("LLM stream connection lost before a terminal event");
      }

      if (read.done) {
        // WHATWG SSE contract: once the end of the stream is reached, any
        // pending data is DISCARDED - an event without its terminating blank
        // line is never dispatched (a held partial codepoint included). This
        // is the safe direction here: a truncated would-be terminal frame
        // cannot masquerade as a terminal event, so the assembler's
        // terminal-event requirement throws SseTransportLost and the outcome
        // stays unknown (no publish, no bill).
        return;
      }

      // done === false narrows the union: value is Uint8Array, never undefined.
      const value = read.value;
      totalBytes += value.byteLength;
      if (totalBytes > SSE_MAX_TOTAL_BYTES) throw new SseFrameTooLarge("LLM stream exceeded the total byte bound");
      buf += decoder.decode(value, { stream: true });
      // The per-event bound must also cover a line that never terminates:
      // without this, an endless no-newline stream would grow buf to the 64MB
      // total cap instead of tripping the 8MB event bound.
      if (buf.length > SSE_MAX_EVENT_BYTES) throw new SseFrameTooLarge("LLM stream line exceeded the byte bound");
      for (;;) {
        const idx = buf.search(/\r?\n/);
        if (idx < 0) break;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + (buf[idx] === "\r" ? 2 : 1));
        if (line === "") {
          const ev = flush();
          if (ev) yield ev;
          continue;
        }

        if (line.startsWith(":")) continue; // heartbeat comment: liveness only
        if (line.startsWith("data:")) {
          const d = line.slice(5).replace(/^ /, "");
          dataLines.push(d);
          evBytes += d.length;
        } else if (line.startsWith("event:")) evName = line.slice(6).replace(/^ /, "");

        // id:/retry: fields are advisory for reconnecting consumers; ignored.
        if (evBytes > SSE_MAX_EVENT_BYTES) throw new SseFrameTooLarge("LLM stream event exceeded the byte bound");
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* socket already gone */
    }

    reader.releaseLock();
  }
}

export function parseEventJson(data: string): any {
  try {
    return JSON.parse(data);
  } catch {
    throw new SseTransportLost("LLM stream carried an undecipherable frame");
  }
}

// Kie documents HTTP-200 error envelopes (grok owner page; applies to every
// chat shape). Inside a stream such an envelope arrives as its own event:
// an object with code/error/msg and none of the shape fields.
export function maybeEnvelope(obj: any): void {
  if (!obj || typeof obj !== "object") return;
  if (obj.type !== undefined || obj.response !== undefined || obj.choices !== undefined || obj.delta !== undefined)
    return;
  const code =
    typeof obj.code === "number"
      ? obj.code
      : typeof obj.code === "string" && /^\d{3}$/.test(obj.code)
        ? Number(obj.code)
        : undefined;
  if (obj.error || (code !== undefined && code !== 200)) throw new SseProviderEnvelope(obj);
}

// openai-responses: content/usage come ONLY from the terminal event (deltas
// are liveness). The docs' completed example shows the response object as the
// event payload while the prose names data.response.output - accept both,
// require a real status string either way.
async function assembleResponses(body: ReadableStream<Uint8Array>, idleMs: number): Promise<any> {
  for await (const ev of readSseEvents(body, idleMs)) {
    const obj = parseEventJson(ev.data);
    maybeEnvelope(obj);
    const type = typeof obj?.type === "string" ? obj.type : ev.event;
    if (type === "response.completed" || type === "response.failed" || type === "response.incomplete") {
      const final = obj.response && typeof obj.response === "object" ? obj.response : obj;
      if (!final || typeof final !== "object" || typeof final.status !== "string" || !Array.isArray(final.output))
        throw new SseTransportLost("terminal stream event carried no response object");
      return final; // first terminal wins; generator finally cancels the socket
    }
  }

  throw new SseTransportLost("LLM stream ended before a terminal event");
}

// openai-chat: concatenate choices[0].delta.content; finish_reason and usage
// (+ credits_consumed) arrive on the documented final chunk(s); [DONE] ends.
// A stream that ends without finish_reason assembles finish_reason null ->
// the caller's existing check treats it as an unverifiable terminal state
// (unknown outcome), matching the buffered path.
async function assembleChat(body: ReadableStream<Uint8Array>, idleMs: number): Promise<any> {
  let text = "";
  let thoughtSummary = "";
  let finish: unknown;
  let usage: unknown;
  let credits: unknown;
  let sawDone = false;
  const calls = new Map<number, { id?: string; type?: string; function: { name: string; arguments: string } }>();
  let legacyCall: { name: string; arguments: string } | undefined;
  for await (const ev of readSseEvents(body, idleMs)) {
    if (ev.data.trim() === "[DONE]") {
      sawDone = true;
      break;
    }

    const obj = parseEventJson(ev.data);
    maybeEnvelope(obj);
    const choice = obj?.choices?.[0];
    if (typeof choice?.delta?.content === "string") text += choice.delta.content;
    const delta = choice?.delta;
    if (delta?.tool_calls !== undefined) {
      if (!Array.isArray(delta.tool_calls)) throw new SseTransportLost("Invalid streamed function list");
      for (const part of delta.tool_calls) {
        if (!Number.isSafeInteger(part?.index) || part.index < 0 || part.index > 999)
          throw new SseTransportLost("Invalid streamed function index");
        const call = calls.get(part.index) ?? { function: { name: "", arguments: "" } };
        if (part.id !== undefined) {
          if (typeof part.id !== "string" || (call.id !== undefined && call.id !== part.id))
            throw new SseTransportLost("Conflicting streamed function id");
          call.id = part.id;
        }

        if (part.type !== undefined) {
          if (part.type !== "function") throw new SseTransportLost("Unknown streamed function type");
          call.type = part.type;
        }

        if (part.function !== undefined) {
          if (!part.function || typeof part.function !== "object")
            throw new SseTransportLost("Invalid streamed function fields");
          for (const key of ["name", "arguments"] as const)
            if (part.function[key] !== undefined) {
              if (typeof part.function[key] !== "string")
                throw new SseTransportLost("Invalid streamed function fragment");
              call.function[key] += part.function[key];
            }
        }

        calls.set(part.index, call);
      }
    }

    if (delta?.function_call !== undefined) {
      if (!delta.function_call || typeof delta.function_call !== "object")
        throw new SseTransportLost("Invalid legacy function fragment");
      legacyCall ??= { name: "", arguments: "" };
      for (const key of ["name", "arguments"] as const)
        if (delta.function_call[key] !== undefined) {
          if (typeof delta.function_call[key] !== "string")
            throw new SseTransportLost("Invalid legacy function fragment");
          legacyCall[key] += delta.function_call[key];
        }
    }

    if (typeof choice?.delta?.reasoning_content === "string") thoughtSummary += choice.delta.reasoning_content;
    if (choice?.finish_reason !== undefined && choice?.finish_reason !== null) finish = choice.finish_reason;
    if (obj?.usage && typeof obj.usage === "object") usage = obj.usage;
    if (typeof obj?.credits_consumed === "number") credits = obj.credits_consumed;
  }

  if (!sawDone) throw new SseTransportLost("LLM stream ended before [DONE]");
  return {
    choices: [
      {
        message: {
          content: text,
          ...(thoughtSummary ? { reasoning_content: thoughtSummary } : {}),
          ...(calls.size ? { tool_calls: [...calls].sort(([a], [b]) => a - b).map(([, call]) => call) } : {}),
          ...(legacyCall ? { function_call: legacyCall } : {}),
        },
        finish_reason: finish ?? null,
      },
    ],
    usage,
    ...(typeof credits === "number" ? { credits_consumed: credits } : {}),
  };
}

// claude-messages: text_delta blocks accumulate; message_start usage (input,
// cache_read) merges with message_delta usage (output) so the caller's strict
// parseLlmUsage sees the same combined shape as the buffered response.
// stop_reason comes from message_delta; message_stop terminates. tool_use
// streams contribute no text. Completed tool blocks are retained separately;
// the owning adapter decides whether explicit tools were requested.
// NOTE for qualification: whether Kie claude streams carry credits_consumed
// (message_start/message_delta) is not confirmed in the fetched docs. Absent
// -> providerCredits null -> pending_usage (fail-safe, never a derived guess).
async function assembleClaude(body: ReadableStream<Uint8Array>, idleMs: number): Promise<any> {
  let text = "";
  let stop: unknown;
  let usage: Record<string, unknown> | undefined;
  let credits: unknown;
  const tools = new Map<number, { block: any; fragments: string; closed: boolean }>();
  for await (const ev of readSseEvents(body, idleMs)) {
    const obj = parseEventJson(ev.data);
    maybeEnvelope(obj);
    const type = typeof obj?.type === "string" ? obj.type : ev.event;
    if (type === "message_start") {
      if (obj?.message?.usage && typeof obj.message.usage === "object") usage = { ...obj.message.usage };
      if (typeof obj?.message?.credits_consumed === "number") credits = obj.message.credits_consumed;
    } else if (type === "content_block_start" && obj?.content_block?.type === "tool_use") {
      if (!Number.isSafeInteger(obj.index) || obj.index < 0 || obj.index > 999 || tools.has(obj.index))
        throw new SseTransportLost("Invalid streamed tool block index");
      tools.set(obj.index, { block: { ...obj.content_block }, fragments: "", closed: false });
    } else if (type === "content_block_delta") {
      const d = obj?.delta;
      if (d?.type === "text_delta" && typeof d.text === "string") text += d.text;
      if (d?.type === "input_json_delta") {
        const tool = tools.get(obj.index);
        if (!tool || tool.closed || typeof d.partial_json !== "string")
          throw new SseTransportLost("Unbound streamed tool argument fragment");
        tool.fragments += d.partial_json;
        if (tool.fragments.length > 2 * 1024 * 1024) throw new SseFrameTooLarge("Streamed tool arguments exceed bound");
      }
    } else if (type === "content_block_stop" && tools.has(obj.index)) {
      const tool = tools.get(obj.index)!;
      if (tool.closed) throw new SseTransportLost("Repeated streamed tool block close");
      if (tool.fragments) {
        if (tool.block.input && Object.keys(tool.block.input).length)
          throw new SseTransportLost("Ambiguous initial and streamed tool input");
        try {
          tool.block.input = JSON.parse(tool.fragments);
        } catch {
          throw new SseTransportLost("Incomplete streamed tool JSON");
        }
      }

      tool.closed = true;
    } else if (type === "message_delta") {
      if (obj?.delta?.stop_reason !== undefined && obj.delta.stop_reason !== null) stop = obj.delta.stop_reason;
      if (obj?.usage && typeof obj.usage === "object") usage = { ...usage, ...obj.usage };
      if (typeof obj?.credits_consumed === "number") credits = obj.credits_consumed;
    } else if (type === "message_stop") {
      if ([...tools.values()].some((tool) => !tool.closed))
        throw new SseTransportLost("Unfinished streamed tool block");
      return {
        content: [
          ...(text ? [{ type: "text", text }] : []),
          ...[...tools].sort(([a], [b]) => a - b).map(([, tool]) => tool.block),
        ],
        stop_reason: stop ?? null,
        usage,
        ...(typeof credits === "number" ? { credits_consumed: credits } : {}),
      };
    }
    // content_block_start/stop, ping: liveness only.
  }

  throw new SseTransportLost("LLM stream ended before message_stop");
}

// Reads one streaming LLM response to its terminal event and returns the
// assembled final object in exactly the shape the buffered path parses.
// Throws SseTransportLost (unknown outcome) / SseProviderEnvelope (route to
// checkLlmEnvelope) / SseFrameTooLarge (unknown outcome; hostile stream).
export async function readKieLlmSse(response: Response, shape: LlmSseShape, opts?: { idleMs?: number }): Promise<any> {
  if (!response.body) throw new SseTransportLost("LLM stream had no body");
  const idleMs = opts?.idleMs ?? SSE_IDLE_MS_DEFAULT;
  if (shape === "openai-responses") return assembleResponses(response.body, idleMs);
  if (shape === "claude-messages") return assembleClaude(response.body, idleMs);
  return assembleChat(response.body, idleMs);
}
