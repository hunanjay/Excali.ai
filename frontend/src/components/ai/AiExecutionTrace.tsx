import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Sparkles,
} from "lucide-react";
import clsx from "clsx";

export interface ToolTraceItem {
  id: string;
  name: string;
  summary: string;
  status: "running" | "ok" | "warn";
}

interface AiExecutionTraceProps {
  tools?: ToolTraceItem[];
  thinking?: string;
  isStreaming?: boolean;
}

export const AiExecutionTrace: React.FC<AiExecutionTraceProps> = ({
  tools = [],
  thinking,
  isStreaming = false,
}) => {
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);

  if (tools.length === 0 && !thinking) return null;

  const hasRunning = tools.some((t) => t.status === "running");
  const hasWarn = tools.some((t) => t.status === "warn");
  const isExpanded =
    manualExpanded !== null ? manualExpanded : isStreaming || hasRunning;

  const activeTool = [...tools].reverse().find((t) => t.status === "running");
  const lastTool = tools[tools.length - 1];

  const headerLabel = hasRunning
    ? activeTool?.summary || "正在执行画布操作..."
    : tools.length > 0
      ? `已执行 ${tools.length} 个步骤${lastTool ? ` · ${lastTool.summary}` : ""}`
      : `思考过程（${thinking?.length || 0} 字）`;

  return (
    <div className="w-full rounded-xl border border-slate-200 dark:border-neutral-700/80 bg-slate-50/90 dark:bg-neutral-800/50 overflow-hidden transition-all">
      <button
        type="button"
        onClick={() => setManualExpanded((prev) => !(prev ?? isExpanded))}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-100/80 dark:hover:bg-neutral-800 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {hasRunning || (isStreaming && tools.length === 0) ? (
            <Loader2
              size={13}
              className="animate-spin text-indigo-600 dark:text-indigo-400 shrink-0"
            />
          ) : hasWarn ? (
            <AlertTriangle size={13} className="text-amber-500 shrink-0" />
          ) : (
            <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />
          )}
          <span className="font-medium text-slate-700 dark:text-neutral-200 truncate">
            {headerLabel}
          </span>
        </div>
        <span className="text-slate-400 dark:text-neutral-500 shrink-0">
          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
      </button>

      {isExpanded ? (
        <div className="px-3 pb-2.5 pt-1 border-t border-slate-200/70 dark:border-neutral-700/60 space-y-2">
          {thinking ? (
            <div className="rounded-lg bg-white/80 dark:bg-neutral-900/70 border border-slate-200/70 dark:border-neutral-700/60 px-2.5 py-2">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 mb-1">
                <Sparkles size={10} />
                <span>Thinking</span>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-500 dark:text-neutral-400 whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
                {thinking}
              </p>
            </div>
          ) : null}

          {tools.length > 0 ? (
            <ol className="relative space-y-1.5 pl-4 before:content-[''] before:absolute before:left-[5px] before:top-1.5 before:bottom-1.5 before:w-px before:bg-slate-200 dark:before:bg-neutral-700">
              {tools.map((tool) => (
                <li
                  key={tool.id}
                  className="relative flex items-start justify-between gap-2 text-[11px]"
                >
                  <span
                    className={clsx(
                      "absolute -left-4 top-1 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-neutral-900",
                      tool.status === "running"
                        ? "bg-indigo-500 animate-pulse"
                        : tool.status === "ok"
                          ? "bg-emerald-500"
                          : "bg-amber-500",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <span className="font-mono text-[10px] font-semibold text-slate-500 dark:text-neutral-400 mr-1.5">
                      {tool.name}
                    </span>
                    <span className="text-slate-700 dark:text-neutral-200 break-words">
                      {tool.summary}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
