// Function requests are inert retained data. This module never invokes a
// function, resolves a URL, selects an execution destination or runs code.
export type LlmReturnedCall = {
  providerCallId: string | null;
  providerItemId?: string;
  name: string;
  arguments: unknown;
  transport: "openai-responses" | "openai-chat" | "claude-messages" | "gemini-native";
};

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function text(v: unknown, label: string): string {
  if (typeof v !== "string" || !v || v.length > 1000) throw new Error("Invalid returned function " + label);
  return v;
}

function args(v: unknown): unknown {
  if (typeof v === "string") {
    if (Buffer.byteLength(v, "utf8") > 2 * 1024 * 1024)
      throw new Error("Returned function arguments exceed byte bound");
    // Preserve the exact provider string, including non-JSON strings. No
    // repair, coercion or evaluation is allowed at a retained-data boundary.
    return v;
  }

  let count = 0,
    bytes = 0;
  function copy(x: unknown, depth: number): unknown {
    if (++count > 50000 || depth > 32) throw new Error("Returned function arguments exceed structural bound");
    if (x === null || typeof x === "boolean") return x;
    if (typeof x === "number") {
      if (!Number.isFinite(x)) throw new Error("Nonfinite returned function argument");
      return x;
    }

    if (typeof x === "string") {
      bytes += Buffer.byteLength(x, "utf8");
      if (bytes > 2 * 1024 * 1024) throw new Error("Returned function arguments exceed byte bound");
      return x;
    }

    if (Array.isArray(x)) return x.map((v) => copy(v, depth + 1));
    if (!record(x)) throw new Error("Returned function arguments are not JSON data");
    const out: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(x)) {
      bytes += Buffer.byteLength(k, "utf8");
      if (bytes > 2 * 1024 * 1024) throw new Error("Returned function arguments exceed byte bound");
      Object.defineProperty(out, k, { value: copy(v, depth + 1), enumerable: true });
    }

    return out;
  }

  const result = copy(v, 0);
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 2 * 1024 * 1024)
    throw new Error("Returned function arguments exceed serialized bound");
  return result;
}

// Call only after the owning adapter verified terminal completion and usage.
// Missing calls mean no function result, not an empty or guessed invocation.
export function returnedLlmCalls(shape: LlmReturnedCall["transport"], raw: unknown): LlmReturnedCall[] {
  if (!record(raw)) throw new Error("Invalid completed LLM envelope");
  let calls: LlmReturnedCall[] = [];
  if (shape === "openai-responses") {
    if (raw.status !== "completed" || !Array.isArray(raw.output)) throw new Error("Unfinished Responses envelope");
    for (const item of raw.output) {
      if (!record(item) || item.type !== "function_call") continue;
      if (item.status !== undefined && item.status !== "completed")
        throw new Error("Unfinished returned function item");
      calls.push({
        transport: shape,
        providerCallId: text(item.call_id, "call id"),
        ...(item.id === undefined ? {} : { providerItemId: text(item.id, "item id") }),
        name: text(item.name, "name"),
        arguments: args(item.arguments),
      });
    }
  } else if (shape === "claude-messages") {
    if (!["end_turn", "stop_sequence", "tool_use"].includes(String(raw.stop_reason)) || !Array.isArray(raw.content))
      throw new Error("Unfinished Messages envelope");
    for (const item of raw.content) {
      if (!record(item) || item.type !== "tool_use") continue;
      calls.push({
        transport: shape,
        providerCallId: text(item.id, "call id"),
        name: text(item.name, "name"),
        arguments: args(item.input),
      });
    }
  } else if (shape === "gemini-native") {
    if (!Array.isArray(raw.candidates) || raw.candidates.length !== 1) throw new Error("Ambiguous native candidates");
    const candidate = raw.candidates[0];
    if (
      !record(candidate) ||
      candidate.finishReason !== "STOP" ||
      !record(candidate.content) ||
      !Array.isArray(candidate.content.parts)
    )
      throw new Error("Unfinished native candidate");
    for (const part of candidate.content.parts) {
      if (!record(part) || part.functionCall === undefined) continue;
      const call = part.functionCall;
      if (!record(call) || !record(call.args)) throw new Error("Invalid native function object arguments");
      calls.push({
        transport: shape,
        providerCallId: call.id === undefined ? null : text(call.id, "call id"),
        name: text(call.name, "name"),
        arguments: args(call.args),
      });
    }
  } else {
    const choices = Array.isArray(raw.choices) ? raw.choices : [],
      choice = choices[0];
    if (
      !record(choice) ||
      !["stop", "tool_calls", "function_call"].includes(String(choice.finish_reason)) ||
      !record(choice.message)
    )
      throw new Error("Unfinished Chat envelope");
    const message = choice.message;
    if (message.tool_calls !== undefined) {
      if (!Array.isArray(message.tool_calls)) throw new Error("Invalid returned function list");
      for (const item of message.tool_calls) {
        if (!record(item) || item.type !== "function" || !record(item.function))
          throw new Error("Invalid returned function item");
        calls.push({
          transport: shape,
          providerCallId: text(item.id, "call id"),
          name: text(item.function.name, "name"),
          arguments: args(item.function.arguments),
        });
      }
    }

    if (message.function_call !== undefined) {
      if (calls.length || !record(message.function_call)) throw new Error("Ambiguous returned function fields");
      calls.push({
        transport: shape,
        providerCallId: null,
        name: text(message.function_call.name, "name"),
        arguments: args(message.function_call.arguments),
      });
    }
  }

  if (calls.length > 1000 || Buffer.byteLength(JSON.stringify(calls), "utf8") > 2 * 1024 * 1024)
    throw new Error("Returned function collection exceeds bound");
  const ids = new Set<string>();
  for (const call of calls) {
    if (call.providerCallId) {
      if (ids.has(call.providerCallId)) throw new Error("Duplicate returned function id");
      ids.add(call.providerCallId);
    }
  }

  return calls;
}

// Validate the adapter-to-executor boundary again before durable publication.
// Unknown fields are not retained, and argument strings remain verbatim data.
export function validateReturnedLlmCalls(raw: unknown): LlmReturnedCall[] {
  if (!Array.isArray(raw) || raw.length > 1000) throw new Error("Invalid returned function collection");
  const calls = raw.map((call) => {
    if (
      !record(call) ||
      !["openai-responses", "openai-chat", "claude-messages", "gemini-native"].includes(String(call.transport))
    )
      throw new Error("Invalid returned function transport");
    return {
      transport: call.transport as LlmReturnedCall["transport"],
      providerCallId: call.providerCallId === null ? null : text(call.providerCallId, "call id"),
      ...(call.providerItemId === undefined ? {} : { providerItemId: text(call.providerItemId, "item id") }),
      name: text(call.name, "name"),
      arguments: args(call.arguments),
    };
  });
  const ids = new Set<string>();
  for (const call of calls) {
    if (call.providerCallId) {
      if (ids.has(call.providerCallId)) throw new Error("Duplicate returned function id");
      ids.add(call.providerCallId);
    }
  }

  if (Buffer.byteLength(JSON.stringify(calls), "utf8") > 2 * 1024 * 1024)
    throw new Error("Returned function collection exceeds bound");
  return calls;
}

export function hasCompletedLlmPayload(receipt: unknown): boolean {
  if (!record(receipt) || receipt.providerTerminalState !== "success") return false;
  if (typeof receipt.text === "string" && receipt.text.trim()) return true;
  return Array.isArray(receipt.functionCalls) && validateReturnedLlmCalls(receipt.functionCalls).length > 0;
}

export { args as boundedLlmJson };
