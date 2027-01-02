import { nanoid } from "nanoid"
import type { WhiteboardElement } from "../../../../shared/artifact.ts"
import {
  isSkeleton,
  labelId,
  linkBoundArrows,
  mergeRemote,
  planRemote,
  type Snapshot,
  stableLabelIds,
} from "../whiteboardScene.ts"
import {
  computeElbowPoints,
  getCommonBounds,
  getElementBounds,
  getElementLocalBox,
  getLinearMidpoint,
  getShapeCenter,
  getShapeEdgePoint,
  normalizeLinearPoints,
  positionBoundText,
} from "./geometry.ts"
import {
  type ArrowElement,
  type Arrowhead,
  type BaseBoardElement,
  type BoardElement,
  type BoundElementRef,
  type CanvasAppState,
  DEFAULT_STYLE,
  type FillStyle,
  type FrameElement,
  type FreedrawElement,
  type ImageElement,
  type LineElement,
  type Point,
  type PointBinding,
  resolveFontStack,
  type Roundness,
  type StrokeStyle,
  type TextAlign,
  type TextElement,
  type VerticalAlign,
  WHITEBOARD_FONT,
} from "./types.ts"

const DEFAULT_SHAPE_SIZE = 120
const DEFAULT_LINE_HEIGHT = 1.25
const FRAME_PADDING = 24
const LABEL_PADDING = 16

let measureContext: CanvasRenderingContext2D | null = null

const getMeasureContext = (): CanvasRenderingContext2D | null => {
  if (typeof document === "undefined") return null
  if (measureContext === null) {
    measureContext = document.createElement("canvas").getContext("2d")
  }
  return measureContext
}

export const createElementId = () => nanoid(12)

export const createSeed = () => Math.floor(Math.random() * 2_000_000_000) + 1

export const createVersionNonce = () => Math.floor(Math.random() * 2_000_000_000) + 1

export const bumpElement = <E extends BoardElement>(element: E, updates?: Partial<E>): E => ({
  ...element,
  ...updates,
  version: element.version + 1,
  versionNonce: createVersionNonce(),
  updated: Date.now(),
})

const measureLineWidth = (line: string, fontSize: number, fontFamily: number): number => {
  const ctx = getMeasureContext()
  if (ctx !== null) {
    ctx.font = `${fontSize}px ${resolveFontStack(fontFamily)}`
    return ctx.measureText(line).width
  }
  return line.length * fontSize * 0.6
}

export const wrapTextLines = (
  text: string,
  maxWidth: number | undefined,
  fontSize: number,
  fontFamily: number,
): string[] => {
  const paragraphs = text.split("\n")
  if (maxWidth === undefined || !Number.isFinite(maxWidth) || maxWidth <= 0) {
    return paragraphs
  }
  const lines: string[] = []
  for (const paragraph of paragraphs) {
    if (paragraph === "") {
      lines.push("")
      continue
    }
    const words = paragraph.split(/(\s+)/)
    let current = ""
    for (const token of words) {
      if (token === "") continue
      const candidate = current + token
      if (current === "" || measureLineWidth(candidate, fontSize, fontFamily) <= maxWidth) {
        current = candidate
        continue
      }
      if (current.trimEnd() !== "") {
        lines.push(current.trimEnd())
      }
      const trimmed = token.trimStart()
      if (trimmed === "") {
        current = ""
        continue
      }
      if (measureLineWidth(trimmed, fontSize, fontFamily) <= maxWidth) {
        current = trimmed
        continue
      }
      let piece = ""
      for (const char of trimmed) {
        if (piece !== "" && measureLineWidth(piece + char, fontSize, fontFamily) > maxWidth) {
          lines.push(piece)
          piece = char
        } else {
          piece += char
        }
      }
      current = piece
    }
    lines.push(current.trimEnd())
  }
  return lines.length === 0 ? [""] : lines
}

export const measureTextBlock = (
  text: string,
  fontSize: number,
  fontFamily: number,
  lineHeight = DEFAULT_LINE_HEIGHT,
  maxWidth?: number,
): { readonly width: number; readonly height: number; readonly lines: readonly string[] } => {
  const lines = wrapTextLines(text, maxWidth, fontSize, fontFamily)
  let width = 0
  for (const line of lines) {
    const w = measureLineWidth(line, fontSize, fontFamily)
    if (w > width) width = w
  }
  const height = Math.max(1, lines.length) * fontSize * lineHeight
  return { width: Math.max(8, Math.ceil(width)), height: Math.ceil(height), lines }
}

const field = (obj: object, key: string): unknown => (obj as Record<string, unknown>)[key]
const num = (obj: object, key: string): number | undefined => {
  const value = field(obj, key)
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}
const str = (obj: object, key: string): string | undefined => {
  const value = field(obj, key)
  return typeof value === "string" ? value : undefined
}
const bool = (obj: object, key: string): boolean | undefined => {
  const value = field(obj, key)
  return typeof value === "boolean" ? value : undefined
}
const rec = (obj: object, key: string): Record<string, unknown> | undefined => {
  const value = field(obj, key)
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

const parseFillStyle = (value: unknown): FillStyle =>
  value === "hachure" || value === "cross-hatch" || value === "solid" || value === "zigzag"
    ? value
    : DEFAULT_STYLE.fillStyle

const parseStrokeStyle = (value: unknown): StrokeStyle =>
  value === "dashed" || value === "dotted" || value === "solid" ? value : DEFAULT_STYLE.strokeStyle

const ARROWHEADS: ReadonlySet<unknown> = new Set<Arrowhead>([
  "arrow",
  "bar",
  "dot",
  "circle",
  "circle_outline",
  "triangle",
  "triangle_outline",
  "diamond",
  "diamond_outline",
  "crowfoot_one",
  "crowfoot_many",
  "crowfoot_one_or_many",
])

const isArrowhead = (value: unknown): value is Arrowhead => ARROWHEADS.has(value)

const parseArrowhead = (value: unknown): Arrowhead | null => (isArrowhead(value) ? value : null)

const parseTextAlign = (value: unknown, fallback: TextAlign): TextAlign =>
  value === "left" || value === "center" || value === "right" ? value : fallback

const parseVerticalAlign = (value: unknown, fallback: VerticalAlign): VerticalAlign =>
  value === "top" || value === "middle" || value === "bottom" ? value : fallback

const parseRoundness = (raw: object, defaultRound: boolean): Roundness => {
  const value = field(raw, "roundness")
  if (value === null) return null
  if (typeof value === "object" && value !== null && typeof (value as Record<string, unknown>)["type"] === "number") {
    return value as Roundness
  }
  return defaultRound ? { type: 3 } : null
}

const pointsOf = (raw: object): Point[] => {
  const value = field(raw, "points")
  return Array.isArray(value)
    ? value.flatMap((entry): Point[] =>
        Array.isArray(entry) && typeof entry[0] === "number" && typeof entry[1] === "number"
          ? [[entry[0], entry[1]]]
          : [],
      )
    : []
}

const parsePoints = (raw: object, fallbackWidth: number, fallbackHeight: number): Point[] => {
  const pts = pointsOf(raw)
  if (pts.length > 0) {
    if (pts.length >= 2) return pts
    return [pts[0]!, pts[0]!]
  }
  return [
    [0, 0],
    [fallbackWidth, fallbackHeight],
  ]
}

const parseBinding = (raw: object, key: "startBinding" | "endBinding"): PointBinding | null => {
  const value = rec(raw, key)
  if (value === undefined) return null
  const elementId = str(value, "elementId")
  if (elementId === undefined || elementId === "") return null
  return { ...value, elementId, focus: num(value, "focus") ?? 0, gap: num(value, "gap") ?? 4 }
}

const parseBoundElements = (raw: object): BoundElementRef[] | null => {
  const value = field(raw, "boundElements")
  if (!Array.isArray(value)) return null
  return value.filter(
    (item): item is BoundElementRef => typeof item === "object" && item !== null && str(item, "id") !== undefined,
  )
}

const parseGroupIds = (raw: object): string[] => {
  const value = field(raw, "groupIds")
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string")
}

const baseProps = (raw: WhiteboardElement, defaultRound: boolean): BaseBoardElement => ({
  id: raw.id,
  x: num(raw, "x") ?? 0,
  y: num(raw, "y") ?? 0,
  width: num(raw, "width") ?? 0,
  height: num(raw, "height") ?? 0,
  angle: num(raw, "angle") ?? 0,
  strokeColor: str(raw, "strokeColor") ?? DEFAULT_STYLE.strokeColor,
  backgroundColor: str(raw, "backgroundColor") ?? DEFAULT_STYLE.backgroundColor,
  fillStyle: parseFillStyle(field(raw, "fillStyle")),
  strokeWidth: num(raw, "strokeWidth") ?? DEFAULT_STYLE.strokeWidth,
  strokeStyle: parseStrokeStyle(field(raw, "strokeStyle")),
  roughness: num(raw, "roughness") ?? DEFAULT_STYLE.roughness,
  opacity: num(raw, "opacity") ?? DEFAULT_STYLE.opacity,
  roundness: parseRoundness(raw, defaultRound),
  seed: num(raw, "seed") ?? createSeed(),
  version: num(raw, "version") ?? 1,
  versionNonce: num(raw, "versionNonce") ?? createVersionNonce(),
  index: str(raw, "index") ?? null,
  isDeleted: bool(raw, "isDeleted") ?? false,
  groupIds: parseGroupIds(raw),
  frameId: str(raw, "frameId") ?? null,
  boundElements: parseBoundElements(raw),
  updated: num(raw, "updated") ?? Date.now(),
  link: str(raw, "link") ?? null,
  locked: bool(raw, "locked") ?? false,
})

const createBoundLabelElement = (container: BoardElement, labelRaw: Record<string, unknown>): TextElement | null => {
  const text = str(labelRaw, "text")
  if (text === undefined || text === "") return null
  const fontSize = num(labelRaw, "fontSize") ?? 18
  const fontFamily = WHITEBOARD_FONT
  const lineHeight = num(labelRaw, "lineHeight") ?? DEFAULT_LINE_HEIGHT
  const maxWidth =
    container.type === "arrow" || container.type === "line"
      ? 240
      : Math.max(40, getElementLocalBox(container).width - LABEL_PADDING)
  const measured = measureTextBlock(text, fontSize, fontFamily, lineHeight, maxWidth)
  const textElement: TextElement = {
    id: labelId(container.id),
    type: "text",
    x: container.x,
    y: container.y,
    width: measured.width,
    height: measured.height,
    angle: container.type === "arrow" || container.type === "line" ? 0 : container.angle,
    strokeColor: str(labelRaw, "strokeColor") ?? container.strokeColor,
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 0,
    opacity: container.opacity,
    roundness: null,
    seed: createSeed(),
    version: 1,
    versionNonce: createVersionNonce(),
    index: null,
    isDeleted: false,
    groupIds: container.groupIds,
    frameId: container.frameId,
    boundElements: null,
    updated: Date.now(),
    link: null,
    locked: container.locked,
    text,
    originalText: text,
    fontSize,
    fontFamily,
    textAlign: parseTextAlign(labelRaw["textAlign"], "center"),
    verticalAlign: parseVerticalAlign(labelRaw["verticalAlign"], "middle"),
    lineHeight,
    containerId: container.id,
    autoResize: true,
  }
  return positionBoundText(textElement, container)
}

const readElement = (raw: WhiteboardElement): BoardElement => {
  const rawType = str(raw, "type")
  if (rawType === "rectangle" || rawType === "diamond" || rawType === "ellipse") {
    const base = baseProps(raw, rawType !== "ellipse")
    const label = rec(raw, "label")
    const labelText = label ? str(label, "text") : undefined
    const measured =
      labelText !== undefined && labelText !== ""
        ? measureTextBlock(labelText, (label && num(label, "fontSize")) ?? 18, WHITEBOARD_FONT)
        : null
    return {
      ...base,
      type: rawType,
      width: num(raw, "width") ?? Math.max(DEFAULT_SHAPE_SIZE, (measured?.width ?? 0) + 40),
      height: num(raw, "height") ?? Math.max(80, (measured?.height ?? 0) + 36),
    }
  }

  if (rawType === "text") {
    const base = baseProps(raw, false)
    const text = str(raw, "text") ?? ""
    const originalText = str(raw, "originalText") ?? text
    const fontSize = num(raw, "fontSize") ?? 18
    const fontFamily = isSkeleton(raw) ? WHITEBOARD_FONT : (num(raw, "fontFamily") ?? WHITEBOARD_FONT)
    const lineHeight = num(raw, "lineHeight") ?? DEFAULT_LINE_HEIGHT
    const measured = measureTextBlock(text, fontSize, fontFamily, lineHeight)
    const containerId = str(raw, "containerId") ?? null
    return {
      ...base,
      type: "text",
      width: num(raw, "width") ?? measured.width,
      height: num(raw, "height") ?? measured.height,
      text,
      originalText,
      fontSize,
      fontFamily,
      textAlign: parseTextAlign(field(raw, "textAlign"), containerId !== null ? "center" : "left"),
      verticalAlign: parseVerticalAlign(field(raw, "verticalAlign"), containerId !== null ? "middle" : "top"),
      lineHeight,
      containerId,
      autoResize: bool(raw, "autoResize") ?? true,
    }
  }

  if (rawType === "arrow" || rawType === "line") {
    const base = baseProps(raw, rawType === "arrow" && field(raw, "elbowed") !== true)
    const skeleton = isSkeleton(raw)
    const fallbackWidth = num(raw, "width") ?? DEFAULT_SHAPE_SIZE
    const fallbackHeight = num(raw, "height") ?? 0
    const points = parsePoints(raw, fallbackWidth, fallbackHeight)
    const startSkeleton = rec(raw, "start")
    const endSkeleton = rec(raw, "end")
    const startBinding: PointBinding | null =
      parseBinding(raw, "startBinding") ??
      (startSkeleton && str(startSkeleton, "id") ? { elementId: str(startSkeleton, "id")!, focus: 0, gap: 4 } : null)
    const endBinding: PointBinding | null =
      parseBinding(raw, "endBinding") ??
      (endSkeleton && str(endSkeleton, "id") ? { elementId: str(endSkeleton, "id")!, focus: 0, gap: 4 } : null)
    const startArrowhead = parseArrowhead(field(raw, "startArrowhead"))
    const endArrowheadRaw = field(raw, "endArrowhead")
    const endArrowhead =
      rawType === "arrow"
        ? endArrowheadRaw === undefined
          ? skeleton
            ? "arrow"
            : null
          : parseArrowhead(endArrowheadRaw)
        : parseArrowhead(endArrowheadRaw)

    const common = {
      ...base,
      points,
      startBinding,
      endBinding,
      startArrowhead,
      endArrowhead,
    }
    if (rawType === "arrow") {
      const element: ArrowElement = {
        ...common,
        type: "arrow",
        ...(bool(raw, "elbowed") ? { elbowed: true } : {}),
      }
      return atFirstPoint(element, skeleton)
    }
    const element: LineElement = {
      ...common,
      type: "line",
      ...(bool(raw, "polygon") ? { polygon: true } : {}),
    }
    return atFirstPoint(element, skeleton)
  }

  if (rawType === "freedraw") {
    const base = baseProps(raw, false)
    const points = pointsOf(raw)
    const rawPressures = field(raw, "pressures")
    const pressures = Array.isArray(rawPressures) ? rawPressures.filter((p): p is number => typeof p === "number") : []
    const element: FreedrawElement = {
      ...base,
      type: "freedraw",
      points,
      pressures,
      simulatePressure: bool(raw, "simulatePressure") ?? pressures.length === 0,
    }
    return element
  }

  if (rawType === "frame" || rawType === "magicframe") {
    const base = baseProps(raw, false)
    const element: FrameElement = {
      ...base,
      type: "frame",
      width: num(raw, "width") ?? 320,
      height: num(raw, "height") ?? 240,
      name: str(raw, "name") ?? null,
      ...(rawType === "magicframe" ? { savedType: rawType } : {}),
    }
    return element
  }

  if (rawType === "image") {
    const base = baseProps(raw, false)
    const rawScale = field(raw, "scale")
    const scale: readonly [number, number] =
      Array.isArray(rawScale) && typeof rawScale[0] === "number" && typeof rawScale[1] === "number"
        ? [rawScale[0], rawScale[1]]
        : [1, 1]
    const rawStatus = str(raw, "status")
    const status = rawStatus === "pending" || rawStatus === "error" ? rawStatus : "saved"
    const element: ImageElement = {
      ...base,
      type: "image",
      width: num(raw, "width") ?? 200,
      height: num(raw, "height") ?? 150,
      fileId: str(raw, "fileId") ?? null,
      status,
      scale,
    }
    return element
  }

  return { ...baseProps(raw, false), type: "unsupported", savedType: rawType }
}

const atFirstPoint = <E extends ArrowElement | LineElement>(element: E, skeleton: boolean): E => {
  const [x, y] = element.points[0]!
  return skeleton || x !== 0 || y !== 0 ? normalizeLinearPoints(element) : element
}

const SKELETON_FIELDS = ["label", "start", "end", "children"]

export const restoreElement = (raw: WhiteboardElement): BoardElement => {
  const kept = isSkeleton(raw)
    ? Object.fromEntries(Object.entries(raw).filter(([key]) => !SKELETON_FIELDS.includes(key)))
    : raw
  return { ...kept, ...readElement(raw) }
}

export const savedElement = (element: BoardElement): WhiteboardElement => {
  if (element.type !== "unsupported" && !(element.type === "frame" && element.savedType !== undefined)) return element
  const { savedType, ...rest } = element
  return { ...rest, type: savedType }
}

const completeSkeletonBatch = (
  remote: ReadonlyArray<WhiteboardElement>,
  replaced: ReadonlySet<string>,
): BoardElement[] => {
  const restoredById = new Map<string, BoardElement>()
  const rawById = new Map<string, WhiteboardElement>()
  for (const raw of remote) {
    rawById.set(raw.id, raw)
    restoredById.set(raw.id, restoreElement(raw))
  }

  const frameChildren = new Map<string, string[]>()
  for (const raw of remote) {
    const rawType = str(raw, "type")
    if ((rawType === "frame" || rawType === "magicframe") && isSkeleton(raw)) {
      const children = field(raw, "children")
      if (Array.isArray(children)) {
        const valid = children.filter(
          (id): id is string => typeof id === "string" && id !== raw.id && restoredById.has(id),
        )
        frameChildren.set(raw.id, valid)
        for (const childId of valid) {
          const child = restoredById.get(childId)
          if (child !== undefined && child.frameId === null) {
            restoredById.set(childId, { ...child, frameId: raw.id })
          }
        }
      }
    }
  }

  for (const [id, element] of restoredById) {
    const raw = rawById.get(id)!
    if ((element.type === "arrow" || element.type === "line") && isSkeleton(raw)) {
      const startTarget = element.startBinding ? restoredById.get(element.startBinding.elementId) : undefined
      const endTarget = element.endBinding ? restoredById.get(element.endBinding.elementId) : undefined
      if (startTarget !== undefined || endTarget !== undefined) {
        const abs = element.points.map(([px, py]): Point => [element.x + px, element.y + py])
        const last = abs.length - 1
        const startAim = endTarget ? getShapeCenter(endTarget) : abs[1]!
        const endAim = startTarget ? getShapeCenter(startTarget) : abs[last - 1]!
        const nextStart = startTarget
          ? getShapeEdgePoint(startTarget, abs.length === 2 ? startAim : abs[1]!, element.startBinding?.gap ?? 4)
          : abs[0]!
        const nextEnd = endTarget
          ? getShapeEdgePoint(endTarget, abs.length === 2 ? endAim : abs[last - 1]!, element.endBinding?.gap ?? 4)
          : abs[last]!
        const nextAbs =
          element.type === "arrow" && element.elbowed
            ? computeElbowPoints(nextStart, nextEnd)
            : [nextStart, ...abs.slice(1, -1), nextEnd]
        const origin = nextAbs[0]!
        const rel: Point[] = nextAbs.map(([px, py]): Point => [px - origin[0], py - origin[1]])
        restoredById.set(id, normalizeLinearPoints({ ...element, x: origin[0], y: origin[1], points: rel }))
      }
    }
  }

  for (const [frameId, childIds] of frameChildren) {
    const frame = restoredById.get(frameId)
    const raw = rawById.get(frameId)
    if (frame === undefined || frame.type !== "frame" || raw === undefined) continue
    if (num(raw, "width") !== undefined && num(raw, "height") !== undefined) continue
    const childElements = childIds
      .map((childId) => restoredById.get(childId))
      .filter((el): el is BoardElement => el !== undefined)
    const union = getCommonBounds(childElements)
    if (union !== null) {
      restoredById.set(frameId, {
        ...frame,
        x: union.x - FRAME_PADDING,
        y: union.y - FRAME_PADDING,
        width: union.width + FRAME_PADDING * 2,
        height: union.height + FRAME_PADDING * 2,
      })
    }
  }

  const output: BoardElement[] = []
  for (const raw of remote) {
    if (!replaced.has(raw.id) && isSkeleton(raw)) continue
    const element = restoredById.get(raw.id)
    if (element === undefined) continue
    const labelRaw = replaced.has(raw.id) ? rec(raw, "label") : undefined
    const boundLabel = labelRaw !== undefined ? createBoundLabelElement(element, labelRaw) : null
    if (boundLabel !== null) {
      const existing = element.boundElements ?? []
      const hasLabel = existing.some((entry) => entry.id === boundLabel.id)
      const withBound: BoardElement = hasLabel
        ? element
        : { ...element, boundElements: [...existing, { id: boundLabel.id, type: "text" }] }
      output.push(withBound, boundLabel)
    } else {
      output.push(element)
    }
  }

  const isNew = (element: BoardElement) =>
    replaced.has(element.type === "text" && element.containerId !== null ? element.containerId : element.id)
  const stabilized = stableLabelIds(output.filter(isNew))[Symbol.iterator]()
  const linked = linkBoundArrows(
    output.map((element) => (isNew(element) ? (stabilized.next().value ?? element) : element)),
  )

  const byId = new Map(linked.map((el) => [el.id, el]))
  return linked.map((el) => {
    if (el.type === "text" && el.containerId !== null) {
      const container = byId.get(el.containerId)
      if (container !== undefined) {
        if (container.type === "arrow" || container.type === "line") {
          const [mx, my] = getLinearMidpoint(container)
          return { ...el, x: mx - el.width / 2, y: my - el.height / 2 }
        }
        if (replaced.has(container.id)) {
          return positionBoundText(el, container)
        }
      }
    }
    return el
  })
}

const pickWinner = (mine: BoardElement, theirs: BoardElement): BoardElement => {
  if (theirs.version > mine.version) return theirs
  if (mine.version > theirs.version) return mine
  return theirs.versionNonce >= mine.versionNonce ? theirs : mine
}

export const reconcileSceneElements = (
  local: readonly BoardElement[],
  remote: readonly BoardElement[],
): BoardElement[] => {
  const localById = new Map(local.map((el) => [el.id, el]))
  const remoteById = new Map(remote.map((el) => [el.id, el]))
  const added = new Set<string>()
  const result: BoardElement[] = []

  for (const element of local) {
    const theirs = remoteById.get(element.id)
    result.push(theirs === undefined ? element : pickWinner(element, theirs))
    added.add(element.id)
  }

  for (const element of remote) {
    if (added.has(element.id)) continue
    const mine = localById.get(element.id)
    result.push(mine === undefined ? element : pickWinner(mine, element))
    added.add(element.id)
  }

  return result
}

export const hashElementsVersion = (elements: readonly BoardElement[]): number => {
  let hash = 5381
  for (const element of elements) {
    hash = (hash * 33) ^ element.version
    hash = (hash * 33) ^ element.versionNonce
    hash = (hash * 33) ^ (element.isDeleted ? 1 : 0)
    for (let i = 0; i < element.id.length; i += 1) {
      hash = (hash * 33) ^ element.id.charCodeAt(i)
    }
  }
  return hash >>> 0
}

export type CanvasState = {
  readonly elements: readonly BoardElement[]
  readonly appState: CanvasAppState
}

export const mergeScene = (snapshot: Snapshot, remote: ReadonlyArray<WhiteboardElement>, canvas?: CanvasState) => {
  const plan = planRemote(snapshot, remote)
  const completed = completeSkeletonBatch(remote, plan.replaced)
  return mergeRemote<BoardElement>({
    snapshot,
    plan,
    local: canvas?.elements ?? [],
    remote,
    completed,
    reconcile: (mine, theirs) => (canvas === undefined ? theirs : reconcileSceneElements(mine, theirs)),
  })
}

export const computeFrameContainment = (element: BoardElement, elements: readonly BoardElement[]): string | null => {
  if (element.type === "frame") return null
  if (element.type === "text" && element.containerId !== null) return element.frameId
  const box = getElementBounds(element)
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const candidate = elements[i]!
    if (candidate.isDeleted || candidate.type !== "frame") continue
    const f = getElementLocalBox(candidate)
    if (cx >= f.x && cx <= f.x + f.width && cy >= f.y && cy <= f.y + f.height) {
      return candidate.id
    }
  }
  return null
}
