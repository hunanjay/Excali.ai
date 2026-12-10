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

export interface LayoutIssue {
  severity: "warning" | "error";
  code:
    | "OVERLAP"
    | "TEXT_OVERFLOW"
    | "BROKEN_BINDING"
    | "INVALID_SIZE"
    | "DUPLICATE_ID";
  elementIds: string[];
  message: string;
  suggestion: string;
}

export interface LayoutCheckResult {
  ok: boolean;
  elementCount: number;
  issueCount: number;
  issues: LayoutIssue[];
}

interface Box {
  id: string;
  type: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  height: number;
  label?: string;
  fontSize: number;
}

const SHAPE_TYPES = new Set(["rectangle", "ellipse", "diamond"]);

const estimateTextSize = (
  text: string,
  fontSize: number,
): { width: number; height: number } => {
  const lines = text.split("\n");
  let maxChars = 0;
  for (const line of lines) {
    // Count CJK characters as ~1.8x Latin width
    let weighted = 0;
    for (const ch of line) {
      weighted += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch)
        ? 1.75
        : 0.95;
    }
    if (weighted > maxChars) maxChars = weighted;
  }
  const charWidth = fontSize * 0.62;
  const lineHeight = fontSize * 1.35;
  return {
    width: maxChars * charWidth,
    height: lines.length * lineHeight,
  };
};

const isContainerOf = (outer: Box, inner: Box): boolean => {
  const margin = 4;
  return (
    outer.x1 <= inner.x1 + margin &&
    outer.y1 <= inner.y1 + margin &&
    outer.x2 >= inner.x2 - margin &&
    outer.y2 >= inner.y2 - margin &&
    outer.width * outer.height > inner.width * inner.height * 1.4
  );
};

export const checkCanvasLayout = (
  elements: readonly AgentElementSpec[],
): LayoutCheckResult => {
  const issues: LayoutIssue[] = [];
  const idSet = new Set<string>();
  const boxes: Box[] = [];

  for (const el of elements) {
    if (!el || typeof el.id !== "string") continue;
    if (idSet.has(el.id)) {
      issues.push({
        severity: "error",
        code: "DUPLICATE_ID",
        elementIds: [el.id],
        message: `Duplicate element id "${el.id}".`,
        suggestion: "Assign a unique id to each element.",
      });
    }
    idSet.add(el.id);

    const width = typeof el.width === "number" ? el.width : 0;
    const height = typeof el.height === "number" ? el.height : 0;
    const fontSize = typeof el.fontSize === "number" ? el.fontSize : 18;

    if (SHAPE_TYPES.has(el.type) || el.type === "frame") {
      if (width <= 0 || height <= 0) {
        issues.push({
          severity: "error",
          code: "INVALID_SIZE",
          elementIds: [el.id],
          message: `Shape "${el.id}" has non-positive dimensions (${width}x${height}).`,
          suggestion: "Set positive width (e.g. 180) and height (e.g. 72).",
        });
        continue;
      }

      const labelText = el.label || el.text || "";
      if (SHAPE_TYPES.has(el.type) && labelText.trim().length > 0) {
        const estimated = estimateTextSize(labelText.trim(), fontSize);
        const padX = el.type === "diamond" ? 48 : 24;
        const padY = el.type === "diamond" ? 36 : 16;
        if (estimated.width + padX > width * 1.15) {
          issues.push({
            severity: "warning",
            code: "TEXT_OVERFLOW",
            elementIds: [el.id],
            message: `Label "${labelText.slice(0, 30)}" in "${el.id}" may overflow width (${Math.round(estimated.width + padX)}px needed vs ${Math.round(width)}px).`,
            suggestion: `Increase width of "${el.id}" to at least ${Math.ceil(estimated.width + padX)} or add line breaks.`,
          });
        }
        if (estimated.height + padY > height * 1.15) {
          issues.push({
            severity: "warning",
            code: "TEXT_OVERFLOW",
            elementIds: [el.id],
            message: `Label in "${el.id}" may overflow height (${Math.round(estimated.height + padY)}px needed vs ${Math.round(height)}px).`,
            suggestion: `Increase height of "${el.id}" to at least ${Math.ceil(estimated.height + padY)}.`,
          });
        }
      }

      if (SHAPE_TYPES.has(el.type)) {
        boxes.push({
          id: el.id,
          type: el.type,
          x1: el.x,
          y1: el.y,
          x2: el.x + width,
          y2: el.y + height,
          width,
          height,
          label: labelText,
          fontSize,
        });
      }
    }
  }

  // Check pairwise overlaps between non-container shapes
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const overlapX = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
      const overlapY = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
      if (overlapX > 6 && overlapY > 6) {
        // Allow intentional grouping/containment (one box completely wraps another)
        if (isContainerOf(a, b) || isContainerOf(b, a)) continue;
        issues.push({
          severity: "warning",
          code: "OVERLAP",
          elementIds: [a.id, b.id],
          message: `Shapes "${a.id}" and "${b.id}" overlap by ${Math.round(overlapX)}x${Math.round(overlapY)}px.`,
          suggestion: `Reposition "${a.id}" or "${b.id}" with at least 40px spacing between them.`,
        });
      }
    }
  }

  // Check arrow bindings
  for (const el of elements) {
    if (el.type !== "arrow") continue;
    if (el.startId && !idSet.has(el.startId)) {
      issues.push({
        severity: "error",
        code: "BROKEN_BINDING",
        elementIds: [el.id],
        message: `Arrow "${el.id}" references missing startId "${el.startId}".`,
        suggestion: "Use an existing element id for startId or remove it.",
      });
    }
    if (el.endId && !idSet.has(el.endId)) {
      issues.push({
        severity: "error",
        code: "BROKEN_BINDING",
        elementIds: [el.id],
        message: `Arrow "${el.id}" references missing endId "${el.endId}".`,
        suggestion: "Use an existing element id for endId or remove it.",
      });
    }
  }

  return {
    ok: issues.length === 0,
    elementCount: elements.length,
    issueCount: issues.length,
    issues: issues.slice(0, 20),
  };
};
