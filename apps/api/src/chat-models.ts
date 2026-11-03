// Provider capabilities are explicit; UI IDs never silently select another model.
export const CHAT_MODELS = [
  { id: "deepseek-v4-1-flash", providerId: "deepseek-v4-1-flash", label: "DeepSeek V4.1 Flash", agents: false, files: false, endpoint: "https://api.kie.ai/openai/v1" },
  { id: "gpt-6.1-terra", providerId: "gpt-6-1-terra", label: "GPT-6.1 Terra", agents: true, files: true, endpoint: "https://api.kie.ai/codex/v1" },
  { id: "gpt-6.1-sol", providerId: "gpt-6-1-sol", label: "GPT-6.1 Sol", agents: true, files: true, endpoint: "https://api.kie.ai/codex/v1" },
  { id: "gpt-6-sol", providerId: "gpt-6-sol", label: "GPT-6 Sol", agents: true, files: true, endpoint: "https://api.kie.ai/codex/v1" },
  { id: "gpt-6-luna", providerId: "gpt-6-luna", label: "GPT-6 Luna", agents: true, files: true, endpoint: "https://api.kie.ai/codex/v1" },
] as const;
export function chatModel(id: string) { return CHAT_MODELS.find(m => m.id === id); }
