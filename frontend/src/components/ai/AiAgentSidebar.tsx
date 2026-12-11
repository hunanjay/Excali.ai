import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Send,
  Settings,
  Shield,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import clsx from "clsx";
import { toast } from "sonner";
import {
  streamAiAgentChat,
  submitAiSnapshot,
  testAiConnection,
  type AgentStreamEvent,
} from "../../api/ai";
import {
  AI_PROVIDER_PRESETS,
  clearAiConfig,
  DEFAULT_AI_CONFIG,
  isAiConfigReady,
  loadAiConfig,
  saveAiConfig,
  type BrowserAiConfig,
} from "./aiConfigStorage";
import {
  applyAgentCanvasOps,
  captureCanvasSnapshotDataUrl,
} from "./applyCanvasOps";

interface ToolTraceItem {
  id: string;
  name: string;
  summary: string;
  status: "running" | "ok" | "warn";
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  tools?: ToolTraceItem[];
  isError?: boolean;
}

interface AiAgentSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  excalidrawAPIRef: React.RefObject<any>;
  canEdit: boolean;
  drawingName: string;
  onRenameDrawing: (name: string) => Promise<void>;
}

const QUICK_PROMPTS = [
  "画一个前后端分离 + Redis + PostgreSQL 的微服务架构图，并按层级分组",
  "用 Mermaid 画一个用户 OAuth2 登录时序图",
  "自动整理当前画布的排版，并截图视觉自检优化",
];

export const AiAgentSidebar: React.FC<AiAgentSidebarProps> = ({
  isOpen,
  onClose,
  excalidrawAPIRef,
  canEdit,
  drawingName,
  onRenameDrawing,
}) => {
  const [config, setConfig] = useState<BrowserAiConfig>(() => loadAiConfig());
  const [draftConfig, setDraftConfig] = useState<BrowserAiConfig>(() =>
    loadAiConfig(),
  );
  const [showSettings, setShowSettings] = useState(
    () => !isAiConfigReady(loadAiConfig()),
  );
  const [showApiKey, setShowApiKey] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState(
    () => `excali-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  );
  const [input, setInput] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, statusText]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  if (!isOpen) return null;

  const handleSaveConfig = () => {
    if (!isAiConfigReady(draftConfig)) {
      toast.error("请填写有效的 Base URL（http/https）和 Model 名称");
      return;
    }
    const normalized: BrowserAiConfig = {
      ...draftConfig,
      baseUrl: draftConfig.baseUrl.trim(),
      model: draftConfig.model.trim(),
    };
    saveAiConfig(normalized);
    setConfig(normalized);
    setDraftConfig(normalized);
    setShowSettings(false);
    toast.success(
      normalized.storageMode === "session"
        ? "已临时保存到当前标签页（关闭即清除，不存服务器）"
        : "已保存到本地浏览器（不存服务器）",
    );
  };

  const handleClearConfig = () => {
    clearAiConfig();
    const reset = { ...DEFAULT_AI_CONFIG };
    setConfig(reset);
    setDraftConfig(reset);
    toast.success("已清除浏览器中的 AI 配置");
  };

  const handleTestConnection = async () => {
    if (!isAiConfigReady(draftConfig)) {
      toast.error("请先填写 Base URL 和 Model");
      return;
    }
    setIsTesting(true);
    try {
      const res = await testAiConnection({
        baseUrl: draftConfig.baseUrl.trim(),
        apiKey: draftConfig.apiKey,
        model: draftConfig.model.trim(),
      });
      toast.success(`连接成功：${res.model}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "连接失败";
      toast.error(`连接失败：${msg}`);
    } finally {
      setIsTesting(false);
    }
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsRunning(false);
    setStatusText(null);
  };

  const handleSend = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? input).trim();
    if (!prompt || isRunning) return;

    if (!canEdit) {
      toast.error("当前画布为只读模式，无法由 AI 修改");
      return;
    }

    if (!isAiConfigReady(config)) {
      setShowSettings(true);
      toast.error("请先配置大模型 Base URL、API Key 和 Model");
      return;
    }

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: prompt,
    };
    const assistantMsgId = `assistant-${Date.now() + 1}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      tools: [],
    };

    const nextHistory = [
      ...messages
        .filter((m) => !m.isError && m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: "user" as const, content: prompt },
    ];

    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
    setInput("");
    setIsRunning(true);
    setStatusText("正在连接 Agent...");

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const currentElements =
      excalidrawAPIRef.current?.getSceneElements?.() || [];
    const selectedMap =
      excalidrawAPIRef.current?.getAppState?.()?.selectedElementIds || {};
    const selectedElementIds = Object.keys(selectedMap).filter(
      (id) => Boolean(selectedMap[id]),
    );

    const updateAssistant = (
      updater: (msg: ChatMessage) => ChatMessage,
    ) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMsgId ? updater(m) : m)),
      );
    };

    const handleEvent = async (event: AgentStreamEvent) => {
      if (event.type === "status") {
        setStatusText(event.message);
      } else if (event.type === "thinking_delta") {
        updateAssistant((m) => ({
          ...m,
          thinking: (m.thinking || "") + event.delta,
        }));
      } else if (event.type === "text_delta") {
        updateAssistant((m) => ({
          ...m,
          content: m.content + event.delta,
        }));
      } else if (event.type === "tool_call") {
        updateAssistant((m) => ({
          ...m,
          tools: [
            ...(m.tools || []),
            {
              id: event.id,
              name: event.name,
              summary: event.summary,
              status: "running",
            },
          ],
        }));
      } else if (event.type === "tool_result") {
        updateAssistant((m) => ({
          ...m,
          tools: (m.tools || []).map((t) =>
            t.id === event.id
              ? {
                  ...t,
                  summary: event.summary,
                  status: event.ok ? "ok" : "warn",
                }
              : t,
          ),
        }));
      } else if (event.type === "canvas_ops") {
        try {
          const sceneOps = [];
          for (const op of event.ops) {
            if (op.type === "rename_drawing") {
              await onRenameDrawing(op.name);
            } else {
              sceneOps.push(op);
            }
          }
          if (sceneOps.length > 0) {
            await applyAgentCanvasOps(excalidrawAPIRef.current, sceneOps);
          }
        } catch (err) {
          const errMsg =
            err instanceof Error ? err.message : "应用画布变更失败";
          toast.error(`画布渲染失败：${errMsg}`);
        }
      } else if (event.type === "request_snapshot") {
        try {
          setStatusText("正在截取画布用于视觉检查...");
          const dataUrl = await captureCanvasSnapshotDataUrl(
            excalidrawAPIRef.current,
          );
          await submitAiSnapshot(event.requestId, dataUrl);
        } catch {
          await submitAiSnapshot(event.requestId, "").catch(() => {});
        }
      } else if (event.type === "assistant_message") {
        updateAssistant((m) => ({
          ...m,
          content: event.content,
        }));
      } else if (event.type === "error") {
        updateAssistant((m) => ({
          ...m,
          content: event.message,
          isError: true,
        }));
      } else if (event.type === "done") {
        setStatusText(null);
      }
    };

    let eventChain = Promise.resolve();

    try {
      await streamAiAgentChat({
        config: {
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.model,
        },
        messages: nextHistory,
        canvasElements: currentElements,
        selectedElementIds,
        drawingName,
        sessionId,
        signal: controller.signal,
        onEvent: (event) => {
          eventChain = eventChain.then(() => handleEvent(event));
        },
      });
      await eventChain;
    } catch (error) {
      if (controller.signal.aborted) {
        updateAssistant((m) => ({
          ...m,
          content: m.content || "已停止生成。",
        }));
      } else {
        const msg =
          error instanceof Error ? error.message : "AI 请求失败，请检查配置";
        updateAssistant((m) => ({
          ...m,
          content: msg,
          isError: true,
        }));
      }
    } finally {
      abortControllerRef.current = null;
      setIsRunning(false);
      setStatusText(null);
    }
  };

  return (
    <aside
      aria-label="AI Agent"
      className="fixed top-16 right-0 bottom-0 z-20 w-[390px] max-w-[92vw] bg-white dark:bg-neutral-900 border-l border-gray-200 dark:border-neutral-800 shadow-2xl flex flex-col"
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-neutral-800">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
            <Sparkles size={15} />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-gray-900 dark:text-white leading-tight">
              AI Agent
            </div>
            <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
              {isAiConfigReady(config)
                ? `${config.model} · ${config.storageMode === "session" ? "临时存储" : "本地记住"}`
                : "未配置模型"}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setDraftConfig(config);
              setShowSettings((v) => !v);
            }}
            className={clsx(
              "p-1.5 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-neutral-800 transition-colors",
              showSettings &&
                "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400",
            )}
            title="模型与存储设置"
          >
            <Settings size={16} />
          </button>
          {messages.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setSessionId(
                  `excali-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
                );
              }}
              disabled={isRunning}
              className="p-1.5 rounded-lg text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400 hover:bg-gray-100 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors"
              title="清空对话"
            >
              <Trash2 size={16} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-neutral-800 transition-colors"
            title="关闭 AI 面板"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Settings Drawer */}
      {showSettings ? (
        <div className="p-4 border-b border-gray-200 dark:border-neutral-800 bg-gray-50/80 dark:bg-neutral-950/60 space-y-3 overflow-y-auto max-h-[65%]">
          <div className="flex items-start gap-2 text-xs text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-900 rounded-lg px-2.5 py-2">
            <Shield size={14} className="shrink-0 mt-0.5" />
            <span>
              API Key 仅保存在你的浏览器中，<strong>不会存储到服务器</strong>
              。支持临时存储（关闭标签页即自动销毁）。
            </span>
          </div>

          {/* Presets */}
          <div className="flex flex-wrap gap-1.5">
            {AI_PROVIDER_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    baseUrl: preset.baseUrl,
                    model: preset.model,
                  }))
                }
                className="text-[11px] px-2 py-1 rounded-md border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-gray-700 dark:text-gray-200 hover:border-indigo-400 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            <label className="block">
              <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                Base URL (OpenAI 兼容)
              </span>
              <input
                type="text"
                value={draftConfig.baseUrl}
                onChange={(e) =>
                  setDraftConfig((prev) => ({ ...prev, baseUrl: e.target.value }))
                }
                placeholder="https://api.openai.com/v1"
                className="mt-1 w-full rounded-lg border border-gray-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-gray-900 dark:text-gray-100 outline-none focus:border-indigo-500"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                Model
              </span>
              <input
                type="text"
                value={draftConfig.model}
                onChange={(e) =>
                  setDraftConfig((prev) => ({ ...prev, model: e.target.value }))
                }
                placeholder="gpt-4o / deepseek-chat"
                className="mt-1 w-full rounded-lg border border-gray-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-gray-900 dark:text-gray-100 outline-none focus:border-indigo-500"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                API Key（本地 Ollama 可留空）
              </span>
              <div className="relative mt-1">
                <input
                  type={showApiKey ? "text" : "password"}
                  value={draftConfig.apiKey}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      apiKey: e.target.value,
                    }))
                  }
                  placeholder="sk-..."
                  autoComplete="off"
                  className="w-full rounded-lg border border-gray-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 pl-2.5 pr-8 py-1.5 text-xs text-gray-900 dark:text-gray-100 outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  title={showApiKey ? "隐藏" : "显示"}
                >
                  {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </label>

            {/* Storage Mode */}
            <div className="pt-1">
              <span className="text-xs font-medium text-gray-700 dark:text-gray-300 block mb-1.5">
                浏览器存储方式
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      storageMode: "session",
                    }))
                  }
                  className={clsx(
                    "text-left px-2.5 py-2 rounded-lg border text-xs transition-colors",
                    draftConfig.storageMode === "session"
                      ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                      : "border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-gray-600 dark:text-gray-400",
                  )}
                >
                  <div className="font-semibold">临时存储</div>
                  <div className="text-[10px] opacity-80">
                    仅当前标签页有效
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      storageMode: "local",
                    }))
                  }
                  className={clsx(
                    "text-left px-2.5 py-2 rounded-lg border text-xs transition-colors",
                    draftConfig.storageMode === "local"
                      ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                      : "border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-gray-600 dark:text-gray-400",
                  )}
                >
                  <div className="font-semibold">本地记住</div>
                  <div className="text-[10px] opacity-80">
                    存于 localStorage
                  </div>
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between pt-1 gap-2">
            <button
              type="button"
              onClick={handleClearConfig}
              className="text-xs text-red-600 dark:text-red-400 hover:underline"
            >
              清除配置
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={isTesting}
                className="px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-neutral-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-neutral-800 disabled:opacity-50 flex items-center gap-1"
              >
                {isTesting ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : null}
                测试连接
              </button>
              <button
                type="button"
                onClick={handleSaveConfig}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium transition-colors"
              >
                保存配置
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 ? (
          <div className="py-6 space-y-4">
            <div className="text-center space-y-1.5">
              <div className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
                <Sparkles size={20} />
              </div>
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                对话式画布 Agent
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                支持原生 Excalidraw 架构图绘制、局部增量修改、Mermaid 转换与自动布局校验，修改支持 Ctrl+Z 撤销。
              </p>
            </div>
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-gray-400 uppercase tracking-wider">
                试试这样说
              </div>
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void handleSend(q)}
                  disabled={!canEdit || isRunning}
                  className="w-full text-left text-xs px-3 py-2 rounded-lg border border-gray-200 dark:border-neutral-800 hover:border-indigo-400 dark:hover:border-indigo-600 bg-gray-50/50 dark:bg-neutral-800/40 text-gray-700 dark:text-gray-200 transition-colors disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={clsx(
                "flex flex-col gap-1.5",
                msg.role === "user" ? "items-end" : "items-start",
              )}
            >
              {msg.thinking ? (
                <details className="w-full text-[11px] rounded-lg bg-gray-50 dark:bg-neutral-800/50 border border-gray-200/80 dark:border-neutral-700/60 px-2.5 py-1.5 text-gray-500 dark:text-gray-400">
                  <summary className="cursor-pointer select-none font-medium text-gray-600 dark:text-gray-300">
                    思考过程（{msg.thinking.length} 字）
                  </summary>
                  <div className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed">
                    {msg.thinking}
                  </div>
                </details>
              ) : null}

              {msg.tools && msg.tools.length > 0 ? (
                <div className="w-full space-y-1">
                  {msg.tools.map((tool) => (
                    <div
                      key={tool.id}
                      className="flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-md bg-gray-100 dark:bg-neutral-800/80 text-gray-600 dark:text-gray-300 border border-gray-200/70 dark:border-neutral-700/60"
                    >
                      {tool.status === "running" ? (
                        <Loader2
                          size={12}
                          className="animate-spin text-indigo-500 shrink-0"
                        />
                      ) : tool.status === "ok" ? (
                        <CheckCircle2
                          size={12}
                          className="text-emerald-500 shrink-0"
                        />
                      ) : (
                        <AlertTriangle
                          size={12}
                          className="text-amber-500 shrink-0"
                        />
                      )}
                      <Wrench size={11} className="opacity-60 shrink-0" />
                      <span className="font-mono text-[10px] opacity-75 shrink-0">
                        {tool.name}
                      </span>
                      <span className="truncate">{tool.summary}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {msg.content ? (
                <div
                  className={clsx(
                    "max-w-[92%] rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words",
                    msg.role === "user"
                      ? "bg-indigo-600 text-white"
                      : msg.isError
                        ? "bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900"
                        : "bg-gray-100 dark:bg-neutral-800 text-gray-800 dark:text-gray-100",
                  )}
                >
                  {msg.content}
                </div>
              ) : null}
            </div>
          ))
        )}

        {isRunning && statusText ? (
          <div className="flex items-center gap-2 text-xs text-indigo-600 dark:text-indigo-400">
            <Loader2 size={13} className="animate-spin" />
            <span>{statusText}</span>
          </div>
        ) : null}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="p-3 border-t border-gray-200 dark:border-neutral-800 bg-white dark:bg-neutral-900">
        {!canEdit ? (
          <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 rounded-lg px-3 py-2 text-center">
            当前画布为只读权限，无法使用 AI 编辑
          </div>
        ) : (
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="描述你想画的图，或让 AI 修改当前画布... (Enter 发送)"
              disabled={isRunning}
              className="flex-1 resize-none rounded-xl border border-gray-300 dark:border-neutral-700 bg-gray-50 dark:bg-neutral-800/70 px-3 py-2 text-xs text-gray-900 dark:text-gray-100 outline-none focus:border-indigo-500 disabled:opacity-60"
            />
            {isRunning ? (
              <button
                type="button"
                onClick={handleStop}
                className="p-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white transition-colors shrink-0"
                title="停止生成"
              >
                <Square size={15} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={!input.trim()}
                className="p-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white transition-colors shrink-0"
                title="发送"
              >
                <Send size={15} />
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
