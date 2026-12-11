import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Loader2,
  MousePointerClick,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import clsx from "clsx";
import { toast } from "sonner";
import {
  fetchAiSession,
  streamAiAgentChat,
  submitAiSnapshot,
  testAiConnection,
  type AgentStreamEvent,
} from "../../api/ai";
import {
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
import { AiExecutionTrace, type ToolTraceItem } from "./AiExecutionTrace";
import { AiSettingsSheet } from "./AiSettingsSheet";
import { AiMarkdown } from "./AiMarkdown";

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
  drawingId?: string;
  drawingName: string;
  onRenameDrawing: (name: string) => Promise<void>;
}

const getSessionStorageKey = (drawingId?: string) =>
  `excaliai_active_session_${drawingId || "default"}`;

const resolveActiveSessionId = (drawingId?: string): string => {
  const fallback = drawingId ? `drawing-${drawingId}` : `excali-default`;
  try {
    const saved = window.localStorage.getItem(getSessionStorageKey(drawingId));
    if (saved && /^[A-Za-z0-9_-]{3,64}$/.test(saved)) return saved;
  } catch {
    // Ignore storage errors.
  }
  return fallback;
};

const createNextSessionId = (drawingId?: string): string => {
  const prefix = drawingId ? `drawing-${drawingId.slice(0, 12)}` : "excali";
  const next = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  try {
    window.localStorage.setItem(getSessionStorageKey(drawingId), next);
  } catch {
    // Ignore storage errors.
  }
  return next;
};

export const AiAgentSidebar: React.FC<AiAgentSidebarProps> = ({
  isOpen,
  onClose,
  excalidrawAPIRef,
  canEdit,
  drawingId,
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
  const [isTesting, setIsTesting] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState(() =>
    resolveActiveSessionId(drawingId),
  );
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [input, setInput] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [selectedCount, setSelectedCount] = useState(0);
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

  // Auto-load persisted OpenHarness session for the active drawing/sessionId.
  useEffect(() => {
    let cancelled = false;
    setIsLoadingHistory(true);
    fetchAiSession(sessionId)
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res.messages) && res.messages.length > 0) {
          setMessages(res.messages);
        }
      })
      .catch(() => {
        // Non-fatal: start with empty chat if session cannot be fetched.
      })
      .finally(() => {
        if (!cancelled) setIsLoadingHistory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  // Keep a lightweight live count of selected elements on the canvas while open.
  useEffect(() => {
    if (!isOpen) return;
    const syncSelection = () => {
      const selectedMap =
        excalidrawAPIRef.current?.getAppState?.()?.selectedElementIds || {};
      const count = Object.keys(selectedMap).filter((id) =>
        Boolean(selectedMap[id]),
      ).length;
      setSelectedCount((prev) => (prev === count ? prev : count));
    };
    syncSelection();
    const timer = window.setInterval(syncSelection, 600);
    return () => window.clearInterval(timer);
  }, [excalidrawAPIRef, isOpen]);

  if (!isOpen) return null;

  const configReady = isAiConfigReady(config);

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
        ? "已临时保存到当前标签页（关闭即清除）"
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

  const handleNewChat = () => {
    if (isRunning) return;
    setMessages([]);
    setSessionId(createNextSessionId(drawingId));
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
      setDraftConfig(config);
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
    setShowSettings(false);
    setIsRunning(true);
    setStatusText("正在连接 Agent...");

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const currentElements =
      excalidrawAPIRef.current?.getSceneElements?.() || [];
    const selectedMap =
      excalidrawAPIRef.current?.getAppState?.()?.selectedElementIds || {};
    const selectedElementIds = Object.keys(selectedMap).filter((id) =>
      Boolean(selectedMap[id]),
    );

    const updateAssistant = (updater: (msg: ChatMessage) => ChatMessage) => {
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
          thinking: config.thinking === true,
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
      className="fixed top-[4.75rem] right-3 bottom-3 z-20 w-[408px] max-w-[calc(100vw-24px)] ui-card overflow-hidden flex flex-col"
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between px-4 py-3 border-b-2 border-slate-100 dark:border-neutral-800 bg-white dark:bg-neutral-900">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl border-2 border-slate-800 dark:border-indigo-400/50 bg-indigo-600 text-white shadow-[1.5px_1.5px_0px_0px_rgba(30,41,59,0.85)] flex items-center justify-center shrink-0">
            <Sparkles size={15} />
          </div>
          <div className="min-w-0">
            <div className="font-display text-base text-slate-900 dark:text-white leading-none">
              Excali.ai
            </div>
            <div className="text-[11px] text-slate-500 dark:text-neutral-400 truncate mt-1">
              {configReady
                ? `${config.model} · ${config.storageMode === "session" ? "临时" : "本地"}`
                : "点击右侧配置模型"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1">
          {messages.length > 0 && !showSettings ? (
            <button
              type="button"
              onClick={handleNewChat}
              disabled={isRunning}
              className="ui-toolbar-button !h-8 !w-8"
              title="新建对话"
            >
              <Plus size={16} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setDraftConfig(config);
              setShowSettings((v) => !v);
            }}
            className={clsx(
              "ui-toolbar-button !h-8 !w-8",
              showSettings &&
                "!bg-indigo-50 !text-indigo-600 dark:!bg-indigo-950/60 dark:!text-indigo-400",
            )}
            title="模型与浏览器存储设置"
          >
            <SlidersHorizontal size={15} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ui-toolbar-button !h-8 !w-8"
            title="收起 AI 助手"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Main Content: either Settings Sheet or Chat Stream */}
      {showSettings ? (
        <AiSettingsSheet
          draftConfig={draftConfig}
          onChange={setDraftConfig}
          onSave={handleSaveConfig}
          onClear={handleClearConfig}
          onTest={handleTestConnection}
          onClose={() => setShowSettings(false)}
          isTesting={isTesting}
          canClose={configReady}
        />
      ) : (
        <>
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 bg-white dark:bg-neutral-900">
            {isLoadingHistory && messages.length === 0 ? (
              <div className="h-full flex items-center justify-center gap-2 text-xs text-slate-400 dark:text-neutral-500">
                <Loader2 size={14} className="animate-spin" />
                <span>正在恢复历史会话...</span>
              </div>
            ) : messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 py-10 space-y-2.5">
                <div className="w-11 h-11 rounded-2xl border-2 border-slate-800 dark:border-indigo-400/50 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 shadow-[2px_2px_0px_0px_rgba(30,41,59,0.85)] flex items-center justify-center">
                  <Sparkles size={20} />
                </div>
                <h2 className="font-display text-2xl text-slate-900 dark:text-white leading-snug pt-1">
                  你想画一张什么图？
                </h2>
                <p className="text-xs text-slate-500 dark:text-neutral-400 leading-relaxed max-w-[260px]">
                  描述架构、时序或框选画布局部让我优化，所有修改均支持{" "}
                  <kbd className="px-1.5 py-0.5 rounded-md border border-slate-200 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-800 font-mono text-[10px]">
                    Ctrl+Z
                  </kbd>{" "}
                  撤销。
                </p>
              </div>
            ) : (
              messages.map((msg, idx) => {
                const isLastAssistant =
                  msg.role === "assistant" && idx === messages.length - 1;
                return (
                  <div
                    key={msg.id}
                    className={clsx(
                      "flex flex-col gap-2",
                      msg.role === "user" ? "items-end" : "items-start",
                    )}
                  >
                    {msg.role === "assistant" ? (
                      <AiExecutionTrace
                        tools={msg.tools}
                        thinking={msg.thinking}
                        isStreaming={isRunning && isLastAssistant}
                      />
                    ) : null}

                    {msg.content ? (
                      <div
                        className={clsx(
                          "max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words",
                          msg.role === "user"
                            ? "border-2 border-slate-800 dark:border-indigo-400/50 bg-indigo-600 text-white shadow-[2px_2px_0px_0px_rgba(30,41,59,0.85)] whitespace-pre-wrap"
                            : msg.isError
                              ? "ui-alert-error !text-xs w-full whitespace-pre-wrap"
                              : "border border-slate-200 dark:border-neutral-800 bg-slate-50/90 dark:bg-neutral-800/70 text-slate-800 dark:text-neutral-100",
                        )}
                      >
                        {msg.role === "assistant" && !msg.isError ? (
                          <AiMarkdown content={msg.content} />
                        ) : (
                          msg.content
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}

            {isRunning && statusText ? (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-900 text-xs font-medium text-indigo-700 dark:text-indigo-300">
                <Loader2 size={13} className="animate-spin" />
                <span>{statusText}</span>
              </div>
            ) : null}
            <div ref={messagesEndRef} />
          </div>

          {/* Stitch-style Integrated Prompt Composer */}
          <div className="p-3 border-t-2 border-slate-100 dark:border-neutral-800 bg-slate-50/60 dark:bg-neutral-950/60">
            {!canEdit ? (
              <div className="text-xs font-medium text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-xl px-3 py-2.5 text-center">
                当前画布为只读权限，无法使用 AI 编辑
              </div>
            ) : (
              <div className="rounded-2xl border-2 border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 focus-within:border-slate-800 dark:focus-within:border-indigo-400 focus-within:shadow-[2px_2px_0px_0px_rgba(30,41,59,0.85)] dark:focus-within:shadow-[2px_2px_0px_0px_rgba(129,140,248,0.25)] transition-all">
                <textarea
                  rows={3}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                  placeholder={
                    selectedCount > 0
                      ? `针对已选中的 ${selectedCount} 个元素描述修改...`
                      : "描述架构、流程或局部修改... (Enter 发送，Shift+Enter 换行)"
                  }
                  disabled={isRunning}
                  className="w-full resize-none bg-transparent px-3.5 pt-3 pb-1.5 text-[13px] text-slate-900 dark:text-neutral-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500 outline-none focus-visible:outline-none disabled:opacity-60"
                />

                {/* Composer Footer Bar */}
                <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5 pt-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {selectedCount > 0 ? (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-800 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 shrink-0"
                        title="Agent 将优先感知你当前框选的画布元素"
                      >
                        <MousePointerClick size={12} />
                        <span>已选 {selectedCount}</span>
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        setDraftConfig(config);
                        setShowSettings(true);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-slate-500 dark:text-neutral-400 hover:bg-slate-100 dark:hover:bg-neutral-800 hover:text-slate-800 dark:hover:text-neutral-200 transition-colors truncate max-w-[180px]"
                      title="切换模型或浏览器存储设置"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                      <span className="truncate">
                        {configReady ? config.model : "配置模型"}
                      </span>
                    </button>
                  </div>

                  {isRunning ? (
                    <button
                      type="button"
                      onClick={handleStop}
                      className="ui-button-danger !px-3 !py-1.5 !text-xs !rounded-xl shrink-0"
                      title="停止生成"
                    >
                      <Square size={12} className="fill-current" />
                      <span>停止</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleSend()}
                      disabled={!input.trim()}
                      className="ui-button-primary !px-3 !py-1.5 !text-xs !rounded-xl shrink-0"
                      title="发送"
                    >
                      <ArrowUp size={14} />
                      <span>生成</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
};
