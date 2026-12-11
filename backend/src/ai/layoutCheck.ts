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

export type LayoutIssueCode =
  | "OVERLAP"
  | "TEXT_OVERFLOW"
  | "BROKEN_BINDING"
  | "INVALID_SIZE"
  | "DUPLICATE_ID"
  | "ARROW_THROUGH_SHAPE"
  | "LABEL_OVERLAP"
  | "ARROW_CROSSING"
  | "LINE_THROUGH_TEXT"
  | "SHORT_LABELED_ARROW"
  | "DIAGRAM_ASPECT";

export interface LayoutIssue {
  severity: "warning" | "error";
  code: LayoutIssueCode;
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
  isZone: boolean;
}

interface Pt {
  x: number;
  y: number;
}

interface ResolvedArrow {
  id: string;
  startId?: string;
  endId?: string;
  label?: string;
  fontSize: number;
  polyline: Pt[];
  totalLength: number;
  midpoint: Pt;
}

const SHAPE_TYPES = new Set(["rectangle", "ellipse", "diamond"]);
const EDGE_TOLERANCE = 6;
const BINDING_GAP = 6;
const LABEL_GAP = 6;
const MAX_DIAGRAM_RATIO = 3.2;
const MIN_DIAGRAM_ASPECT_SIZE = 1600;

const estimateTextSize = (
  text: string,
  fontSize: number,
): { width: number; height: number } => {
  const lines = text.split("\n");
  let maxChars = 0;
  for (const line of lines) {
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

const boxesOverlap = (a: Box | { x1: number; y1: number; x2: number; y2: number }, b: Box | { x1: number; y1: number; x2: number; y2: number }, pad = 0): { x: number; y: number } | null => {
  const ox = Math.min(a.x2 + pad, b.x2 + pad) - Math.max(a.x1 - pad, b.x1 - pad);
  const oy = Math.min(a.y2 + pad, b.y2 + pad) - Math.max(a.y1 - pad, b.y1 - pad);
  if (ox > 0 && oy > 0) return { x: ox, y: oy };
  return null;
};

/**
 * Liang-Barsky segment vs axis-aligned box intersection test (shrunk by tolerance
 * so grazing a shape's outer border does not false-positive).
 */
const segmentIntersectsBox = (
  p1: Pt,
  p2: Pt,
  box: { x1: number; y1: number; x2: number; y2: number },
  tolerance = EDGE_TOLERANCE,
): boolean => {
  const minX = box.x1 + tolerance;
  const maxX = box.x2 - tolerance;
  const minY = box.y1 + tolerance;
  const maxY = box.y2 - tolerance;
  if (minX >= maxX || minY >= maxY) return false;

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  let t0 = 0;
  let t1 = 1;

  const checks: Array<[number, number]> = [
    [-dx, p1.x - minX],
    [dx, maxX - p1.x],
    [-dy, p1.y - minY],
    [dy, maxY - p1.y],
  ];

  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }

  return t0 < t1;
};

/** Proper segment-segment intersection test (returns true if strictly crossing). */
const segmentsCross = (a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean => {
  const cross = (o: Pt, p: Pt, q: Pt) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);

  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);

  return (
    ((d1 > 1e-3 && d2 < -1e-3) || (d1 < -1e-3 && d2 > 1e-3)) &&
    ((d3 > 1e-3 && d4 < -1e-3) || (d3 < -1e-3 && d4 > 1e-3))
  );
};

const getBoxCenter = (box: Box): Pt => ({
  x: (box.x1 + box.x2) / 2,
  y: (box.y1 + box.y2) / 2,
});

const getEdgePointToward = (box: Box, target: Pt, gap = BINDING_GAP): Pt => {
  const c = getBoxCenter(box);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-3) return { x: box.x2 + gap, y: c.y };
  const ux = dx / dist;
  const uy = dy / dist;
  const hw = box.width / 2;
  const hh = box.height / 2;
  const tx = Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : Infinity;
  const ty = Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: c.x + ux * (t + gap), y: c.y + uy * (t + gap) };
};

const resolveArrowPolyline = (
  el: AgentElementSpec,
  boxById: Map<string, Box>,
): ResolvedArrow => {
  const startBox = el.startId ? boxById.get(el.startId) : undefined;
  const endBox = el.endId ? boxById.get(el.endId) : undefined;

  let polyline: Pt[];

  if (Array.isArray(el.points) && el.points.length >= 3) {
    // Multi-point routed arrow: keep intermediate waypoints, snap ends if bound
    const rawPts = el.points.map(([dx, dy]) => ({ x: el.x + dx, y: el.y + dy }));
    if (startBox) {
      rawPts[0] = getEdgePointToward(startBox, rawPts[1]);
    }
    if (endBox) {
      rawPts[rawPts.length - 1] = getEdgePointToward(
        endBox,
        rawPts[rawPts.length - 2],
      );
    }
    polyline = rawPts;
  } else if (startBox && endBox) {
    const sc = getBoxCenter(startBox);
    const ec = getBoxCenter(endBox);
    polyline = [getEdgePointToward(startBox, ec), getEdgePointToward(endBox, sc)];
  } else if (Array.isArray(el.points) && el.points.length >= 2) {
    polyline = el.points.map(([dx, dy]) => ({ x: el.x + dx, y: el.y + dy }));
  } else {
    polyline = [
      { x: el.x, y: el.y },
      { x: el.x + (el.width ?? 120), y: el.y + (el.height ?? 0) },
    ];
  }

  let totalLength = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    totalLength += Math.hypot(
      polyline[i + 1].x - polyline[i].x,
      polyline[i + 1].y - polyline[i].y,
    );
  }

  // Midpoint along polyline distance
  let half = totalLength / 2;
  let midpoint: Pt = polyline[0];
  for (let i = 0; i < polyline.length - 1; i++) {
    const segLen = Math.hypot(
      polyline[i + 1].x - polyline[i].x,
      polyline[i + 1].y - polyline[i].y,
    );
    if (segLen >= half && segLen > 1e-6) {
      const ratio = half / segLen;
      midpoint = {
        x: polyline[i].x + (polyline[i + 1].x - polyline[i].x) * ratio,
        y: polyline[i].y + (polyline[i + 1].y - polyline[i].y) * ratio,
      };
      break;
    }
    half -= segLen;
    midpoint = polyline[i + 1];
  }

  return {
    id: el.id,
    startId: el.startId,
    endId: el.endId,
    label: el.label?.trim() || undefined,
    fontSize: typeof el.fontSize === "number" ? el.fontSize : 16,
    polyline,
    totalLength,
    midpoint,
  };
};

export const checkCanvasLayout = (
  elements: readonly AgentElementSpec[],
): LayoutCheckResult => {
  const issues: LayoutIssue[] = [];
  const idSet = new Set<string>();
  const boxes: Box[] = [];
  const boxById = new Map<string, Box>();
  const textBoxes: Array<{ id: string; text: string; box: { x1: number; y1: number; x2: number; y2: number } }> = [];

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

    if (el.type === "text") {
      const content = (el.text || el.label || "").trim();
      if (content.length > 0) {
        const est = estimateTextSize(content, fontSize);
        const w = width > 0 ? width : est.width;
        const h = height > 0 ? height : est.height;
        textBoxes.push({
          id: el.id,
          text: content,
          box: { x1: el.x, y1: el.y, x2: el.x + w, y2: el.y + h },
        });
      }
      continue;
    }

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
        const isZone =
          el.zOrder === "back" ||
          (el.strokeStyle === "dashed" &&
            !labelText.trim() &&
            width * height > 45_000);
        const box: Box = {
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
          isZone,
        };
        boxes.push(box);
        boxById.set(el.id, box);
      }
    }
  }

  // Mark any large box that wraps 2+ other boxes as a zone container
  for (const outer of boxes) {
    if (outer.isZone) continue;
    let wrappedCount = 0;
    for (const inner of boxes) {
      if (outer.id !== inner.id && isContainerOf(outer, inner)) {
        wrappedCount++;
      }
    }
    if (wrappedCount >= 2) {
      outer.isZone = true;
    }
  }

  // 1. Pairwise shape overlaps (non-container)
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const ov = boxesOverlap(a, b);
      if (ov && ov.x > 6 && ov.y > 6) {
        if (isContainerOf(a, b) || isContainerOf(b, a)) continue;
        issues.push({
          severity: "warning",
          code: "OVERLAP",
          elementIds: [a.id, b.id],
          message: `Shapes "${a.id}" and "${b.id}" overlap by ${Math.round(ov.x)}x${Math.round(ov.y)}px.`,
          suggestion: `Reposition "${a.id}" or "${b.id}" (or run auto_layout) with at least 60px spacing.`,
        });
      }
    }
  }

  // 2. Arrow bindings + geometry checks (ported from excalidraw/cli scene-check)
  const resolvedArrows: ResolvedArrow[] = [];
  const arrowLabelBoxes: Array<{
    arrowId: string;
    label: string;
    box: { x1: number; y1: number; x2: number; y2: number };
  }> = [];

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

    const arrow = resolveArrowPolyline(el, boxById);
    resolvedArrows.push(arrow);

    // 2a. ARROW_THROUGH_SHAPE: arrow cuts through a third-party non-zone shape
    for (const shape of boxes) {
      if (shape.isZone) continue;
      if (shape.id === arrow.startId || shape.id === arrow.endId) continue;

      let hits = false;
      for (let s = 0; s < arrow.polyline.length - 1; s++) {
        if (segmentIntersectsBox(arrow.polyline[s], arrow.polyline[s + 1], shape)) {
          hits = true;
          break;
        }
      }
      if (hits) {
        issues.push({
          severity: "error",
          code: "ARROW_THROUGH_SHAPE",
          elementIds: [arrow.id, shape.id],
          message: `Arrow "${arrow.id}" cuts directly through shape "${shape.id}" (${shape.label || shape.type}).`,
          suggestion: `Connect tier-by-tier instead of skipping layers, align "${arrow.startId || "source"}" and "${arrow.endId || "target"}" in the same column, or add intermediate detour waypoints in \`points\` on "${arrow.id}".`,
        });
      }
    }

    // 2b. LINE_THROUGH_TEXT: arrow cuts across standalone text elements
    for (const tb of textBoxes) {
      let hitsText = false;
      for (let s = 0; s < arrow.polyline.length - 1; s++) {
        if (segmentIntersectsBox(arrow.polyline[s], arrow.polyline[s + 1], tb.box, 2)) {
          hitsText = true;
          break;
        }
      }
      if (hitsText) {
        issues.push({
          severity: "warning",
          code: "LINE_THROUGH_TEXT",
          elementIds: [arrow.id, tb.id],
          message: `Arrow "${arrow.id}" crosses over text "${tb.text.slice(0, 24)}".`,
          suggestion: `Reposition text "${tb.id}" or reroute arrow "${arrow.id}".`,
        });
      }
    }

    // 2c. Arrow label checks: SHORT_LABELED_ARROW & LABEL_OVERLAP
    if (arrow.label) {
      const est = estimateTextSize(arrow.label, arrow.fontSize);
      if (arrow.totalLength < est.width + 20) {
        issues.push({
          severity: "warning",
          code: "SHORT_LABELED_ARROW",
          elementIds: [arrow.id],
          message: `Arrow "${arrow.id}" is too short (${Math.round(arrow.totalLength)}px) for its label "${arrow.label}" (~${Math.round(est.width)}px).`,
          suggestion: `Increase spacing between "${arrow.startId || "source"}" and "${arrow.endId || "target"}" or shorten the label.`,
        });
      }

      const labelBox = {
        x1: arrow.midpoint.x - est.width / 2,
        y1: arrow.midpoint.y - est.height / 2,
        x2: arrow.midpoint.x + est.width / 2,
        y2: arrow.midpoint.y + est.height / 2,
      };
      arrowLabelBoxes.push({ arrowId: arrow.id, label: arrow.label, box: labelBox });

      for (const shape of boxes) {
        if (shape.isZone) continue;
        if (boxesOverlap(labelBox, shape, 2)) {
          issues.push({
            severity: "error",
            code: "LABEL_OVERLAP",
            elementIds: [arrow.id, shape.id],
            message: `Label "${arrow.label}" on arrow "${arrow.id}" overlaps shape "${shape.id}" (${shape.label || shape.type}).`,
            suggestion: `Reroute arrow "${arrow.id}" around "${shape.id}" or increase spacing between connected nodes.`,
          });
        }
      }
    }
  }

  // 2d. Pairwise arrow label overlaps
  for (let i = 0; i < arrowLabelBoxes.length; i++) {
    for (let j = i + 1; j < arrowLabelBoxes.length; j++) {
      const a = arrowLabelBoxes[i];
      const b = arrowLabelBoxes[j];
      if (boxesOverlap(a.box, b.box, LABEL_GAP)) {
        issues.push({
          severity: "warning",
          code: "LABEL_OVERLAP",
          elementIds: [a.arrowId, b.arrowId],
          message: `Labels "${a.label}" (${a.arrowId}) and "${b.label}" (${b.arrowId}) overlap each other.`,
          suggestion: "Separate the two arrows or shorten their labels.",
        });
      }
    }
  }

  // 2e. ARROW_CROSSING: pairwise arrow segment crossings
  for (let i = 0; i < resolvedArrows.length; i++) {
    for (let j = i + 1; j < resolvedArrows.length; j++) {
      const a = resolvedArrows[i];
      const b = resolvedArrows[j];
      // Skip arrows sharing a source or target node (expected fan-out/fan-in)
      const sharesEndpoint =
        (a.startId && (a.startId === b.startId || a.startId === b.endId)) ||
        (a.endId && (a.endId === b.startId || a.endId === b.endId));
      if (sharesEndpoint) continue;

      let crossed = false;
      for (let sa = 0; sa < a.polyline.length - 1 && !crossed; sa++) {
        for (let sb = 0; sb < b.polyline.length - 1 && !crossed; sb++) {
          if (
            segmentsCross(
              a.polyline[sa],
              a.polyline[sa + 1],
              b.polyline[sb],
              b.polyline[sb + 1],
            )
          ) {
            crossed = true;
          }
        }
      }

      if (crossed) {
        issues.push({
          severity: "warning",
          code: "ARROW_CROSSING",
          elementIds: [a.id, b.id],
          message: `Arrows "${a.id}" and "${b.id}" cross each other.`,
          suggestion: "Reorder sibling nodes horizontally so connected nodes sit in matching columns.",
        });
      }
    }
  }

  // 3. DIAGRAM_ASPECT: check overall bounding box ratio on large diagrams
  if (boxes.length >= 4) {
    const minX = Math.min(...boxes.map((b) => b.x1));
    const minY = Math.min(...boxes.map((b) => b.y1));
    const maxX = Math.max(...boxes.map((b) => b.x2));
    const maxY = Math.max(...boxes.map((b) => b.y2));
    const totalW = maxX - minX;
    const totalH = maxY - minY;
    const maxDim = Math.max(totalW, totalH);
    const minDim = Math.max(1, Math.min(totalW, totalH));
    if (maxDim >= MIN_DIAGRAM_ASPECT_SIZE && maxDim / minDim > MAX_DIAGRAM_RATIO) {
      issues.push({
        severity: "warning",
        code: "DIAGRAM_ASPECT",
        elementIds: [],
        message: `Diagram aspect ratio is very extreme (${Math.round(totalW)}x${Math.round(totalH)}px, ratio ${(maxDim / minDim).toFixed(1)}:1).`,
        suggestion: "Wrap rows or use a more compact multi-tier / grid layout so labels remain readable on one screen.",
      });
    }
  }

  return {
    ok: issues.length === 0,
    elementCount: elements.length,
    issueCount: issues.length,
    issues: issues.slice(0, 25),
  };
};
