import { buildNativeFunctionBody } from "./kie-gemini-native.js";
import { ProviderCompletedNonpublishable } from "./provider.js";
import { nativeFunctionRoute } from "../../llm-native-functions.js";
import { assertLlmMediaMappable } from "./kie.js";
// LOCAL VERIFICATION ONLY - in-process mock for the Kie provider slot.
//
// Registered by providers/registry.ts ONLY when ALL of:
//   1. STUDIO_MOCK_PROVIDER_LOCAL=1 (explicit local opt-in; same precedent as
//      STUDIO_STRIPE_MOCK_LOCAL, c951d4e), AND
//   2. NODE_ENV === "development" (positive local-environment check; staging
//      and production builds can never register this provider).
// While the mock is registered the real Kie provider is NOT registered, so no
// paid provider network path exists for node runs at all.
//
// Purpose (user direction 2026-11-05: mock providers before paid tests):
// exercise the FULL app flow - quote -> authorize -> dispatch -> poll ->
// settle -> creator reward ledger - with zero spend. Deterministic and
// stateless: task state derives from the taskId timestamp, so the API and
// worker containers agree without shared memory.
//
// Behavior knobs carried on the taskId (set from prompt markers at create):
//   prompt contains [mock-fail]          -> terminal state "fail" (refund path)
//   prompt contains [mock-unknown-usage] -> success, usage unknown (pending_usage)
import { randomUUID } from "node:crypto";
import { mockCapabilityRequest } from "./mock-capability-transport.js";
import { mockOutputKind, mockFixtureUrls, mockFixtureDownload, type MockOutputKind } from "./mock-output-fixtures.js";
import { llmCreditsForUsage as kieLlmCreditsForUsage, parseLlmUsage } from "./kie.js";
import { chatModel, llmUsesTools, type LlmRunSettings } from "../../chat-models.js";
import type { GenerationProvider, LlmMediaInput, ProviderDownload, ProviderTaskPayload } from "./provider.js";

// Fixed KNOWN usage for task models: exact settle, ceil(6/5) = 2 app credits.
const MOCK_TASK_CREDITS = 6;
const SUCCESS_AFTER_MS = 3000;

// Real 512x512 PNG generated locally for this mock: passes media inspection and
// stores as a normal generated asset; the quadrant pattern is visually obvious.
const MOCK_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAgAAAAIACAIAAAB7GkOtAAAQh0lEQVR42u3ZgaktOQxEQYcy+Sc5DsLIYE4NG0B9Wepm71u/z+fz+ZLfMgKfz+drF8B69j9+/mO/8fM3/S6An9/4+RWAF+BXAMbPrwC8AL8CMH5+BeAF+BWA8fMrAC/ArwCMn18BeAF+BWD8/ArAC/Bbf+PndwFegN/6Gz+/C/AC/Nbf+PldgBfgt/7Gz+8CvAC/9Td+fhfgBfitv/HzuwAbxG/9rQ+/C7BB/Nbf+vC7ABvEb/2tD78LsEH81t/68LsAG8Rv/a0PvwuwQfzWn5/fBfDzW39+fhfAz2/9+fldAD+/9efndwH8/Nafn98F8PNbf35+F8DPb/z8CsAL8CsA4+dXAF6AXwEYP78C8AL8CsD4+RWAF+BXAMbPrwC8AL8CMH5+BeAF+BWA8fMrAC/Ab/2Nn98FeAF+62/8/C7AC/Bbf+PndwFegN/6Gz+/C/AC/Nbf+PldgBfgt/7Wh98F2CB+6299+F2ADeK3/taH3wXYIH7rb334XYAN4rf+1offBdggfutvffhdAD+/9efndwH8/Nafn98F8PNbf35+F8DPb/35+V0AP7/15+d3Afz81p9fAXgBfn7j51cAXoBfARg/vwLwAvwKwPj5FYAX4FcAxs+vALwAvwIwfn4F4AX4FYDx8ysAL8Bv/Y2f3wV4AX7rb/z8LsAL8Ft/4+d3AV6A3/obP78L8AL81t/4+V2AF+C3/sbP7wJsEL/1tz78LsAG8Vt/68N/+5/g8/l8vtanAHw+ny9eAP4fjN9PQMbP728AXoBfARg/vwLwAvwKwPj5FYAX4FcAxs+vALwAvwIwfn4F4AX4FYDx87sAL8Bv/Y2f3wV4AX7rb/z8LsAL8Ft/4+d3AV6A3/obP78L8AL81t/4+V2ADeK3/taH3wXYIH7rb334XYAN4rf+1offBdggfutvffhdgA3it/7Wh98F2CB+6299+F0AP7/15+d3Afz81p+f3wXw81t/fn4XwM9v/fn5XQA/v/Xn53cB/PzWn18BeAF+BWD8/ArAC/ArAOPnVwBegF8BGD+/AvAC/ArA+PkVgBfgVwDGz68AvAC/AjB+fgXgBfitv/HzuwAvwG/9jZ/fBXgBfutv/PwuwAvwW3/j53cBXoDf+hs/vwvwAvzW3/j5XYAN4rf+1offBdggfutvffhdgA3it/7Wh98F2CB+6299+F2ADeK3/taH3wXYIH7rz8/vAvj5rT8/vwvg57f+/PwugJ/f+vPzuwB+fuvPz+8C+PmtPz+/C+DnN35+BeAF+BWA8fMrAC/ArwCMn18BeAF+BWD8/ArAC/ArAOPnVwBegF8BGD+/AvAC/ArA+PldgBfgt/7Gz+8CvAC/9Td+fhfgBfitv/HzuwAvwG/9jZ/fBXgBfutv/PwuwAbxW3/rw+8CbBC/9bc+/C7ABvFbf+vD7wJsEL/1tz78o/8En8/n87U+BeDz+XzxAvD/YPx+AjJ+fn8D8AL8CsD4+RWAF+BXAMbPrwC8AL8CMH5+BeAF+BWA8fMrAC/ArwCMn98FeAF+62/8/C7AC/Bbf+PndwFegN/6Gz+/C/AC/Nbf+PldgBfgt/7Gz+8CbBC/9bc+/C7ABvFbf+vD7wJsEL/1tz78LsAG8Vt/68PvAmwQv/W3PvwuwAbxW3/rw+8C+PmtPz+/C+Dnt/78/C6An9/68/O7AH5+68/P7wL4+a0/P78L4Oe3/vwKwAvwKwDj51cAXoBfARg/vwLwAvwKwPj5FYAX4FcAxs+vALwAvwIwfn4F4AX4FYDx8ysAL8Bv/Y2f3wV4AX7rb/z8LsAL8Ft/4+d3AV6A3/obP78L8AL81t/4+V2AF+C3/sbP7wJsEL/1tz78LsAG8Vt/68PvAmwQv/W3PvwuwAbxW3/rw+8CbBC/9bc+/C7ABvFbf35+F8DPb/35+V0AP7/15+d3Afz81p+f3wXw81t/fn4XwM9v/fn5XQA/v/HzKwAvwK8AjJ9fAXgBfgVg/PwKwAvwKwDj51cAXoBfARg/vwLwAvwKwPj5FYAX4FcAxs/vArwAv/U3fn4X4AX4rb/x87sAL8Bv/Y2f3wV4AX7rb/z8LsAL8Ft/4+d3ATaI3/pbH34XYIP4rb/14XcBNojf+lsffhdgg/itv/XhH/0n+Hw+n6/1KQCfz+eLF4D/B+P3E5Dx8/sbgBfgVwDGz68AvAC/AjB+fgXgBfgVgPHzKwAvwK8AjJ9fAXgBfgVg/PwuwAvwW3/j53cBXoDf+hs/vwvwAvzW3/j5XYAX4Lf+xs/vArwAv/U3fn4XYIP4rb/14XcBNojf+lsffhdgg/itv/XhdwE2iN/6Wx9+F2CD+K2/9eF3ATaI3/pbH34XwM9v/fn5XQA/v/Xn53cB/PzWn5/fBfDzW39+fhfAz2/9+fldAD+/9edXAF6AXwEYP78C8AL8CsD4+RWAF+BXAMbPrwC8AL8CMH5+BeAF+BWA8fMrAC/ArwCMn18BeAF+62/8/C7AC/Bbf+PndwFegN/6Gz+/C/AC/Nbf+PldgBfgt/7Gz+8CvAC/9Td+fhdgg/itv/XhdwE2iN/6Wx9+F2CD+K2/9eF3ATaI3/pbH34XYIP4rb/14XcBNojf+vPzuwB+fuvPz+8C+PmtPz+/C+Dnt/78/C6An9/68/O7AH5+68/P7wL4+Y2fXwF4AX4FYPz8CsAL8CsA4+dXAF6AXwEYP78C8AL8CsD4+RWAF+BXAMbPrwC8AL8CMH5+F+AF+K2/8fO7AC/Ab/2Nn98FeAF+62/8/C7AC/Bbf+PndwFegN/6Gz+/C7BB/Nbf+vC7ABvEb/2tD78LsEH81t/68LsAG8Rv/a0P/+g/wefz+XytTwH4fD5fvQD8Txh/1/89+/Hzn3wCiJ9fAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAgPIrAAHKrwAEKL8CEKD8CkCA8isAAcqvAAQovwIQoPwKQIDyKwAByq8A+PkVAD+/AuDnVwD8/AqAn18B8PMrAH5+BcDPrwD4+RUAP78C4OdXAPz8AohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAApRfAQhQfgUgQPkVgADlVwAClF8BCFB+BSBA+RWAAOVXAAKUXwEIUH4FIED5FQA/vwLg51cA/PwKgJ9fAfDzKwB+fgXAz68A+PkVAD+/AuDnVwD8/AqAXwEIIH5+AcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEKD8CkAA8SsAAcqvAAQovwIQoPy3C8Dn8/l8rU8B+Hw+X70A/ATB7ycgP0Hw+xuAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADiVwAClF8BCFB+BSBA+RWAAOVXAAKUXwEIUH4FIED5FYAA5VcAApRfAQhQfgUgQPkVAD+/AuDnVwD8/AqAn18B8PMrAH5+BcDPrwD4+RUAP78C4OdXAPz8CoBfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAApRfAQhQfgUgQPkVgADlVwAClF8BCFB+BSBA+RWAAOVXAAKUXwEIUH4FIED5FYAA5VcA/PwKgJ9fAfDzKwB+fgXAz68A+PkVAD+/AuDnVwD8/AqAn18B8PMrAH5+AcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcqvAAQovwIQoPwKQIDyKwAByq8ABCi/AhCg/JMF4PP5fL7WpwB8Pp+vXgB+guD3E5CfIPj9DUAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHKrwAEKL8CEKD8CkCA8isAAcqvAAQovwIQoPwKQIDyKwAByq8ABCi/AhCg/AqAn18B8PMrAH5+BcDPrwD4+RUAP78C4OdXAPz8CoCfXwHw8ysAfn4FwK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwAByq8ABCi/AhCg/ApAgPIrAAHKrwAEKL8CEKD8CkCA8isAAcqvAAQovwIQoPwKQIDyKwB+fgXAz68A+PkVAD+/AuDnVwD8/AqAn18B8PMrAH5+BcDPrwD4+RUAP78A4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA5VcAApRfAQhQfgUgQPkVgADlVwAClF8BCFD+yQLw+Xw+X+tTAD6fz1cvAD9B8PsJyE8Q/P4GIID4FYAA4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOVXAAKUXwEIUH4FIED5FYAA5VcAApRfAQhQfgUgQPkVgADlVwAClF8BCFB+BcDPrwD4+RUAP78C4OdXAPz8CoCfXwHw8ysAfn4FwM+vAPj5FQA/vwLgVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADiVwACiF8BCCB+BSCA+BWAAOJXAAKIXwEIIH4FIID4FYAA4lcAAohfAQggfgUggPgVgADlVwAClF8BCFB+BSBA+RWAAOVXAAKUXwEIUH4FIED5FYAA5VcAApRfAQhQfgUgQPkVAD+/AuDnVwD8/AqAn18B8PMrAH5+BcDPrwD4+RUAP78C4OdXAPz8CoCfXwDxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQADxKwABxK8ABBC/AhBA/ApAAPErAAHErwAEEL8CEED8CkAA8SsAAcSvAAQQvwIQQPwKQIDyKwAByq8ABCi/AhCg/ApAgPIrAAHKrwAEKP/AtwFwlp3vZq366AAAAABJRU5ErkJggg==";

type MockMode = "ok" | "fail" | "unknown-usage";

function parseTask(taskId: string): { startedAt: number; mode: MockMode; outputKind: MockOutputKind | null } {
  const m =
    /^mock-(\d+)-[0-9a-f]{8}(?:-(fail|unknown-usage))?(?:-fixture-(png|jpeg|webp|gif|svg|active-svg|video|audio|multi-image|mixed))?$/.exec(
      taskId,
    );
  return {
    startedAt: m ? Number(m[1]) : 0,
    mode: (m?.[2] as MockMode) ?? "ok",
    outputKind: (m?.[3] as MockOutputKind) ?? null,
  };
}

class MockProviderRefused extends Error {}

export const mockKieProvider: GenerationProvider = {
  requestCapability: mockCapabilityRequest,
  id: "kie", // occupies the kie registry slot only under the registry.ts local gate
  async createTask(body: ProviderTaskPayload): Promise<string> {
    // Local verification evidence: record the exact media URLs the real
    // dispatch resolved for each role (count + full first URL per field).
    const urlFields = Object.entries(body.input ?? {})
      .filter(
        ([, v]) =>
          (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && /^[a-z]+:\/\//.test(x))) ||
          (typeof v === "string" && /^[a-z]+:\/\//.test(v)),
      )
      .map(([k, v]) => (Array.isArray(v) ? `${k}=${(v as string[]).length}x${(v as string[])[0]}` : `${k}=1x${v}`));
    console.log(
      `MOCK_TASK_CALL model=${body.model} urls=${urlFields.join("|")} input=${JSON.stringify(body.input ?? {}).slice(0, 1500)}`,
    );
    const prompt = [body.input?.prompt, body.input?.text, body.input?.lyrics, body.input?.style, body.input?.title]
      .filter((value): value is string => typeof value === "string")
      .join("\n");
    const suffix = prompt.includes("[mock-fail]")
      ? "-fail"
      : prompt.includes("[mock-unknown-usage]")
        ? "-unknown-usage"
        : "";
    // Promptless utility bodies cannot carry synthetic prompt markers. Their
    // documented output kind selects the fixture without changing paid wire.
    const promptlessKinds: Record<string, MockOutputKind> = {
      "topaz/image-upscale": "png",
      "topaz/video-upscale": "video",
      "volcengine/video-to-video-lip-sync": "video",
    };
    const outputKind = mockOutputKind(body.input ?? {}) ?? promptlessKinds[body.model];
    if (process.env.STUDIO_MOCK_CAPTURE_PAYLOAD === "1") console.log(`MOCK_FULL_TASK_PAYLOAD ${JSON.stringify(body)}`);
    return `mock-${Date.now()}-${randomUUID().slice(0, 8)}${suffix}${outputKind ? `-fixture-${outputKind}` : ""}`;
  },
  async pollTask(taskId: string): Promise<any> {
    const { startedAt, mode, outputKind } = parseTask(taskId);
    if (Date.now() - startedAt < SUCCESS_AFTER_MS) return { state: "waiting" };
    if (mode === "fail") return { state: "fail", failMsg: "mock provider failure (local verification)" };
    return {
      state: "success",
      // Unknown-usage mode omits the field entirely: creditsConsumed() -> null,
      // settlement goes pending_usage (never a guessed bill).
      ...(mode === "unknown-usage" ? {} : { creditsConsumed: MOCK_TASK_CREDITS }),
      resultJson: JSON.stringify({
        resultUrls: outputKind ? mockFixtureUrls(taskId, outputKind) : [`mock://output/${taskId}/0.png`],
      }),
    };
  },
  taskState(raw: any): string {
    return String(raw?.state ?? "").toLowerCase();
  },
  creditsConsumed(raw: any): number | null {
    const v = raw?.creditsConsumed;
    if (v === undefined || v === null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  },
  outputUrls(raw: any): string[] {
    const result = typeof raw?.resultJson === "string" ? JSON.parse(raw.resultJson) : (raw?.resultJson ?? {});
    return Array.isArray(result?.resultUrls) ? result.resultUrls.filter((u: unknown) => typeof u === "string") : [];
  },
  async downloadOutput(_rawUrl: string): Promise<ProviderDownload> {
    const fixture = mockFixtureDownload(_rawUrl);
    if (fixture) return fixture;
    return { bytes: Buffer.from(MOCK_PNG_B64, "base64"), contentType: "image/png" };
  },
  async chatCompletion(modelId: string, prompt: string, media?: LlmMediaInput[], settings?: LlmRunSettings) {
    if (prompt.includes("[mock-refuse]")) throw new MockProviderRefused("mock provider definitely refused");
    const def = chatModel(modelId);
    if (!def) throw new Error("Unknown LLM route");
    assertLlmMediaMappable(def.shape, media);
    // Local verification evidence: record the media-input shape the real
    // dispatch resolved (per-kind counts + URL schemes only; signed URLs
    // redacted). Kinds prove the typed-media adapter path, not images-only.
    console.log(
      `MOCK_LLM_CALL media=${media?.length ?? 0} kinds=${(media ?? []).map((m) => m.kind).join(",")} schemes=${(media ?? []).map((m) => m.url.split(":")[0]).join(",")} first=${(media ?? [])[0]?.url ?? ""}`,
    );
    // Local verification knob (mock only, registry-gated): widen the dispatch
    // window so kill-mid-dispatch proofs (API restart / worker crash) can land
    // inside the call. Capped; zero by default.
    const delayMs = Math.min(Math.max(Number(process.env.STUDIO_MOCK_LLM_DELAY_MS ?? 0) || 0, 0), 60_000);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    // Registry-settlement aware deterministic result: provider-credits models
    // (claude) return the provider-rendered charge; token-rates models return
    // token usage only. Settings are accepted and logged, never acted on.
    const providerCredits = llmUsesTools(settings)
      ? prompt.includes("[mock-no-tool-total]")
        ? null
        : prompt.includes("[mock-zero-tool-total]")
          ? 0
          : 0.25
      : chatModel(modelId)?.settlement.kind === "provider-credits"
        ? 0.01
        : null;
    console.log(`MOCK_LLM_SETTINGS ${JSON.stringify(settings ?? {})}`);
    const nativeFixture = nativeFunctionRoute(modelId, settings)
      ? buildNativeFunctionBody(modelId, prompt, {
          declarations: settings!.wire!.nativeFunctionDeclarations as unknown[],
          media: media?.map((m) => ({ url: m.url, mimeType: m.mimeType ?? "" })),
        })
      : undefined;
    const nativeMediaProof = nativeFixture
      ? {
          media: (media ?? []).map((m) => ({ kind: m.kind, mimeType: m.mimeType, urlScheme: new URL(m.url).protocol })),
          wireMimeTypes: (nativeFixture.body.contents[0].parts as any[])
            .filter((p) => p.file_data)
            .map((p) => p.file_data.mime_type),
        }
      : undefined;
    if (nativeFunctionRoute(modelId, settings) && prompt.includes("[mock-native-truncated]"))
      throw new ProviderCompletedNonpublishable("gemini_native_MAX_TOKENS", "", null, providerCredits, {
        partialText: "Synthetic private partial",
        nativeUsage: { promptTokenCount: 5, candidatesTokenCount: 9, thinkingTokenCount: 3, totalTokenCount: 17 },
        privateThoughtSignatures: ["qa-private-native-signature"],
        nativeMediaProof,
      });
    if (nativeFunctionRoute(modelId, settings) && prompt.includes("[mock-native-text-only]"))
      return {
        text: "Synthetic native text only",
        usage: null,
        providerCredits,
        privateEvidence: {
          nativeUsage: { promptTokenCount: 5, candidatesTokenCount: 9, thinkingTokenCount: 3, totalTokenCount: 17 },
          privateThoughtSignatures: ["qa-private-native-signature"],
          nativeMediaProof,
        },
      };
    if (nativeFunctionRoute(modelId, settings) && prompt.includes("[mock-function-calls]"))
      return {
        text: prompt.includes("[mock-calls-with-text]") ? "Synthetic accompanying text" : "",
        functionCalls: [
          {
            transport: "gemini-native",
            providerCallId: "qa-native-call-1",
            name: "weather",
            arguments: { city: "Vancouver", units: "celsius" },
          },
        ],
        usage: null,
        providerCredits,
        privateEvidence: {
          nativeUsage: { promptTokenCount: 5, candidatesTokenCount: 9, thinkingTokenCount: 3, totalTokenCount: 17 },
          privateThoughtSignatures: ["qa-private-native-signature"],
          nativeMediaProof,
        },
      };
    if (
      Array.isArray(settings?.wire?.tools) &&
      settings.wire.tools.length &&
      chatModel(modelId)?.shape === "claude-messages" &&
      prompt.includes("[mock-function-calls]")
    )
      return {
        text: prompt.includes("[mock-calls-with-text]") ? "Synthetic accompanying text" : "",
        functionCalls: [
          {
            transport: "claude-messages",
            providerCallId: "qa-claude-call-1",
            name: "weather",
            arguments: { city: "Vancouver", units: "celsius" },
          },
        ],
        usage: { inputTokens: 128, outputTokens: 32, cachedInputTokens: 0 },
        providerCredits,
      };
    if (
      Array.isArray(settings?.wire?.tools) &&
      settings.wire.tools.length &&
      chatModel(modelId)?.shape === "openai-responses" &&
      prompt.includes("[mock-function-calls]")
    )
      return {
        text: prompt.includes("[mock-calls-with-text]") ? "Synthetic accompanying text" : "",
        functionCalls: [
          {
            transport: "openai-responses",
            providerCallId: "qa-call-1",
            name: "weather",
            arguments: ' { "city": "Vancouver", "units": "celsius" } ',
          },
        ],
        usage: { inputTokens: 128, outputTokens: 32, cachedInputTokens: 0 },
        providerCredits,
      };
    return {
      text: settings?.wire?.response_format
        ? JSON.stringify({ response: "Synthetic structured answer", items: [1, 2] })
        : `[mock] ${prompt.slice(0, 200)}`,
      ...(settings?.wire?.include_thoughts === true
        ? { thoughtSummary: "Synthetic provider summary: compared the supplied fixtures before returning the answer." }
        : {}),
      usage: { inputTokens: 128, outputTokens: 32, cachedInputTokens: 0 },
      providerCredits,
    };
  },
  // Token billing reuses Kie's exact published-rate logic - no duplicated math.
  llmCreditsForUsage: (providerId, usage) => kieLlmCreditsForUsage(providerId, usage),
  parseLlmUsage,
  llmRateSource: (modelId) => chatModel(modelId)?.provenance.owner,
  isRejection: (error) => error instanceof MockProviderRefused, // only explicit refusal fixture; no network
};
