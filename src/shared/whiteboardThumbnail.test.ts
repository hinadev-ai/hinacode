import { describe, expect, test } from "vitest"
import { whiteboardPreview } from "./whiteboardThumbnail.ts"

describe("whiteboardPreview", () => {
  test("returns empty preview for empty or deleted-only scenes", () => {
    expect(whiteboardPreview([])).toEqual({ boxes: [], elementCount: 0 })
    expect(whiteboardPreview([{ id: "gone", type: "rectangle", x: 0, y: 0, isDeleted: true }])).toEqual({
      boxes: [],
      elementCount: 0,
    })
  })

  test("normalizes shapes, bound arrows, frames and text into preview coordinates", () => {
    const result = whiteboardPreview([
      { id: "frame", type: "frame", x: -40, y: -40, width: 420, height: 220 },
      {
        id: "api",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 160,
        height: 80,
        strokeColor: "#2563eb",
        backgroundColor: "#dbeafe",
      },
      { id: "api:label", type: "text", x: 10, y: 20, text: "API", containerId: "api" },
      { id: "db", type: "ellipse", x: 240, y: 20, width: 120, height: 80 },
      { id: "link", type: "arrow", x: 160, y: 40, start: { id: "api" }, end: { id: "db" } },
      { id: "title", type: "text", x: 0, y: -30, text: "Checkout" },
    ])

    expect(result.elementCount).toBe(5)
    expect(result.boxes.map((box) => box.kind)).toEqual(["shape", "line", "shape", "shape", "text"])
    const api = result.boxes.find((box) => box.kind === "shape" && box.shape === "rectangle")
    expect(api).toMatchObject({ stroke: "#2563eb", fill: "#dbeafe" })
    for (const box of result.boxes) {
      if (box.kind === "line") {
        expect(box.x1).toBeGreaterThanOrEqual(8)
        expect(box.x2).toBeLessThanOrEqual(92)
        expect(box.arrow).toBe(true)
      } else {
        expect(box.x).toBeGreaterThanOrEqual(8)
        expect(box.x + box.width).toBeLessThanOrEqual(95)
      }
    }
  })

  test("ignores invalid colors and caps boxes at 60", () => {
    const elements = Array.from({ length: 80 }, (_, index) => ({
      id: `n-${index}`,
      type: "rectangle",
      x: index * 10,
      y: 0,
      width: 20,
      height: 20,
      strokeColor: "javascript:alert(1)",
    }))
    const result = whiteboardPreview(elements)
    expect(result.elementCount).toBe(80)
    expect(result.boxes).toHaveLength(60)
    expect(result.boxes[0]?.kind === "shape" ? result.boxes[0].stroke : null).toBeUndefined()
  })

  test("handles extreme coordinate spans without NaN and prioritizes shapes over excess lines", () => {
    const overflow = whiteboardPreview([
      { id: "a", type: "rectangle", x: -1e308, y: 0, width: 10, height: 10 },
      { id: "b", type: "rectangle", x: 1e308, y: 0, width: 10, height: 10 },
    ])
    expect(overflow).toEqual({ boxes: [], elementCount: 2 })

    const arrowHeavy = whiteboardPreview([
      ...Array.from({ length: 70 }, (_, index) => ({
        id: `l-${index}`,
        type: "arrow",
        x: index * 10,
        y: 0,
        width: 20,
        height: 0,
      })),
      { id: "box", type: "rectangle", x: 0, y: 50, width: 80, height: 40, strokeColor: "#12345" },
    ])
    expect(arrowHeavy.boxes).toHaveLength(60)
    const shape = arrowHeavy.boxes.find((box) => box.kind === "shape")
    expect(shape).toBeDefined()
    expect(shape?.kind === "shape" ? shape.stroke : undefined).toBeUndefined()
  })
})
