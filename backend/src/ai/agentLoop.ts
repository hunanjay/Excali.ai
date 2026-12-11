import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  AgentGatewayClient,
  EventBus,
  McpGatewayClient,
  OpenAICompatibleProvider,
  RulePolicy,
  SqliteSessionPersistence,
  ToolRegistry,
  run,
  type HarnessEvent,
  type Message,
  type SessionStoreHandle,
  type SystemPromptSection,
} from "@hunanjay/oh-core";
import { checkCanvasLayout, type AgentElementSpec } from "./layoutCheck";
import { computeAutoLayout, computeGroupOrFrame } from "./layoutTools";
import { DIAGRAM_SKILL_SECTIONS } from "./diagramSkills";
import {
  runExcalidrawCheck,
  runExcalidrawDiagram,
  runExcalidrawMermaid,
  runExcalidrawRenderPng,
  type OfficialDiagramSpec,
} from "./excalidrawCli";
import {
  extractDiagramStructureFromImages,
  type ImageAttachment,
} from "./imageToDiagram";

export interface AiRequestConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  thinking?: boolean;
}

export interface ChatHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface DiagramGroupSpec {
  id: string;
  label: string;
}

export interface DiagramNodeSpec {
  id: string;
  label: string;
  kind?: "client" | "gateway" | "service" | "database" | "queue" | "external" | "decision" | "note";
  group?: string;
}

export interface DiagramEdgeSpec {
  from: string;
  to: string;
  label?: string;
  style?: "solid" | "dashed";
}

export type CanvasOp =
  | {
      type: "upsert_elements";
      elements: AgentElementSpec[];
    }
  | {
      type: "delete_elements";
      ids: string[];
    }
  | {
      type: "clear_canvas";
    }
  | {
      type: "render_mermaid";
      mermaidCode: string;
      mode: "replace" | "append";
    }
  | {
      type: "apply_excalidraw_scene";
      elements: unknown[];
      files?: Record<string, unknown>;
      mode: "replace" | "append";
    }
  | {
      type: "rename_drawing";
      name: string;
    };

export type AgentStreamEvent =
  | { type: "status"; message: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; id: string; name: string; summary: string }
  | { type: "tool_result"; id: string; name: string; ok: boolean; summary: string }
  | { type: "canvas_ops"; ops: CanvasOp[] }
  | { type: "request_snapshot"; requestId: string }
  | { type: "assistant_message"; content: string }
  | { type: "done" }
  | { type: "error"; message: string };

const MAX_AGENT_TURNS = 8;

const SYSTEM_PROMPT = `You are Excali.ai, an expert diagramming and visual architecture AI assistant embedded inside an Excalidraw whiteboard, powered by OpenHarness.

You have 11 built-in canvas tools (plus any connected external MCP or Subagent tools):
1. \`create_diagram\`: **PREFERRED tool for building new architecture diagrams, multi-tier systems, pipelines, and topologies.** Pass semantic \`groups\`, \`nodes\` (with \`kind\`), and \`edges\` — the Dagre layout engine automatically computes zero-overlap positions, obstacle-avoiding arrows, and semantic colors! No manual x/y coordinates needed.
2. \`render_mermaid\`: Convert Mermaid syntax (sequenceDiagram, erDiagram, classDiagram, stateDiagram-v2) into editable Excalidraw shapes.
3. \`get_canvas_summary\`: Inspect all elements currently on the canvas (ids, types, positions, sizes, labels, connections).
4. \`read_selected_elements\`: Inspect ONLY the elements the user currently has selected on the canvas. Call this first when the user refers to "选中的", "这部分", or their selection.
5. \`upsert_elements\`: Create or incrementally update individual native Excalidraw elements (best for targeted edits on an existing canvas, adding annotations, or tweaking specific nodes).
6. \`delete_elements\`: Delete specific elements by ID, or clear the entire canvas (\`clearAll: true\`).
7. \`auto_layout\`: Automatically compute clean layered (TB / LR) or grid coordinates with even spacing for existing native elements.
8. \`group_or_frame\`: Wrap a list of existing element IDs inside a padded titled background zone (\`style: "zone"\`) or Excalidraw frame (\`style: "frame"\`).
9. \`check_layout\`: Geometrically validate manually placed native elements for overlaps, arrows cutting through shapes, label overlaps, or broken bindings.
10. \`inspect_viewport\`: Capture a live PNG screenshot of the rendered canvas from the user's browser and run a visual critique.
11. \`rename_drawing\`: Rename the current drawing title. Whenever the user describes a new diagram, architecture, or workflow to generate (and the current drawing title is generic/untitled or does not match the described diagram), ALWAYS call \`rename_drawing\` proactively in the same turn.

Respond concisely in the same language as the user (Chinese if the user writes in Chinese).`;

export const normalizeOpenAiBaseUrl = (rawBaseUrl: string): string =>
  rawBaseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/i, "");

export const resolveChatCompletionsUrl = (rawBaseUrl: string): string =>
  `${normalizeOpenAiBaseUrl(rawBaseUrl)}/chat/completions`;

const normalizeIncomingCanvasElements = (
  rawElements: readonly unknown[],
): Map<string, AgentElementSpec> => {
  const map = new Map<string, AgentElementSpec>();
  const textByContainer = new Map<string, string>();

  for (const item of rawElements) {
    if (!item || typeof item !== "object") continue;
    const el = item as Record<string, unknown>;
    if (el.isDeleted) continue;
    if (
      el.type === "text" &&
      typeof el.containerId === "string" &&
      typeof el.text === "string"
    ) {
      textByContainer.set(el.containerId, el.text);
    }
  }

  for (const item of rawElements) {
    if (!item || typeof item !== "object") continue;
    const el = item as Record<string, unknown>;
    if (el.isDeleted) continue;
    if (typeof el.id !== "string" || typeof el.type !== "string") continue;
    if (el.type === "text" && typeof el.containerId === "string") continue;

    // The stable frontend does not implement sticky-note hit testing. Treat a
    // newer CLI note as an ordinary rectangle for AI summaries and edits; its
    // separately-bound text is still recovered below through containerId.
    const normalizedType = el.type === "stickynote" ? "rectangle" : el.type;
    const validTypes = new Set([
      "rectangle",
      "ellipse",
      "diamond",
      "text",
      "arrow",
      "line",
      "frame",
    ]);
    if (!validTypes.has(normalizedType)) continue;

    const spec: AgentElementSpec = {
      id: el.id,
      type: normalizedType as AgentElementSpec["type"],
      x: typeof el.x === "number" ? Math.round(el.x) : 0,
      y: typeof el.y === "number" ? Math.round(el.y) : 0,
      width: typeof el.width === "number" ? Math.round(el.width) : undefined,
      height: typeof el.height === "number" ? Math.round(el.height) : undefined,
      strokeColor:
        typeof el.strokeColor === "string" ? el.strokeColor : undefined,
      backgroundColor:
        typeof el.backgroundColor === "string" ? el.backgroundColor : undefined,
    };

    const boundLabel = textByContainer.get(el.id);
    if (boundLabel) {
      spec.label = boundLabel;
    } else if (el.type === "text" && typeof el.text === "string") {
      spec.text = el.text;
    } else if (el.type === "frame" && typeof el.name === "string") {
      spec.name = el.name;
    }

    const startBinding = el.startBinding as Record<string, unknown> | null | undefined;
    const endBinding = el.endBinding as Record<string, unknown> | null | undefined;
    if (startBinding && typeof startBinding.elementId === "string") {
      spec.startId = startBinding.elementId;
    }
    if (endBinding && typeof endBinding.elementId === "string") {
      spec.endId = endBinding.elementId;
    }

    map.set(spec.id, spec);
  }

  return map;
};

const runVisionCritique = async (
  config: AiRequestConfig,
  dataUrl: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; critique: string }> => {
  const url = resolveChatCompletionsUrl(config.baseUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiKey && config.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const response = await fetch(url, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: config.model,
      temperature: 0.1,
      max_tokens: 450,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Inspect this Excalidraw diagram screenshot. List any visual defects concisely (overlapping shapes or labels, clipped text, awkward arrow crossings, uneven alignment, unreadable contrast). If the diagram looks clean and well-aligned, reply starting with 'LOOKS_GOOD:' followed by a 1-sentence summary.",
            },
            {
              type: "image_url",
              image_url: { url: dataUrl, detail: "low" },
            },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    return {
      ok: false,
      critique:
        "Model does not support multimodal image input (HTTP " +
        response.status +
        "); rely on check_layout and element coordinates instead.",
    };
  }

  const data = (await response.json().catch(() => ({}))) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const critique = data.choices?.[0]?.message?.content?.trim();
  return {
    ok: true,
    critique: critique || "Visual inspection completed with no defects reported.",
  };
};

export const testOpenAiConnection = async (
  config: AiRequestConfig,
  signal?: AbortSignal,
): Promise<{ ok: boolean; model: string; reply: string }> => {
  const url = resolveChatCompletionsUrl(config.baseUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiKey && config.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const response = await fetch(url, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: "user", content: "Reply with OK." }],
      max_tokens: 16,
      temperature: 0,
    }),
  });

  const rawText = await response.text();
  let parsed: {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`HTTP ${response.status}: ${rawText.slice(0, 200)}`);
  }

  if (!response.ok) {
    throw new Error(parsed?.error?.message || `HTTP ${response.status}`);
  }

  const reply = parsed.choices?.[0]?.message?.content?.trim() || "OK";
  return { ok: true, model: config.model, reply };
};

let sharedSessionPersistence: SqliteSessionPersistence | null = null;

const getSharedSessionPersistence = (): SqliteSessionPersistence => {
  if (sharedSessionPersistence) return sharedSessionPersistence;
  const dbPath =
    process.env.OPENHARNESS_DB_PATH?.trim() ||
    path.resolve(__dirname, "../../.openharness/sessions.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  sharedSessionPersistence = new SqliteSessionPersistence(dbPath);
  return sharedSessionPersistence;
};

const createSharedSessionStore = (
  priorHistory: readonly ChatHistoryMessage[],
  sessionId: string,
  title?: string,
): SessionStoreHandle => {
  const persistence = getSharedSessionPersistence();
  const baseHandle = persistence.forSession(sessionId);

  // Seed prior history only if this session has not been persisted yet.
  if (priorHistory.length > 0 && !baseHandle.load()) {
    const seededMessages: Message[] = priorHistory.map((m) => ({
      role: m.role,
      content: [{ type: "text", text: m.content }],
    }));
    baseHandle.save(sessionId, seededMessages, title || undefined);
  }

  return {
    load: () => baseHandle.load(),
    save: (id, messages, derivedTitle) => {
      baseHandle.save(id, messages, title || derivedTitle);
    },
    appendEvent: (event) => {
      baseHandle.appendEvent(event);
    },
  };
};

const summarizeToolStart = (name: string): string => {
  switch (name) {
    case "get_canvas_summary":
      return "读取当前画布元素";
    case "read_selected_elements":
      return "读取画布当前选中的元素";
    case "upsert_elements":
      return "绘制/更新画布元素";
    case "delete_elements":
      return "删除画布元素";
    case "render_mermaid":
      return "转换 Mermaid 图表";
    case "create_diagram":
      return "使用 Dagre 引擎自动布局并渲染架构图";
    case "auto_layout":
      return "自动排版节点";
    case "group_or_frame":
      return "创建分组区域框";
    case "check_layout":
      return "检查布局重叠与文字溢出";
    case "inspect_viewport":
      return "截取画布进行视觉检查";
    case "rename_drawing":
      return "重命名当前画布";
    default:
      return `调用工具 ${name}`;
  }
};

const summarizeToolResult = (
  name: string,
  rawOutput: string,
  isError: boolean,
): string => {
  if (isError) return rawOutput.slice(0, 120) || `${name} 执行失败`;
  try {
    const parsed = JSON.parse(rawOutput) as Record<string, unknown>;
    if (typeof parsed.summary === "string") return parsed.summary;
  } catch {
    // Plain text tool output (e.g. MCP/Subagent tools)
  }
  return rawOutput.length > 90 ? `${rawOutput.slice(0, 90)}...` : rawOutput;
};

const withTimeout = async <T>(
  promise: Promise<T>,
  ms: number,
): Promise<T> => {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Gateway discovery timed out")), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
};

export interface LoadedSessionMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  tools?: Array<{
    id: string;
    name: string;
    summary: string;
    status: "ok" | "warn";
  }>;
}

export const loadAiSessionMessages = (
  rawSessionId: string,
): { sessionId: string; title?: string; messages: LoadedSessionMessage[] } => {
  const safeId = rawSessionId
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 64);
  if (!safeId) {
    return { sessionId: "", messages: [] };
  }

  const snapshot = getSharedSessionPersistence().load(safeId);
  if (!snapshot || !Array.isArray(snapshot.messages)) {
    return { sessionId: safeId, messages: [] };
  }

  // Index tool results by toolUseId so we can show completed tool summaries.
  const toolResults = new Map<string, { output: string; isError: boolean }>();
  for (const msg of snapshot.messages) {
    for (const block of msg.content) {
      if (block.type === "tool_result") {
        toolResults.set(block.toolUseId, {
          output: block.content,
          isError: Boolean(block.isError),
        });
      }
    }
  }

  const uiMessages: LoadedSessionMessage[] = [];
  let pendingTools: NonNullable<LoadedSessionMessage["tools"]> = [];
  let pendingThinking = "";

  for (let i = 0; i < snapshot.messages.length; i++) {
    const msg = snapshot.messages[i];
    if (msg.role === "user") {
      const text = msg.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (text) {
        // Flush any dangling assistant tool turn before a new user turn
        if (pendingTools.length > 0 || pendingThinking) {
          uiMessages.push({
            id: `hist-a-${i}-flush`,
            role: "assistant",
            content: "",
            thinking: pendingThinking || undefined,
            tools: pendingTools.length > 0 ? pendingTools : undefined,
          });
          pendingTools = [];
          pendingThinking = "";
        }
        uiMessages.push({
          id: `hist-u-${i}`,
          role: "user",
          content: text,
        });
      }
    } else if (msg.role === "assistant") {
      const thinkingText = msg.content
        .filter(
          (b): b is { type: "thinking"; thinking: string } =>
            b.type === "thinking",
        )
        .map((b) => b.thinking)
        .join("")
        .trim();
      if (thinkingText) {
        pendingThinking = pendingThinking
          ? `${pendingThinking}\n${thinkingText}`
          : thinkingText;
      }

      for (const block of msg.content) {
        if (block.type === "tool_use") {
          const res = toolResults.get(block.id);
          pendingTools.push({
            id: block.id,
            name: block.name,
            summary: res
              ? summarizeToolResult(block.name, res.output, res.isError)
              : summarizeToolStart(block.name),
            status: res?.isError ? "warn" : "ok",
          });
        }
      }

      const text = msg.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();

      const hasToolUse = msg.content.some((b) => b.type === "tool_use");
      if (text || !hasToolUse) {
        uiMessages.push({
          id: `hist-a-${i}`,
          role: "assistant",
          content: text,
          thinking: pendingThinking || undefined,
          tools: pendingTools.length > 0 ? pendingTools : undefined,
        });
        pendingTools = [];
        pendingThinking = "";
      }
    }
  }

  if (pendingTools.length > 0 || pendingThinking) {
    uiMessages.push({
      id: `hist-a-tail`,
      role: "assistant",
      content: "",
      thinking: pendingThinking || undefined,
      tools: pendingTools.length > 0 ? pendingTools : undefined,
    });
  }

  return {
    sessionId: safeId,
    title: snapshot.title,
    messages: uiMessages,
  };
};

const inferVendorFromBaseUrl = (
  baseUrl: string,
): "openai" | "deepseek" | "volcengine" | "qwen" | undefined => {
  const lower = baseUrl.toLowerCase();
  if (lower.includes("deepseek.com")) return "deepseek";
  if (lower.includes("api.openai.com")) return "openai";
  if (lower.includes("dashscope.aliyuncs.com")) return "qwen";
  if (lower.includes("volces.com")) return "volcengine";
  return undefined;
};

export const runAiAgentLoop = async ({
  config,
  history,
  canvasElements,
  selectedElementIds = [],
  drawingName,
  sessionId: incomingSessionId,
  attachments = [],
  requestSnapshot,
  emit,
  signal,
}: {
  config: AiRequestConfig;
  history: ChatHistoryMessage[];
  canvasElements: readonly unknown[];
  selectedElementIds?: readonly string[];
  drawingName?: string;
  sessionId?: string;
  attachments?: readonly ImageAttachment[];
  requestSnapshot?: (requestId: string) => Promise<string | null>;
  emit: (event: AgentStreamEvent) => void;
  signal?: AbortSignal;
}): Promise<void> => {
  const workingCanvas = normalizeIncomingCanvasElements(canvasElements);
  let rawSceneElements: unknown[] = [...canvasElements];
  const selectedIdSet = new Set(selectedElementIds);
  let currentDrawingName = drawingName?.trim() || "";
  const baseUrl = normalizeOpenAiBaseUrl(config.baseUrl);
  const apiKey = config.apiKey?.trim() || "not-needed";
  const vendor = inferVendorFromBaseUrl(baseUrl);
  const thinkingEnabled = config.thinking === true;

  const provider = new OpenAICompatibleProvider({
    vendor,
    baseUrl,
    apiKey,
    model: config.model,
    temperature: 0.2,
    thinking: thinkingEnabled,
    maxTokens: thinkingEnabled ? 8_192 : 4_096,
  });

  const tools = new ToolRegistry({
    timeoutMs: 30_000,
    maxOutputChars: 16_000,
  });

  // 1. get_canvas_summary (parallel read-only)
  tools.register({
    name: "get_canvas_summary",
    description:
      "Inspect all elements currently on the Excalidraw canvas, including IDs, types, coordinates, sizes, labels, and arrow bindings.",
    parallel: true,
    inputSchema: { type: "object", properties: {} },
    run: () => {
      const items = Array.from(workingCanvas.values());
      return {
        content: JSON.stringify({
          summary: `已读取 ${items.length} 个画布元素`,
          elementCount: items.length,
          selectedCount: selectedIdSet.size,
          elements: items.slice(0, 120),
        }),
      };
    },
  });

  // 2. read_selected_elements (parallel read-only)
  tools.register({
    name: "read_selected_elements",
    description:
      "Read only the elements currently selected by the user on the canvas. Use this when the user refers to their selection.",
    parallel: true,
    inputSchema: { type: "object", properties: {} },
    run: () => {
      const selectedItems = Array.from(workingCanvas.values()).filter((el) =>
        selectedIdSet.has(el.id),
      );
      return {
        content: JSON.stringify({
          summary:
            selectedItems.length > 0
              ? `已读取 ${selectedItems.length} 个选中元素`
              : "当前没有选中的元素",
          selectedCount: selectedItems.length,
          elements: selectedItems,
        }),
      };
    },
  });

  // 3. upsert_elements (serial write)
  tools.register({
    name: "upsert_elements",
    description:
      "Create new native Excalidraw elements or update existing ones (matched by id). Supports shapes with labels, standalone text, frames, and bound arrows.",
    inputSchema: {
      type: "object",
      properties: {
        elements: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              type: {
                type: "string",
                enum: [
                  "rectangle",
                  "ellipse",
                  "diamond",
                  "text",
                  "arrow",
                  "line",
                  "frame",
                ],
              },
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              label: { type: "string" },
              text: { type: "string" },
              name: { type: "string" },
              fontSize: { type: "number" },
              strokeColor: { type: "string" },
              backgroundColor: { type: "string" },
              fillStyle: {
                type: "string",
                enum: ["solid", "hachure", "cross-hatch"],
              },
              strokeWidth: { type: "number" },
              strokeStyle: {
                type: "string",
                enum: ["solid", "dashed", "dotted"],
              },
              roughness: { type: "number" },
              opacity: { type: "number" },
              roundness: { type: "boolean" },
              startId: { type: "string" },
              endId: { type: "string" },
              points: {
                type: "array",
                items: { type: "array", items: { type: "number" } },
              },
              zOrder: { type: "string", enum: ["back", "front"] },
            },
            required: ["id", "type", "x", "y"],
          },
        },
      },
      required: ["elements"],
    },
    run: (args) => {
      const rawList = Array.isArray(args.elements) ? args.elements : [];
      const validElements: AgentElementSpec[] = [];
      for (const raw of rawList) {
        if (!raw || typeof raw !== "object") continue;
        const el = raw as AgentElementSpec;
        if (
          typeof el.id === "string" &&
          typeof el.type === "string" &&
          typeof el.x === "number" &&
          typeof el.y === "number"
        ) {
          workingCanvas.set(el.id, el);
          validElements.push(el);
        }
      }
      if (validElements.length > 0) {
        emit({
          type: "canvas_ops",
          ops: [{ type: "upsert_elements", elements: validElements }],
        });
      }
      return {
        content: JSON.stringify({
          ok: true,
          summary: `已绘制/更新 ${validElements.length} 个元素`,
          upsertedCount: validElements.length,
          totalElements: workingCanvas.size,
        }),
      };
    },
  });

  // 4. delete_elements (serial write)
  tools.register({
    name: "delete_elements",
    description:
      "Delete elements by ID, or clear the entire canvas when clearAll is true.",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" } },
        clearAll: { type: "boolean" },
      },
    },
    run: (args) => {
      const clearAll = args.clearAll === true;
      const ids = Array.isArray(args.ids)
        ? args.ids.filter((id): id is string => typeof id === "string")
        : [];
      if (clearAll) {
        workingCanvas.clear();
        emit({ type: "canvas_ops", ops: [{ type: "clear_canvas" }] });
      } else if (ids.length > 0) {
        for (const id of ids) workingCanvas.delete(id);
        emit({ type: "canvas_ops", ops: [{ type: "delete_elements", ids }] });
      }
      return {
        content: JSON.stringify({
          ok: true,
          summary: clearAll ? "已清空画布" : `已删除 ${ids.length} 个元素`,
          remainingElements: workingCanvas.size,
        }),
      };
    },
  });

  // 5. render_mermaid (powered by official @excalidraw/cli mermaid)
  tools.register({
    name: "render_mermaid",
    description:
      "Convert Mermaid syntax (flowchart, sequenceDiagram, classDiagram, erDiagram, stateDiagram-v2, mindmap, gantt, quadrantChart, timeline) into 100% editable Excalidraw elements using the official @excalidraw/cli engine with real font metrics and automatic layout check.",
    timeoutMs: 40_000,
    inputSchema: {
      type: "object",
      properties: {
        mermaidCode: { type: "string" },
        title: { type: "string" },
        style: { type: "string", enum: ["excalidraw", "clean"] },
        mode: { type: "string", enum: ["replace", "append"] },
      },
      required: ["mermaidCode"],
    },
    run: async (args, ctx) => {
      const mermaidCode =
        typeof args.mermaidCode === "string"
          ? args.mermaidCode
              .replace(/^```(?:mermaid)?\s*/i, "")
              .replace(/\s*```$/i, "")
              .trim()
          : "";
      if (!mermaidCode) {
        return { content: JSON.stringify({ ok: false, error: "Empty mermaidCode" }), isError: true };
      }
      const mode: "replace" | "append" =
        args.mode === "replace" || args.mode === "append"
          ? args.mode
          : rawSceneElements.length === 0
            ? "replace"
            : "append";
      const title =
        typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
      const style = args.style === "clean" ? "clean" : "excalidraw";

      const cliRes = await runExcalidrawMermaid(
        mermaidCode,
        { title, style },
        ctx.signal,
      );

      if (mode === "replace") {
        rawSceneElements = [...cliRes.elements];
        workingCanvas.clear();
      } else {
        rawSceneElements = [...rawSceneElements, ...cliRes.elements];
      }
      for (const [k, v] of normalizeIncomingCanvasElements(cliRes.elements)) {
        workingCanvas.set(k, v);
      }

      emit({
        type: "canvas_ops",
        ops: [
          {
            type: "apply_excalidraw_scene",
            elements: cliRes.elements,
            files: cliRes.files,
            mode,
          },
        ],
      });

      return {
        content: JSON.stringify({
          ok: true,
          summary: `官方 CLI 已生成 ${cliRes.elements.length} 个可编辑元素（${cliRes.layoutIssues.length} 个布局提示）`,
          elementCount: cliRes.elements.length,
          layoutIssues: cliRes.layoutIssues,
        }),
      };
    },
  });

  // 5b. create_diagram (powered by official @excalidraw/cli diagram)
  tools.register({
    name: "create_diagram",
    description:
      "Build a clean, automatically laid-out architecture diagram from semantic groups, nodes, and edges using the official @excalidraw/cli diagram engine (elbow arrows, semantic colors, real font sizing, and built-in layout check).",
    timeoutMs: 40_000,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Optional diagram title." },
        direction: {
          type: "string",
          enum: ["DOWN", "RIGHT", "TB", "LR"],
          description: "DOWN/TB = top-to-bottom layered architecture (default), RIGHT/LR = left-to-right pipeline.",
        },
        style: {
          type: "string",
          enum: ["excalidraw", "clean"],
          description: "excalidraw (hand-drawn, default) or clean (smooth strokes).",
        },
        mode: {
          type: "string",
          enum: ["replace", "append"],
          description: "Replace the canvas (default for new diagrams) or append beside existing elements.",
        },
        groups: {
          type: "array",
          description: "Logical tiers or domains (e.g. Frontend, API Gateway, Core Services, Data Storage).",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
            },
            required: ["id", "label"],
          },
        },
        nodes: {
          type: "array",
          description: "Diagram nodes. Each node can belong to a group and have a semantic kind for automatic shape & coloring.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              kind: {
                type: "string",
                enum: [
                  "default",
                  "client",
                  "service",
                  "database",
                  "queue",
                  "external",
                  "warning",
                  "decision",
                  "terminal",
                  "note",
                ],
              },
              group: { type: "string", description: "Optional group id." },
            },
            required: ["id", "label"],
          },
        },
        edges: {
          type: "array",
          description: "Directed connections between node IDs.",
          items: {
            type: "object",
            properties: {
              from: { type: "string" },
              to: { type: "string" },
              label: { type: "string" },
              kind: {
                type: "string",
                enum: ["default", "success", "failure", "warning", "info"],
              },
            },
            required: ["from", "to"],
          },
        },
      },
      required: ["nodes", "edges"],
    },
    run: async (args, ctx) => {
      const direction: "DOWN" | "RIGHT" =
        args.direction === "RIGHT" || args.direction === "LR" ? "RIGHT" : "DOWN";
      const mode: "replace" | "append" =
        args.mode === "append" ? "append" : "replace";
      const title =
        typeof args.title === "string" && args.title.trim().length > 0
          ? args.title.trim()
          : undefined;
      const style = args.style === "clean" ? "clean" : "excalidraw";

      const validKinds = new Set([
        "default",
        "service",
        "database",
        "queue",
        "client",
        "external",
        "warning",
        "decision",
        "terminal",
        "note",
      ]);

      const groups = Array.isArray(args.groups)
        ? args.groups.filter(
            (g): g is { id: string; label: string } =>
              Boolean(g) &&
              typeof (g as { id?: unknown }).id === "string" &&
              typeof (g as { label?: unknown }).label === "string",
          )
        : [];
      const nodes = Array.isArray(args.nodes)
        ? args.nodes
            .filter(
              (n): n is Record<string, unknown> =>
                Boolean(n) &&
                typeof (n as { id?: unknown }).id === "string" &&
                typeof (n as { label?: unknown }).label === "string",
            )
            .map((n) => ({
              id: String(n.id),
              label: String(n.label),
              kind: (typeof n.kind === "string" && validKinds.has(n.kind)
                ? n.kind
                : n.kind === "gateway"
                  ? "service"
                  : "default") as OfficialDiagramSpec["nodes"][number]["kind"],
              ...(typeof n.group === "string" ? { group: n.group } : {}),
            }))
        : [];
      const edges = Array.isArray(args.edges)
        ? args.edges
            .filter(
              (e): e is Record<string, unknown> =>
                Boolean(e) &&
                typeof (e as { from?: unknown }).from === "string" &&
                typeof (e as { to?: unknown }).to === "string",
            )
            .map((e) => ({
              from: String(e.from),
              to: String(e.to),
              ...(typeof e.label === "string" && e.label.trim()
                ? { label: e.label.trim() }
                : {}),
              ...(typeof e.kind === "string" &&
              ["default", "success", "failure", "warning", "info"].includes(e.kind)
                ? { kind: e.kind as OfficialDiagramSpec["edges"][number]["kind"] }
                : {}),
            }))
        : [];

      if (nodes.length === 0) {
        return {
          content: JSON.stringify({ ok: false, error: "At least one node is required." }),
          isError: true,
        };
      }

      const spec: OfficialDiagramSpec = {
        ...(title ? { title } : {}),
        direction,
        style,
        ...(groups.length > 0 ? { groups } : {}),
        nodes,
        edges,
      };

      const cliRes = await runExcalidrawDiagram(spec, ctx.signal);

      if (mode === "replace") {
        rawSceneElements = [...cliRes.elements];
        workingCanvas.clear();
      } else {
        rawSceneElements = [...rawSceneElements, ...cliRes.elements];
      }
      for (const [k, v] of normalizeIncomingCanvasElements(cliRes.elements)) {
        workingCanvas.set(k, v);
      }

      emit({
        type: "canvas_ops",
        ops: [
          {
            type: "apply_excalidraw_scene",
            elements: cliRes.elements,
            files: cliRes.files,
            mode,
          },
        ],
      });

      return {
        content: JSON.stringify({
          ok: true,
          summary: `官方 CLI 已生成架构图（${cliRes.elements.length} 个原生元素，${cliRes.layoutIssues.length} 个布局提示）`,
          elementCount: cliRes.elements.length,
          layoutIssues: cliRes.layoutIssues,
          warnings: cliRes.warnings,
        }),
      };
    },
  });

  // 6. auto_layout (serial write)
  tools.register({
    name: "auto_layout",
    description:
      "Automatically arrange nodes into clean layered rows/columns (TB / LR) or a grid with even spacing, updating connected arrows.",
    inputSchema: {
      type: "object",
      properties: {
        elementIds: { type: "array", items: { type: "string" } },
        direction: { type: "string", enum: ["TB", "LR", "grid"] },
        gapX: { type: "number" },
        gapY: { type: "number" },
        columns: { type: "number" },
      },
    },
    run: (args) => {
      const direction =
        args.direction === "TB" || args.direction === "LR" || args.direction === "grid"
          ? args.direction
          : "TB";
      const elementIds = Array.isArray(args.elementIds)
        ? args.elementIds.filter((id): id is string => typeof id === "string")
        : undefined;
      const result = computeAutoLayout(Array.from(workingCanvas.values()), {
        elementIds,
        direction,
        gapX: typeof args.gapX === "number" ? args.gapX : undefined,
        gapY: typeof args.gapY === "number" ? args.gapY : undefined,
        columns: typeof args.columns === "number" ? args.columns : undefined,
      });
      for (const updated of result.updatedElements) {
        workingCanvas.set(updated.id, updated);
      }
      if (result.updatedElements.length > 0) {
        emit({
          type: "canvas_ops",
          ops: [{ type: "upsert_elements", elements: result.updatedElements }],
        });
      }
      return {
        content: JSON.stringify({
          ok: result.movedCount > 0,
          summary:
            result.movedCount > 0
              ? `已重排 ${result.movedCount} 个节点（${result.layerCount} 层）`
              : "没有可排版的元素",
          movedCount: result.movedCount,
          layerCount: result.layerCount,
        }),
      };
    },
  });

  // 7. group_or_frame (serial write)
  tools.register({
    name: "group_or_frame",
    description:
      "Wrap a set of elements inside a padded titled background zone or Excalidraw frame placed behind the elements.",
    inputSchema: {
      type: "object",
      properties: {
        elementIds: { type: "array", items: { type: "string" } },
        title: { type: "string" },
        style: { type: "string", enum: ["zone", "frame"] },
        padding: { type: "number" },
        strokeColor: { type: "string" },
        backgroundColor: { type: "string" },
        id: { type: "string" },
      },
      required: ["elementIds", "title"],
    },
    run: (args) => {
      const elementIds = Array.isArray(args.elementIds)
        ? args.elementIds.filter((id): id is string => typeof id === "string")
        : [];
      const title =
        typeof args.title === "string" && args.title.trim().length > 0
          ? args.title.trim()
          : "Group";
      const style = args.style === "frame" ? "frame" : "zone";
      const result = computeGroupOrFrame(Array.from(workingCanvas.values()), {
        elementIds,
        title,
        style,
        padding: typeof args.padding === "number" ? args.padding : undefined,
        strokeColor:
          typeof args.strokeColor === "string" ? args.strokeColor : undefined,
        backgroundColor:
          typeof args.backgroundColor === "string"
            ? args.backgroundColor
            : undefined,
        id: typeof args.id === "string" ? args.id : undefined,
      });
      if (result.ok && result.createdElements.length > 0) {
        for (const created of result.createdElements) {
          workingCanvas.set(created.id, created);
        }
        emit({
          type: "canvas_ops",
          ops: [{ type: "upsert_elements", elements: result.createdElements }],
        });
      }
      return {
        content: JSON.stringify({
          ok: result.ok,
          summary: result.ok
            ? `已创建${style === "frame" ? " Frame " : "区域框"}「${title}」`
            : result.error || "分组失败",
          error: result.error,
          createdIds: result.createdElements.map((e) => e.id),
          bounds: result.bounds,
        }),
        isError: !result.ok,
      };
    },
  });

  // 8. check_layout (powered by official @excalidraw/cli check with fallback)
  tools.register({
    name: "check_layout",
    description:
      "Run the official @excalidraw/cli layout checker over the current canvas to detect text overflow, arrows cutting through shapes, label overlaps, arrow crossings, and aspect issues.",
    parallel: true,
    timeoutMs: 35_000,
    inputSchema: { type: "object", properties: {} },
    run: async (_args, ctx) => {
      if (rawSceneElements.length > 0) {
        try {
          const official = await runExcalidrawCheck(rawSceneElements, ctx.signal);
          return {
            content: JSON.stringify({
              ok: official.total === 0,
              total: official.total,
              issues: official.issues,
              summary:
                official.total === 0
                  ? `官方布局检查通过（0 个问题）`
                  : `官方布局检查发现 ${official.total} 个问题`,
            }),
          };
        } catch {
          // Fall back to lightweight geometric check if CLI check fails.
        }
      }
      const items = Array.from(workingCanvas.values());
      const report = checkCanvasLayout(items);
      return {
        content: JSON.stringify({
          ...report,
          summary: report.ok
            ? `布局检查通过（${report.elementCount} 个元素，0 个问题）`
            : `发现 ${report.issueCount} 个布局问题`,
        }),
      };
    },
  });

  // 9. inspect_viewport (official @excalidraw/cli render or browser snapshot)
  tools.register({
    name: "inspect_viewport",
    description:
      "Render a PNG screenshot of the live canvas and run a visual critique to inspect spacing, overlaps, arrow routing, and readability.",
    timeoutMs: 35_000,
    inputSchema: { type: "object", properties: {} },
    run: async (_args, ctx) => {
      let dataUrl: string | null = null;
      if (rawSceneElements.length > 0) {
        try {
          dataUrl = await runExcalidrawRenderPng(rawSceneElements, {}, ctx.signal);
        } catch {
          // Fallback to browser snapshot below.
        }
      }
      if (!dataUrl && requestSnapshot) {
        const requestId = crypto.randomBytes(12).toString("hex");
        emit({ type: "request_snapshot", requestId });
        dataUrl = await requestSnapshot(requestId);
      }
      if (!dataUrl) {
        return {
          content: JSON.stringify({
            ok: false,
            summary: "画布为空或截图超时",
          }),
          isError: true,
        };
      }
      const vision = await runVisionCritique(config, dataUrl, ctx.signal);
      return {
        content: JSON.stringify({
          ok: vision.ok,
          summary: vision.ok
            ? "已完成画布视觉检查"
            : "当前模型不支持视觉输入，已降级为几何校验",
          critique: vision.critique,
        }),
      };
    },
  });

  // 10. rename_drawing (serial write)
  tools.register({
    name: "rename_drawing",
    description:
      "Rename the current drawing/canvas title. Provide a concise, descriptive title (1-80 characters).",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "New title for the current drawing.",
        },
      },
      required: ["name"],
    },
    run: (args) => {
      const nextName =
        typeof args.name === "string" ? args.name.trim().slice(0, 80) : "";
      if (!nextName) {
        return {
          content: JSON.stringify({
            ok: false,
            summary: "画布名称不能为空",
            error: "Drawing name must be a non-empty string.",
          }),
          isError: true,
        };
      }
      currentDrawingName = nextName;
      emit({
        type: "canvas_ops",
        ops: [{ type: "rename_drawing", name: nextName }],
      });
      return {
        content: JSON.stringify({
          ok: true,
          summary: `已将画布重命名为「${nextName}」`,
          name: nextName,
        }),
      };
    },
  });

  // Optional: bridge external oh-mcp gateway tools if OH_MCP_URL is configured
  const ohMcpUrl = process.env.OH_MCP_URL?.trim();
  if (ohMcpUrl) {
    try {
      const mcpClient = new McpGatewayClient({ baseUrl: ohMcpUrl });
      const mcpTools = await withTimeout(mcpClient.listTools(signal), 3_000);
      for (const tool of mcpTools) {
        tools.register(tool);
      }
    } catch {
      // Non-fatal: continue with built-in canvas tools if gateway is offline.
    }
  }

  // Optional: bridge external oh-agents gateway subagents if OH_AGENTS_URL is configured
  const ohAgentsUrl = process.env.OH_AGENTS_URL?.trim();
  if (ohAgentsUrl) {
    try {
      const agentClient = new AgentGatewayClient({
        baseUrl: ohAgentsUrl,
        routeProvider: {
          provider: "openai",
          baseUrl,
          apiKey,
          model: config.model,
        },
      });
      const agentTools = await withTimeout(agentClient.listTools(signal), 3_000);
      for (const tool of agentTools) {
        tools.register(tool);
      }
    } catch {
      // Non-fatal: continue with built-in canvas tools if gateway is offline.
    }
  }

  const events = new EventBus();
  events.on((ev: HarnessEvent) => {
    if (ev.type === "turn/start") {
      emit({
        type: "status",
        message: ev.turn === 1 ? "正在思考..." : `继续执行（第 ${ev.turn} 步）...`,
      });
    } else if (ev.type === "llm/retry") {
      emit({
        type: "status",
        message: `模型请求重试中（第 ${ev.attempt} 次）...`,
      });
    } else if (ev.type === "context/compact") {
      emit({
        type: "status",
        message: `上下文已自动压缩（${ev.beforeCount} → ${ev.afterCount} 条）`,
      });
    } else if (ev.type === "tool/start") {
      emit({
        type: "tool_call",
        id: ev.callId,
        name: ev.tool,
        summary: summarizeToolStart(ev.tool),
      });
    } else if (ev.type === "tool/result") {
      emit({
        type: "tool_result",
        id: ev.callId,
        name: ev.tool,
        ok: !ev.isError,
        summary: summarizeToolResult(ev.tool, ev.output, ev.isError),
      });
    }
  });

  const lastUserMsg = history[history.length - 1];
  const priorHistory = history.slice(0, -1);
  const safeIncomingSessionId = incomingSessionId
    ?.trim()
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 64);
  const sessionId =
    safeIncomingSessionId || `excali-${crypto.randomBytes(6).toString("hex")}`;
  const sessionStore = createSharedSessionStore(
    priorHistory,
    sessionId,
    currentDrawingName || undefined,
  );

  const sections: SystemPromptSection[] = [...DIAGRAM_SKILL_SECTIONS];
  if (currentDrawingName) {
    sections.push({
      name: "Current Drawing",
      order: 5,
      text: `Current drawing title: "${currentDrawingName}". If the user describes a diagram or architecture to draw and this title is generic or does not match the new diagram topic, proactively call \`rename_drawing\` to set a concise matching title.`,
    });
  }
  if (selectedIdSet.size > 0) {
    sections.push({
      name: "Canvas Selection Context",
      order: 10,
      text: `The user currently has ${selectedIdSet.size} element(s) selected on the canvas. Use \`read_selected_elements\` if their request refers to the selection.`,
    });
  }

  let taskText = lastUserMsg?.content || "";

  // If the user attached diagram image(s), extract their structure with the vision model first.
  if (attachments.length > 0) {
    const toolId = `vision-${crypto.randomBytes(6).toString("hex")}`;
    emit({
      type: "status",
      message: "正在用视觉模型解析图片中的架构与元素...",
    });
    emit({
      type: "tool_call",
      id: toolId,
      name: "parse_diagram_image",
      summary: `解析 ${attachments.length} 张架构图图片`,
    });

    const visionRes = await extractDiagramStructureFromImages(
      config,
      attachments,
      taskText,
      signal,
    );

    if (!visionRes.ok || !visionRes.extraction) {
      emit({
        type: "tool_result",
        id: toolId,
        name: "parse_diagram_image",
        ok: false,
        summary: "图片解析失败",
      });
      emit({ type: "error", message: visionRes.error || "图片解析失败" });
      emit({ type: "done" });
      return;
    }

    emit({
      type: "tool_result",
      id: toolId,
      name: "parse_diagram_image",
      ok: true,
      summary: "已识别图片中的分层、节点与连线结构",
    });

    taskText = `${taskText}\n\n[Extracted Diagram Structure From User Image]\n${visionRes.extraction}\n\n[Instruction]\nRecreate this diagram faithfully as editable Excalidraw elements on the canvas using \`rename_drawing\` + \`create_diagram\` (for architecture/flowcharts/pipelines) or \`render_mermaid\` (for sequence/ER/class/state/mindmap). Preserve all labels, groups, and connections from the extracted structure.`;
  }

  let streamedAnyText = false;

  const result = await run({
    task: taskText,
    provider,
    tools,
    policy: new RulePolicy({ defaultVerdict: "allow" }),
    mode: "full_access",
    maxTurns: MAX_AGENT_TURNS,
    maxParallelToolCalls: 4,
    system: {
      basePrompt: SYSTEM_PROMPT,
      sections,
    },
    events,
    session: {
      id: sessionId,
      store: sessionStore,
      model: config.model,
    },
    ui: {
      confirm: () => true,
      onThinkingDelta: (delta) => {
        if (delta) emit({ type: "thinking_delta", delta });
      },
      onTextDelta: (delta) => {
        if (delta) {
          streamedAnyText = true;
          emit({ type: "text_delta", delta });
        }
      },
    },
    signal,
  });

  const finalText = result.response.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  if (!streamedAnyText) {
    emit({
      type: "assistant_message",
      content:
        finalText ||
        (result.reason === "max_turns"
          ? "已完成画布操作（已达到单轮最大步数）。"
          : "已完成画布更新。"),
    });
  }

  emit({ type: "done" });
};
