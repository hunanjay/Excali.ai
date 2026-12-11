/**
 * Makes scene elements written by newer Excalidraw builds safe for the stable
 * editor version this app runs. Stable 0.18.1 has no `stickynote` element
 * type, and hit testing on one throws, which leaves the whole canvas
 * unresponsive. A note is drawn as a filled rectangle instead; its text is a
 * separate element bound through `containerId`, so labels and arrow bindings
 * survive the conversion. Elements are returned untouched (same reference)
 * when the scene holds no sticky notes.
 */
export const normalizeExcalidrawCompatibilityElements = (
  elements: readonly any[],
): any[] => {
  let normalized: any[] | null = null;
  elements.forEach((element, index) => {
    if (!element || element.type !== "stickynote") return;

    normalized ??= elements.slice();
    const { baseHeight: _baseHeight, ...rectangle } = element;
    normalized[index] = { ...rectangle, type: "rectangle" };
  });
  return normalized ?? (elements as any[]);
};
