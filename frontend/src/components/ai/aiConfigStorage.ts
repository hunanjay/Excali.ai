export type AiStorageMode = "session" | "local";

export interface BrowserAiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  storageMode: AiStorageMode;
  thinking?: boolean;
}

const STORAGE_KEY = "excaliai_llm_config_v1";

export const DEFAULT_AI_CONFIG: BrowserAiConfig = {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o",
  storageMode: "session",
  thinking: false,
};

export const AI_PROVIDER_PRESETS: Array<{
  label: string;
  baseUrl: string;
  model: string;
}> = [
  {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
  },
  {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-sonnet-4",
  },
  {
    label: "Ollama (Docker)",
    baseUrl: "http://host.docker.internal:11434/v1",
    model: "qwen2.5-coder:14b",
  },
];

const parseStored = (raw: string | null): Partial<BrowserAiConfig> | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as Partial<BrowserAiConfig>;
  } catch {
    return null;
  }
};

export const loadAiConfig = (): BrowserAiConfig => {
  try {
    const fromSession = parseStored(window.sessionStorage.getItem(STORAGE_KEY));
    if (fromSession) {
      return {
        baseUrl:
          typeof fromSession.baseUrl === "string"
            ? fromSession.baseUrl
            : DEFAULT_AI_CONFIG.baseUrl,
        apiKey: typeof fromSession.apiKey === "string" ? fromSession.apiKey : "",
        model:
          typeof fromSession.model === "string"
            ? fromSession.model
            : DEFAULT_AI_CONFIG.model,
        storageMode: "session",
        thinking: fromSession.thinking === true,
      };
    }

    const fromLocal = parseStored(window.localStorage.getItem(STORAGE_KEY));
    if (fromLocal) {
      return {
        baseUrl:
          typeof fromLocal.baseUrl === "string"
            ? fromLocal.baseUrl
            : DEFAULT_AI_CONFIG.baseUrl,
        apiKey: typeof fromLocal.apiKey === "string" ? fromLocal.apiKey : "",
        model:
          typeof fromLocal.model === "string"
            ? fromLocal.model
            : DEFAULT_AI_CONFIG.model,
        storageMode: "local",
        thinking: fromLocal.thinking === true,
      };
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }

  return { ...DEFAULT_AI_CONFIG };
};

export const saveAiConfig = (config: BrowserAiConfig): void => {
  const payload = JSON.stringify({
    baseUrl: config.baseUrl.trim(),
    apiKey: config.apiKey,
    model: config.model.trim(),
    storageMode: config.storageMode,
    thinking: config.thinking === true,
  });

  try {
    if (config.storageMode === "session") {
      window.sessionStorage.setItem(STORAGE_KEY, payload);
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, payload);
      window.sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore quota/security errors.
  }
};

export const clearAiConfig = (): void => {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
};

export const isAiConfigReady = (config: BrowserAiConfig): boolean =>
  /^https?:\/\//i.test(config.baseUrl.trim()) && config.model.trim().length > 0;
