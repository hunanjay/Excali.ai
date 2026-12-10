import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToBlob,
} from "@excalidraw/excalidraw";
import type { AgentElementSpec, CanvasOp } from "../../api/ai";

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

/**
 * Reconciles two-way arrow bindings (arrow.startBinding / arrow.endBinding and
 * target.boundElements) and snaps bound arrows cleanly to shape boundaries.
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

    let sx: number;
    let sy: number;
    let ex: number;
    let ey: number;

    if (startEl && endEl) {
      const [scx, scy] = getCenter(startEl);
      const [ecx, ecy] = getCenter(endEl);
      [sx, sy] = getEdgePointToward(startEl, ecx, ecy, BINDING_GAP);
      [ex, ey] = getEdgePointToward(endEl, scx, scy, BINDING_GAP);
    } else if (startEl) {
      const pts = Array.isArray(el.points) && el.points.length >= 2 ? el.points : [[0, 0], [120, 0]];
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

    el.x = sx;
    el.y = sy;
    el.points = [
      [0, 0],
      [dx, dy],
    ];
    el.width = Math.abs(dx);
    el.height = Math.abs(dy);

    // Keep bound label text centered on the arrow midpoint
    for (const child of cloned) {
      if (child.type === "text" && child.containerId === el.id) {
        const lw = typeof child.width === "number" ? child.width : 0;
        const lh = typeof child.height === "number" ? child.height : 0;
        child.x = Math.round(sx + dx / 2 - lw / 2);
        child.y = Math.round(sy + dy / 2 - lh / 2);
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

export const applyAgentCanvasOps = async (
  excalidrawAPI: any,
  ops: readonly CanvasOp[],
): Promise<{ appliedCount: number; shouldFit: boolean }> => {
  if (!excalidrawAPI || ops.length === 0) {
    return { appliedCount: 0, shouldFit: false };
  }

  let currentElements: any[] = [
    ...((excalidrawAPI.getSceneElements?.() as readonly any[]) || []).filter(
      (el) => el && !el.isDeleted,
    ),
  ];
  const wasInitiallyEmpty = currentElements.length === 0;
  let shouldFit = wasInitiallyEmpty;
  let appliedCount = 0;
  const explicitArrowSpecs = new Map<
    string,
    { startId?: string; endId?: string }
  >();
  const touchedElementIds = new Set<string>();

  for (const op of ops) {
    if (op.type === "clear_canvas") {
      currentElements = [];
      shouldFit = true;
      appliedCount++;
    } else if (op.type === "delete_elements") {
      const idSet = new Set(op.ids);
      currentElements = currentElements
        .filter((el) => !idSet.has(el.id) && !idSet.has(el.containerId))
        .map((el) => {
          if (!Array.isArray(el.boundElements)) return el;
          const filtered = el.boundElements.filter(
            (b: any) => !idSet.has(b.id),
          );
          return filtered.length === el.boundElements.length
            ? el
            : { ...el, boundElements: filtered };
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

      // Remove existing elements being replaced (and their old bound text)
      const kept = currentElements.filter(
        (el) => !incomingIds.has(el.id) && !incomingIds.has(el.containerId),
      );
      const skeletons = op.elements.map(toExcalidrawSkeleton);
      const converted = convertToExcalidrawElements(skeletons as any, {
        regenerateIds: false,
      });
      const backElements = converted.filter(
        (el: any) => backIds.has(el.id) || backIds.has(el.containerId),
      );
      const frontElements = converted.filter(
        (el: any) => !backIds.has(el.id) && !backIds.has(el.containerId),
      );
      currentElements = [...backElements, ...kept, ...frontElements];
      appliedCount += op.elements.length;
    } else if (op.type === "render_mermaid") {
      const { parseMermaidToExcalidraw } = await import(
        "@excalidraw/mermaid-to-excalidraw"
      );
      const { elements: mermaidSkeletons } = await parseMermaidToExcalidraw(
        op.mermaidCode,
        {
          themeVariables: {
            fontSize: "18px",
          },
        },
      );
      let converted = convertToExcalidrawElements(mermaidSkeletons as any);
      if (op.mode === "replace" || currentElements.length === 0) {
        currentElements = converted;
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

  if (shouldFit && currentElements.length > 0) {
    setTimeout(() => {
      try {
        excalidrawAPI.scrollToContent(currentElements, {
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
