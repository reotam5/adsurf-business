// Provider registry: built-in providers registered at module load. Execution
// code resolves the provider for a catalog model via providerFor (provider.ts);
// it never imports a provider implementation directly.
import { registerProvider } from "./provider.js";
import { kieProvider } from "./kie.js";

registerProvider(kieProvider);

export { providerFor, studioRunsEnabled } from "./provider.js";
export type { GenerationProvider, LlmUsage, ProviderDownload, ProviderTaskPayload } from "./provider.js";
