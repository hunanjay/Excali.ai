export type AiStorageMode = "session" | "local";

export type AiPresetId = "openai" | "deepseek" | "openrouter" | "ollama";

export interface AiPresetProfile {
  baseUrl: string;
  apiKey: string;
  model: string;
  thinking: boolean;
}

export interface BrowserAiConfig extends AiPresetProfile {
  presetId: AiPresetId;
  storageMode: AiStorageMode;
}

interface StoredAiBundle {
  activePresetId: AiPresetId;
  storageMode: AiStorageMode;
  profiles: Partial<Record<AiPresetId, Partial<AiPresetProfile>>>;
}

const STORAGE_KEY = "excaliai_llm_config_v2";
const LEGACY_STORAGE_KEY = "excaliai_llm_config_v1";

export const AI_PROVIDER_PRESETS: Array<{
  id: AiPresetId;
  label: string;
  baseUrl: string;
  model: string;
}> = [
  {
    id: "openai",
    label: "OpenAI 协议",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-sonnet-4",
  },
  {
    id: "ollama",
    label: "Ollama (Docker)",
    baseUrl: "http://host.docker.internal:11434/v1",
    model: "qwen2.5-coder:14b",
  },
];

const getPresetDefaults = (presetId: AiPresetId): AiPresetProfile => {
  const preset =
    AI_PROVIDER_PRESETS.find((p) => p.id === presetId) || AI_PROVIDER_PRESETS[0];
  return {
    baseUrl: preset.baseUrl,
    apiKey: "",
    model: preset.model,
    thinking: false,
  };
};

const inferPresetIdFromUrl = (baseUrl: string): AiPresetId => {
  const lower = baseUrl.toLowerCase();
  if (lower.includes("deepseek.com")) return "deepseek";
  if (lower.includes("openrouter.ai")) return "openrouter";
  if (lower.includes("11434") || lower.includes("ollama")) return "ollama";
  return "openai";
};

export const DEFAULT_AI_CONFIG: BrowserAiConfig = {
  presetId: "openai",
  storageMode: "session",
  ...getPresetDefaults("openai"),
};

const parseJson = (raw: string | null): Record<string, unknown> | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const readBundle = (): StoredAiBundle | null => {
  try {
    for (const [mode, storage] of [
      ["session", window.sessionStorage],
      ["local", window.localStorage],
    ] as const) {
      const v2 = parseJson(storage.getItem(STORAGE_KEY));
      if (v2 && v2.profiles && typeof v2.profiles === "object") {
        const activePresetId =
          typeof v2.activePresetId === "string" &&
          AI_PROVIDER_PRESETS.some((p) => p.id === v2.activePresetId)
            ? (v2.activePresetId as AiPresetId)
            : "openai";
        return {
          activePresetId,
          storageMode: mode,
          profiles: v2.profiles as StoredAiBundle["profiles"],
        };
      }

      // Migrate legacy v1 config cleanly into its matching preset slot
      const v1 = parseJson(storage.getItem(LEGACY_STORAGE_KEY));
      if (v1 && typeof v1.baseUrl === "string") {
        const presetId = inferPresetIdFromUrl(v1.baseUrl);
        return {
          activePresetId: presetId,
          storageMode: mode,
          profiles: {
            [presetId]: {
              baseUrl: v1.baseUrl,
              apiKey: typeof v1.apiKey === "string" ? v1.apiKey : "",
              model:
                typeof v1.model === "string"
                  ? v1.model
                  : getPresetDefaults(presetId).model,
              thinking: v1.thinking === true,
            },
          },
        };
      }
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return null;
};

const buildConfigFromBundle = (
  bundle: StoredAiBundle | null,
  presetId: AiPresetId,
  storageModeOverride?: AiStorageMode,
): BrowserAiConfig => {
  const defaults = getPresetDefaults(presetId);
  const storedProfile = bundle?.profiles?.[presetId];
  return {
    presetId,
    storageMode: storageModeOverride ?? bundle?.storageMode ?? "session",
    baseUrl:
      typeof storedProfile?.baseUrl === "string" && storedProfile.baseUrl.trim()
        ? storedProfile.baseUrl
        : defaults.baseUrl,
    apiKey:
      typeof storedProfile?.apiKey === "string" ? storedProfile.apiKey : "",
    model:
      typeof storedProfile?.model === "string" && storedProfile.model.trim()
        ? storedProfile.model
        : defaults.model,
    thinking: storedProfile?.thinking === true,
  };
};

export const loadAiConfig = (): BrowserAiConfig => {
  const bundle = readBundle();
  if (!bundle) return { ...DEFAULT_AI_CONFIG };
  return buildConfigFromBundle(bundle, bundle.activePresetId);
};

export const loadAiPresetProfile = (
  presetId: AiPresetId,
  storageMode?: AiStorageMode,
): BrowserAiConfig => {
  const bundle = readBundle();
  return buildConfigFromBundle(bundle, presetId, storageMode);
};

export const saveAiConfig = (config: BrowserAiConfig): void => {
  const existing = readBundle();
  const nextBundle: StoredAiBundle = {
    activePresetId: config.presetId,
    storageMode: config.storageMode,
    profiles: {
      ...(existing?.profiles || {}),
      [config.presetId]: {
        baseUrl: config.baseUrl.trim(),
        apiKey: config.apiKey,
        model: config.model.trim(),
        thinking: config.thinking === true,
      },
    },
  };

  const payload = JSON.stringify(nextBundle);
  try {
    if (config.storageMode === "session") {
      window.sessionStorage.setItem(STORAGE_KEY, payload);
      window.sessionStorage.removeItem(LEGACY_STORAGE_KEY);
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, payload);
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
      window.sessionStorage.removeItem(STORAGE_KEY);
      window.sessionStorage.removeItem(LEGACY_STORAGE_KEY);
    }
  } catch {
    // Ignore quota/security errors.
  }
};

export const clearAiConfig = (): void => {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
    window.sessionStorage.removeItem(LEGACY_STORAGE_KEY);
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
};

export const isAiConfigReady = (config: BrowserAiConfig): boolean =>
  /^https?:\/\//i.test(config.baseUrl.trim()) && config.model.trim().length > 0;
