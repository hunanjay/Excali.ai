import crypto from "crypto";
import {
  checkCanvasLayout,
  type AgentElementSpec,
} from "./layoutCheck";
import { computeAutoLayout, computeGroupOrFrame } from "./layoutTools";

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
    };

export type AgentStreamEvent =
  | { type: "status"; message: string }
  | { type: "tool_call"; id: string; name: string; summary: string }
  | { type: "tool_result"; id: string; name: string; ok: boolean; summary: string }
  | { type: "canvas_ops"; ops: CanvasOp[] }
  | { type: "request_snapshot"; requestId: string }
  | { type: "assistant_message"; content: string }
  | { type: "done" }
  | { type: "error"; message: string };

interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

type OpenAiContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

interface OpenAiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | OpenAiContentPart[] | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
    finish_reason?: string;
  }>;
  error?: {
    message?: string;
  };
}

const MAX_AGENT_STEPS = 8;

const SYSTEM_PROMPT = `You are Excali.ai, an expert diagramming and visual architecture AI assistant embedded inside an Excalidraw whiteboard.

You have 9 tools to inspect, lay out, group, visually verify, and modify the live canvas:
1. \`get_canvas_summary\`: Inspect all elements currently on the canvas (ids, types, positions, sizes, labels, connections).
2. \`read_selected_elements\`: Inspect ONLY the elements the user currently has selected on the canvas. Call this first when the user says "选中的", "这部分", "selected", or asks to refine/expand their current selection.
3. \`upsert_elements\`: Create or update native Excalidraw elements (rectangle, ellipse, diamond, text, arrow, line, frame). Best for system architecture diagrams, custom layouts, color-coded zones, and incremental edits.
4. \`delete_elements\`: Delete specific elements by ID, or clear the entire canvas (\`clearAll: true\`).
5. \`render_mermaid\`: Convert Mermaid syntax (flowchart, sequenceDiagram, classDiagram, erDiagram, stateDiagram-v2) into editable Excalidraw shapes. Best for sequence diagrams, ER diagrams, state machines, or when Mermaid is requested.
6. \`auto_layout\`: Automatically compute clean layered (TB / LR) or grid coordinates with even spacing for all nodes or a subset of element IDs. Great for tidying messy diagrams or organizing newly created nodes.
7. \`group_or_frame\`: Wrap a list of element IDs inside a padded titled background zone (\`style: "zone"\`) or Excalidraw frame (\`style: "frame"\`). Ideal for visually grouping microservices, VPCs, frontend/backend tiers, etc.
8. \`check_layout\`: Geometrically validate the working canvas for overlapping shapes, text overflow, invalid dimensions, or broken arrow bindings. Always run \`check_layout\` after creating/editing multi-node diagrams and fix any issues.
9. \`inspect_viewport\`: Capture a live PNG screenshot of the rendered canvas from the user's browser so you can visually inspect alignment, text readability, arrow routing, and overall aesthetics (works with vision-capable models; gracefully degrades on text-only models).

Design guidelines for clean, readable diagrams:
- Use generous spacing: at least 60-80px horizontal and 60-80px vertical gap between sibling nodes (or call \`auto_layout\`).
- Give shapes comfortable sizes: e.g. width 180-240, height 64-90 for labeled rectangles. Keep labels concise (1-2 lines).
- Use cohesive, soft pastel fill colors with matching darker stroke colors:
  - Blue: backgroundColor "#dbeafe", strokeColor "#2563eb"
  - Green: backgroundColor "#dcfce7", strokeColor "#16a34a"
  - Amber: backgroundColor "#fef3c7", strokeColor "#d97706"
  - Purple: backgroundColor "#f3e8ff", strokeColor "#9333ea"
  - Rose: backgroundColor "#ffe4e6", strokeColor "#e11d48"
  - Slate/Neutral: backgroundColor "#f1f5f9", strokeColor "#475569"
- Use \`fillStyle: "solid"\` and \`roundness: true\` for modern clean architecture diagrams.
- For arrows connecting two shapes, set \`startId\` and \`endId\` to the exact shape IDs, and set \`x, y\` roughly near the start shape's edge.
- Use descriptive, stable IDs like \`"node_gateway"\`, \`"node_auth_db"\`, \`"arrow_gw_auth"\`.
- Respond concisely in the same language as the user (Chinese if the user writes in Chinese).`;

const AGENT_TOOLS = [
  {
    type: "function",
    function: {
      name: "get_canvas_summary",
      description:
        "Inspect all elements currently on the Excalidraw canvas, including IDs, types, coordinates, sizes, labels, and arrow bindings.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_selected_elements",
      description:
        "Read only the elements currently selected by the user on the canvas. Use this when the user refers to their selection.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "upsert_elements",
      description:
        "Create new native Excalidraw elements or update existing ones (matched by id). Supports shapes with labels, standalone text, frames, and bound arrows.",
      parameters: {
        type: "object",
        properties: {
          elements: {
            type: "array",
            description: "List of elements to create or update.",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "Unique stable element ID." },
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
                label: {
                  type: "string",
                  description: "Text label inside a shape or on an arrow.",
                },
                text: {
                  type: "string",
                  description: "Text content for type='text' elements.",
                },
                name: {
                  type: "string",
                  description: "Frame title for type='frame' elements.",
                },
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
                startId: {
                  type: "string",
                  description: "For arrows: ID of the source shape.",
                },
                endId: {
                  type: "string",
                  description: "For arrows: ID of the target shape.",
                },
                points: {
                  type: "array",
                  description:
                    "For lines/arrows without bindings: relative [dx, dy] points starting at [0, 0].",
                  items: {
                    type: "array",
                    items: { type: "number" },
                  },
                },
                zOrder: {
                  type: "string",
                  enum: ["back", "front"],
                  description: "Optional stacking hint ('back' puts behind existing shapes).",
                },
              },
              required: ["id", "type", "x", "y"],
            },
          },
        },
        required: ["elements"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_elements",
      description:
        "Delete elements by ID, or clear the entire canvas when clearAll is true.",
      parameters: {
        type: "object",
        properties: {
          ids: {
            type: "array",
            items: { type: "string" },
            description: "IDs of elements to remove.",
          },
          clearAll: {
            type: "boolean",
            description: "If true, remove all elements from the canvas.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "render_mermaid",
      description:
        "Convert a Mermaid diagram (flowchart, sequenceDiagram, classDiagram, erDiagram, stateDiagram-v2) into editable Excalidraw elements on the canvas.",
      parameters: {
        type: "object",
        properties: {
          mermaidCode: {
            type: "string",
            description: "Valid Mermaid diagram syntax (no markdown code fences).",
          },
          mode: {
            type: "string",
            enum: ["replace", "append"],
            description:
              "Whether to replace the current canvas or append beside existing elements.",
          },
        },
        required: ["mermaidCode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "auto_layout",
      description:
        "Automatically arrange nodes into clean layered rows/columns or a grid with even spacing, updating connected arrows.",
      parameters: {
        type: "object",
        properties: {
          elementIds: {
            type: "array",
            items: { type: "string" },
            description:
              "Optional subset of element IDs to lay out. If omitted, lays out all shapes on the canvas.",
          },
          direction: {
            type: "string",
            enum: ["TB", "LR", "grid"],
            description:
              "TB = top-to-bottom layers, LR = left-to-right layers, grid = clean grid.",
          },
          gapX: {
            type: "number",
            description: "Horizontal spacing in pixels (default 80).",
          },
          gapY: {
            type: "number",
            description: "Vertical spacing in pixels (default 80).",
          },
          columns: {
            type: "number",
            description: "Optional column count when direction is 'grid'.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "group_or_frame",
      description:
        "Wrap a set of elements inside a padded titled background zone or Excalidraw frame placed behind the elements.",
      parameters: {
        type: "object",
        properties: {
          elementIds: {
            type: "array",
            items: { type: "string" },
            description: "IDs of elements to wrap.",
          },
          title: {
            type: "string",
            description: "Label/title displayed on the group zone or frame.",
          },
          style: {
            type: "string",
            enum: ["zone", "frame"],
            description:
              "'zone' creates a soft dashed background rectangle + title (default); 'frame' creates an Excalidraw frame.",
          },
          padding: {
            type: "number",
            description: "Padding around contained elements in pixels (default 36).",
          },
          strokeColor: { type: "string" },
          backgroundColor: { type: "string" },
          id: { type: "string", description: "Optional explicit ID for the group container." },
        },
        required: ["elementIds", "title"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_layout",
      description:
        "Check the current working canvas for overlapping shapes, text overflow, invalid dimensions, or broken arrow bindings.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_viewport",
      description:
        "Capture a rendered PNG screenshot of the live canvas from the user's browser to visually inspect spacing, overlaps, arrow routing, and readability.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
];

export const resolveChatCompletionsUrl = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
};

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

const stripImagePartsForTextFallback = (
  messages: OpenAiMessage[],
): OpenAiMessage[] =>
  messages.map((msg) => {
    if (!Array.isArray(msg.content)) return msg;
    const textOnly = msg.content
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("\n");
    return {
      ...msg,
      content:
        textOnly +
        "\n(Note: Screenshot omitted because this model does not accept image inputs; rely on check_layout and element coordinates instead.)",
    };
  });

const hasImageParts = (messages: OpenAiMessage[]): boolean =>
  messages.some(
    (m) =>
      Array.isArray(m.content) &&
      m.content.some((p) => p.type === "image_url"),
  );

const callOpenAiCompatible = async (
  config: AiRequestConfig,
  messages: OpenAiMessage[],
  signal?: AbortSignal,
): Promise<OpenAiChatResponse> => {
  const url = resolveChatCompletionsUrl(config.baseUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiKey && config.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const doFetch = async (payloadMessages: OpenAiMessage[]) => {
    const response = await fetch(url, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        model: config.model,
        messages: payloadMessages,
        tools: AGENT_TOOLS,
        tool_choice: "auto",
        temperature: 0.2,
      }),
    });

    const rawText = await response.text();
    let parsed: OpenAiChatResponse;
    try {
      parsed = JSON.parse(rawText) as OpenAiChatResponse;
    } catch {
      throw new Error(
        `Upstream LLM returned non-JSON response (HTTP ${response.status}): ${rawText.slice(0, 240)}`,
      );
    }

    return { ok: response.ok, status: response.status, parsed };
  };

  const first = await doFetch(messages);
  if (first.ok) return first.parsed;

  // Graceful fallback if the selected model does not support multimodal image_url inputs
  if (first.status === 400 && hasImageParts(messages)) {
    const fallback = await doFetch(stripImagePartsForTextFallback(messages));
    if (fallback.ok) return fallback.parsed;
  }

  const errMsg =
    first.parsed?.error?.message ||
    `Upstream LLM request failed with HTTP ${first.status}`;
  throw new Error(errMsg);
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
  let parsed: OpenAiChatResponse;
  try {
    parsed = JSON.parse(rawText) as OpenAiChatResponse;
  } catch {
    throw new Error(`HTTP ${response.status}: ${rawText.slice(0, 200)}`);
  }

  if (!response.ok) {
    throw new Error(parsed?.error?.message || `HTTP ${response.status}`);
  }

  const reply = parsed.choices?.[0]?.message?.content?.trim() || "OK";
  return { ok: true, model: config.model, reply };
};

export const runAiAgentLoop = async ({
  config,
  history,
  canvasElements,
  selectedElementIds = [],
  requestSnapshot,
  emit,
  signal,
}: {
  config: AiRequestConfig;
  history: ChatHistoryMessage[];
  canvasElements: readonly unknown[];
  selectedElementIds?: readonly string[];
  requestSnapshot?: (requestId: string) => Promise<string | null>;
  emit: (event: AgentStreamEvent) => void;
  signal?: AbortSignal;
}): Promise<void> => {
  const workingCanvas = normalizeIncomingCanvasElements(canvasElements);
  const selectedIdSet = new Set(selectedElementIds);

  const selectionNote =
    selectedIdSet.size > 0
      ? `\n\n[Canvas Context] The user currently has ${selectedIdSet.size} element(s) selected on the canvas. Use \`read_selected_elements\` if their request refers to the selection.`
      : "";

  const messages: OpenAiMessage[] = [
    { role: "system", content: SYSTEM_PROMPT + selectionNote },
    ...history.map((msg) => ({
      role: msg.role,
      content: msg.content,
    })),
  ];

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    if (signal?.aborted) return;

    emit({
      type: "status",
      message: step === 0 ? "正在思考..." : `继续执行（第 ${step + 1} 步）...`,
    });

    const completion = await callOpenAiCompatible(config, messages, signal);
    const choice = completion.choices?.[0];
    const assistantMsg = choice?.message;

    if (!assistantMsg) {
      throw new Error("LLM returned an empty response.");
    }

    const toolCalls = assistantMsg.tool_calls || [];

    if (toolCalls.length === 0) {
      emit({
        type: "assistant_message",
        content: assistantMsg.content?.trim() || "已完成画布更新。",
      });
      emit({ type: "done" });
      return;
    }

    messages.push({
      role: "assistant",
      content: assistantMsg.content ?? null,
      tool_calls: toolCalls,
    });

    let stepOps: CanvasOp[] = [];
    let pendingScreenshotDataUrl: string | null = null;

    const flushStepOps = () => {
      if (stepOps.length > 0) {
        emit({ type: "canvas_ops", ops: stepOps });
        stepOps = [];
      }
    };

    for (const tc of toolCalls) {
      const fnName = tc.function.name;
      let args: Record<string, unknown> = {};
      try {
        args = tc.function.arguments
          ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
          : {};
      } catch {
        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: false,
          summary: "Invalid JSON arguments",
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: false,
            error: "Invalid JSON arguments passed to tool.",
          }),
        });
        continue;
      }

      if (fnName === "get_canvas_summary") {
        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: "读取当前画布元素",
        });
        const items = Array.from(workingCanvas.values());
        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: true,
          summary: `已读取 ${items.length} 个元素`,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            elementCount: items.length,
            selectedCount: selectedIdSet.size,
            elements: items.slice(0, 120),
          }),
        });
      } else if (fnName === "read_selected_elements") {
        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: "读取画布当前选中的元素",
        });
        const selectedItems = Array.from(workingCanvas.values()).filter((el) =>
          selectedIdSet.has(el.id),
        );
        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: selectedItems.length > 0,
          summary:
            selectedItems.length > 0
              ? `已读取 ${selectedItems.length} 个选中元素`
              : "当前没有选中的元素",
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            selectedCount: selectedItems.length,
            elements: selectedItems,
          }),
        });
      } else if (fnName === "upsert_elements") {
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
        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: `绘制/更新 ${validElements.length} 个元素`,
        });
        if (validElements.length > 0) {
          stepOps.push({ type: "upsert_elements", elements: validElements });
        }
        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: true,
          summary: `已更新 ${validElements.length} 个元素`,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: true,
            upsertedCount: validElements.length,
            totalElements: workingCanvas.size,
          }),
        });
      } else if (fnName === "delete_elements") {
        const clearAll = args.clearAll === true;
        const ids = Array.isArray(args.ids)
          ? args.ids.filter((id): id is string => typeof id === "string")
          : [];
        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: clearAll ? "清空画布" : `删除 ${ids.length} 个元素`,
        });
        if (clearAll) {
          workingCanvas.clear();
          stepOps.push({ type: "clear_canvas" });
        } else if (ids.length > 0) {
          for (const id of ids) workingCanvas.delete(id);
          stepOps.push({ type: "delete_elements", ids });
        }
        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: true,
          summary: clearAll ? "已清空画布" : `已删除 ${ids.length} 个元素`,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: true,
            remainingElements: workingCanvas.size,
          }),
        });
      } else if (fnName === "render_mermaid") {
        const mermaidCode =
          typeof args.mermaidCode === "string"
            ? args.mermaidCode
                .replace(/^```(?:mermaid)?\s*/i, "")
                .replace(/\s*```$/i, "")
                .trim()
            : "";
        const mode: "replace" | "append" =
          args.mode === "replace" || args.mode === "append"
            ? args.mode
            : workingCanvas.size === 0
              ? "replace"
              : "append";

        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: `转换 Mermaid 图表 (${mode === "replace" ? "替换画布" : "追加到画布"})`,
        });

        if (!mermaidCode) {
          emit({
            type: "tool_result",
            id: tc.id,
            name: fnName,
            ok: false,
            summary: "Mermaid 代码为空",
          });
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({ ok: false, error: "Empty mermaidCode" }),
          });
        } else {
          if (mode === "replace") {
            workingCanvas.clear();
          }
          stepOps.push({ type: "render_mermaid", mermaidCode, mode });
          emit({
            type: "tool_result",
            id: tc.id,
            name: fnName,
            ok: true,
            summary: "已发送 Mermaid 到画布渲染",
          });
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              ok: true,
              mode,
              note: "Mermaid diagram queued for Excalidraw conversion on canvas.",
            }),
          });
        }
      } else if (fnName === "auto_layout") {
        const direction =
          args.direction === "TB" ||
          args.direction === "LR" ||
          args.direction === "grid"
            ? args.direction
            : "TB";
        const elementIds = Array.isArray(args.elementIds)
          ? args.elementIds.filter((id): id is string => typeof id === "string")
          : undefined;

        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: `自动排版 (${direction}${elementIds?.length ? `, ${elementIds.length} 个元素` : ""})`,
        });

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
          stepOps.push({
            type: "upsert_elements",
            elements: result.updatedElements,
          });
        }

        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: result.movedCount > 0,
          summary:
            result.movedCount > 0
              ? `已重排 ${result.movedCount} 个节点（${result.layerCount} 层）`
              : "没有可排版的元素",
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: result.movedCount > 0,
            movedCount: result.movedCount,
            layerCount: result.layerCount,
          }),
        });
      } else if (fnName === "group_or_frame") {
        const elementIds = Array.isArray(args.elementIds)
          ? args.elementIds.filter((id): id is string => typeof id === "string")
          : [];
        const title =
          typeof args.title === "string" && args.title.trim().length > 0
            ? args.title.trim()
            : "Group";
        const style = args.style === "frame" ? "frame" : "zone";

        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: `为 ${elementIds.length} 个元素创建分组「${title}」`,
        });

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
          stepOps.push({
            type: "upsert_elements",
            elements: result.createdElements,
          });
        }

        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: result.ok,
          summary: result.ok
            ? `已创建${style === "frame" ? " Frame " : "区域框"}「${title}」`
            : result.error || "分组失败",
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: result.ok,
            error: result.error,
            createdIds: result.createdElements.map((e) => e.id),
            bounds: result.bounds,
          }),
        });
      } else if (fnName === "check_layout") {
        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: "检查布局重叠与文字溢出",
        });
        const report = checkCanvasLayout(Array.from(workingCanvas.values()));
        emit({
          type: "tool_result",
          id: tc.id,
          name: fnName,
          ok: report.ok,
          summary: report.ok
            ? `布局检查通过（${report.elementCount} 个元素，0 个问题）`
            : `发现 ${report.issueCount} 个布局问题，准备自动优化`,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(report),
        });
      } else if (fnName === "inspect_viewport") {
        // Flush any pending canvas mutations first so the browser captures the latest state
        flushStepOps();

        emit({
          type: "tool_call",
          id: tc.id,
          name: fnName,
          summary: "截取实时画布进行视觉检查",
        });

        if (!requestSnapshot) {
          emit({
            type: "tool_result",
            id: tc.id,
            name: fnName,
            ok: false,
            summary: "当前环境不支持画布截图",
          });
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              ok: false,
              error: "Viewport snapshot is unavailable.",
            }),
          });
        } else {
          const requestId = crypto.randomBytes(12).toString("hex");
          emit({ type: "request_snapshot", requestId });
          const dataUrl = await requestSnapshot(requestId);
          if (dataUrl) {
            pendingScreenshotDataUrl = dataUrl;
            emit({
              type: "tool_result",
              id: tc.id,
              name: fnName,
              ok: true,
              summary: "已获取画布渲染截图，交给模型视觉检查",
            });
            messages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: JSON.stringify({
                ok: true,
                note: "Canvas screenshot attached in the next user message for visual inspection.",
              }),
            });
          } else {
            emit({
              type: "tool_result",
              id: tc.id,
              name: fnName,
              ok: false,
              summary: "画布为空或截图超时",
            });
            messages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: JSON.stringify({
                ok: false,
                error: "Canvas is empty or snapshot timed out.",
              }),
            });
          }
        }
      } else {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({ ok: false, error: `Unknown tool: ${fnName}` }),
        });
      }
    }

    flushStepOps();

    if (pendingScreenshotDataUrl) {
      messages.push({
        role: "user",
        content: [
          {
            type: "text",
            text: "Here is the live rendered screenshot from `inspect_viewport`. Inspect it carefully for visual defects (overlapping text/shapes, cramped labels, awkward arrow crossings, uneven alignment). If everything looks clean, summarize your result; otherwise fix the defects with tools.",
          },
          {
            type: "image_url",
            image_url: {
              url: pendingScreenshotDataUrl,
              detail: "low",
            },
          },
        ],
      });
    }
  }

  emit({
    type: "assistant_message",
    content: "已完成画布操作（已达到单轮最大工具调用步数）。",
  });
  emit({ type: "done" });
};
