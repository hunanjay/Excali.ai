import {
  resolveChatCompletionsUrl,
  type AiRequestConfig,
} from "./agentLoop";

export interface ImageAttachment {
  dataUrl: string;
  name?: string;
}

const EXTRACT_PROMPT = `You are a precision diagram-to-structure reverse engineer.
Analyze the attached diagram image(s) thoroughly and extract the COMPLETE structure so it can be recreated as an editable Excalidraw diagram.

Return a concise, well-structured extraction containing:
1. **Suggested Title**: A concise title matching the diagram (in the same language as the diagram text).
2. **Diagram Type & Direction**: e.g. Layered Architecture (DOWN), Pipeline (RIGHT), Sequence Diagram, ER Diagram, Class Diagram, State Machine, or Mind Map.
3. **Groups / Tiers / Swimlanes**: List every visible container/layer/region with its exact label and which nodes belong inside it.
4. **Nodes**: List EVERY visible box/shape with a short stable id, its EXACT text label (preserve Chinese/English text faithfully), and its semantic kind (client, service, database, queue, external, decision, terminal, note, or default).
5. **Edges / Connections**: List EVERY arrow/line with exact source id -> target id, arrow direction, and exact edge label (note if dashed/async).
6. **Mermaid Code (ONLY if Sequence, ER, Class, State, or Mind Map)**: Provide clean, accurate Mermaid syntax representing the exact diagram.

Be thorough and faithful to every label and connection in the image so nothing is missed.`;

export const extractDiagramStructureFromImages = async (
  config: AiRequestConfig,
  images: readonly ImageAttachment[],
  userPrompt: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; extraction?: string; error?: string }> => {
  const url = resolveChatCompletionsUrl(config.baseUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiKey && config.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const contentParts: Array<
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string; detail: "high" } }
  > = [
    {
      type: "text",
      text: `${EXTRACT_PROMPT}\n\nUser instruction: ${userPrompt || "Parse this diagram into editable Excalidraw elements."}`,
    },
    ...images.map((img) => ({
      type: "image_url" as const,
      image_url: { url: img.dataUrl, detail: "high" as const },
    })),
  ];

  const response = await fetch(url, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: config.model,
      temperature: 0.1,
      max_tokens: 3000,
      messages: [
        {
          role: "user",
          content: contentParts,
        },
      ],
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
    return {
      ok: false,
      error: `图片解析失败（HTTP ${response.status}）：上游返回了非 JSON 响应。`,
    };
  }

  if (!response.ok) {
    const upstreamMsg = parsed?.error?.message || `HTTP ${response.status}`;
    const looksUnsupportedVision =
      response.status === 400 ||
      /image|vision|multimodal|content.*string|unsupported/i.test(upstreamMsg);
    return {
      ok: false,
      error: looksUnsupportedVision
        ? `当前模型「${config.model}」不支持图片多模态解析（${upstreamMsg}）。请在设置中切换到支持视觉的模型（如 gpt-4o、qwen-vl-max、doubao-1-5-vision-pro 或 claude-sonnet-4）后再试。`
        : `图片解析失败：${upstreamMsg}`,
    };
  }

  const extraction = parsed.choices?.[0]?.message?.content?.trim();
  if (!extraction) {
    return {
      ok: false,
      error: "视觉模型未返回有效的图片解析结果，请重试。",
    };
  }

  return { ok: true, extraction };
};
