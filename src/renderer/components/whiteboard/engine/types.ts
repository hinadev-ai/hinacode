export const FONT_HAND = 1
export const FONT_SANS = 2
export const FONT_MONO = 3
export const WHITEBOARD_FONT = FONT_SANS

export type FillStyle = "solid" | "hachure" | "cross-hatch" | "zigzag"
export type StrokeStyle = "solid" | "dashed" | "dotted"
export type Arrowhead =
  | "arrow"
  | "bar"
  | "dot"
  | "circle"
  | "circle_outline"
  | "triangle"
  | "triangle_outline"
  | "diamond"
  | "diamond_outline"
  | "crowfoot_one"
  | "crowfoot_many"
  | "crowfoot_one_or_many"
export type ArrowRouting = "straight" | "curved" | "elbow"
export type TextAlign = "left" | "center" | "right"
export type VerticalAlign = "top" | "middle" | "bottom"
export type Roundness = { readonly type: number; readonly value?: number } | null
export type Point = readonly [number, number]

export type BoundElementRef = {
  readonly id: string
  readonly type: "text" | "arrow"
}

export type PointBinding = {
  readonly elementId: string
  readonly focus: number
  readonly gap: number
  readonly fixedPoint?: readonly [number, number] | null
}

export type BaseBoardElement = {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly angle: number
  readonly strokeColor: string
  readonly backgroundColor: string
  readonly fillStyle: FillStyle
  readonly strokeWidth: number
  readonly strokeStyle: StrokeStyle
  readonly roughness: number
  readonly opacity: number
  readonly roundness: Roundness
  readonly seed: number
  readonly version: number
  readonly versionNonce: number
  readonly index: string | null
  readonly isDeleted: boolean
  readonly groupIds: readonly string[]
  readonly frameId: string | null
  readonly boundElements: readonly BoundElementRef[] | null
  readonly updated: number
  readonly link: string | null
  readonly locked: boolean
}

export type RectangleElement = BaseBoardElement & {
  readonly type: "rectangle"
}

export type DiamondElement = BaseBoardElement & {
  readonly type: "diamond"
}

export type EllipseElement = BaseBoardElement & {
  readonly type: "ellipse"
}

export type ArrowElement = BaseBoardElement & {
  readonly type: "arrow"
  readonly points: readonly Point[]
  readonly startBinding: PointBinding | null
  readonly endBinding: PointBinding | null
  readonly startArrowhead: Arrowhead | null
  readonly endArrowhead: Arrowhead | null
  readonly elbowed?: boolean
}

export type LineElement = BaseBoardElement & {
  readonly type: "line"
  readonly points: readonly Point[]
  readonly startBinding: PointBinding | null
  readonly endBinding: PointBinding | null
  readonly startArrowhead: Arrowhead | null
  readonly endArrowhead: Arrowhead | null
  readonly polygon?: boolean
}

export type FreedrawElement = BaseBoardElement & {
  readonly type: "freedraw"
  readonly points: readonly Point[]
  readonly pressures: readonly number[]
  readonly simulatePressure: boolean
}

export type TextElement = BaseBoardElement & {
  readonly type: "text"
  readonly text: string
  readonly originalText: string
  readonly fontSize: number
  readonly fontFamily: number
  readonly textAlign: TextAlign
  readonly verticalAlign: VerticalAlign
  readonly lineHeight: number
  readonly containerId: string | null
  readonly autoResize: boolean
}

export type FrameElement = BaseBoardElement & {
  readonly type: "frame"
  readonly name: string | null
  readonly savedType?: string
}

export type ImageCrop = Bounds & { readonly naturalWidth: number; readonly naturalHeight: number }

export type ImageElement = BaseBoardElement & {
  readonly type: "image"
  readonly fileId: string | null
  readonly status: "pending" | "saved" | "error"
  readonly scale: readonly [number, number]
  readonly crop?: ImageCrop | null
}

export type UnsupportedElement = BaseBoardElement & {
  readonly type: "unsupported"
  readonly savedType: string | undefined
}

export type ShapeElement = RectangleElement | DiamondElement | EllipseElement
export type LinearElement = ArrowElement | LineElement

export type BoardElement =
  | RectangleElement
  | DiamondElement
  | EllipseElement
  | ArrowElement
  | LineElement
  | FreedrawElement
  | TextElement
  | FrameElement
  | ImageElement
  | UnsupportedElement

export type BinaryFileData = {
  readonly id: string
  readonly mimeType: string
  readonly dataURL: string
  readonly created: number
  readonly lastRetrieved?: number
}

export type BinaryFiles = Readonly<Record<string, BinaryFileData>>

export type ToolType =
  | "hand"
  | "selection"
  | "rectangle"
  | "diamond"
  | "ellipse"
  | "arrow"
  | "line"
  | "freedraw"
  | "text"
  | "frame"
  | "image"
  | "eraser"

export type Bounds = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type ElementStyleDefaults = {
  readonly strokeColor: string
  readonly backgroundColor: string
  readonly fillStyle: FillStyle
  readonly strokeWidth: number
  readonly strokeStyle: StrokeStyle
  readonly roughness: number
  readonly opacity: number
  readonly rounded: boolean
  readonly fontFamily: number
  readonly fontSize: number
  readonly textAlign: TextAlign
  readonly startArrowhead: Arrowhead | null
  readonly endArrowhead: Arrowhead | null
  readonly arrowRouting: ArrowRouting
}

export type CanvasAppState = {
  readonly scrollX: number
  readonly scrollY: number
  readonly zoom: { readonly value: number }
  readonly width: number
  readonly height: number
  readonly selectedElementIds: Readonly<Record<string, true>>
  readonly activeTool: ToolType
  readonly toolLocked: boolean
  readonly gridEnabled: boolean
  readonly gridSize: number
  readonly theme: "light" | "dark"
  readonly editingTextId: string | null
  readonly defaults: ElementStyleDefaults
}

export type ScrollToContentOptions = {
  readonly fitToViewport?: boolean
  readonly viewportZoomFactor?: number
  readonly maxZoom?: number
  readonly animate?: boolean
}

export type WhiteboardApi = {
  readonly getSceneElements: () => readonly BoardElement[]
  readonly getSceneElementsIncludingDeleted: () => readonly BoardElement[]
  readonly getFiles: () => BinaryFiles
  readonly getAppState: () => CanvasAppState
  readonly updateScene: (update: {
    readonly elements?: readonly BoardElement[]
    readonly appState?: Partial<CanvasAppState>
    readonly recordHistory?: boolean
  }) => void
  readonly addFiles: (files: readonly BinaryFileData[]) => void
  readonly scrollToContent: (targets?: readonly BoardElement[], options?: ScrollToContentOptions) => void
}

export const STROKE_PALETTE: readonly string[] = [
  "#1e1e1e",
  "#e03131",
  "#2f9e44",
  "#1971c2",
  "#f08c00",
  "#6741d9",
  "#0c8599",
  "#868e96",
]

export const FILL_PALETTE: readonly string[] = [
  "transparent",
  "#ffc9c9",
  "#b2f2bb",
  "#a5d8ff",
  "#ffec99",
  "#d0bfff",
  "#c5f6fa",
  "#e9ecef",
]

export const FONT_SIZES = [14, 18, 24, 32] as const

export const DEFAULT_STYLE: ElementStyleDefaults = {
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  rounded: true,
  fontFamily: WHITEBOARD_FONT,
  fontSize: 18,
  textAlign: "left",
  startArrowhead: null,
  endArrowhead: "arrow",
  arrowRouting: "straight",
}

export const isShapeElement = (element: BoardElement): element is ShapeElement =>
  element.type === "rectangle" || element.type === "diamond" || element.type === "ellipse"

export const baseArrowhead = (type: Arrowhead) => {
  switch (type) {
    case "circle":
    case "circle_outline":
      return "dot"
    case "triangle_outline":
      return "triangle"
    case "diamond_outline":
      return "diamond"
    default:
      return type
  }
}

export const isLinearElement = (element: BoardElement): element is LinearElement =>
  element.type === "arrow" || element.type === "line"

export const resolveFontStack = (fontFamily: number): string => {
  if (fontFamily === FONT_MONO) {
    if (typeof document !== "undefined") {
      const mono = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim()
      if (mono) return mono
    }
    return 'ui-monospace, "Geist Mono", SFMono-Regular, Menlo, monospace'
  }
  if (fontFamily === FONT_HAND) {
    return '"Segoe Print", "Bradley Hand", "Chalkboard SE", "Comic Sans MS", cursive'
  }
  if (typeof document !== "undefined") {
    const appSans = getComputedStyle(document.documentElement).getPropertyValue("--app-font-sans").trim()
    if (appSans) return appSans
    const sans = getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim()
    if (sans) return sans
  }
  return '"DM Sans Variable", system-ui, -apple-system, sans-serif'
}
