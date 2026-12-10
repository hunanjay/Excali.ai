import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToBlob,
} from "@excalidraw/excalidraw";
import type { AgentElementSpec, CanvasOp } from "../../api/ai";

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
    if (spec.type === "arrow") {
      if (spec.startId) base.start = { id: spec.startId };
      if (spec.endId) base.end = { id: spec.endId };
      if (spec.label && spec.label.trim().length > 0) {
        base.label = {
          text: spec.label,
          fontSize: spec.fontSize ?? 16,
        };
      }
    }
    if (Array.isArray(spec.points) && spec.points.length >= 2) {
      base.points = spec.points;
    } else if (!spec.startId && !spec.endId) {
      base.width = spec.width ?? 120;
      base.height = spec.height ?? 0;
    }
  }

  return base;
};

const getSceneMaxX = (elements: readonly any[]): number => {
  let maxX = 0;
  for (const el of elements) {
    if (!el || el.isDeleted) continue;
    const right = (typeof el.x === "number" ? el.x : 0) + (typeof el.width === "number" ? el.width : 0);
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

  for (const op of ops) {
    if (op.type === "clear_canvas") {
      currentElements = [];
      shouldFit = true;
      appliedCount++;
    } else if (op.type === "delete_elements") {
      const idSet = new Set(op.ids);
      currentElements = currentElements.filter(
        (el) => !idSet.has(el.id) && !idSet.has(el.containerId),
      );
      appliedCount += op.ids.length;
    } else if (op.type === "upsert_elements") {
      if (op.elements.length === 0) continue;
      const incomingIds = new Set(op.elements.map((e) => e.id));
      const backIds = new Set(
        op.elements.filter((e) => e.zOrder === "back").map((e) => e.id),
      );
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
