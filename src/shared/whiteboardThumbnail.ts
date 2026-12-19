import type { WhiteboardElement, WhiteboardPreviewBox } from "./artifact.ts"

const MAX_BOXES = 60
const PADDING = 8
const VIEW_WIDTH = 100
const VIEW_HEIGHT = 62.5
const DEFAULT_SHAPE_WIDTH = 140
const DEFAULT_SHAPE_HEIGHT = 70
const DEFAULT_TEXT_HEIGHT = 24
const DEFAULT_TEXT_CHAR_WIDTH = 9

type RawRect = {
  readonly id: string
  readonly shape: "rectangle" | "ellipse" | "diamond" | "frame"
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly stroke?: string
  readonly fill?: string
}

type RawText = {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

type RawLine = {
  readonly id: string
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly arrow: boolean
  readonly stroke?: string
}

const field = (element: WhiteboardElement, key: string): unknown => element[key]

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined)

const colorOf = (value: unknown): string | undefined => {
  const color = textOf(value)
  if (color === undefined || color === "transparent") return undefined
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color : undefined
}

const boundId = (element: WhiteboardElement, end: "start" | "end") => {
  const direct = field(element, end)
  if (typeof direct === "object" && direct !== null) {
    const id = textOf((direct as Record<string, unknown>)["id"])
    if (id !== undefined) return id
  }
  const binding = field(element, `${end}Binding`)
  if (typeof binding === "object" && binding !== null) {
    return textOf((binding as Record<string, unknown>)["elementId"])
  }
  return undefined
}

const pointsEnd = (element: WhiteboardElement): readonly [number, number] | undefined => {
  const points = field(element, "points")
  if (!Array.isArray(points) || points.length < 2) return undefined
  const last = points.at(-1)
  if (!Array.isArray(last) || last.length < 2) return undefined
  const dx = finite(last[0])
  const dy = finite(last[1])
  return dx === undefined || dy === undefined ? undefined : [dx, dy]
}

const isShapeType = (value: string): value is RawRect["shape"] =>
  value === "rectangle" || value === "ellipse" || value === "diamond" || value === "frame"

type AnchorBox = {
  readonly cx: number
  readonly cy: number
  readonly halfW: number
  readonly halfH: number
}

const edgeToward = (from: AnchorBox, targetX: number, targetY: number): readonly [number, number] => {
  const dx = targetX - from.cx
  const dy = targetY - from.cy
  if (dx === 0 && dy === 0) return [from.cx, from.cy]
  const tx = dx === 0 ? Number.POSITIVE_INFINITY : from.halfW / Math.abs(dx)
  const ty = dy === 0 ? Number.POSITIVE_INFINITY : from.halfH / Math.abs(dy)
  const t = Math.min(1, tx, ty)
  return [from.cx + dx * t, from.cy + dy * t]
}

export const whiteboardPreview = (
  elements: ReadonlyArray<WhiteboardElement>,
): { readonly boxes: ReadonlyArray<WhiteboardPreviewBox>; readonly elementCount: number } => {
  const live = elements.filter((element) => field(element, "isDeleted") !== true)
  const visible = live.filter((element) => textOf(field(element, "containerId")) === undefined)
  if (visible.length === 0) return { boxes: [], elementCount: 0 }

  const rects: Array<RawRect> = []
  const texts: Array<RawText> = []
  const lines: Array<RawLine> = []
  const anchors = new Map<string, AnchorBox>()

  for (const element of visible) {
    const type = textOf(field(element, "type"))
    if (type === undefined) continue
    const x = finite(field(element, "x"))
    const y = finite(field(element, "y"))
    if (x === undefined || y === undefined) continue
    const stroke = colorOf(field(element, "strokeColor"))
    const fill = colorOf(field(element, "backgroundColor"))

    if (isShapeType(type)) {
      const width = Math.max(8, finite(field(element, "width")) ?? DEFAULT_SHAPE_WIDTH)
      const height = Math.max(8, finite(field(element, "height")) ?? DEFAULT_SHAPE_HEIGHT)
      rects.push({
        id: element.id,
        shape: type,
        x,
        y,
        width,
        height,
        ...(stroke === undefined ? {} : { stroke }),
        ...(fill === undefined ? {} : { fill }),
      })
      anchors.set(element.id, { cx: x + width / 2, cy: y + height / 2, halfW: width / 2, halfH: height / 2 })
      continue
    }

    if (type === "text") {
      const content = textOf(field(element, "text")) ?? ""
      const width = Math.max(
        24,
        finite(field(element, "width")) ?? Math.min(260, Math.max(40, content.length * DEFAULT_TEXT_CHAR_WIDTH)),
      )
      const height = Math.max(12, finite(field(element, "height")) ?? DEFAULT_TEXT_HEIGHT)
      texts.push({ id: element.id, x, y, width, height })
      anchors.set(element.id, { cx: x + width / 2, cy: y + height / 2, halfW: width / 2, halfH: height / 2 })
    }
  }

  for (const element of visible) {
    const type = textOf(field(element, "type"))
    if (type !== "arrow" && type !== "line") continue
    const stroke = colorOf(field(element, "strokeColor"))
    const startTarget = boundId(element, "start")
    const endTarget = boundId(element, "end")
    const startAnchor = startTarget === undefined ? undefined : anchors.get(startTarget)
    const endAnchor = endTarget === undefined ? undefined : anchors.get(endTarget)
    const x = finite(field(element, "x"))
    const y = finite(field(element, "y"))
    const delta = pointsEnd(element)
    const rawX1 = startAnchor?.cx ?? x
    const rawY1 = startAnchor?.cy ?? y
    const rawX2 =
      endAnchor?.cx ??
      (x !== undefined && delta !== undefined
        ? x + delta[0]
        : x !== undefined
          ? x + (finite(field(element, "width")) ?? 80)
          : undefined)
    const rawY2 =
      endAnchor?.cy ??
      (y !== undefined && delta !== undefined
        ? y + delta[1]
        : y !== undefined
          ? y + (finite(field(element, "height")) ?? 0)
          : undefined)
    if (rawX1 === undefined || rawY1 === undefined || rawX2 === undefined || rawY2 === undefined) continue
    const [x1, y1] = startAnchor === undefined ? [rawX1, rawY1] : edgeToward(startAnchor, rawX2, rawY2)
    const [x2, y2] = endAnchor === undefined ? [rawX2, rawY2] : edgeToward(endAnchor, rawX1, rawY1)
    lines.push({
      id: element.id,
      x1,
      y1,
      x2,
      y2,
      arrow: type === "arrow",
      ...(stroke === undefined ? {} : { stroke }),
    })
  }

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  const include = (x: number, y: number) => {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  for (const rect of rects) {
    include(rect.x, rect.y)
    include(rect.x + rect.width, rect.y + rect.height)
  }
  for (const text of texts) {
    include(text.x, text.y)
    include(text.x + text.width, text.y + text.height)
  }
  for (const line of lines) {
    include(line.x1, line.y1)
    include(line.x2, line.y2)
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return { boxes: [], elementCount: visible.length }
  }

  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) {
    return { boxes: [], elementCount: visible.length }
  }
  const innerW = VIEW_WIDTH - PADDING * 2
  const innerH = VIEW_HEIGHT - PADDING * 2
  const scale = Math.min(innerW / spanX, innerH / spanY)
  if (!Number.isFinite(scale) || scale <= 0) {
    return { boxes: [], elementCount: visible.length }
  }
  const offsetX = PADDING + (innerW - spanX * scale) / 2
  const offsetY = PADDING + (innerH - spanY * scale) / 2

  const nx = (value: number) => Math.round((offsetX + (value - minX) * scale) * 10) / 10
  const ny = (value: number) => Math.round((offsetY + (value - minY) * scale) * 10) / 10
  const ns = (value: number) => Math.max(1.5, Math.round(value * scale * 10) / 10)

  const frames = rects.filter((rect) => rect.shape === "frame")
  const shapes = rects.filter((rect) => rect.shape !== "frame")

  let budget = MAX_BOXES
  const pickedShapes = shapes.slice(0, budget)
  budget -= pickedShapes.length
  const pickedFrames = frames.slice(0, budget)
  budget -= pickedFrames.length
  const pickedLines = lines.slice(0, budget)
  budget -= pickedLines.length
  const pickedTexts = texts.slice(0, budget)

  const boxes: Array<WhiteboardPreviewBox> = [
    ...pickedFrames.map((rect): WhiteboardPreviewBox => ({
      kind: "shape",
      shape: rect.shape,
      x: nx(rect.x),
      y: ny(rect.y),
      width: ns(rect.width),
      height: ns(rect.height),
      ...(rect.stroke === undefined ? {} : { stroke: rect.stroke }),
      ...(rect.fill === undefined ? {} : { fill: rect.fill }),
    })),
    ...pickedLines.map((line): WhiteboardPreviewBox => ({
      kind: "line",
      x1: nx(line.x1),
      y1: ny(line.y1),
      x2: nx(line.x2),
      y2: ny(line.y2),
      arrow: line.arrow,
      ...(line.stroke === undefined ? {} : { stroke: line.stroke }),
    })),
    ...pickedShapes.map((rect): WhiteboardPreviewBox => ({
      kind: "shape",
      shape: rect.shape,
      x: nx(rect.x),
      y: ny(rect.y),
      width: ns(rect.width),
      height: ns(rect.height),
      ...(rect.stroke === undefined ? {} : { stroke: rect.stroke }),
      ...(rect.fill === undefined ? {} : { fill: rect.fill }),
    })),
    ...pickedTexts.map((text): WhiteboardPreviewBox => ({
      kind: "text",
      x: nx(text.x),
      y: ny(text.y),
      width: ns(text.width),
      height: Math.min(4, ns(text.height)),
    })),
  ]

  return { boxes, elementCount: visible.length }
}
