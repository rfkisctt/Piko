// The AI provider roster shared by the settings window and the notch.
//
// The live catalogue comes from models.dev — the same public model list
// OpenCode reads — so every provider exposes all of its models, not a hand
// written sample. This module keeps the provider identities, the API base
// URLs we call, and a small offline fallback for when the catalogue cannot be
// reached (first run without internet, or the browser demo).

export type AiModel = { value: string; label: string; free?: boolean };

export type AiProviderMeta = {
  id: string;
  name: string;
  /** OpenAI-compatible base URL. Gemini and Claude use their native shape. */
  endpoint: string;
  /** The environment variable the provider uses for its key. */
  env?: string;
};

export const AI_PROVIDERS_META: AiProviderMeta[] = [
  { id: "google", name: "Google Gemini", endpoint: "https://generativelanguage.googleapis.com/v1beta", env: "GEMINI_API_KEY" },
  { id: "openai", name: "OpenAI", endpoint: "https://api.openai.com/v1", env: "OPENAI_API_KEY" },
  { id: "anthropic", name: "Anthropic Claude", endpoint: "https://api.anthropic.com/v1", env: "ANTHROPIC_API_KEY" },
  { id: "xai", name: "xAI Grok", endpoint: "https://api.x.ai/v1", env: "XAI_API_KEY" },
  { id: "openrouter", name: "OpenRouter", endpoint: "https://openrouter.ai/api/v1", env: "OPENROUTER_API_KEY" },
  { id: "nvidia", name: "NVIDIA NIM", endpoint: "https://integrate.api.nvidia.com/v1", env: "NVIDIA_API_KEY" },
  { id: "groq", name: "Groq", endpoint: "https://api.groq.com/openai/v1", env: "GROQ_API_KEY" },
  { id: "deepseek", name: "DeepSeek", endpoint: "https://api.deepseek.com", env: "DEEPSEEK_API_KEY" },
  { id: "mistral", name: "Mistral", endpoint: "https://api.mistral.ai/v1", env: "MISTRAL_API_KEY" },
  { id: "togetherai", name: "Together AI", endpoint: "https://api.together.xyz/v1", env: "TOGETHER_API_KEY" },
  { id: "fireworks-ai", name: "Fireworks AI", endpoint: "https://api.fireworks.ai/inference/v1", env: "FIREWORKS_API_KEY" },
  { id: "cerebras", name: "Cerebras", endpoint: "https://api.cerebras.ai/v1", env: "CEREBRAS_API_KEY" },
  { id: "perplexity", name: "Perplexity", endpoint: "https://api.perplexity.ai", env: "PERPLEXITY_API_KEY" },
  { id: "moonshotai", name: "Moonshot AI", endpoint: "https://api.moonshot.ai/v1", env: "MOONSHOT_API_KEY" },
  { id: "zhipuai", name: "Zhipu AI", endpoint: "https://open.bigmodel.cn/api/paas/v4", env: "ZHIPU_API_KEY" },
  { id: "alibaba", name: "Alibaba Qwen", endpoint: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", env: "DASHSCOPE_API_KEY" },
  { id: "siliconflow", name: "SiliconFlow", endpoint: "https://api.siliconflow.com/v1", env: "SILICONFLOW_API_KEY" },
  { id: "opencode", name: "OpenCode Zen", endpoint: "https://opencode.ai/inference/openai/v1", env: "OPENCODE_API_KEY" },
  { id: "chutes", name: "Chutes", endpoint: "https://llm.chutes.ai/v1", env: "CHUTES_API_KEY" },
  { id: "nebius", name: "Nebius", endpoint: "https://api.tokenfactory.nebius.com/v1", env: "NEBIUS_API_KEY" },
  { id: "novita-ai", name: "Novita AI", endpoint: "https://api.novita.ai/openai", env: "NOVITA_API_KEY" },
  { id: "sambanova", name: "SambaNova", endpoint: "https://api.sambanova.ai/v1", env: "SAMBANOVA_API_KEY" },
  { id: "deepinfra", name: "Deep Infra", endpoint: "https://api.deepinfra.com/v1/openai", env: "DEEPINFRA_API_KEY" },
  { id: "vercel", name: "Vercel AI Gateway", endpoint: "https://ai-gateway.vercel.sh/v1", env: "AI_GATEWAY_API_KEY" },
  { id: "lmstudio", name: "LM Studio (local)", endpoint: "http://127.0.0.1:1234/v1" },
  { id: "ollama", name: "Ollama (local)", endpoint: "http://localhost:11434/v1" },
];

/** Old preference values keep working after the switch to catalogue ids. */
export const AI_PROVIDER_ALIASES: Record<string, string> = {
  gemini: "google",
  claude: "anthropic",
  grok: "xai",
  together: "togetherai",
  fireworks: "fireworks-ai",
  novita: "novita-ai",
};

export function normalizeProviderId(id: string): string {
  return AI_PROVIDER_ALIASES[id] ?? id;
}

export function providerMeta(id: string): AiProviderMeta | undefined {
  return AI_PROVIDERS_META.find((entry) => entry.id === normalizeProviderId(id));
}

export function providerLabel(id: string): string {
  const meta = providerMeta(id);
  if (meta) return meta.name;
  return id
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function isLocalProvider(id: string): boolean {
  return normalizeProviderId(id) === "lmstudio" || normalizeProviderId(id) === "ollama";
}

/**
 * models.dev only tracks pay-as-you-go prices, so a provider's free plan is
 * invisible there: every Gemini Flash model has a per-token price, yet Google
 * AI Studio serves those same models at no cost inside its rate limits. This
 * table is the missing half — the models a free API key can actually call.
 *
 * Only standing free plans belong here. One-off trial credits do not: they run
 * out, and a badge that lies is worse than no badge.
 */
export const AI_FREE_TIER: Record<string, RegExp> = {
  // AI Studio free tier: Flash / Flash-Lite and the open Gemma models. Pro,
  // image, TTS, Live and embedding models are billed.
  google: /^gemini-(\d+(\.\d+)?-)?flash(-lite)?(-latest)?$|^gemma-/i,
  // Groq and Cerebras meter every model by request, not by token, on their
  // free plan.
  groq: /./,
  cerebras: /./,
  // Mistral's Experiment plan is free (rate limited) for La Plateforme.
  mistral: /./,
};

/** True when the model is usable without paying, either at $0 per token or on
 *  a provider's free plan. */
export function isFreeModel(provider: string, model: string, zeroCost?: boolean): boolean {
  if (zeroCost) return true;
  const pattern = AI_FREE_TIER[normalizeProviderId(provider)];
  return pattern ? pattern.test(model) : false;
}

/** The newest model we know for a provider, used when a saved id goes stale. */
export function defaultModelFor(id: string): string {
  const key = normalizeProviderId(id);
  return AI_FALLBACK_MODELS[key]?.[0]?.value ?? "";
}

/** A small, hand-checked slice so the dropdown is never empty offline. */
export const AI_FALLBACK_MODELS: Record<string, AiModel[]> = {
  google: [
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { value: "gemini-4-carbon", label: "Gemini 4 Carbon" },
    { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
    { value: "gemini-flash-latest", label: "Gemini Flash Latest" },
    { value: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite" },
  ],
  openai: [
    { value: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
    { value: "gpt-6-astra", label: "GPT-6 Astra" },
    { value: "gpt-5.6", label: "GPT-5.6" },
  ],
  anthropic: [
    { value: "claude-fable-5-2", label: "Claude Fable 5.2" },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { value: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  ],
  xai: [
    { value: "grok-4.7", label: "Grok 4.7" },
    { value: "grok-4.6", label: "Grok 4.6" },
    { value: "grok-4.5", label: "Grok 4.5" },
    { value: "grok-4.3", label: "Grok 4.3" },
  ],
  openrouter: [
    { value: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { value: "anthropic/claude-fable-5.2", label: "Claude Fable 5.2" },
    { value: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { value: "deepseek/deepseek-v4.1-flash-1017", label: "DeepSeek V4.1 Flash" },
  ],
  nvidia: [
    { value: "nvidia/nemotron-3.5-super-vl-120b-a12b", label: "Nemotron 3.5 Super VL 120B" },
    { value: "minimaxai/minimax-m3.1-flash", label: "MiniMax-M3.1-Flash" },
    { value: "deepseek-ai/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
    { value: "z-ai/glm-5.3", label: "GLM-5.3" },
  ],
  groq: [
    { value: "qwen/qwen3.8-27b", label: "Qwen3.8 27B" },
    { value: "openai/gpt-oss-120b", label: "GPT OSS 120B" },
    { value: "openai/gpt-oss-20b", label: "GPT OSS 20B" },
    { value: "qwen/qwen3.6-27b", label: "Qwen3.6 27B" },
  ],
  deepseek: [
    { value: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
    { value: "deepseek-v4-flash", label: "DeepSeek V4 Flash" },
    { value: "deepseek-flash", label: "DeepSeek V4.1 Flash" },
    { value: "deepseek-v4-flash-vision-exp", label: "DeepSeek V4 Flash Vision" },
  ],
  mistral: [
    { value: "mistral-large-4", label: "Mistral Large 4" },
    { value: "mistral-large-4-0-8", label: "Mistral Large 4.0.8" },
    { value: "labs-leanstral-1-5-1", label: "Leanstral 1.5" },
    { value: "glm-5-2", label: "GLM-5.2" },
  ],
  togetherai: [
    { value: "moonshotai/Kimi-K3.1-Pro", label: "Kimi K3.1 Pro" },
    { value: "deepseek-ai/DeepSeek-V4.1-Flash", label: "DeepSeek V4.1 Flash" },
    { value: "zai-org/GLM-5.3", label: "GLM-5.3" },
    { value: "meta-models/Muse-Spark-Open-816B-A42B", label: "Muse Spark Open" },
  ],
  "fireworks-ai": [
    { value: "accounts/fireworks/models/kimi-k3p1-pro", label: "Kimi K3.1 Pro" },
    { value: "accounts/fireworks/models/deepseek-v4p1-flash-1017", label: "DeepSeek V4.1 Flash" },
    { value: "accounts/fireworks/models/minimax-m3p1-flash", label: "MiniMax-M3.1-Flash" },
    { value: "accounts/fireworks/models/muse-spark-open", label: "Muse Spark Open" },
  ],
  cerebras: [
    { value: "qwen-3.8-27b", label: "Qwen3.8 27B" },
    { value: "gpt-oss-120b", label: "GPT OSS 120B" },
  ],
  perplexity: [
    { value: "sonar-pro", label: "Sonar Pro" },
    { value: "sonar", label: "Sonar" },
    { value: "sonar-reasoning-pro", label: "Sonar Reasoning Pro" },
    { value: "sonar-deep-research", label: "Sonar Deep Research" },
  ],
  moonshotai: [
    { value: "kimi-k3.1-pro", label: "Kimi K3.1 Pro" },
    { value: "kimi-k3", label: "Kimi K3" },
    { value: "kimi-k2.7-code", label: "Kimi K2.7 Code" },
    { value: "kimi-k2.6", label: "Kimi K2.6" },
  ],
  zhipuai: [
    { value: "glm-5.3", label: "GLM-5.3" },
    { value: "glm-5.3-flash", label: "GLM-5.3-Flash" },
    { value: "glm-5.3-flashx", label: "GLM-5.3-FlashX" },
    { value: "glm-5.2", label: "GLM-5.2" },
  ],
  alibaba: [
    { value: "qwen3.8-max", label: "Qwen3.8 Max" },
    { value: "qwen3.8-flash", label: "Qwen3.8 Flash" },
    { value: "qwen3.8-omni-flash", label: "Qwen3.8 Omni Flash" },
    { value: "qwen3.7-plus", label: "Qwen3.7 Plus" },
  ],
  siliconflow: [
    { value: "zai-org/GLM-5.3", label: "GLM-5.3" },
    { value: "deepseek-ai/DeepSeek-V4-Pro-0813", label: "DeepSeek V4 Pro" },
    { value: "Qwen/Qwen3.8-2.4T-A95B", label: "Qwen3.8 2.4T A95B" },
    { value: "moonshotai/Kimi-K3", label: "Kimi K3" },
  ],
  opencode: [
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { value: "claude-fable-5-2", label: "Claude Fable 5.2" },
    { value: "gpt-5.2", label: "GPT-5.2" },
    { value: "muse-ember-1.0", label: "Muse Ember 1.0" },
  ],
  chutes: [
    { value: "zai-org/GLM-5.3", label: "GLM-5.3" },
    { value: "deepseek-ai/DeepSeek-V4.1-Flash-1017", label: "DeepSeek V4.1 Flash" },
    { value: "moonshotai/Kimi-K2.7-Code", label: "Kimi K2.7 Code" },
    { value: "tencent/Hy4", label: "Hy4" },
  ],
  nebius: [
    { value: "zai-org/GLM-5.3", label: "GLM-5.3" },
    { value: "deepseek-ai/DeepSeek-V4.1-Flash-1017", label: "DeepSeek V4.1 Flash" },
    { value: "MiniMaxAI/MiniMax-M3.1-Flash", label: "MiniMax-M3.1-Flash" },
    { value: "Qwen/Qwen3.8-27B", label: "Qwen3.8 27B" },
  ],
  "novita-ai": [
    { value: "moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro" },
    { value: "deepseek/deepseek-v4.1-flash-1017", label: "DeepSeek V4.1 Flash" },
    { value: "minimax/minimax-m3.1-flash", label: "MiniMax-M3.1-Flash" },
    { value: "tencent/hy4", label: "Hy4" },
  ],
  sambanova: [
    { value: "MiniMax-M3", label: "MiniMax-M3" },
    { value: "DeepSeek-V3.2", label: "DeepSeek V3.2" },
    { value: "gpt-oss-120b", label: "GPT OSS 120B" },
    { value: "Meta-Llama-3.3-70B-Instruct", label: "Llama-3.3-70B-Instruct" },
  ],
  deepinfra: [
    { value: "moonshotai/Kimi-K3.1-Pro", label: "Kimi K3.1 Pro" },
    { value: "deepseek-ai/DeepSeek-V4.1-Flash-1017", label: "DeepSeek V4.1 Flash" },
    { value: "zai-org/GLM-5.3-Flash", label: "GLM-5.3-Flash" },
    { value: "Qwen/Qwen3.8-27B", label: "Qwen3.8 27B" },
  ],
  vercel: [
    { value: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { value: "anthropic/claude-fable-5.2", label: "Claude Fable 5.2" },
    { value: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { value: "deepseek/deepseek-v4.1-flash-1017-ultrafast", label: "DeepSeek V4.1 Flash" },
  ],
  lmstudio: [
    { value: "openai/gpt-oss-20b", label: "GPT OSS 20B" },
    { value: "qwen/qwen3-coder-30b", label: "Qwen3 Coder 30B" },
    { value: "qwen/qwen3-30b-a3b-2507", label: "Qwen3 30B A3B" },
  ],
  ollama: [
    { value: "llama3.3", label: "Llama 3.3" },
    { value: "qwen3", label: "Qwen 3" },
    { value: "deepseek-r1", label: "DeepSeek R1" },
    { value: "gemma3", label: "Gemma 3" },
  ],
};
