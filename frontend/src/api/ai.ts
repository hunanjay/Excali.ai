import { API_URL } from "./client";
import { fetchCsrfToken, getCsrfHeader } from "./auth";

export interface AgentElementSpec {
  id: string;
  type:
    | "rectangle"
    | "ellipse"
    | "diamond"
    | "text"
    | "arrow"
    | "line"
    | "frame";
  x: number;
  y: number;
  width?: number;
  height?: number;
  label?: string;
  text?: string;
  fontSize?: number;
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: "solid" | "hachure" | "cross-hatch";
  strokeWidth?: number;
  strokeStyle?: "solid" | "dashed" | "dotted";
  roughness?: number;
  opacity?: number;
  roundness?: boolean;
  startId?: string;
  endId?: string;
  points?: Array<[number, number]>;
  name?: string;
  zOrder?: "back" | "front";
}

export interface DiagramGroupSpec {
  id: string;
  label: string;
}

export interface DiagramNodeSpec {
  id: string;
  label: string;
  kind?:
    | "client"
    | "gateway"
    | "service"
    | "database"
    | "queue"
    | "external"
    | "decision"
    | "note";
  group?: string;
}

export interface DiagramEdgeSpec {
  from: string;
  to: string;
  label?: string;
  style?: "solid" | "dashed";
}

export type CanvasOp =
  | { type: "upsert_elements"; elements: AgentElementSpec[] }
  | { type: "delete_elements"; ids: string[] }
  | { type: "clear_canvas" }
  | { type: "render_mermaid"; mermaidCode: string; mode: "replace" | "append" }
  | {
      type: "apply_excalidraw_scene";
      elements: unknown[];
      files?: Record<string, unknown>;
      mode: "replace" | "append";
    }
  | { type: "rename_drawing"; name: string };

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

export interface AiRequestConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  thinking?: boolean;
}

const getAuthHeaders = async (): Promise<Record<string, string>> => {
  if (!getCsrfHeader()) {
    await fetchCsrfToken();
  }
  const csrf = getCsrfHeader();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (csrf) {
    headers[csrf.name] = csrf.token;
  }
  return headers;
};

export interface LoadedAiSessionMessage {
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

export const fetchAiSession = async (
  sessionId: string,
): Promise<{
  sessionId: string;
  title?: string;
  messages: LoadedAiSessionMessage[];
}> => {
  const response = await fetch(
    `${API_URL}/ai/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "GET",
      credentials: "include",
    },
  );
  if (!response.ok) {
    return { sessionId, messages: [] };
  }
  return response.json();
};

export const testAiConnection = async (
  config: AiRequestConfig,
): Promise<{ ok: boolean; model: string; reply: string }> => {
  const headers = await getAuthHeaders();
  const response = await fetch(`${API_URL}/ai/test-connection`, {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify({ config }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
};

export const submitAiSnapshot = async (
  requestId: string,
  dataUrl: string,
): Promise<void> => {
  const headers = await getAuthHeaders();
  await fetch(`${API_URL}/ai/snapshot/${encodeURIComponent(requestId)}`, {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify({ dataUrl }),
  });
};

export interface AiImageAttachment {
  dataUrl: string;
  name?: string;
}

export const streamAiAgentChat = async ({
  config,
  messages,
  canvasElements,
  selectedElementIds = [],
  drawingName,
  sessionId,
  attachments = [],
  onEvent,
  signal,
}: {
  config: AiRequestConfig;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  canvasElements: readonly unknown[];
  selectedElementIds?: readonly string[];
  drawingName?: string;
  sessionId?: string;
  attachments?: readonly AiImageAttachment[];
  onEvent: (event: AgentStreamEvent) => void;
  signal?: AbortSignal;
}): Promise<void> => {
  const headers = await getAuthHeaders();
  const response = await fetch(`${API_URL}/ai/chat`, {
    method: "POST",
    credentials: "include",
    headers,
    signal,
    body: JSON.stringify({
      config,
      messages,
      canvasElements,
      selectedElementIds,
      drawingName,
      sessionId,
      attachments,
    }),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error(errBody.error || `AI request failed (HTTP ${response.status})`);
  }

  if (!response.body) {
    throw new Error("Streaming response body is unavailable.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const chunk = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 2);

      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr) continue;
        try {
          const event = JSON.parse(jsonStr) as AgentStreamEvent;
          onEvent(event);
        } catch {
          // Ignore malformed SSE lines.
        }
      }

      boundary = buffer.indexOf("\n\n");
    }
  }
};
