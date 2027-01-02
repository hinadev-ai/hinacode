import type { ArrowElement, BoardElement, Bounds, LinearElement, Point, ShapeElement, TextElement } from "./types.ts"
import { isLinearElement, isShapeElement } from "./types.ts"

export type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "rotation" | `point:${number}`

export const ROTATION_HANDLE_OFFSET = 26
export const HANDLE_SIZE = 8

export const screenToScene = (
  clientX: number,
  clientY: number,
  rect: { readonly left: number; readonly top: number },
  state: { readonly scrollX: number; readonly scrollY: number; readonly zoom: { readonly value: number } },
): Point => {
  const sx = clientX - rect.left
  const sy = clientY - rect.top
  return [sx / state.zoom.value - state.scrollX, sy / state.zoom.value - state.scrollY]
}

export const sceneToScreen = (
  x: number,
  y: number,
  state: { readonly scrollX: number; readonly scrollY: number; readonly zoom: { readonly value: number } },
): Point => [(x + state.scrollX) * state.zoom.value, (y + state.scrollY) * state.zoom.value]

export const rotatePoint = (point: Point, center: Point, angle: number): Point => {
  if (angle === 0) return point
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const dx = point[0] - center[0]
  const dy = point[1] - center[1]
  return [center[0] + dx * cos - dy * sin, center[1] + dx * sin + dy * cos]
}

export const unrotatePoint = (point: Point, center: Point, angle: number): Point => rotatePoint(point, center, -angle)

export const getLinearAbsolutePoints = (
  element: LinearElement | { readonly x: number; readonly y: number; readonly points: readonly Point[] },
): Point[] => element.points.map(([px, py]): Point => [element.x + px, element.y + py])

export const getElementLocalBox = (element: BoardElement): Bounds => {
  if (element.type === "arrow" || element.type === "line" || element.type === "freedraw") {
    if (element.points.length === 0) {
      return { x: element.x, y: element.y, width: element.width, height: element.height }
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [px, py] of element.points) {
      const wx = element.x + px
      const wy = element.y + py
      if (wx < minX) minX = wx
      if (wy < minY) minY = wy
      if (wx > maxX) maxX = wx
      if (wy > maxY) maxY = wy
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }
  const x = element.width < 0 ? element.x + element.width : element.x
  const y = element.height < 0 ? element.y + element.height : element.y
  return { x, y, width: Math.abs(element.width), height: Math.abs(element.height) }
}

export const getElementBounds = (element: BoardElement): Bounds => {
  const local = getElementLocalBox(element)
  if (element.angle === 0) return local
  const cx = local.x + local.width / 2
  const cy = local.y + local.height / 2
  const corners: readonly Point[] = [
    [local.x, local.y],
    [local.x + local.width, local.y],
    [local.x + local.width, local.y + local.height],
    [local.x, local.y + local.height],
  ]
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const corner of corners) {
    const [rx, ry] = rotatePoint(corner, [cx, cy], element.angle)
    if (rx < minX) minX = rx
    if (ry < minY) minY = ry
    if (rx > maxX) maxX = rx
    if (ry > maxY) maxY = ry
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

export const getCommonBounds = (elements: readonly BoardElement[]): Bounds | null => {
  if (elements.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const element of elements) {
    const b = getElementBounds(element)
    if (b.x < minX) minX = b.x
    if (b.y < minY) minY = b.y
    if (b.x + b.width > maxX) maxX = b.x + b.width
    if (b.y + b.height > maxY) maxY = b.y + b.height
  }
  if (!Number.isFinite(minX)) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

export const getShapeCenter = (element: BoardElement): Point => {
  const box = getElementLocalBox(element)
  return [box.x + box.width / 2, box.y + box.height / 2]
}

export const getShapeEdgePoint = (shape: BoardElement, target: Point, gap = 4): Point => {
  const box = getElementLocalBox(shape)
  const center: Point = [box.x + box.width / 2, box.y + box.height / 2]
  const localTarget = unrotatePoint(target, center, shape.angle)
  const dx = localTarget[0] - center[0]
  const dy = localTarget[1] - center[1]
  if (dx === 0 && dy === 0) return center
  const hw = Math.max(1, box.width / 2)
  const hh = Math.max(1, box.height / 2)
  let scale: number
  if (shape.type === "ellipse") {
    scale = 1 / Math.hypot(dx / hw, dy / hh)
  } else if (shape.type === "diamond") {
    scale = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh)
  } else {
    scale = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy))
  }
  const dist = Math.hypot(dx, dy)
  const extra = dist > 0 ? gap / dist : 0
  const edgeLocal: Point = [center[0] + dx * (scale + extra), center[1] + dy * (scale + extra)]
  return rotatePoint(edgeLocal, center, shape.angle)
}

export const computeElbowPoints = (start: Point, end: Point): Point[] => {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  if (Math.abs(dx) < 1 || Math.abs(dy) < 1) return [start, end]
  if (Math.abs(dx) >= Math.abs(dy)) {
    const midX = start[0] + dx / 2
    return [start, [midX, start[1]], [midX, end[1]], end]
  }
  const midY = start[1] + dy / 2
  return [start, [start[0], midY], [end[0], midY], end]
}

export const normalizeLinearPoints = <E extends LinearElement>(element: E): E => {
  if (element.points.length === 0) return element
  const first = element.points[0]!
  const originX = element.x + first[0]
  const originY = element.y + first[1]
  const shifted: Point[] = element.points.map(([px, py]): Point => [px - first[0], py - first[1]])
  let minX = 0
  let minY = 0
  let maxX = 0
  let maxY = 0
  for (const [px, py] of shifted) {
    if (px < minX) minX = px
    if (py < minY) minY = py
    if (px > maxX) maxX = px
    if (py > maxY) maxY = py
  }
  return {
    ...element,
    x: originX,
    y: originY,
    width: maxX - minX,
    height: maxY - minY,
    points: shifted,
  }
}

export const getLinearMidpoint = (element: LinearElement): Point => {
  const pts = getLinearAbsolutePoints(element)
  if (pts.length === 0) return [element.x, element.y]
  if (pts.length === 1) return pts[0]!
  if (pts.length === 3 && element.roundness !== null && !(element.type === "arrow" && element.elbowed === true)) {
    const [p0, p1, p2] = pts as [Point, Point, Point]
    return [0.25 * p0[0] + 0.5 * p1[0] + 0.25 * p2[0], 0.25 * p0[1] + 0.5 * p1[1] + 0.25 * p2[1]]
  }
  let total = 0
  const lengths: number[] = []
  for (let i = 0; i < pts.length - 1; i += 1) {
    const len = Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1])
    lengths.push(len)
    total += len
  }
  if (total === 0) return pts[0]!
  let target = total / 2
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i]!
    if (target <= len || i === lengths.length - 1) {
      const t = len === 0 ? 0 : target / len
      return [pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * t, pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * t]
    }
    target -= len
  }
  return pts[0]!
}

const distToSegment = (p: Point, a: Point, b: Point): number => {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1])
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq))
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

export const isPointInShape = (point: Point, shape: ShapeElement, threshold: number): boolean => {
  const box = getElementLocalBox(shape)
  const center: Point = [box.x + box.width / 2, box.y + box.height / 2]
  const local = unrotatePoint(point, center, shape.angle)
  const lx = local[0] - center[0]
  const ly = local[1] - center[1]
  const hw = Math.max(1, box.width / 2)
  const hh = Math.max(1, box.height / 2)
  const filled =
    shape.backgroundColor !== "transparent" || (shape.boundElements?.some((b) => b.type === "text") ?? false)

  if (shape.type === "ellipse") {
    const normOuter = Math.hypot(lx / (hw + threshold), ly / (hh + threshold))
    if (normOuter > 1) return false
    if (filled) return true
    const ihw = Math.max(0.5, hw - threshold)
    const ihh = Math.max(0.5, hh - threshold)
    return Math.hypot(lx / ihw, ly / ihh) >= 1 || hw <= threshold || hh <= threshold
  }

  if (shape.type === "diamond") {
    const normOuter = Math.abs(lx) / (hw + threshold) + Math.abs(ly) / (hh + threshold)
    if (normOuter > 1) return false
    if (filled) return true
    const ihw = Math.max(0.5, hw - threshold)
    const ihh = Math.max(0.5, hh - threshold)
    return Math.abs(lx) / ihw + Math.abs(ly) / ihh >= 1 || hw <= threshold || hh <= threshold
  }

  const inOuter = Math.abs(lx) <= hw + threshold && Math.abs(ly) <= hh + threshold
  if (!inOuter) return false
  if (filled) return true
  const inInner = Math.abs(lx) < hw - threshold && Math.abs(ly) < hh - threshold
  return !inInner
}

export const hitTestElement = (point: Point, element: BoardElement, zoom: number): boolean => {
  if (element.isDeleted) return false
  const threshold = Math.max(6, 8 / zoom) + element.strokeWidth / 2

  if (isShapeElement(element)) {
    return isPointInShape(point, element, threshold)
  }

  if (element.type === "frame") {
    const box = getElementLocalBox(element)
    const titleHit =
      point[0] >= box.x &&
      point[0] <= box.x + Math.max(120, (element.name?.length ?? 5) * 9) &&
      point[1] >= box.y - 26 &&
      point[1] <= box.y + 4
    if (titleHit) return true
    const inOuter =
      point[0] >= box.x - threshold &&
      point[0] <= box.x + box.width + threshold &&
      point[1] >= box.y - threshold &&
      point[1] <= box.y + box.height + threshold
    const inInner =
      point[0] > box.x + threshold &&
      point[0] < box.x + box.width - threshold &&
      point[1] > box.y + threshold &&
      point[1] < box.y + box.height - threshold
    return inOuter && !inInner
  }

  if (element.type === "text" || element.type === "image" || element.type === "unsupported") {
    const box = getElementLocalBox(element)
    const center: Point = [box.x + box.width / 2, box.y + box.height / 2]
    const local = unrotatePoint(point, center, element.angle)
    const pad = element.type === "text" ? Math.max(4, 4 / zoom) : 0
    return (
      local[0] >= box.x - pad &&
      local[0] <= box.x + box.width + pad &&
      local[1] >= box.y - pad &&
      local[1] <= box.y + box.height + pad
    )
  }

  if (element.type === "arrow" || element.type === "line" || element.type === "freedraw") {
    const pts = getLinearAbsolutePoints(element)
    if (pts.length === 0) return false
    if (pts.length === 1) return Math.hypot(point[0] - pts[0]![0], point[1] - pts[0]![1]) <= threshold
    for (let i = 0; i < pts.length - 1; i += 1) {
      if (distToSegment(point, pts[i]!, pts[i + 1]!) <= threshold) return true
    }
    if (element.type === "line" && element.polygon && pts.length >= 3) {
      if (distToSegment(point, pts[pts.length - 1]!, pts[0]!) <= threshold) return true
    }
    return false
  }

  return false
}

export const hitTestElements = (
  point: Point,
  elements: readonly BoardElement[],
  zoom: number,
  options?: { readonly includeBoundText?: boolean; readonly preferBindable?: boolean },
): BoardElement | null => {
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const element = elements[i]!
    if (element.isDeleted) continue
    if (element.type === "text" && element.containerId !== null && !options?.includeBoundText) continue
    if (options?.preferBindable && !isShapeElement(element)) continue
    if (hitTestElement(point, element, zoom)) return element
  }
  return null
}

export const findBindableShape = (
  point: Point,
  elements: readonly BoardElement[],
  zoom: number,
): ShapeElement | null => {
  const pad = Math.max(12, 16 / zoom)
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const element = elements[i]!
    if (element.isDeleted || !isShapeElement(element)) continue
    const box = getElementLocalBox(element)
    const center: Point = [box.x + box.width / 2, box.y + box.height / 2]
    const local = unrotatePoint(point, center, element.angle)
    if (
      local[0] >= box.x - pad &&
      local[0] <= box.x + box.width + pad &&
      local[1] >= box.y - pad &&
      local[1] <= box.y + box.height + pad
    ) {
      return element
    }
  }
  return null
}

export const isElementInMarquee = (element: BoardElement, marquee: Bounds): boolean => {
  if (element.isDeleted) return false
  if (element.type === "text" && element.containerId !== null) return false
  const box = getElementBounds(element)
  return (
    box.x <= marquee.x + marquee.width &&
    box.x + box.width >= marquee.x &&
    box.y <= marquee.y + marquee.height &&
    box.y + box.height >= marquee.y
  )
}

export type HandlePosition = { readonly id: HandleId; readonly x: number; readonly y: number; readonly cursor: string }

export const getSelectionHandles = (selected: readonly BoardElement[], zoom: number): HandlePosition[] => {
  if (selected.length === 0) return []
  if (selected.length === 1 && isLinearElement(selected[0]!)) {
    const line = selected[0]!
    const pts = getLinearAbsolutePoints(line)
    return pts.map(([x, y], index) => ({
      id: `point:${index}` as HandleId,
      x,
      y,
      cursor: "move",
    }))
  }

  const single = selected.length === 1 ? selected[0]! : null
  const box = single ? getElementLocalBox(single) : getCommonBounds(selected)
  if (box === null) return []
  const angle = single ? single.angle : 0
  const center: Point = [box.x + box.width / 2, box.y + box.height / 2]
  const pad = 4 / zoom

  const raw: readonly { id: HandleId; point: Point; cursor: string }[] = [
    { id: "nw", point: [box.x - pad, box.y - pad], cursor: "nwse-resize" },
    { id: "n", point: [center[0], box.y - pad], cursor: "ns-resize" },
    { id: "ne", point: [box.x + box.width + pad, box.y - pad], cursor: "nesw-resize" },
    { id: "e", point: [box.x + box.width + pad, center[1]], cursor: "ew-resize" },
    { id: "se", point: [box.x + box.width + pad, box.y + box.height + pad], cursor: "nwse-resize" },
    { id: "s", point: [center[0], box.y + box.height + pad], cursor: "ns-resize" },
    { id: "sw", point: [box.x - pad, box.y + box.height + pad], cursor: "nesw-resize" },
    { id: "w", point: [box.x - pad, center[1]], cursor: "ew-resize" },
  ]

  const handles: HandlePosition[] = raw.map(({ id, point, cursor }) => {
    const [x, y] = rotatePoint(point, center, angle)
    return { id, x, y, cursor }
  })

  if (single && single.type !== "frame") {
    const [rx, ry] = rotatePoint([center[0], box.y - pad - ROTATION_HANDLE_OFFSET / zoom], center, angle)
    handles.push({ id: "rotation", x: rx, y: ry, cursor: "grab" })
  }

  return handles
}

export const hitTestHandle = (point: Point, selected: readonly BoardElement[], zoom: number): HandlePosition | null => {
  const handles = getSelectionHandles(selected, zoom)
  const radius = Math.max(7, 9 / zoom)
  for (const handle of handles) {
    if (Math.hypot(point[0] - handle.x, point[1] - handle.y) <= radius) {
      return handle
    }
  }
  return null
}

export const expandSelectionWithGroups = (ids: readonly string[], elements: readonly BoardElement[]): string[] => {
  const selected = new Set(ids)
  const groupIds = new Set<string>()
  for (const element of elements) {
    if (!element.isDeleted && selected.has(element.id)) {
      const outermost = element.groupIds.at(-1)
      if (outermost !== undefined) groupIds.add(outermost)
    }
  }
  if (groupIds.size === 0) return [...selected]
  for (const element of elements) {
    if (element.isDeleted) continue
    const outermost = element.groupIds.at(-1)
    if (outermost !== undefined && groupIds.has(outermost)) {
      selected.add(element.id)
    }
  }
  return [...selected]
}

export const snapToGrid = (value: number, gridSize: number, enabled: boolean): number =>
  enabled && gridSize > 0 ? Math.round(value / gridSize) * gridSize : value

export const updateBoundArrowGeometry = (
  arrow: ArrowElement,
  byId: ReadonlyMap<string, BoardElement>,
): ArrowElement => {
  const startTarget = arrow.startBinding ? byId.get(arrow.startBinding.elementId) : undefined
  const endTarget = arrow.endBinding ? byId.get(arrow.endBinding.elementId) : undefined
  const validStart = startTarget && !startTarget.isDeleted ? startTarget : undefined
  const validEnd = endTarget && !endTarget.isDeleted ? endTarget : undefined
  if (!validStart && !validEnd) return arrow

  const absPoints = getLinearAbsolutePoints(arrow)
  if (absPoints.length < 2) return arrow
  const last = absPoints.length - 1

  const startAim: Point = validEnd ? getShapeCenter(validEnd) : absPoints[1]!
  const endAim: Point = validStart ? getShapeCenter(validStart) : absPoints[last - 1]!

  const nextStart = validStart
    ? getShapeEdgePoint(validStart, absPoints.length === 2 ? startAim : absPoints[1]!, arrow.startBinding?.gap ?? 4)
    : absPoints[0]!
  const nextEnd = validEnd
    ? getShapeEdgePoint(validEnd, absPoints.length === 2 ? endAim : absPoints[last - 1]!, arrow.endBinding?.gap ?? 4)
    : absPoints[last]!

  let nextAbs: Point[]
  if (arrow.elbowed) {
    nextAbs = computeElbowPoints(nextStart, nextEnd)
  } else {
    nextAbs = [...absPoints]
    nextAbs[0] = nextStart
    nextAbs[nextAbs.length - 1] = nextEnd
  }

  const origin = nextAbs[0]!
  const rel: Point[] = nextAbs.map(([px, py]): Point => [px - origin[0], py - origin[1]])
  return normalizeLinearPoints({ ...arrow, x: origin[0], y: origin[1], points: rel })
}

export const positionBoundText = (text: TextElement, container: BoardElement): TextElement => {
  if (isLinearElement(container)) {
    const [mx, my] = getLinearMidpoint(container)
    return {
      ...text,
      x: mx - text.width / 2,
      y: my - text.height / 2,
      angle: 0,
    }
  }
  const box = getElementLocalBox(container)
  const padding = 10
  const maxWidth = Math.max(20, box.width - padding * 2)
  const w = Math.min(text.width, maxWidth)
  return {
    ...text,
    x: box.x + (box.width - w) / 2,
    y: box.y + (box.height - text.height) / 2,
    width: w,
    angle: container.angle,
  }
}

export type AlignMode = "left" | "centerX" | "right" | "top" | "centerY" | "bottom"
export type DistributeAxis = "horizontal" | "vertical"
export type LayerDirection = "front" | "forward" | "backward" | "back"

export const alignElementDeltas = (
  targets: readonly BoardElement[],
  mode: AlignMode,
): Map<string, { readonly dx: number; readonly dy: number }> => {
  const deltas = new Map<string, { readonly dx: number; readonly dy: number }>()
  if (targets.length < 2) return deltas
  const boxes = targets.map((el) => ({ el, box: getElementBounds(el) }))
  const common = getCommonBounds(targets)
  if (common === null) return deltas

  for (const { el, box } of boxes) {
    let dx = 0
    let dy = 0
    switch (mode) {
      case "left":
        dx = common.x - box.x
        break
      case "centerX":
        dx = common.x + common.width / 2 - (box.x + box.width / 2)
        break
      case "right":
        dx = common.x + common.width - (box.x + box.width)
        break
      case "top":
        dy = common.y - box.y
        break
      case "centerY":
        dy = common.y + common.height / 2 - (box.y + box.height / 2)
        break
      case "bottom":
        dy = common.y + common.height - (box.y + box.height)
        break
    }
    if (dx !== 0 || dy !== 0) deltas.set(el.id, { dx, dy })
  }
  return deltas
}

export const distributeElementDeltas = (
  targets: readonly BoardElement[],
  axis: DistributeAxis,
): Map<string, { readonly dx: number; readonly dy: number }> => {
  const deltas = new Map<string, { readonly dx: number; readonly dy: number }>()
  if (targets.length < 3) return deltas
  const boxes = targets.map((el) => ({ el, box: getElementBounds(el) }))
  if (axis === "horizontal") {
    boxes.sort((a, b) => a.box.x + a.box.width / 2 - (b.box.x + b.box.width / 2))
    const first = boxes[0]!.box
    const last = boxes.at(-1)!.box
    const totalSize = boxes.reduce((sum, item) => sum + item.box.width, 0)
    const span = last.x + last.width - first.x
    const gap = (span - totalSize) / (boxes.length - 1)
    let cursor = first.x
    for (const item of boxes) {
      const dx = cursor - item.box.x
      if (Math.abs(dx) > 0.01) deltas.set(item.el.id, { dx, dy: 0 })
      cursor += item.box.width + gap
    }
  } else {
    boxes.sort((a, b) => a.box.y + a.box.height / 2 - (b.box.y + b.box.height / 2))
    const first = boxes[0]!.box
    const last = boxes.at(-1)!.box
    const totalSize = boxes.reduce((sum, item) => sum + item.box.height, 0)
    const span = last.y + last.height - first.y
    const gap = (span - totalSize) / (boxes.length - 1)
    let cursor = first.y
    for (const item of boxes) {
      const dy = cursor - item.box.y
      if (Math.abs(dy) > 0.01) deltas.set(item.el.id, { dx: 0, dy })
      cursor += item.box.height + gap
    }
  }
  return deltas
}

export const reorderElements = (
  elements: readonly BoardElement[],
  selectedIds: ReadonlySet<string>,
  direction: LayerDirection,
): BoardElement[] => {
  const included = new Set(selectedIds)
  for (const el of elements) {
    if (el.type === "text" && el.containerId !== null && selectedIds.has(el.containerId)) {
      included.add(el.id)
    }
  }
  const result = [...elements]
  if (direction === "front") {
    const rest = result.filter((el) => !included.has(el.id))
    const moved = result.filter((el) => included.has(el.id))
    return [...rest, ...moved]
  }
  if (direction === "back") {
    const moved = result.filter((el) => included.has(el.id))
    const rest = result.filter((el) => !included.has(el.id))
    return [...moved, ...rest]
  }
  if (direction === "forward") {
    for (let i = result.length - 2; i >= 0; i -= 1) {
      if (included.has(result[i]!.id) && !included.has(result[i + 1]!.id)) {
        const temp = result[i]!
        result[i] = result[i + 1]!
        result[i + 1] = temp
      }
    }
    return result
  }
  for (let i = 1; i < result.length; i += 1) {
    if (included.has(result[i]!.id) && !included.has(result[i - 1]!.id)) {
      const temp = result[i]!
      result[i] = result[i - 1]!
      result[i - 1] = temp
    }
  }
  return result
}
