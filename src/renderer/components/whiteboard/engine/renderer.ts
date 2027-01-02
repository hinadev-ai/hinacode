import { getStroke } from "perfect-freehand"
import rough from "roughjs"
import type { Drawable, Options as RoughOptions } from "roughjs/bin/core"
import {
  getCommonBounds,
  getElementLocalBox,
  getLinearAbsolutePoints,
  getSelectionHandles,
  HANDLE_SIZE,
  rotatePoint,
} from "./geometry.ts"
import { wrapTextLines } from "./scene.ts"
import {
  type ArrowElement,
  type Arrowhead,
  baseArrowhead,
  type BinaryFiles,
  type BoardElement,
  type Bounds,
  type CanvasAppState,
  type FreedrawElement,
  type LineElement,
  type Point,
  resolveFontStack,
  type ShapeElement,
  type TextElement,
  type UnsupportedElement,
} from "./types.ts"

const generator = rough.generator()

type CacheEntry = {
  readonly key: string
  readonly drawables: readonly Drawable[]
}

const drawableCache = new Map<string, CacheEntry>()
const imageCache = new Map<string, HTMLImageElement>()

const clampByte = (value: number) => Math.max(0, Math.min(255, Math.round(value)))
const toHexByte = (n: number) => n.toString(16).padStart(2, "0")

const parseHexColor = (color: string): readonly [number, number, number, number] | null => {
  const hex = color.trim()
  if (!hex.startsWith("#")) return null
  const raw = hex.slice(1)
  if (raw.length === 3) {
    const r = Number.parseInt(raw[0]! + raw[0]!, 16)
    const g = Number.parseInt(raw[1]! + raw[1]!, 16)
    const b = Number.parseInt(raw[2]! + raw[2]!, 16)
    return [r, g, b, 1]
  }
  if (raw.length === 6 || raw.length === 8) {
    const r = Number.parseInt(raw.slice(0, 2), 16)
    const g = Number.parseInt(raw.slice(2, 4), 16)
    const b = Number.parseInt(raw.slice(4, 6), 16)
    const a = raw.length === 8 ? Number.parseInt(raw.slice(6, 8), 16) / 255 : 1
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(a)) return null
    return [r, g, b, a]
  }
  return null
}

const parseRgbColor = (color: string): readonly [number, number, number, number] | null => {
  const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(color.trim())
  if (match === null) return null
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])]
}

export const adaptColorForDarkMode = (color: string, darkMode: boolean): string => {
  if (!darkMode || color === "transparent" || color === "none") return color
  const parsed = parseHexColor(color) ?? parseRgbColor(color)
  if (parsed === null) return color
  const [r0, g0, b0, alpha] = parsed
  const inv = 0.93
  const ir = r0 * (1 - inv) + (255 - r0) * inv
  const ig = g0 * (1 - inv) + (255 - g0) * inv
  const ib = b0 * (1 - inv) + (255 - b0) * inv
  const r = clampByte(-0.574 * ir + 1.43 * ig + 0.144 * ib)
  const g = clampByte(0.426 * ir + 0.43 * ig + 0.144 * ib)
  const b = clampByte(0.426 * ir + 1.43 * ig - 0.856 * ib)
  if (alpha < 1) {
    return `rgba(${r}, ${g}, ${b}, ${alpha})`
  }
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`
}

export const strokeDashForStyle = (style: BoardElement["strokeStyle"], strokeWidth: number): number[] | undefined => {
  if (style === "dashed") return [Math.max(6, strokeWidth * 4), Math.max(4, strokeWidth * 3)]
  if (style === "dotted") return [Math.max(1.5, strokeWidth), Math.max(4, strokeWidth * 2.5)]
  return undefined
}

export const roundedRectPath = (x: number, y: number, w: number, h: number, r: number): string => {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  if (radius <= 0) {
    return `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`
  }
  return [
    `M ${x + radius} ${y}`,
    `L ${x + w - radius} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + radius}`,
    `L ${x + w} ${y + h - radius}`,
    `Q ${x + w} ${y + h} ${x + w - radius} ${y + h}`,
    `L ${x + radius} ${y + h}`,
    `Q ${x} ${y + h} ${x} ${y + h - radius}`,
    `L ${x} ${y + radius}`,
    `Q ${x} ${y} ${x + radius} ${y}`,
    "Z",
  ].join(" ")
}

export const cornerRadiusForShape = (w: number, h: number, roundness: BoardElement["roundness"]): number => {
  if (roundness === null) return 0
  if (typeof roundness.value === "number") return Math.min(roundness.value, Math.min(w, h) / 2)
  return Math.min(32, Math.min(w, h) * 0.25)
}

export const freedrawSvgPath = (element: FreedrawElement): string => {
  if (element.points.length === 0) return ""
  const input = element.points.map(([x, y], index) => [element.x + x, element.y + y, element.pressures[index] ?? 0.5])
  const outline = getStroke(input, {
    size: Math.max(2, element.strokeWidth * 2.2),
    thinning: 0.55,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure: element.simulatePressure,
  })
  if (outline.length === 0) return ""
  const parts: string[] = []
  const first = outline[0]!
  parts.push(`M ${first[0]!.toFixed(2)} ${first[1]!.toFixed(2)}`)
  for (let i = 0; i < outline.length; i += 1) {
    const curr = outline[i]!
    const next = outline[(i + 1) % outline.length]!
    const midX = (curr[0]! + next[0]!) / 2
    const midY = (curr[1]! + next[1]!) / 2
    parts.push(`Q ${curr[0]!.toFixed(2)} ${curr[1]!.toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`)
  }
  parts.push("Z")
  return parts.join(" ")
}

export const buildLinearPathString = (points: readonly Point[], curved: boolean, closed: boolean): string => {
  if (points.length === 0) return ""
  const first = points[0]!
  if (points.length === 1) return `M ${first[0]} ${first[1]}`
  if (!curved || points.length === 2) {
    const segments = points.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x} ${y}`).join(" ")
    return closed ? `${segments} Z` : segments
  }
  if (points.length === 3) {
    const [p0, p1, p2] = points as [Point, Point, Point]
    const path = `M ${p0[0]} ${p0[1]} Q ${p1[0]} ${p1[1]} ${p2[0]} ${p2[1]}`
    return closed ? `${path} Z` : path
  }
  const cmds = [`M ${first[0]} ${first[1]}`]
  for (let i = 1; i < points.length - 1; i += 1) {
    const curr = points[i]!
    const next = points[i + 1]!
    const midX = (curr[0] + next[0]) / 2
    const midY = (curr[1] + next[1]) / 2
    cmds.push(`Q ${curr[0]} ${curr[1]} ${midX} ${midY}`)
  }
  const last = points.at(-1)!
  cmds.push(`L ${last[0]} ${last[1]}`)
  if (closed) cmds.push("Z")
  return cmds.join(" ")
}

export const arrowheadGeometry = (
  tip: Point,
  from: Point,
  head: Arrowhead,
  strokeWidth: number,
): { readonly path: string; readonly filled: boolean } => {
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0])
  const size = 12 + strokeWidth * 2.5
  const type = baseArrowhead(head)
  const filled = !head.endsWith("_outline")

  if (type === "crowfoot_one" || type === "crowfoot_many" || type === "crowfoot_one_or_many") {
    const half = size * 0.5
    const backX = tip[0] - size * Math.cos(angle)
    const backY = tip[1] - size * Math.sin(angle)
    const sideX = half * Math.cos(angle + Math.PI / 2)
    const sideY = half * Math.sin(angle + Math.PI / 2)
    const one = `M ${backX + sideX} ${backY + sideY} L ${backX - sideX} ${backY - sideY}`
    const many = `M ${tip[0] + sideX} ${tip[1] + sideY} L ${backX} ${backY} L ${tip[0] - sideX} ${tip[1] - sideY}`
    const path = type === "crowfoot_one" ? one : type === "crowfoot_many" ? many : `${many} ${one}`
    return { path, filled: false }
  }

  if (type === "bar") {
    const half = size * 0.55
    const ax = tip[0] + half * Math.cos(angle + Math.PI / 2)
    const ay = tip[1] + half * Math.sin(angle + Math.PI / 2)
    const bx = tip[0] - half * Math.cos(angle + Math.PI / 2)
    const by = tip[1] - half * Math.sin(angle + Math.PI / 2)
    return { path: `M ${ax} ${ay} L ${bx} ${by}`, filled: false }
  }

  if (type === "dot") {
    const r = Math.max(4, strokeWidth * 2.2)
    const cx = tip[0] - r * 0.4 * Math.cos(angle)
    const cy = tip[1] - r * 0.4 * Math.sin(angle)
    return {
      path: `M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z`,
      filled,
    }
  }

  if (type === "diamond") {
    const len = size * 0.9
    const half = size * 0.45
    const backX = tip[0] - len * Math.cos(angle)
    const backY = tip[1] - len * Math.sin(angle)
    const midX = (tip[0] + backX) / 2
    const midY = (tip[1] + backY) / 2
    const leftX = midX + half * Math.cos(angle + Math.PI / 2)
    const leftY = midY + half * Math.sin(angle + Math.PI / 2)
    const rightX = midX - half * Math.cos(angle + Math.PI / 2)
    const rightY = midY - half * Math.sin(angle + Math.PI / 2)
    return {
      path: `M ${tip[0]} ${tip[1]} L ${leftX} ${leftY} L ${backX} ${backY} L ${rightX} ${rightY} Z`,
      filled,
    }
  }

  const spread = type === "triangle" ? Math.PI / 6.5 : Math.PI / 7
  const ax = tip[0] - size * Math.cos(angle + spread)
  const ay = tip[1] - size * Math.sin(angle + spread)
  const bx = tip[0] - size * Math.cos(angle - spread)
  const by = tip[1] - size * Math.sin(angle - spread)
  if (type === "triangle") {
    return {
      path: `M ${ax} ${ay} L ${tip[0]} ${tip[1]} L ${bx} ${by} Z`,
      filled,
    }
  }
  return {
    path: `M ${ax} ${ay} L ${tip[0]} ${tip[1]} L ${bx} ${by}`,
    filled: false,
  }
}

export const buildRoughOptions = (element: BoardElement, darkMode: boolean): RoughOptions => {
  const stroke = adaptColorForDarkMode(element.strokeColor, darkMode)
  const fill =
    element.backgroundColor === "transparent" ? undefined : adaptColorForDarkMode(element.backgroundColor, darkMode)
  const dash = strokeDashForStyle(element.strokeStyle, element.strokeWidth)
  return {
    seed: element.seed,
    roughness: element.roughness,
    bowing: element.roughness > 0 ? 1 : 0,
    stroke,
    strokeWidth: element.strokeWidth,
    fill,
    fillStyle: element.fillStyle === "solid" ? "solid" : element.fillStyle,
    hachureGap: Math.max(4, element.strokeWidth * 4),
    fillWeight: Math.max(1, element.strokeWidth * 0.75),
    strokeLineDash: dash,
    disableMultiStroke: element.strokeStyle !== "solid" || element.roughness === 0,
    disableMultiStrokeFill: element.roughness === 0,
  }
}

const generateShapeDrawables = (element: ShapeElement, darkMode: boolean): readonly Drawable[] => {
  const box = getElementLocalBox(element)
  const opts = buildRoughOptions(element, darkMode)
  const w = Math.max(1, box.width)
  const h = Math.max(1, box.height)

  if (element.type === "ellipse") {
    return [generator.ellipse(w / 2, h / 2, w, h, opts)]
  }
  if (element.type === "diamond") {
    return [
      generator.polygon(
        [
          [w / 2, 0],
          [w, h / 2],
          [w / 2, h],
          [0, h / 2],
        ],
        opts,
      ),
    ]
  }
  const radius = cornerRadiusForShape(w, h, element.roundness)
  if (radius > 0) {
    return [generator.path(roundedRectPath(0, 0, w, h, radius), opts)]
  }
  return [generator.rectangle(0, 0, w, h, opts)]
}

const generateLinearDrawables = (element: ArrowElement | LineElement, darkMode: boolean): readonly Drawable[] => {
  const pts = element.points
  if (pts.length < 2) return []
  const closed = element.type === "line" && element.polygon === true
  const curved =
    element.roundness !== null && !(element.type === "arrow" && element.elbowed === true) && pts.length >= 3
  const opts: RoughOptions = {
    ...buildRoughOptions(element, darkMode),
    fill:
      closed && element.backgroundColor !== "transparent"
        ? adaptColorForDarkMode(element.backgroundColor, darkMode)
        : undefined,
  }
  if (curved) {
    return [generator.path(buildLinearPathString(pts, true, closed), opts)]
  }
  const mutablePts: [number, number][] = pts.map(([x, y]) => [x, y])
  if (closed) {
    return [generator.polygon(mutablePts, opts)]
  }
  return [generator.linearPath(mutablePts, opts)]
}

const getCachedDrawables = (
  element: ShapeElement | ArrowElement | LineElement,
  darkMode: boolean,
): readonly Drawable[] => {
  const key = `${element.version}:${element.versionNonce}:${darkMode ? "d" : "l"}`
  const cached = drawableCache.get(element.id)
  if (cached !== undefined && cached.key === key) return cached.drawables
  const drawables =
    element.type === "arrow" || element.type === "line"
      ? generateLinearDrawables(element, darkMode)
      : generateShapeDrawables(element, darkMode)
  if (drawableCache.size > 2000) drawableCache.clear()
  drawableCache.set(element.id, { key, drawables })
  return drawables
}

export const getOrLoadImage = (fileId: string, files: BinaryFiles, onLoaded?: () => void): HTMLImageElement | null => {
  const file = files[fileId]
  if (file === undefined) return null
  const existing = imageCache.get(fileId)
  if (existing !== undefined && existing.src === file.dataURL) {
    return existing.complete && existing.naturalWidth > 0 ? existing : null
  }
  if (typeof Image === "undefined") return null
  const img = new Image()
  img.addEventListener("load", () => onLoaded?.(), { once: true })
  img.src = file.dataURL
  imageCache.set(fileId, img)
  return img.complete && img.naturalWidth > 0 ? img : null
}

const drawCrispShape = (ctx: CanvasRenderingContext2D, element: ShapeElement, darkMode: boolean) => {
  const box = getElementLocalBox(element)
  const w = Math.max(1, box.width)
  const h = Math.max(1, box.height)
  const stroke = adaptColorForDarkMode(element.strokeColor, darkMode)
  const fill =
    element.backgroundColor === "transparent" ? null : adaptColorForDarkMode(element.backgroundColor, darkMode)

  ctx.beginPath()
  if (element.type === "ellipse") {
    ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
  } else if (element.type === "diamond") {
    ctx.moveTo(w / 2, 0)
    ctx.lineTo(w, h / 2)
    ctx.lineTo(w / 2, h)
    ctx.lineTo(0, h / 2)
    ctx.closePath()
  } else {
    const r = cornerRadiusForShape(w, h, element.roundness)
    if (r > 0) {
      ctx.roundRect(0, 0, w, h, r)
    } else {
      ctx.rect(0, 0, w, h)
    }
  }

  if (fill !== null) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  ctx.strokeStyle = stroke
  ctx.lineWidth = element.strokeWidth
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  const dash = strokeDashForStyle(element.strokeStyle, element.strokeWidth)
  ctx.setLineDash(dash ?? [])
  ctx.stroke()
  ctx.setLineDash([])
}

const drawArrowheadsOnCanvas = (
  ctx: CanvasRenderingContext2D,
  element: ArrowElement | LineElement,
  darkMode: boolean,
) => {
  const pts = element.points
  if (pts.length < 2) return
  const color = adaptColorForDarkMode(element.strokeColor, darkMode)
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = element.strokeWidth
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  ctx.setLineDash([])

  const drawOne = (tip: Point, from: Point, head: Arrowhead | null) => {
    if (head === null) return
    const { path, filled } = arrowheadGeometry(tip, from, head, element.strokeWidth)
    const p2d = new Path2D(path)
    if (filled) {
      ctx.fill(p2d)
    }
    ctx.stroke(p2d)
  }

  if (element.startArrowhead !== null) {
    drawOne(pts[0]!, pts[1]!, element.startArrowhead)
  }
  if (element.endArrowhead !== null) {
    const last = pts.length - 1
    drawOne(pts[last]!, pts[last - 1]!, element.endArrowhead)
  }
}

const drawTextOnCanvas = (
  ctx: CanvasRenderingContext2D,
  element: TextElement,
  container: BoardElement | undefined,
  darkMode: boolean,
  canvasBg: string,
) => {
  if (element.text === "") return
  const box = getElementLocalBox(element)
  const color = adaptColorForDarkMode(element.strokeColor, darkMode)
  const fontStack = resolveFontStack(element.fontFamily)
  ctx.font = `${element.fontSize}px ${fontStack}`
  ctx.fillStyle = color
  ctx.textBaseline = "top"

  const isArrowLabel = container !== undefined && (container.type === "arrow" || container.type === "line")
  const maxWidth =
    container !== undefined && !isArrowLabel
      ? Math.max(24, getElementLocalBox(container).width - 16)
      : isArrowLabel
        ? 240
        : undefined
  const lines = wrapTextLines(element.text, maxWidth, element.fontSize, element.fontFamily)
  const lineH = element.fontSize * element.lineHeight
  const totalH = lines.length * lineH

  if (isArrowLabel) {
    let maxW = 0
    for (const line of lines) {
      const w = ctx.measureText(line).width
      if (w > maxW) maxW = w
    }
    const padX = 6
    const padY = 2
    ctx.save()
    ctx.fillStyle = canvasBg
    ctx.beginPath()
    ctx.roundRect(
      box.width / 2 - maxW / 2 - padX,
      box.height / 2 - totalH / 2 - padY,
      maxW + padX * 2,
      totalH + padY * 2,
      4,
    )
    ctx.fill()
    ctx.restore()
    ctx.fillStyle = color
  }

  let startY = 0
  if (element.verticalAlign === "middle") {
    startY = (box.height - totalH) / 2
  } else if (element.verticalAlign === "bottom") {
    startY = box.height - totalH
  }

  ctx.textAlign = element.textAlign
  const xPos = element.textAlign === "center" ? box.width / 2 : element.textAlign === "right" ? box.width : 0

  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillText(lines[i]!, xPos, startY + i * lineH + element.fontSize * 0.1)
  }
}

export const unsupportedLabel = (element: UnsupportedElement) => element.link ?? element.savedType ?? ""

export type RenderOverlays = {
  readonly marquee?: Bounds | null
  readonly bindingTargetId?: string | null
  readonly erasingIds?: ReadonlySet<string>
  readonly eraserTrail?: readonly Point[]
  readonly snapGuides?: readonly { readonly axis: "x" | "y"; readonly value: number }[]
  readonly activeDraft?: BoardElement | null
}

const drawGrid = (ctx: CanvasRenderingContext2D, state: CanvasAppState, darkMode: boolean) => {
  const step = state.gridSize
  const zoom = state.zoom.value
  const screenStep = step * zoom
  if (screenStep < 8) return
  const startX = Math.floor(-state.scrollX / step) * step
  const endX = -state.scrollX + state.width / zoom + step
  const startY = Math.floor(-state.scrollY / step) * step
  const endY = -state.scrollY + state.height / zoom + step

  ctx.save()
  ctx.fillStyle = darkMode ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.14)"
  const dotRadius = Math.max(0.8, Math.min(1.4, 1.1 / zoom))
  for (let x = startX; x <= endX; x += step) {
    for (let y = startY; y <= endY; y += step) {
      ctx.beginPath()
      ctx.arc(x, y, dotRadius, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()
}

export const drawElementOnCanvas = (
  ctx: CanvasRenderingContext2D,
  rc: ReturnType<typeof rough.canvas>,
  element: BoardElement,
  byId: ReadonlyMap<string, BoardElement>,
  files: BinaryFiles,
  options: {
    readonly darkMode: boolean
    readonly canvasBg: string
    readonly dimmed?: boolean
    readonly onImageLoad?: () => void
  },
) => {
  const { darkMode, canvasBg, dimmed, onImageLoad } = options
  const box = getElementLocalBox(element)
  const opacity = (element.opacity / 100) * (dimmed ? 0.3 : 1)

  ctx.save()
  ctx.globalAlpha = opacity

  if (element.type === "frame") {
    const borderColor = darkMode ? "rgba(255, 255, 255, 0.24)" : "rgba(0, 0, 0, 0.22)"
    const labelColor = darkMode ? "rgba(255, 255, 255, 0.62)" : "rgba(0, 0, 0, 0.54)"
    ctx.fillStyle = darkMode ? "rgba(255, 255, 255, 0.025)" : "rgba(0, 0, 0, 0.02)"
    ctx.strokeStyle = borderColor
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.roundRect(box.x, box.y, box.width, box.height, 8)
    ctx.fill()
    ctx.stroke()

    const name = element.name ?? "Frame"
    ctx.font = `500 13px ${resolveFontStack(2)}`
    ctx.fillStyle = labelColor
    ctx.textBaseline = "bottom"
    ctx.textAlign = "left"
    ctx.fillText(name, box.x + 2, box.y - 6)
    ctx.restore()
    return
  }

  if (element.type === "freedraw") {
    const pathStr = freedrawSvgPath(element)
    if (pathStr !== "") {
      ctx.fillStyle = adaptColorForDarkMode(element.strokeColor, darkMode)
      ctx.fill(new Path2D(pathStr))
    }
    ctx.restore()
    return
  }

  if (element.type === "arrow" || element.type === "line") {
    ctx.translate(element.x, element.y)
    if (element.roughness === 0) {
      const closed = element.type === "line" && element.polygon === true
      const curved =
        element.roundness !== null &&
        !(element.type === "arrow" && element.elbowed === true) &&
        element.points.length >= 3
      const pathStr = buildLinearPathString(element.points, curved, closed)
      if (pathStr !== "") {
        const p2d = new Path2D(pathStr)
        if (closed && element.backgroundColor !== "transparent") {
          ctx.fillStyle = adaptColorForDarkMode(element.backgroundColor, darkMode)
          ctx.fill(p2d)
        }
        ctx.strokeStyle = adaptColorForDarkMode(element.strokeColor, darkMode)
        ctx.lineWidth = element.strokeWidth
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        ctx.setLineDash(strokeDashForStyle(element.strokeStyle, element.strokeWidth) ?? [])
        ctx.stroke(p2d)
        ctx.setLineDash([])
      }
    } else {
      const drawables = getCachedDrawables(element, darkMode)
      for (const drawable of drawables) {
        rc.draw(drawable)
      }
    }
    drawArrowheadsOnCanvas(ctx, element, darkMode)
    ctx.restore()
    return
  }

  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  ctx.translate(cx, cy)
  if (element.angle !== 0) ctx.rotate(element.angle)
  ctx.translate(-box.width / 2, -box.height / 2)

  if (element.type === "rectangle" || element.type === "diamond" || element.type === "ellipse") {
    if (element.roughness === 0 && element.fillStyle === "solid") {
      drawCrispShape(ctx, element, darkMode)
    } else {
      const drawables = getCachedDrawables(element, darkMode)
      for (const drawable of drawables) {
        rc.draw(drawable)
      }
    }
  } else if (element.type === "text") {
    const container = element.containerId !== null ? byId.get(element.containerId) : undefined
    drawTextOnCanvas(ctx, element, container, darkMode, canvasBg)
  } else if (element.type === "image") {
    const img = element.fileId !== null ? getOrLoadImage(element.fileId, files, onImageLoad) : null
    if (img !== null) {
      ctx.save()
      if (element.scale[0] < 0 || element.scale[1] < 0) {
        ctx.translate(box.width / 2, box.height / 2)
        ctx.scale(element.scale[0], element.scale[1])
        ctx.translate(-box.width / 2, -box.height / 2)
      }
      const { crop } = element
      if (crop) {
        const sx = img.naturalWidth / crop.naturalWidth
        const sy = img.naturalHeight / crop.naturalHeight
        ctx.drawImage(img, crop.x * sx, crop.y * sy, crop.width * sx, crop.height * sy, 0, 0, box.width, box.height)
      } else {
        ctx.drawImage(img, 0, 0, box.width, box.height)
      }
      ctx.restore()
    } else {
      ctx.fillStyle = darkMode ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)"
      ctx.strokeStyle = darkMode ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.18)"
      ctx.lineWidth = 1
      ctx.fillRect(0, 0, box.width, box.height)
      ctx.strokeRect(0, 0, box.width, box.height)
    }
  } else if (element.type === "unsupported") {
    ctx.strokeStyle = adaptColorForDarkMode(element.strokeColor, darkMode)
    ctx.fillStyle = ctx.strokeStyle
    ctx.lineWidth = 1
    ctx.setLineDash([6, 4])
    ctx.strokeRect(0, 0, box.width, box.height)
    ctx.setLineDash([])
    ctx.font = `13px ${resolveFontStack(2)}`
    ctx.textBaseline = "middle"
    ctx.textAlign = "center"
    ctx.fillText(unsupportedLabel(element), box.width / 2, box.height / 2, box.width)
  }

  ctx.restore()
}

const drawSelectionOverlay = (
  ctx: CanvasRenderingContext2D,
  selected: readonly BoardElement[],
  zoom: number,
  accent: string,
  darkMode: boolean,
) => {
  if (selected.length === 0) return
  ctx.save()
  const lw = 1.25 / zoom

  if (selected.length > 1) {
    ctx.strokeStyle = accent
    ctx.lineWidth = 1 / zoom
    ctx.setLineDash([4 / zoom, 3 / zoom])
    for (const el of selected) {
      const box = getElementLocalBox(el)
      ctx.save()
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      ctx.translate(cx, cy)
      if (el.angle !== 0) ctx.rotate(el.angle)
      ctx.strokeRect(-box.width / 2 - 2 / zoom, -box.height / 2 - 2 / zoom, box.width + 4 / zoom, box.height + 4 / zoom)
      ctx.restore()
    }
    ctx.setLineDash([])
  }

  const single = selected.length === 1 ? selected[0]! : null
  const isSingleLinear = single !== null && (single.type === "arrow" || single.type === "line")

  if (!isSingleLinear) {
    const box = single ? getElementLocalBox(single) : getCommonBounds(selected)
    if (box !== null) {
      const angle = single ? single.angle : 0
      const pad = 4 / zoom
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      ctx.save()
      ctx.translate(cx, cy)
      if (angle !== 0) ctx.rotate(angle)
      ctx.strokeStyle = accent
      ctx.lineWidth = lw
      ctx.strokeRect(-box.width / 2 - pad, -box.height / 2 - pad, box.width + pad * 2, box.height + pad * 2)
      if (single && single.type !== "frame") {
        ctx.beginPath()
        ctx.moveTo(0, -box.height / 2 - pad)
        ctx.lineTo(0, -box.height / 2 - pad - 20 / zoom)
        ctx.stroke()
      }
      ctx.restore()
    }
  } else {
    const pts = getLinearAbsolutePoints(single)
    if (pts.length >= 2) {
      ctx.strokeStyle = accent
      ctx.lineWidth = 1 / zoom
      ctx.setLineDash([4 / zoom, 4 / zoom])
      ctx.beginPath()
      ctx.moveTo(pts[0]![0], pts[0]![1])
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i]![0], pts[i]![1])
      }
      ctx.stroke()
      ctx.setLineDash([])
    }
  }

  const handles = getSelectionHandles(selected, zoom)
  const hs = HANDLE_SIZE / zoom
  const handleFill = darkMode ? "#1e1e22" : "#ffffff"

  for (const handle of handles) {
    ctx.fillStyle = handleFill
    ctx.strokeStyle = accent
    ctx.lineWidth = 1.5 / zoom
    if (handle.id === "rotation" || handle.id.startsWith("point:")) {
      ctx.beginPath()
      ctx.arc(handle.x, handle.y, hs * 0.62, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    } else {
      ctx.beginPath()
      ctx.roundRect(handle.x - hs / 2, handle.y - hs / 2, hs, hs, 1.5 / zoom)
      ctx.fill()
      ctx.stroke()
    }
  }

  ctx.restore()
}

export const renderWhiteboardCanvas = (
  canvas: HTMLCanvasElement,
  elements: readonly BoardElement[],
  files: BinaryFiles,
  state: CanvasAppState,
  overlays: RenderOverlays,
  onImageLoad?: () => void,
) => {
  const ctx = canvas.getContext("2d")
  if (ctx === null) return
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1
  const targetW = Math.max(1, Math.round(state.width * dpr))
  const targetH = Math.max(1, Math.round(state.height * dpr))
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }

  const darkMode = state.theme === "dark"
  const computedBg =
    typeof document !== "undefined" ? getComputedStyle(canvas.parentElement ?? canvas).backgroundColor : ""
  const canvasBg =
    computedBg && computedBg !== "rgba(0, 0, 0, 0)" && computedBg !== "transparent"
      ? computedBg
      : darkMode
        ? "#121212"
        : "#ffffff"
  const accent = darkMode ? "#6ea8fe" : "#2563eb"

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, state.width, state.height)

  const zoom = state.zoom.value
  ctx.scale(zoom, zoom)
  ctx.translate(state.scrollX, state.scrollY)

  if (state.gridEnabled) {
    drawGrid(ctx, state, darkMode)
  }

  const live = elements.filter((el) => !el.isDeleted)
  const renderList = overlays.activeDraft ? [...live, overlays.activeDraft] : live
  const byId = new Map(renderList.map((el) => [el.id, el]))
  const rc = rough.canvas(canvas)

  const frames = renderList.filter((el) => el.type === "frame")
  const nonFrames = renderList.filter((el) => el.type !== "frame")

  for (const element of [...frames, ...nonFrames]) {
    if (element.id === state.editingTextId) continue
    drawElementOnCanvas(ctx, rc, element, byId, files, {
      darkMode,
      canvasBg,
      dimmed: overlays.erasingIds?.has(element.id) ?? false,
      onImageLoad,
    })
  }

  if (overlays.bindingTargetId) {
    const target = byId.get(overlays.bindingTargetId)
    if (target !== undefined) {
      const box = getElementLocalBox(target)
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      const pad = 6 / zoom
      ctx.save()
      ctx.translate(cx, cy)
      if (target.angle !== 0) ctx.rotate(target.angle)
      ctx.strokeStyle = accent
      ctx.fillStyle = darkMode ? "rgba(110, 168, 254, 0.1)" : "rgba(37, 99, 235, 0.08)"
      ctx.lineWidth = 2 / zoom
      ctx.beginPath()
      ctx.roundRect(-box.width / 2 - pad, -box.height / 2 - pad, box.width + pad * 2, box.height + pad * 2, 6 / zoom)
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
  }

  if (overlays.snapGuides && overlays.snapGuides.length > 0) {
    ctx.save()
    ctx.strokeStyle = "#f43f5e"
    ctx.lineWidth = 1 / zoom
    ctx.setLineDash([4 / zoom, 3 / zoom])
    const viewMinX = -state.scrollX
    const viewMaxX = -state.scrollX + state.width / zoom
    const viewMinY = -state.scrollY
    const viewMaxY = -state.scrollY + state.height / zoom
    for (const guide of overlays.snapGuides) {
      ctx.beginPath()
      if (guide.axis === "x") {
        ctx.moveTo(guide.value, viewMinY)
        ctx.lineTo(guide.value, viewMaxY)
      } else {
        ctx.moveTo(viewMinX, guide.value)
        ctx.lineTo(viewMaxX, guide.value)
      }
      ctx.stroke()
    }
    ctx.restore()
  }

  const selected = live.filter(
    (el) => state.selectedElementIds[el.id] === true && !(el.type === "text" && el.containerId !== null),
  )
  if (selected.length > 0 && state.editingTextId === null) {
    drawSelectionOverlay(ctx, selected, zoom, accent, darkMode)
  }

  if (overlays.marquee) {
    const m = overlays.marquee
    ctx.save()
    ctx.fillStyle = darkMode ? "rgba(110, 168, 254, 0.14)" : "rgba(37, 99, 235, 0.1)"
    ctx.strokeStyle = accent
    ctx.lineWidth = 1 / zoom
    ctx.fillRect(m.x, m.y, m.width, m.height)
    ctx.strokeRect(m.x, m.y, m.width, m.height)
    ctx.restore()
  }

  if (overlays.eraserTrail && overlays.eraserTrail.length > 1) {
    ctx.save()
    ctx.strokeStyle = darkMode ? "rgba(255, 255, 255, 0.35)" : "rgba(0, 0, 0, 0.28)"
    ctx.lineWidth = 10 / zoom
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    ctx.beginPath()
    ctx.moveTo(overlays.eraserTrail[0]![0], overlays.eraserTrail[0]![1])
    for (let i = 1; i < overlays.eraserTrail.length; i += 1) {
      ctx.lineTo(overlays.eraserTrail[i]![0], overlays.eraserTrail[i]![1])
    }
    ctx.stroke()
    ctx.restore()
  }

  ctx.restore()
}

export const getRotatedBoundingCorners = (element: BoardElement): readonly Point[] => {
  const box = getElementLocalBox(element)
  const center: Point = [box.x + box.width / 2, box.y + box.height / 2]
  return [
    rotatePoint([box.x, box.y], center, element.angle),
    rotatePoint([box.x + box.width, box.y], center, element.angle),
    rotatePoint([box.x + box.width, box.y + box.height], center, element.angle),
    rotatePoint([box.x, box.y + box.height], center, element.angle),
  ]
}
