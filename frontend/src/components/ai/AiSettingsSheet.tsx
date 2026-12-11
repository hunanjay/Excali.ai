import React, { useState } from "react";
import {
  Check,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import clsx from "clsx";
import {
  AI_PROVIDER_PRESETS,
  type BrowserAiConfig,
} from "./aiConfigStorage";

interface AiSettingsSheetProps {
  draftConfig: BrowserAiConfig;
  onChange: (next: BrowserAiConfig) => void;
  onSave: () => void;
  onClear: () => void;
  onTest: () => void;
  onClose: () => void;
  isTesting: boolean;
  canClose: boolean;
}

export const AiSettingsSheet: React.FC<AiSettingsSheetProps> = ({
  draftConfig,
  onChange,
  onSave,
  onClear,
  onTest,
  onClose,
  isTesting,
  canClose,
}) => {
  const [showApiKey, setShowApiKey] = useState(false);

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50/70 dark:bg-neutral-950/60">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-display text-lg text-slate-900 dark:text-white leading-tight">
            模型连接设置
          </h3>
          <p className="text-xs text-slate-500 dark:text-neutral-400 mt-0.5">
            支持任意 OpenAI 兼容接口（BYOK）
          </p>
        </div>
        {canClose ? (
          <button
            type="button"
            onClick={onClose}
            className="ui-toolbar-button !h-8 !w-8"
            title="返回对话"
          >
            <X size={16} />
          </button>
        ) : null}
      </div>

      {/* Privacy Notice */}
      <div className="flex items-start gap-2.5 rounded-xl border-2 border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/80 dark:bg-indigo-950/40 px-3 py-2.5 text-xs text-indigo-800 dark:text-indigo-200">
        <ShieldCheck size={16} className="shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400" />
        <span className="leading-relaxed">
          API Key 仅保存在你的浏览器中，<strong>不会上传保存至服务器</strong>。
        </span>
      </div>

      {/* Quick Presets */}
      <div className="space-y-1.5">
        <span className="ui-field-label block">快速填充预设</span>
        <div className="grid grid-cols-2 gap-1.5">
          {AI_PROVIDER_PRESETS.map((preset) => {
            const isSelected =
              draftConfig.baseUrl.trim() === preset.baseUrl &&
              draftConfig.model.trim() === preset.model;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() =>
                  onChange({
                    ...draftConfig,
                    baseUrl: preset.baseUrl,
                    model: preset.model,
                  })
                }
                className={clsx(
                  "flex items-center justify-between px-2.5 py-2 rounded-xl border-2 text-xs font-semibold transition-all",
                  isSelected
                    ? "border-slate-800 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200 shadow-[1.5px_1.5px_0px_0px_rgba(30,41,59,0.85)]"
                    : "border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-slate-700 dark:text-neutral-300 hover:border-slate-400 dark:hover:border-neutral-500",
                )}
              >
                <span className="truncate">{preset.label}</span>
                {isSelected ? <Check size={13} className="shrink-0" /> : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* Form Fields */}
      <div className="space-y-3">
        <label className="block space-y-1">
          <span className="ui-field-label">Base URL</span>
          <input
            type="text"
            value={draftConfig.baseUrl}
            onChange={(e) =>
              onChange({ ...draftConfig, baseUrl: e.target.value })
            }
            placeholder="https://api.openai.com/v1"
            className="ui-input w-full !py-2 !text-xs"
          />
        </label>

        <label className="block space-y-1">
          <span className="ui-field-label">Model</span>
          <input
            type="text"
            value={draftConfig.model}
            onChange={(e) =>
              onChange({ ...draftConfig, model: e.target.value })
            }
            placeholder="gpt-4o / deepseek-chat"
            className="ui-input w-full !py-2 !text-xs"
          />
        </label>

        <label className="block space-y-1">
          <span className="ui-field-label">API Key（本地 Ollama 可留空）</span>
          <div className="relative">
            <input
              type={showApiKey ? "text" : "password"}
              value={draftConfig.apiKey}
              onChange={(e) =>
                onChange({ ...draftConfig, apiKey: e.target.value })
              }
              placeholder="sk-..."
              autoComplete="off"
              className="ui-input w-full !py-2 !pr-9 !text-xs"
            />
            <button
              type="button"
              onClick={() => setShowApiKey((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-neutral-200 transition-colors"
              title={showApiKey ? "隐藏" : "显示"}
            >
              {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        </label>

        {/* Thinking Mode Toggle */}
        <div className="flex items-center justify-between rounded-xl border-2 border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2">
          <div>
            <div className="text-xs font-bold text-slate-900 dark:text-white">
              深度思考模式
            </div>
            <div className="text-[11px] text-slate-500 dark:text-neutral-400">
              默认关闭，画图速度更快（DeepSeek 等生效）
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draftConfig.thinking === true}
            onClick={() =>
              onChange({
                ...draftConfig,
                thinking: !(draftConfig.thinking === true),
              })
            }
            className={clsx(
              "relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-slate-800 dark:border-neutral-600 transition-colors",
              draftConfig.thinking === true
                ? "bg-indigo-600"
                : "bg-slate-200 dark:bg-neutral-700",
            )}
          >
            <span
              className={clsx(
                "pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5",
                draftConfig.thinking === true
                  ? "translate-x-5"
                  : "translate-x-0.5",
              )}
            />
          </button>
        </div>

        {/* Browser Storage Mode */}
        <div className="space-y-1.5 pt-1">
          <span className="ui-field-label block">浏览器存储方式</span>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                onChange({ ...draftConfig, storageMode: "session" })
              }
              className={clsx(
                "text-left px-3 py-2.5 rounded-xl border-2 transition-all",
                draftConfig.storageMode === "session"
                  ? "border-slate-800 dark:border-indigo-400 bg-white dark:bg-neutral-900 shadow-[2px_2px_0px_0px_rgba(30,41,59,0.85)] dark:shadow-[2px_2px_0px_0px_rgba(129,140,248,0.3)]"
                  : "border-slate-200 dark:border-neutral-700 bg-white/60 dark:bg-neutral-900/50 text-slate-500 dark:text-neutral-400",
              )}
            >
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                临时存储
              </div>
              <div className="text-[11px] text-slate-500 dark:text-neutral-400 mt-0.5">
                关闭标签页即销毁
              </div>
            </button>
            <button
              type="button"
              onClick={() =>
                onChange({ ...draftConfig, storageMode: "local" })
              }
              className={clsx(
                "text-left px-3 py-2.5 rounded-xl border-2 transition-all",
                draftConfig.storageMode === "local"
                  ? "border-slate-800 dark:border-indigo-400 bg-white dark:bg-neutral-900 shadow-[2px_2px_0px_0px_rgba(30,41,59,0.85)] dark:shadow-[2px_2px_0px_0px_rgba(129,140,248,0.3)]"
                  : "border-slate-200 dark:border-neutral-700 bg-white/60 dark:bg-neutral-900/50 text-slate-500 dark:text-neutral-400",
              )}
            >
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                本地记住
              </div>
              <div className="text-[11px] text-slate-500 dark:text-neutral-400 mt-0.5">
                存于 localStorage
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-neutral-800 gap-2">
        <button
          type="button"
          onClick={onClear}
          className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline"
        >
          <Trash2 size={13} />
          清除配置
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTest}
            disabled={isTesting}
            className="ui-button-secondary !px-3 !py-1.5 !text-xs"
          >
            {isTesting ? <Loader2 size={13} className="animate-spin" /> : null}
            测试连接
          </button>
          <button
            type="button"
            onClick={onSave}
            className="ui-button-primary !px-3.5 !py-1.5 !text-xs"
          >
            保存并返回
          </button>
        </div>
      </div>
    </div>
  );
};
