import type { AgentElementSpec } from "./layoutCheck";

const LAYOUTABLE_TYPES = new Set(["rectangle", "ellipse", "diamond", "text"]);

export interface AutoLayoutOptions {
  elementIds?: string[];
  direction?: "TB" | "LR" | "grid";
  gapX?: number;
  gapY?: number;
  columns?: number;
}

export interface AutoLayoutResult {
  updatedElements: AgentElementSpec[];
  movedCount: number;
  layerCount: number;
}

export const computeAutoLayout = (
  allElements: readonly AgentElementSpec[],
  options: AutoLayoutOptions = {},
): AutoLayoutResult => {
  const direction = options.direction || "TB";
  const gapX = typeof options.gapX === "number" && options.gapX >= 16 ? options.gapX : 80;
  const gapY = typeof options.gapY === "number" && options.gapY >= 16 ? options.gapY : 80;

  const filterSet =
    Array.isArray(options.elementIds) && options.elementIds.length > 0
      ? new Set(options.elementIds)
      : null;

  const nodes = allElements.filter(
    (el) =>
      LAYOUTABLE_TYPES.has(el.type) &&
      (!filterSet || filterSet.has(el.id)),
  );

  if (nodes.length === 0) {
    return { updatedElements: [], movedCount: 0, layerCount: 0 };
  }

  const nodeMap = new Map<string, AgentElementSpec>();
  for (const n of nodes) nodeMap.set(n.id, n);

  // Preserve original top-left anchor when laying out a subset (or start at 100, 100)
  const anchorX = Math.min(...nodes.map((n) => n.x));
  const anchorY = Math.min(...nodes.map((n) => n.y));
  const startX = Number.isFinite(anchorX) ? Math.round(anchorX) : 100;
  const startY = Number.isFinite(anchorY) ? Math.round(anchorY) : 100;

  const getW = (el: AgentElementSpec) =>
    typeof el.width === "number" && el.width > 0 ? el.width : 200;
  const getH = (el: AgentElementSpec) =>
    typeof el.height === "number" && el.height > 0 ? el.height : 76;

  // Build adjacency from arrows connecting target nodes
  const outgoing = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const n of nodes) {
    outgoing.set(n.id, []);
    inDegree.set(n.id, 0);
  }

  let edgeCount = 0;
  for (const el of allElements) {
    if (el.type !== "arrow") continue;
    if (
      el.startId &&
      el.endId &&
      el.startId !== el.endId &&
      nodeMap.has(el.startId) &&
      nodeMap.has(el.endId)
    ) {
      outgoing.get(el.startId)!.push(el.endId);
      inDegree.set(el.endId, (inDegree.get(el.endId) || 0) + 1);
      edgeCount++;
    }
  }

  const layers: AgentElementSpec[][] = [];

  if (direction === "grid" || edgeCount === 0) {
    const cols =
      typeof options.columns === "number" && options.columns >= 1
        ? Math.floor(options.columns)
        : Math.max(1, Math.ceil(Math.sqrt(nodes.length)));

    const sorted = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x);
    for (let i = 0; i < sorted.length; i += cols) {
      layers.push(sorted.slice(i, i + cols));
    }
  } else {
    // Topological BFS layering (cycle-safe)
    const layerOf = new Map<string, number>();
    const queue: string[] = [];

    for (const [id, deg] of inDegree.entries()) {
      if (deg === 0) {
        layerOf.set(id, 0);
        queue.push(id);
      }
    }

    // If all nodes are in a cycle, seed with the top-left-most node
    if (queue.length === 0) {
      const first = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x)[0];
      layerOf.set(first.id, 0);
      queue.push(first.id);
    }

    const visitedCount = new Map<string, number>();
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const currLayer = layerOf.get(curr) || 0;
      for (const next of outgoing.get(curr) || []) {
        const seen = (visitedCount.get(next) || 0) + 1;
        if (seen > nodes.length) continue; // break cycle
        visitedCount.set(next, seen);
        const proposed = currLayer + 1;
        if ((layerOf.get(next) ?? -1) < proposed) {
          layerOf.set(next, proposed);
          queue.push(next);
        }
      }
    }

    // Any disconnected nodes go to layer 0
    for (const n of nodes) {
      if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
    }

    const maxLayer = Math.max(...Array.from(layerOf.values()));
    for (let l = 0; l <= maxLayer; l++) {
      const group = nodes
        .filter((n) => layerOf.get(n.id) === l)
        .sort((a, b) => (direction === "LR" ? a.y - b.y : a.x - b.x));
      if (group.length > 0) layers.push(group);
    }
  }

  const updatedMap = new Map<string, AgentElementSpec>();

  if (direction === "LR") {
    // Columns left-to-right; center each column vertically relative to tallest column
    const colHeights = layers.map(
      (col) =>
        col.reduce((sum, n) => sum + getH(n), 0) +
        Math.max(0, col.length - 1) * gapY,
    );
    const maxColHeight = Math.max(...colHeights, 0);

    let cursorX = startX;
    layers.forEach((col, colIdx) => {
      const colMaxW = Math.max(...col.map(getW));
      let cursorY = startY + Math.round((maxColHeight - colHeights[colIdx]) / 2);
      for (const n of col) {
        const w = getW(n);
        const h = getH(n);
        updatedMap.set(n.id, {
          ...n,
          x: Math.round(cursorX + (colMaxW - w) / 2),
          y: Math.round(cursorY),
        });
        cursorY += h + gapY;
      }
      cursorX += colMaxW + gapX;
    });
  } else {
    // Rows top-to-bottom (TB or grid); center each row horizontally relative to widest row
    const rowWidths = layers.map(
      (row) =>
        row.reduce((sum, n) => sum + getW(n), 0) +
        Math.max(0, row.length - 1) * gapX,
    );
    const maxRowWidth = Math.max(...rowWidths, 0);

    let cursorY = startY;
    layers.forEach((row, rowIdx) => {
      const rowMaxH = Math.max(...row.map(getH));
      let cursorX = startX + Math.round((maxRowWidth - rowWidths[rowIdx]) / 2);
      for (const n of row) {
        const w = getW(n);
        const h = getH(n);
        updatedMap.set(n.id, {
          ...n,
          x: Math.round(cursorX),
          y: Math.round(cursorY + (rowMaxH - h) / 2),
        });
        cursorX += w + gapX;
      }
      cursorY += rowMaxH + gapY;
    });
  }

  // Also refresh bound arrows whose endpoints moved so Excalidraw recalculates clean routes
  for (const el of allElements) {
    if (el.type !== "arrow") continue;
    const startMoved = el.startId ? updatedMap.get(el.startId) : undefined;
    const endMoved = el.endId ? updatedMap.get(el.endId) : undefined;
    if (startMoved || endMoved) {
      const src = startMoved || (el.startId ? nodeMap.get(el.startId) : undefined);
      const dst = endMoved || (el.endId ? nodeMap.get(el.endId) : undefined);
      const sx = src ? src.x + getW(src) / 2 : el.x;
      const sy = src ? src.y + getH(src) / 2 : el.y;
      const dx = dst ? dst.x + getW(dst) / 2 - sx : el.width ?? 80;
      const dy = dst ? dst.y + getH(dst) / 2 - sy : el.height ?? 0;
      updatedMap.set(el.id, {
        ...el,
        x: Math.round(sx),
        y: Math.round(sy),
        points: [
          [0, 0],
          [Math.round(dx), Math.round(dy)],
        ],
      });
    }
  }

  const updatedElements = Array.from(updatedMap.values());
  return {
    updatedElements,
    movedCount: nodes.length,
    layerCount: layers.length,
  };
};

export interface GroupOrFrameOptions {
  elementIds: string[];
  title: string;
  style?: "zone" | "frame";
  padding?: number;
  strokeColor?: string;
  backgroundColor?: string;
  id?: string;
}

export interface GroupOrFrameResult {
  ok: boolean;
  error?: string;
  createdElements: AgentElementSpec[];
  bounds?: { x: number; y: number; width: number; height: number };
}

export const computeGroupOrFrame = (
  allElements: readonly AgentElementSpec[],
  options: GroupOrFrameOptions,
): GroupOrFrameResult => {
  const targetSet = new Set(options.elementIds || []);
  const matched = allElements.filter((el) => targetSet.has(el.id));

  if (matched.length === 0) {
    return {
      ok: false,
      error: "None of the specified elementIds exist on the canvas.",
      createdElements: [],
    };
  }

  const padding =
    typeof options.padding === "number" && options.padding >= 12
      ? options.padding
      : 36;
  const titleHeaderHeight = options.style === "frame" ? 16 : 34;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const el of matched) {
    const w = typeof el.width === "number" && el.width > 0 ? el.width : 180;
    const h = typeof el.height === "number" && el.height > 0 ? el.height : 72;
    minX = Math.min(minX, el.x);
    minY = Math.min(minY, el.y);
    maxX = Math.max(maxX, el.x + w);
    maxY = Math.max(maxY, el.y + h);
  }

  const boxX = Math.round(minX - padding);
  const boxY = Math.round(minY - padding - titleHeaderHeight);
  const boxW = Math.round(maxX - minX + padding * 2);
  const boxH = Math.round(maxY - minY + padding * 2 + titleHeaderHeight);

  const safeSlug = options.title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 24) || "group";
  const baseId = options.id?.trim() || `group_${safeSlug}_${Date.now().toString(36)}`;
  const strokeColor = options.strokeColor || "#6366f1";
  const backgroundColor = options.backgroundColor || "#eef2ff";

  if (options.style === "frame") {
    const frameEl: AgentElementSpec = {
      id: baseId,
      type: "frame",
      name: options.title,
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      zOrder: "back",
    };
    return {
      ok: true,
      createdElements: [frameEl],
      bounds: { x: boxX, y: boxY, width: boxW, height: boxH },
    };
  }

  // Default "zone": soft background rectangle placed at the back + top-left title text
  const zoneRect: AgentElementSpec = {
    id: baseId,
    type: "rectangle",
    x: boxX,
    y: boxY,
    width: boxW,
    height: boxH,
    strokeColor,
    backgroundColor,
    fillStyle: "solid",
    strokeStyle: "dashed",
    strokeWidth: 2,
    opacity: 45,
    roundness: true,
    zOrder: "back",
  };

  const zoneTitle: AgentElementSpec = {
    id: `${baseId}_title`,
    type: "text",
    x: boxX + 16,
    y: boxY + 12,
    text: options.title,
    fontSize: 18,
    strokeColor,
    zOrder: "front",
  };

  return {
    ok: true,
    createdElements: [zoneRect, zoneTitle],
    bounds: { x: boxX, y: boxY, width: boxW, height: boxH },
  };
};
