// Exact owner pages rechecked 2026-11-13: tools/input_schema and tool_use/input_json_delta SSE.
// Fable5 explicitly excludes function calls, even though obsolete examples contain tools.
export const CLAUDE_FUNCTION_MODELS:readonly string[]=["claude-haiku-4-5", "claude-haiku-5-5", "claude-opus-4-5", "claude-opus-4-6", "claude-opus-4-7", "claude-opus-4-8", "claude-opus-5", "claude-opus-5-5", "claude-sonnet-4-5", "claude-sonnet-4-6", "claude-sonnet-5", "claude-sonnet-5-5"];
export type LlmOrdinaryControl={key:string;field:string;type:"boolean"|"number"|"string"|"json";label:string;jsonRoot?:"object"|"array"|"any";sourceUrl:string};
export const LLM_ORDINARY_CONTROLS:Record<string,LlmOrdinaryControl[]>={
  "deepseek-v4-1-flash": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/deepseek-v4-1-flash"},
    {"key":"toolChoice","field":"tool_choice","type":"json","jsonRoot":"any","label":"関数の選択 (JSON)","sourceUrl":"https://docs.kie.ai/market/deepseek-v4-1-flash"},
    {
      "key": "instructions",
      "field": "instructions",
      "type": "string",
      "label": "システム指示",
      "sourceUrl": "https://docs.kie.ai/market/deepseek-v4-1-flash.md"
    },
    {
      "key": "thinkingConfig",
      "field": "thinking",
      "type": "json",
      "label": "思考設定 (JSON)",
      "sourceUrl": "https://docs.kie.ai/market/deepseek-v4-1-flash.md"
    },
    {
      "key": "llmTextFormat",
      "field": "text",
      "type": "json",
      "label": "出力形式 (JSON)",
      "sourceUrl": "https://docs.kie.ai/market/deepseek-v4-1-flash.md"
    }
  ],
  "kimi-k3": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/kimi/kimi-k3"},
    {"key":"toolChoice","field":"tool_choice","type":"json","jsonRoot":"any","label":"関数の選択 (JSON)","sourceUrl":"https://docs.kie.ai/market/kimi/kimi-k3"},
    {
      "key": "instructions",
      "field": "instructions",
      "type": "string",
      "label": "システム指示",
      "sourceUrl": "https://docs.kie.ai/market/kimi/kimi-k3.md"
    },
    {
      "key": "llmTextFormat",
      "field": "text",
      "type": "json",
      "label": "出力形式 (JSON)",
      "sourceUrl": "https://docs.kie.ai/market/kimi/kimi-k3.md"
    }
  ],
  "kimi-k3-1-pro": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/kimi/kimi-k3-1-pro"},
    {"key":"toolChoice","field":"tool_choice","type":"json","jsonRoot":"any","label":"関数の選択 (JSON)","sourceUrl":"https://docs.kie.ai/market/kimi/kimi-k3-1-pro"},
    {
      "key": "instructions",
      "field": "instructions",
      "type": "string",
      "label": "システム指示",
      "sourceUrl": "https://docs.kie.ai/market/kimi/kimi-k3-1-pro.md"
    },
    {
      "key": "llmTextFormat",
      "field": "text",
      "type": "json",
      "label": "出力形式 (JSON)",
      "sourceUrl": "https://docs.kie.ai/market/kimi/kimi-k3-1-pro.md"
    }
  ],
  "gpt-5-2": [{"key":"webSearch","field":"tools","type":"boolean","label":"Web検索を使う","sourceUrl":"https://docs.kie.ai/market/chat/gpt-5-2"}],
  "gemini-3-pro": [
    {"key":"googleSearch","field":"tools","type":"boolean","label":"Google検索を使う","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-3-pro"},
    {
      "key": "include_thoughts",
      "field": "include_thoughts",
      "type": "boolean",
      "label": "思考要約を含める",
      "sourceUrl": "https://docs.kie.ai/market/gemini/gemini-3-pro.md"
    },
    {
      "key": "response_format",
      "field": "response_format",
      "type": "json",
      "label": "出力形式 (JSON)",
      "sourceUrl": "https://docs.kie.ai/market/gemini/gemini-3-pro.md"
    }
  ],
  "gemini-3-1-pro": [
    {"key":"googleSearch","field":"tools","type":"boolean","label":"Google検索を使う","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-3-1-pro"},
    {
      "key": "include_thoughts",
      "field": "include_thoughts",
      "type": "boolean",
      "label": "思考要約を含める",
      "sourceUrl": "https://docs.kie.ai/market/gemini/gemini-3-1-pro.md"
    }
  ],
  "gemini-3-6-flash": [
    {"key":"nativeFunctionDeclarations","field":"nativeFunctionDeclarations","type":"json","jsonRoot":"array","label":"ネイティブ関数モードの定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-3-6-flash"},
    {"key":"googleSearch","field":"tools","type":"boolean","label":"Google検索を使う","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-3-6-flash-openai"},
    {
      "key": "include_thoughts",
      "field": "include_thoughts",
      "type": "boolean",
      "label": "思考要約を含める",
      "sourceUrl": "https://docs.kie.ai/market/gemini/gemini-3-6-flash-openai.md"
    }
  ],
  "gemini-3-8-flash": [
    {"key":"nativeFunctionDeclarations","field":"nativeFunctionDeclarations","type":"json","jsonRoot":"array","label":"ネイティブ関数モードの定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-3-8-flash"},
    {"key":"googleSearch","field":"tools","type":"boolean","label":"Google検索を使う","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-3-8-flash-openai"},
    {
      "key": "include_thoughts",
      "field": "include_thoughts",
      "type": "boolean",
      "label": "思考要約を含める",
      "sourceUrl": "https://docs.kie.ai/market/gemini/gemini-3-8-flash-openai.md"
    }
  ],
  "gemini-4-argon": [
    {"key":"nativeFunctionDeclarations","field":"nativeFunctionDeclarations","type":"json","jsonRoot":"array","label":"ネイティブ関数モードの定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-4-argon"},
    {"key":"googleSearch","field":"tools","type":"boolean","label":"Google検索を使う","sourceUrl":"https://docs.kie.ai/market/gemini/gemini-4-argon-openai"},
    {
      "key": "include_thoughts",
      "field": "include_thoughts",
      "type": "boolean",
      "label": "思考要約を含める",
      "sourceUrl": "https://docs.kie.ai/market/gemini/gemini-4-argon-openai.md"
    }
  ],
  "claude-fable-5": [
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-fable-5.md"
    }
  ],
  "claude-haiku-4-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-haiku-4-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-haiku-4-5.md"
    }
  ],
  "claude-haiku-5-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-haiku-5-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-haiku-5-5.md"
    }
  ],
  "claude-opus-4-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-opus-4-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-opus-4-5.md"
    }
  ],
  "claude-opus-4-6": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-opus-4-6"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-opus-4-6.md"
    }
  ],
  "claude-opus-4-7": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-opus-4-7"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-opus-4-7.md"
    }
  ],
  "claude-opus-4-8": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-opus-4-8"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-opus-4-8.md"
    }
  ],
  "claude-opus-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-opus-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-opus-5.md"
    }
  ],
  "claude-opus-5-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-opus-5-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-opus-5-5.md"
    }
  ],
  "claude-sonnet-4-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-sonnet-4-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-sonnet-4-5.md"
    },
    {
      "key": "output_config",
      "field": "output_config",
      "type": "json",
      "label": "構造化出力 (JSON)",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-sonnet-4-5.md"
    }
  ],
  "claude-sonnet-4-6": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-sonnet-4-6"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-sonnet-4-6.md"
    }
  ],
  "claude-sonnet-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-sonnet-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-sonnet-5.md"
    }
  ],
  "claude-sonnet-5-5": [
    {"key":"customTools","field":"tools","type":"json","jsonRoot":"array","label":"関数の定義 (JSON配列・自動実行なし)","sourceUrl":"https://docs.kie.ai/market/claude/claude-sonnet-5-5"},
    {
      "key": "max_tokens",
      "field": "max_tokens",
      "type": "number",
      "label": "最大出力トークン",
      "sourceUrl": "https://docs.kie.ai/market/claude/claude-sonnet-5-5.md"
    }
  ]
};
