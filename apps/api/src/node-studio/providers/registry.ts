// Provider registry: built-in providers registered at module load. Execution
// code resolves the provider for a catalog model via providerFor (provider.ts);
// it never imports a provider implementation directly.
import { registerProvider } from "./provider.js";
import { kieProvider } from "./kie.js";
import { mockKieProvider } from "./mock.js";

// LOCAL VERIFICATION GATE (fail closed): the in-process mock occupies the kie
// slot ONLY on an explicit local-development opt-in - STUDIO_MOCK_PROVIDER_LOCAL=1
// AND NODE_ENV === "development". Staging and production always register the real
// provider. While the mock is registered the real Kie provider is not, so no paid
// provider network path exists for node runs.
const useMockProvider = process.env.STUDIO_MOCK_PROVIDER_LOCAL === "1" && process.env.NODE_ENV === "development";

registerProvider(useMockProvider ? mockKieProvider : kieProvider);

export { providerFor, studioRunsEnabled } from "./provider.js";

export type { GenerationProvider, LlmUsage, ProviderDownload, ProviderTaskPayload } from "./provider.js";
