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

export interface AiRequestConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
}

export interface ChatHistoryMessage {
  role: "user" | "assistant";
  content: string;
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

You have 10 built-in canvas tools (plus any connected external MCP or Subagent tools):
1. \`get_canvas_summary\`: Inspect all elements currently on the canvas (ids, types, positions, sizes, labels, connections).
2. \`read_selected_elements\`: Inspect ONLY the elements the user currently has selected on the canvas. Call this first when the user refers to "选中的", "这部分", or their selection.
3. \`upsert_elements\`: Create or update native Excalidraw elements (rectangle, ellipse, diamond, text, arrow, line, frame).
4. \`delete_elements\`: Delete specific elements by ID, or clear the entire canvas (\`clearAll: true\`).
5. \`render_mermaid\`: Convert Mermaid syntax (flowchart, sequenceDiagram, classDiagram, erDiagram, stateDiagram-v2) into editable Excalidraw shapes.
6. \`auto_layout\`: Automatically compute clean layered (TB / LR) or grid coordinates with even spacing for all nodes or a subset of element IDs.
7. \`group_or_frame\`: Wrap a list of element IDs inside a padded titled background zone (\`style: "zone"\`) or Excalidraw frame (\`style: "frame"\`).
8. \`check_layout\`: Geometrically validate the working canvas for overlapping shapes, text overflow, invalid dimensions, or broken arrow bindings.
9. \`inspect_viewport\`: Capture a live PNG screenshot of the rendered canvas from the user's browser and run a visual critique.
10. \`rename_drawing\`: Rename the current drawing title. Whenever the user describes a new diagram, architecture, or workflow to generate (and the current drawing title is generic/untitled or does not match the described diagram), ALWAYS call \`rename_drawing\` proactively in the same turn to give the canvas a concise, descriptive title matching the diagram.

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

    const validTypes = new Set([
      "rectangle",
      "ellipse",
      "diamond",
      "text",
      "arrow",
      "line",
      "frame",
    ]);
    if (!validTypes.has(el.type)) continue;

    const spec: AgentElementSpec = {
      id: el.id,
      type: el.type as AgentElementSpec["type"],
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

export const runAiAgentLoop = async ({
  config,
  history,
  canvasElements,
  selectedElementIds = [],
  drawingName,
  sessionId: incomingSessionId,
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
  requestSnapshot?: (requestId: string) => Promise<string | null>;
  emit: (event: AgentStreamEvent) => void;
  signal?: AbortSignal;
}): Promise<void> => {
  const workingCanvas = normalizeIncomingCanvasElements(canvasElements);
  const selectedIdSet = new Set(selectedElementIds);
  let currentDrawingName = drawingName?.trim() || "";
  let hasClientRenderedMermaid = false;
  const baseUrl = normalizeOpenAiBaseUrl(config.baseUrl);
  const apiKey = config.apiKey?.trim() || "not-needed";

  const provider = new OpenAICompatibleProvider({
    baseUrl,
    apiKey,
    model: config.model,
    temperature: 0.2,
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
      if (items.length === 0 && hasClientRenderedMermaid) {
        return {
          content: JSON.stringify({
            summary: "画布已渲染 Mermaid 图表（客户端生成）",
            mermaidRenderedOnClient: true,
            note: "A Mermaid diagram was rendered directly on the client canvas during this turn. The canvas is NOT empty. Do not retry rendering; finish and respond to the user.",
          }),
        };
      }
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

  // 5. render_mermaid (serial write)
  tools.register({
    name: "render_mermaid",
    description:
      "Convert a Mermaid diagram (flowchart, sequenceDiagram, classDiagram, erDiagram, stateDiagram-v2) into editable Excalidraw elements on the canvas.",
    inputSchema: {
      type: "object",
      properties: {
        mermaidCode: { type: "string" },
        mode: { type: "string", enum: ["replace", "append"] },
      },
      required: ["mermaidCode"],
    },
    run: (args) => {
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
          : workingCanvas.size === 0
            ? "replace"
            : "append";
      if (mode === "replace") workingCanvas.clear();
      hasClientRenderedMermaid = true;
      emit({
        type: "canvas_ops",
        ops: [{ type: "render_mermaid", mermaidCode, mode }],
      });
      return {
        content: JSON.stringify({
          ok: true,
          summary: `已发送 Mermaid 到画布（${mode === "replace" ? "替换" : "追加"}）`,
          mode,
          renderedOnClient: true,
          note: "Mermaid diagram is now rendered on the user's canvas. Do NOT call check_layout or get_canvas_summary after render_mermaid; you can reply to the user now.",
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

  // 8. check_layout (parallel read-only)
  tools.register({
    name: "check_layout",
    description:
      "Check the current working canvas for overlapping shapes, text overflow, invalid dimensions, or broken arrow bindings.",
    parallel: true,
    inputSchema: { type: "object", properties: {} },
    run: () => {
      const items = Array.from(workingCanvas.values());
      if (items.length === 0 && hasClientRenderedMermaid) {
        return {
          content: JSON.stringify({
            ok: true,
            mermaidRenderedOnClient: true,
            summary: "Mermaid 图表由客户端自动布局渲染，无需二次几何校验",
            note: "Mermaid diagrams are automatically laid out by Excalidraw on the client. No further layout fixes are needed; reply to the user now.",
          }),
        };
      }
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

  // 9. inspect_viewport (serial visual check)
  tools.register({
    name: "inspect_viewport",
    description:
      "Capture a rendered PNG screenshot of the live canvas from the user's browser to visually inspect spacing, overlaps, arrow routing, and readability.",
    timeoutMs: 25_000,
    inputSchema: { type: "object", properties: {} },
    run: async (_args, ctx) => {
      if (!requestSnapshot) {
        return {
          content: JSON.stringify({
            ok: false,
            summary: "当前环境不支持画布截图",
          }),
          isError: true,
        };
      }
      const requestId = crypto.randomBytes(12).toString("hex");
      emit({ type: "request_snapshot", requestId });
      const dataUrl = await requestSnapshot(requestId);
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

  let streamedAnyText = false;

  const result = await run({
    task: lastUserMsg?.content || "",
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
