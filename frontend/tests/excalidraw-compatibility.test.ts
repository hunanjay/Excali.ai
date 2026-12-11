import { describe, expect, it } from "vitest";
import { normalizeExcalidrawCompatibilityElements } from "../src/utils/excalidrawCompatibility";

describe("normalizeExcalidrawCompatibilityElements", () => {
  it("represents unsupported sticky notes as rectangles and keeps text bindings", () => {
    const note = {
      id: "note-1",
      type: "stickynote",
      x: 10,
      y: 20,
      width: 160,
      height: 100,
      baseHeight: 76,
      version: 4,
      boundElements: [
        { id: "note-text", type: "text" },
        { id: "arrow-1", type: "arrow" },
      ],
      customData: { source: "cli" },
    };
    const text = { id: "note-text", type: "text", containerId: "note-1" };
    const elements = [note, text];

    const normalized = normalizeExcalidrawCompatibilityElements(elements);

    expect(normalized[0]).toEqual({
      ...note,
      type: "rectangle",
      baseHeight: undefined,
    });
    expect(normalized[0]).not.toHaveProperty("baseHeight");
    expect(normalized[1]).toBe(text);
    expect(normalized[0].id).toBe(text.containerId);
    expect(normalized[0].boundElements).toEqual(note.boundElements);
    expect(elements[0]).toBe(note);
    expect(note.type).toBe("stickynote");
  });

  it("leaves ordinary elements and deleted notes' geometry intact", () => {
    const rectangle = { id: "rect", type: "rectangle" };
    const deletedNote = {
      id: "deleted-note",
      type: "stickynote",
      isDeleted: true,
      baseHeight: 40,
    };

    expect(
      normalizeExcalidrawCompatibilityElements([rectangle, deletedNote]),
    ).toEqual([
      rectangle,
      { id: "deleted-note", type: "rectangle", isDeleted: true },
    ]);
  });
});
