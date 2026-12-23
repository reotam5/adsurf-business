// Isolated development mock transport. Full provider envelopes are returned to
// the SAME normalizer as real transport. No network or credential lookup.
import { randomUUID } from "node:crypto";
import type { CapabilityHttpRoute } from "../capability-transport.js";
import { mockOutputKind, mockFixtureUrls, type MockOutputKind } from "./mock-output-fixtures.js";
type Recipe = {
  version: 1;
  started: number;
  nonce: string;
  kind: MockOutputKind;
  state: "ok" | "fail" | "unknown-usage" | "malformed" | "double-json";
  variant:
    | "common"
    | "common-two-images"
    | "suno"
    | "suno-sparse"
    | "veo-nested"
    | "veo-nested-multi"
    | "veo1080"
    | "veo4k"
    | "veoextend"
    | "seedance-lastframe";
};

function text(input: Record<string, unknown>): string {
  return [input.prompt, input.text, input.lyrics, input.style, input.title]
    .filter((v): v is string => typeof v === "string")
    .join("\n");
}

function task(recipe: Recipe): string {
  return "mockv2-" + Buffer.from(JSON.stringify(recipe)).toString("base64url");
}

function parse(id: unknown): Recipe {
  if (typeof id !== "string" || id.length > 1000 || !id.startsWith("mockv2-"))
    throw new Error("Unknown isolated mock task ID");
  let r: Recipe;
  try {
    r = JSON.parse(Buffer.from(id.slice(7), "base64url").toString("utf8"));
  } catch {
    throw new Error("Malformed isolated mock task ID");
  }

  if (
    r.version !== 1 ||
    !Number.isFinite(r.started) ||
    typeof r.nonce !== "string" ||
    !["png", "jpeg", "webp", "gif", "svg", "active-svg", "video", "audio", "multi-image", "mixed"].includes(r.kind) ||
    !["ok", "fail", "unknown-usage", "malformed", "double-json"].includes(r.state) ||
    ![
      "common",
      "common-two-images",
      "suno",
      "suno-sparse",
      "veo-nested",
      "veo-nested-multi",
      "veo1080",
      "veo4k",
      "veoextend",
      "seedance-lastframe",
    ].includes(r.variant)
  )
    throw new Error("Invalid isolated mock recipe");
  return r;
}

function complete(id: string, r: Recipe): unknown {
  if (Date.now() - r.started < 100)
    return { code: 200, msg: "success", data: { taskId: id, state: "waiting", resultJson: null } };
  if (r.state === "fail")
    return {
      code: 200,
      msg: "success",
      data: {
        taskId: id,
        state: "fail",
        failCode: "400",
        failMsg: "isolated fixture failure",
        resultJson: "",
        creditsConsumed: 0,
      },
    };
  const urls =
    r.variant === "common-two-images" ? mockFixtureUrls(id, "multi-image").slice(0, 2) : mockFixtureUrls(id, r.kind);
  if (r.variant === "seedance-lastframe")
    return {
      code: 200,
      msg: "success",
      data: {
        taskId: id,
        state: "success",
        creditsConsumed: 6,
        resultJson: JSON.stringify({ resultUrls: urls, lastFrameUrl: mockFixtureUrls(id + "-last", "jpeg") }),
      },
    };
  if (r.variant === "veo-nested" || r.variant === "veo-nested-multi") {
    const count = r.variant === "veo-nested-multi" ? 2 : 1;
    const high = Array.from({ length: count }, (_, i) => mockFixtureUrls(id + `-high-${i}`, "video")[0]);
    const original = Array.from({ length: count }, (_, i) => mockFixtureUrls(id + `-origin-${i}`, "video")[0]);
    return {
      code: 200,
      msg: "success",
      data: {
        taskId: id,
        state: "success",
        creditsConsumed: 6,
        resultJson: JSON.stringify({ data: { result_urls: high, origin_urls: original } }),
      },
    };
  }

  if (r.variant === "suno-sparse") {
    const audio = mockFixtureUrls(id, "audio")[0],
      cover = mockFixtureUrls(id, "png")[0];
    return {
      code: 200,
      msg: "success",
      data: {
        taskId: id,
        state: "success",
        creditsConsumed: 6,
        response: {
          data: [
            {
              id: "private-clip-0",
              audio_url: audio,
              title: "First clip",
              tags: "qa",
              prompt: "Synthetic",
              model_name: "QA",
              createTime: 0,
              duration: 2,
            },
            {
              id: "private-clip-1",
              audio_url: mockFixtureUrls(id + "-second", "audio")[0],
              stream_audio_url: audio,
              image_url: cover,
              title: "Second clip",
              tags: "qa",
              prompt: "Synthetic",
              model_name: "QA",
              createTime: 1,
              duration: 2,
            },
          ],
        },
      },
    };
  }

  if (r.variant === "suno")
    return {
      code: 200,
      msg: "success",
      data: {
        taskId: id,
        state: "success",
        ...(r.state === "unknown-usage" ? {} : { creditsConsumed: 6 }),
        response: {
          data: mockFixtureUrls(id, "audio").map((url, i) => ({
            id: `qa_clip_${i}`,
            audio_url: url,
            stream_audio_url: url,
            image_url: mockFixtureUrls(id, "png")[0],
            duration: 2.0,
            title: "QA audio clip",
            tags: "isolated fixture",
          })),
        },
      },
    };
  const result = { resultUrls: urls };
  const resultJson =
    r.state === "malformed"
      ? "{"
      : r.state === "double-json"
        ? JSON.stringify(JSON.stringify(result))
        : JSON.stringify(result);
  return {
    code: 200,
    msg: "success",
    data: { taskId: id, state: "success", ...(r.state === "unknown-usage" ? {} : { creditsConsumed: 6 }), resultJson },
  };
}

export async function mockCapabilityRequest(
  route: CapabilityHttpRoute,
  body: { model: string; input: Record<string, unknown> },
): Promise<unknown> {
  if (process.env.STUDIO_MOCK_PROVIDER_LOCAL !== "1" || process.env.NODE_ENV !== "development")
    throw new Error("Mock capability transport requires isolated development gate");
  if (process.env.STUDIO_MOCK_CAPTURE_PAYLOAD === "1")
    console.log(`MOCK_FULL_CAPABILITY_PAYLOAD ${JSON.stringify({ route, body })}`);
  if (route.path === "/api/v1/omni/audio/create" && route.method === "POST" && route.body === "input") {
    if (body.model !== "gemini-omni-audio") throw new Error("Unexpected mock voice registration model");
    return {
      code: 200,
      msg: "success",
      data: { audioId: "qa_audio_" + randomUUID().replaceAll("-", ""), name: body.input.name ?? "QA voice" },
    };
  }

  if (route.path === "/api/v1/omni/character/create" && route.method === "POST" && route.body === "input") {
    if (body.model !== "gemini-omni-character") throw new Error("Unexpected mock character registration model");
    const id = "qa_character_" + randomUUID().replaceAll("-", "");
    const images = mockFixtureUrls(id, "multi-image");
    return {
      code: 200,
      msg: "success",
      data: {
        characterId: id,
        characterName: body.input.character_name ?? "QA character",
        imageUrl: images[0],
        ...(Array.isArray(body.input.image_urls) && body.input.image_urls.length > 1
          ? { bodyImageUrl: images[1] }
          : {}),
      },
    };
  }

  if (route.path === "/api/v1/jobs/createTask" && route.method === "POST" && route.body === "model-input") {
    if (body.model === "veo/get-1080p-video" || body.model === "veo/get-4k-video") {
      const source = parse(body.input.taskId ?? body.input.task_id);
      const id = task({
        version: 1,
        started: Date.now(),
        nonce: randomUUID().slice(0, 8),
        kind: "video",
        state: "ok",
        variant: "common",
      });
      if (body.model === "veo/get-1080p-video")
        return source.variant === "veo1080"
          ? { code: 200, msg: "success", data: { resultUrl: mockFixtureUrls(id, "video")[0] } }
          : { code: 200, msg: "success", data: { taskId: id } };
      const raw =
        source.variant === "veo4k"
          ? {
              code: 422,
              msg: "The video has been generated successfully",
              data: {
                taskId: id,
                resultUrls: mockFixtureUrls(id, "video"),
                imageUrls: mockFixtureUrls(id, "png"),
                creditsConsumed: 6,
              },
            }
          : {
              code: 422,
              msg: "4k is processing. It should be ready in 5-10 minutes.",
              data: { taskId: id, resultUrls: null, imageUrls: null },
            };
      const { assertCapabilityEnvelope } = await import("../capability-envelope.js");
      const { KIE_CAPABILITY_ENVELOPE_POLICIES } = await import("./capability-http.js");
      assertCapabilityEnvelope(route, body, 200, raw, KIE_CAPABILITY_ENVELOPE_POLICIES);
      return raw;
    }

    const prompt = text(body.input);
    const format = typeof body.input.output_format === "string" ? body.input.output_format : null;
    const envKind = process.env.STUDIO_MOCK_CAPABILITY_OUTPUT;
    if (
      envKind &&
      !["png", "jpeg", "webp", "gif", "svg", "active-svg", "video", "audio", "multi-image", "mixed"].includes(envKind)
    )
      throw new Error("Invalid explicit mock capability output environment");
    // A prompt-free operation (e.g. upscale) cannot carry fixture markers.
    // Use its explicit declared primary media type, never a generic PNG fallback.
    const { DECLARATIVE_OPERATIONS, VEO_RETRIEVAL_OPERATIONS } = await import("../declarative-operation-contracts.js");
    const declaredPrimary = [...DECLARATIVE_OPERATIONS, ...VEO_RETRIEVAL_OPERATIONS]
      .find((o) => o.id === body.model)
      ?.contract.outputs?.filter((o) => o.primary && o.kind !== "structured" && o.kind !== "text");
    const operationKind = declaredPrimary?.length === 1 && declaredPrimary[0].kind === "video" ? "video" : undefined;
    const kind =
      mockOutputKind(body.input) ??
      (envKind as MockOutputKind | undefined) ??
      (format && ["png", "jpeg", "webp", "gif", "svg"].includes(format) ? (format as MockOutputKind) : null) ??
      operationKind;
    if (!kind)
      throw new Error(
        "V2 isolated QA requires explicit [mock-output:kind] marker or supported output_format; never fabricate PNG for audio/video",
      );
    const variant = prompt.includes("[mock-response:two-images]")
      ? "common-two-images"
      : prompt.includes("[mock-response:seedance-lastframe]")
        ? "seedance-lastframe"
        : prompt.includes("[mock-response:veo-nested-multi]")
          ? "veo-nested-multi"
          : prompt.includes("[mock-response:veo-nested]")
            ? "veo-nested"
            : prompt.includes("[mock-response:suno-sparse]")
              ? "suno-sparse"
              : prompt.includes("[mock-response:suno]")
                ? "suno"
                : prompt.includes("[mock-response:veo1080]")
                  ? "veo1080"
                  : prompt.includes("[mock-response:veo4k]")
                    ? "veo4k"
                    : prompt.includes("[mock-response:veoextend]")
                      ? "veoextend"
                      : "common";
    const state = prompt.includes("[mock-fail]")
      ? "fail"
      : prompt.includes("[mock-unknown-usage]")
        ? "unknown-usage"
        : prompt.includes("[mock-malformed-json]")
          ? "malformed"
          : prompt.includes("[mock-double-json]")
            ? "double-json"
            : "ok";
    const id = task({ version: 1, started: Date.now(), nonce: randomUUID().slice(0, 8), kind, state, variant });
    if (prompt.includes("[mock-immediate]")) {
      const urls = mockFixtureUrls(id, kind);
      if (variant === "veo1080") return { code: 200, msg: "success", data: { resultUrl: urls[0] } };
      if (variant === "veo4k")
        return { code: 200, msg: "success", data: { taskId: id, resultUrls: urls, imageUrls: [] } };
      throw new Error("Immediate recipe requires exact source-qualified response variant");
    }

    return { code: 200, msg: "success", data: { taskId: id } };
  }

  if (route.path === "/api/v1/jobs/recordInfo" && route.method === "GET") {
    const id = body.input.taskId;
    const recipe = parse(id);
    return complete(id as string, recipe);
  }

  throw new Error("Unsupported isolated capability mock route; no real transport fallback");
}
