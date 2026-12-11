import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToBlob,
} from "@excalidraw/excalidraw";
import type { AgentElementSpec, CanvasOp } from "../../api/ai";
import { normalizeExcalidrawCompatibilityElements } from "../../utils/excalidrawCompatibility";

const BINDING_GAP = 6;

const toExcalidrawSkeleton = (spec: AgentElementSpec): Record<string, unknown> => {
  const base: Record<string, unknown> = {
    id: spec.id,
    type: spec.type,
    x: spec.x,
    y: spec.y,
    strokeColor: spec.strokeColor || "#1e293b",
    backgroundColor: spec.backgroundColor || "transparent",
    fillStyle: spec.fillStyle || "solid",
    strokeWidth: spec.strokeWidth ?? 2,
    strokeStyle: spec.strokeStyle || "solid",
    roughness: spec.roughness ?? 1,
    opacity: spec.opacity ?? 100,
  };

  if (
    spec.type === "rectangle" ||
    spec.type === "ellipse" ||
    spec.type === "diamond"
  ) {
    base.width = spec.width ?? 200;
    base.height = spec.height ?? 76;
    if (spec.roundness !== false && spec.type !== "ellipse") {
      base.roundness = { type: 3 };
    }
    const labelText = spec.label || spec.text;
    if (labelText && labelText.trim().length > 0) {
      base.label = {
        text: labelText,
        fontSize: spec.fontSize ?? 18,
      };
    }
  } else if (spec.type === "text") {
    base.text = spec.text || spec.label || "";
    base.fontSize = spec.fontSize ?? 18;
    if (spec.width) base.width = spec.width;
    if (spec.height) base.height = spec.height;
  } else if (spec.type === "frame") {
    base.width = spec.width ?? 480;
    base.height = spec.height ?? 320;
    base.name = spec.name || spec.label || "Frame";
  } else if (spec.type === "arrow" || spec.type === "line") {
    if (spec.type === "arrow" && spec.label && spec.label.trim().length > 0) {
      base.label = {
        text: spec.label,
        fontSize: spec.fontSize ?? 16,
      };
    }
    if (Array.isArray(spec.points) && spec.points.length >= 2) {
      base.points = spec.points;
    } else {
      base.width = spec.width ?? 120;
      base.height = spec.height ?? 0;
    }
  }

  return base;
};

/**
 * Computes the point on a shape's boundary (plus gap) along the ray from
 * the shape's center toward (targetX, targetY).
 */
const getEdgePointToward = (
  shape: any,
  targetX: number,
  targetY: number,
  gap: number = BINDING_GAP,
): [number, number] => {
  const w = typeof shape.width === "number" && shape.width > 0 ? shape.width : 100;
  const h = typeof shape.height === "number" && shape.height > 0 ? shape.height : 50;
  const cx = (typeof shape.x === "number" ? shape.x : 0) + w / 2;
  const cy = (typeof shape.y === "number" ? shape.y : 0) + h / 2;

  const dx = targetX - cx;
  const dy = targetY - cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-3) {
    return [cx + w / 2 + gap, cy];
  }

  const ux = dx / dist;
  const uy = dy / dist;
  const hw = w / 2;
  const hh = h / 2;

  let t: number;
  if (shape.type === "ellipse") {
    // Ray-ellipse intersection: (t*ux/hw)^2 + (t*uy/hh)^2 = 1
    const denom = Math.hypot(ux / hw, uy / hh);
    t = denom > 1e-6 ? 1 / denom : hw;
  } else if (shape.type === "diamond") {
    // Ray-diamond intersection: |t*ux|/hw + |t*uy|/hh = 1
    const denom = Math.abs(ux) / hw + Math.abs(uy) / hh;
    t = denom > 1e-6 ? 1 / denom : hw;
  } else {
    // Axis-aligned rectangle intersection
    const tx = Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : Infinity;
    const ty = Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : Infinity;
    t = Math.min(tx, ty);
  }

  return [
    Math.round(cx + ux * (t + gap)),
    Math.round(cy + uy * (t + gap)),
  ];
};

const getCenter = (el: any): [number, number] => {
  const w = typeof el.width === "number" ? el.width : 0;
  const h = typeof el.height === "number" ? el.height : 0;
  return [(typeof el.x === "number" ? el.x : 0) + w / 2, (typeof el.y === "number" ? el.y : 0) + h / 2];
};

const segmentHitsBox = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  box: any,
  tol = 4,
): boolean => {
  const minX = (box.x || 0) + tol;
  const maxX = (box.x || 0) + (box.width || 0) - tol;
  const minY = (box.y || 0) + tol;
  const maxY = (box.y || 0) + (box.height || 0) - tol;
  if (minX >= maxX || minY >= maxY) return false;

  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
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

/**
 * Reconciles two-way arrow bindings (arrow.startBinding / arrow.endBinding and
 * target.boundElements) and snaps bound arrows cleanly to shape boundaries.
 * Also automatically inserts an orthogonal detour when a 2-point bound arrow
 * would otherwise cut straight through a third-party obstacle shape.
 */
const reconcileArrowBindings = (
  elements: any[],
  explicitArrowSpecs: Map<string, { startId?: string; endId?: string }>,
  touchedElementIds: Set<string>,
): any[] => {
  const cloned = elements.map((el) => ({
    ...el,
    boundElements: Array.isArray(el.boundElements)
      ? [...el.boundElements]
      : el.boundElements,
  }));

  const byId = new Map<string, any>();
  for (const el of cloned) {
    byId.set(el.id, el);
  }

  const ensureBoundElementRef = (target: any, arrowId: string) => {
    const existing: Array<{ id: string; type: string }> = Array.isArray(
      target.boundElements,
    )
      ? target.boundElements
      : [];
    if (!existing.some((b) => b.id === arrowId)) {
      target.boundElements = [...existing, { id: arrowId, type: "arrow" }];
    }
  };

  for (const el of cloned) {
    if (el.type !== "arrow") continue;

    const spec = explicitArrowSpecs.get(el.id);
    const startId = spec?.startId ?? el.startBinding?.elementId;
    const endId = spec?.endId ?? el.endBinding?.elementId;

    const startEl = startId ? byId.get(startId) : undefined;
    const endEl = endId ? byId.get(endId) : undefined;

    if (!startEl && !endEl) continue;

    // Ensure two-way references on shapes always exist
    if (startEl) {
      el.startBinding = {
        elementId: startEl.id,
        focus: 0,
        gap: BINDING_GAP,
        fixedPoint: null,
      };
      ensureBoundElementRef(startEl, el.id);
    }
    if (endEl) {
      el.endBinding = {
        elementId: endEl.id,
        focus: 0,
        gap: BINDING_GAP,
        fixedPoint: null,
      };
      ensureBoundElementRef(endEl, el.id);
    }

    // Recompute arrow geometry when the arrow or either connected shape was touched
    const shouldResnap =
      Boolean(spec) ||
      touchedElementIds.has(el.id) ||
      (startEl && touchedElementIds.has(startEl.id)) ||
      (endEl && touchedElementIds.has(endEl.id));

    if (!shouldResnap) continue;

    let finalPoints: Array<[number, number]>;
    let sx: number;
    let sy: number;
    let midX: number;
    let midY: number;

    const existingPts = Array.isArray(el.points) ? el.points : [];

    if (existingPts.length >= 3 && (startEl || endEl)) {
      // Preserve intermediate detour waypoints while snapping start & end to shape edges
      const absPts: Array<[number, number]> = existingPts.map((pt: [number, number]) => [
        (typeof el.x === "number" ? el.x : 0) + (pt[0] || 0),
        (typeof el.y === "number" ? el.y : 0) + (pt[1] || 0),
      ]);
      if (startEl) {
        absPts[0] = getEdgePointToward(startEl, absPts[1][0], absPts[1][1], BINDING_GAP);
      }
      if (endEl) {
        const prev = absPts[absPts.length - 2];
        absPts[absPts.length - 1] = getEdgePointToward(endEl, prev[0], prev[1], BINDING_GAP);
      }
      sx = absPts[0][0];
      sy = absPts[0][1];
      finalPoints = absPts.map(([px, py]) => [Math.round(px - sx), Math.round(py - sy)]);
      const midIdx = Math.floor(absPts.length / 2);
      midX = (absPts[midIdx - 1][0] + absPts[midIdx][0]) / 2;
      midY = (absPts[midIdx - 1][1] + absPts[midIdx][1]) / 2;
    } else {
      let ex: number;
      let ey: number;

      if (startEl && endEl) {
        const [scx, scy] = getCenter(startEl);
        const [ecx, ecy] = getCenter(endEl);
        [sx, sy] = getEdgePointToward(startEl, ecx, ecy, BINDING_GAP);
        [ex, ey] = getEdgePointToward(endEl, scx, scy, BINDING_GAP);
      } else if (startEl) {
        const pts = existingPts.length >= 2 ? existingPts : [[0, 0], [120, 0]];
        const lastPt = pts[pts.length - 1];
        ex = (typeof el.x === "number" ? el.x : 0) + (lastPt[0] || 120);
        ey = (typeof el.y === "number" ? el.y : 0) + (lastPt[1] || 0);
        [sx, sy] = getEdgePointToward(startEl, ex, ey, BINDING_GAP);
      } else {
        sx = typeof el.x === "number" ? el.x : 0;
        sy = typeof el.y === "number" ? el.y : 0;
        [ex, ey] = getEdgePointToward(endEl, sx, sy, BINDING_GAP);
      }

      const dx = Math.round(ex - sx);
      const dy = Math.round(ey - sy);

      // Check if this straight 2-point bound arrow cuts through any non-zone obstacle shape
      const obstacles =
        startEl && endEl
          ? cloned.filter((candidate) => {
              if (
                candidate.id === startEl.id ||
                candidate.id === endEl.id ||
                candidate.isDeleted
              ) {
                return false;
              }
              if (
                candidate.type !== "rectangle" &&
                candidate.type !== "ellipse" &&
                candidate.type !== "diamond"
              ) {
                return false;
              }
              // Ignore large dashed background zones
              if (
                candidate.strokeStyle === "dashed" &&
                (candidate.width || 0) * (candidate.height || 0) > 45_000
              ) {
                return false;
              }
              return segmentHitsBox(sx, sy, ex, ey, candidate, 4);
            })
          : [];

      if (obstacles.length > 0 && startEl && endEl) {
        const [scx, scy] = getCenter(startEl);
        const [ecx, ecy] = getCenter(endEl);
        const sameRow = Math.abs(scy - ecy) < Math.max(startEl.height || 70, endEl.height || 70);
        const pad = 28;
        if (sameRow) {
          // Route cleanly below (or above) the row of obstacles
          const maxObsBottom = Math.max(
            startEl.y + (startEl.height || 70),
            endEl.y + (endEl.height || 70),
            ...obstacles.map((o) => (o.y || 0) + (o.height || 70)),
          );
          const gutterY = Math.round(maxObsBottom + pad);
          const p0: [number, number] = [Math.round(scx), Math.round(startEl.y + (startEl.height || 70) + BINDING_GAP)];
          const p1: [number, number] = [Math.round(scx), gutterY];
          const p2: [number, number] = [Math.round(ecx), gutterY];
          const p3: [number, number] = [Math.round(ecx), Math.round(endEl.y + (endEl.height || 70) + BINDING_GAP)];
          sx = p0[0];
          sy = p0[1];
          finalPoints = [
            [0, 0],
            [p1[0] - sx, p1[1] - sy],
            [p2[0] - sx, p2[1] - sy],
            [p3[0] - sx, p3[1] - sy],
          ];
          midX = (p1[0] + p2[0]) / 2;
          midY = gutterY;
        } else {
          // Route via the cleaner outer side (left or right of obstacles)
          const minObsLeft = Math.min(...obstacles.map((o) => o.x || 0));
          const maxObsRight = Math.max(...obstacles.map((o) => (o.x || 0) + (o.width || 180)));
          const midCenterX = (scx + ecx) / 2;
          const goLeft = Math.abs(midCenterX - minObsLeft) <= Math.abs(maxObsRight - midCenterX);
          const gutterX = Math.round(goLeft ? minObsLeft - pad : maxObsRight + pad);
          const p0: [number, number] = [
            Math.round(goLeft ? startEl.x - BINDING_GAP : startEl.x + (startEl.width || 180) + BINDING_GAP),
            Math.round(scy),
          ];
          const p1: [number, number] = [gutterX, Math.round(scy)];
          const p2: [number, number] = [gutterX, Math.round(ecy)];
          const p3: [number, number] = [
            Math.round(goLeft ? endEl.x - BINDING_GAP : endEl.x + (endEl.width || 180) + BINDING_GAP),
            Math.round(ecy),
          ];
          sx = p0[0];
          sy = p0[1];
          finalPoints = [
            [0, 0],
            [p1[0] - sx, p1[1] - sy],
            [p2[0] - sx, p2[1] - sy],
            [p3[0] - sx, p3[1] - sy],
          ];
          midX = gutterX;
          midY = (p1[1] + p2[1]) / 2;
        }
      } else {
        finalPoints = [
          [0, 0],
          [dx, dy],
        ];
        midX = sx + dx / 2;
        midY = sy + dy / 2;
      }
    }

    const xs = finalPoints.map((p) => p[0]);
    const ys = finalPoints.map((p) => p[1]);
    el.x = sx;
    el.y = sy;
    el.points = finalPoints;
    el.width = Math.max(...xs) - Math.min(...xs);
    el.height = Math.max(...ys) - Math.min(...ys);

    // Keep bound label text centered on the arrow midpoint
    for (const child of cloned) {
      if (child.type === "text" && child.containerId === el.id) {
        const lw = typeof child.width === "number" ? child.width : 0;
        const lh = typeof child.height === "number" ? child.height : 0;
        child.x = Math.round(midX - lw / 2);
        child.y = Math.round(midY - lh / 2);
      }
    }
  }

  return cloned;
};

const getSceneMaxX = (elements: readonly any[]): number => {
  let maxX = 0;
  for (const el of elements) {
    if (!el || el.isDeleted) continue;
    const right =
      (typeof el.x === "number" ? el.x : 0) +
      (typeof el.width === "number" ? el.width : 0);
    if (right > maxX) maxX = right;
  }
  return maxX;
};

const getSceneMinY = (elements: readonly any[]): number => {
  let minY = Infinity;
  for (const el of elements) {
    if (!el || el.isDeleted) continue;
    if (typeof el.y === "number" && el.y < minY) minY = el.y;
  }
  return Number.isFinite(minY) ? minY : 0;
};

const bumpVersion = (el: any, minPreviousVersion = 0) => ({
  ...el,
  version: Math.max(
    typeof el.version === "number" ? el.version : 0,
    minPreviousVersion,
  ) + 1,
  versionNonce: Math.floor(Math.random() * 2_000_000_000),
  updated: Date.now(),
});

const markDeleted = (el: any) =>
  el.isDeleted
    ? el
    : bumpVersion({
        ...el,
        isDeleted: true,
      });

export const applyAgentCanvasOps = async (
  excalidrawAPI: any,
  ops: readonly CanvasOp[],
): Promise<{ appliedCount: number; shouldFit: boolean }> => {
  if (!excalidrawAPI || ops.length === 0) {
    return { appliedCount: 0, shouldFit: false };
  }

  let currentElements: any[] = [
    ...((
      (excalidrawAPI.getSceneElementsIncludingDeleted?.() ??
        excalidrawAPI.getSceneElements?.()) as readonly any[]
    ) || []).filter(Boolean),
  ];
  const wasInitiallyEmpty =
    currentElements.filter((el) => !el.isDeleted).length === 0;
  let shouldFit = wasInitiallyEmpty;
  let appliedCount = 0;
  const explicitArrowSpecs = new Map<
    string,
    { startId?: string; endId?: string }
  >();
  const touchedElementIds = new Set<string>();

  for (const op of ops) {
    if (op.type === "clear_canvas") {
      currentElements = currentElements.map(markDeleted);
      shouldFit = true;
      appliedCount++;
    } else if (op.type === "delete_elements") {
      const idSet = new Set(op.ids);
      currentElements = currentElements.map((el) => {
        if (idSet.has(el.id) || (el.containerId && idSet.has(el.containerId))) {
          return markDeleted(el);
        }
        if (Array.isArray(el.boundElements)) {
          const filtered = el.boundElements.filter(
            (b: any) => !idSet.has(b.id),
          );
          if (filtered.length !== el.boundElements.length) {
            return bumpVersion({ ...el, boundElements: filtered });
          }
        }
        return el;
      });
      appliedCount += op.ids.length;
    } else if (op.type === "upsert_elements") {
      if (op.elements.length === 0) continue;
      const incomingIds = new Set(op.elements.map((e) => e.id));
      const backIds = new Set(
        op.elements.filter((e) => e.zOrder === "back").map((e) => e.id),
      );

      for (const spec of op.elements) {
        touchedElementIds.add(spec.id);
        if (spec.type === "arrow" && (spec.startId || spec.endId)) {
          explicitArrowSpecs.set(spec.id, {
            startId: spec.startId,
            endId: spec.endId,
          });
        }
      }

      const prevVersionById = new Map<string, number>();
      for (const el of currentElements) {
        if (typeof el.id === "string" && typeof el.version === "number") {
          prevVersionById.set(el.id, el.version);
        }
      }

      // Soft-delete old bound text of replaced containers; keep non-replaced elements
      const kept: any[] = [];
      for (const el of currentElements) {
        if (incomingIds.has(el.id)) continue;
        if (el.containerId && incomingIds.has(el.containerId)) {
          kept.push(markDeleted(el));
          continue;
        }
        kept.push(el);
      }

      const skeletons = op.elements.map(toExcalidrawSkeleton);
      const converted = convertToExcalidrawElements(skeletons as any, {
        regenerateIds: false,
      }).map((el: any) => {
        const prevVer = prevVersionById.get(el.id);
        return prevVer !== undefined ? bumpVersion(el, prevVer) : el;
      });

      const backElements = converted.filter(
        (el: any) => backIds.has(el.id) || backIds.has(el.containerId),
      );
      const frontElements = converted.filter(
        (el: any) => !backIds.has(el.id) && !backIds.has(el.containerId),
      );
      currentElements = [...backElements, ...kept, ...frontElements];
      appliedCount += op.elements.length;
    } else if (op.type === "apply_excalidraw_scene") {
      if (
        op.files &&
        Object.keys(op.files).length > 0 &&
        excalidrawAPI.addFiles
      ) {
        excalidrawAPI.addFiles(Object.values(op.files));
      }
      let incoming = Array.isArray(op.elements)
        ? normalizeExcalidrawCompatibilityElements(
            (op.elements as any[]).filter((el) => el && !el.isDeleted),
          )
        : [];
      const activeCount = currentElements.filter((el) => !el.isDeleted).length;
      if (op.mode === "replace" || activeCount === 0) {
        const tombstones = currentElements.map(markDeleted);
        currentElements = [...tombstones, ...incoming];
        shouldFit = true;
      } else {
        const offsetX = getSceneMaxX(currentElements) + 120;
        const offsetY = getSceneMinY(currentElements);
        incoming = incoming.map((el: any) => ({
          ...el,
          x: (el.x || 0) + offsetX,
          y: (el.y || 0) + offsetY,
        }));
        currentElements = [...currentElements, ...incoming];
      }
      appliedCount += incoming.length;
    } else if (op.type === "render_mermaid") {
      const { parseMermaidToExcalidraw } = await import(
        "@excalidraw/mermaid-to-excalidraw"
      );
      const { elements: mermaidSkeletons, files } = await parseMermaidToExcalidraw(
        op.mermaidCode,
        {
          themeVariables: {
            fontSize: "18px",
          },
        },
      );
      if (files && Object.keys(files).length > 0 && excalidrawAPI.addFiles) {
        excalidrawAPI.addFiles(Object.values(files));
      }
      let converted = convertToExcalidrawElements(mermaidSkeletons as any);
      const activeCount = currentElements.filter((el) => !el.isDeleted).length;
      if (op.mode === "replace" || activeCount === 0) {
        const tombstones = currentElements.map(markDeleted);
        currentElements = [...tombstones, ...converted];
        shouldFit = true;
      } else {
        const offsetX = getSceneMaxX(currentElements) + 120;
        const offsetY = getSceneMinY(currentElements);
        converted = converted.map((el: any) => ({
          ...el,
          x: (el.x || 0) + offsetX,
          y: (el.y || 0) + offsetY,
        }));
        currentElements = [...currentElements, ...converted];
      }
      appliedCount += converted.length;
    }
  }

  // Reconcile two-way arrow bindings and snap arrow endpoints to exact shape edges
  if (explicitArrowSpecs.size > 0 || touchedElementIds.size > 0) {
    currentElements = reconcileArrowBindings(
      currentElements,
      explicitArrowSpecs,
      touchedElementIds,
    );
  }

  excalidrawAPI.updateScene({
    elements: currentElements,
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });

  const visibleElements = currentElements.filter((el) => !el.isDeleted);
  if (shouldFit && visibleElements.length > 0) {
    setTimeout(() => {
      try {
        excalidrawAPI.scrollToContent(visibleElements, {
          fitToContent: true,
          animate: true,
        });
      } catch {
        // Ignore if unmounted.
      }
    }, 60);
  }

  return { appliedCount, shouldFit };
};

const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to encode snapshot blob"));
    reader.readAsDataURL(blob);
  });

export const captureCanvasSnapshotDataUrl = async (
  excalidrawAPI: any,
): Promise<string> => {
  if (!excalidrawAPI) return "";
  const elements = (
    (excalidrawAPI.getSceneElements?.() as readonly any[]) || []
  ).filter((el) => el && !el.isDeleted);
  if (elements.length === 0) return "";

  const appState = excalidrawAPI.getAppState?.() || {};
  const files = excalidrawAPI.getFiles?.() || {};

  const blob = await exportToBlob({
    elements,
    appState: {
      ...appState,
      exportWithDarkMode: false,
      exportBackground: true,
    },
    files,
    mimeType: "image/png",
    maxWidthOrHeight: 1024,
    exportPadding: 24,
  });

  return blobToDataUrl(blob);
};
