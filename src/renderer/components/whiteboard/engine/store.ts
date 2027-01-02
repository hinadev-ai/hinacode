import { labelId, linkBoundArrows } from "../whiteboardScene.ts"
import {
  alignElementDeltas,
  type AlignMode,
  computeElbowPoints,
  type DistributeAxis,
  distributeElementDeltas,
  expandSelectionWithGroups,
  findBindableShape,
  getCommonBounds,
  getElementBounds,
  getElementLocalBox,
  getLinearAbsolutePoints,
  getLinearMidpoint,
  getShapeCenter,
  getShapeEdgePoint,
  type HandleId,
  hitTestElements,
  hitTestHandle,
  isElementInMarquee,
  type LayerDirection,
  normalizeLinearPoints,
  positionBoundText,
  reorderElements,
  snapToGrid,
  updateBoundArrowGeometry,
} from "./geometry.ts"
import { type RenderOverlays } from "./renderer.ts"
import {
  bumpElement,
  computeFrameContainment,
  createElementId,
  createSeed,
  createVersionNonce,
  measureTextBlock,
} from "./scene.ts"
import {
  type ArrowElement,
  type BinaryFileData,
  type BinaryFiles,
  type BoardElement,
  type Bounds,
  type CanvasAppState,
  DEFAULT_STYLE,
  type ElementStyleDefaults,
  type FrameElement,
  type FreedrawElement,
  type ImageElement,
  isLinearElement,
  isShapeElement,
  type LineElement,
  type Point,
  type ShapeElement,
  type TextElement,
  type ToolType,
  type WhiteboardApi,
  type ScrollToContentOptions,
} from "./types.ts"

const MIN_ZOOM = 0.1
const MAX_ZOOM = 8
const MAX_HISTORY = 100
const LABEL_PADDING = 16

type HistoryEntry = {
  readonly elements: readonly BoardElement[]
}

export type ControllerSnapshot = {
  readonly elements: readonly BoardElement[]
  readonly files: BinaryFiles
  readonly appState: CanvasAppState
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly hasClipboard: boolean
  readonly cursor: string
}

type Interaction =
  | { readonly kind: "none" }
  | {
      readonly kind: "pan"
      readonly startClientX: number
      readonly startClientY: number
      readonly startScrollX: number
      readonly startScrollY: number
    }
  | {
      readonly kind: "marquee"
      readonly origin: Point
      readonly additive: boolean
      readonly initialSelected: ReadonlySet<string>
    }
  | {
      readonly kind: "move"
      readonly origin: Point
      readonly startElements: ReadonlyMap<string, BoardElement>
      readonly movingIds: ReadonlySet<string>
      readonly moved: boolean
    }
  | {
      readonly kind: "resize"
      readonly handle: Exclude<HandleId, "rotation" | `point:${number}`>
      readonly origin: Point
      readonly startBounds: Bounds
      readonly startElements: ReadonlyMap<string, BoardElement>
      readonly targetIds: ReadonlySet<string>
      readonly singleAngle: number
    }
  | {
      readonly kind: "rotate"
      readonly elementId: string
      readonly center: Point
      readonly startAngle: number
      readonly startPointerAngle: number
    }
  | {
      readonly kind: "dragPoint"
      readonly elementId: string
      readonly pointIndex: number
      readonly startElement: ArrowElement | LineElement
    }
  | {
      readonly kind: "createShape"
      readonly elementId: string
      readonly tool: "rectangle" | "diamond" | "ellipse" | "frame"
      readonly origin: Point
    }
  | {
      readonly kind: "createLinear"
      readonly elementId: string
      readonly tool: "arrow" | "line"
      readonly origin: Point
      readonly startTargetId: string | null
    }
  | {
      readonly kind: "freedraw"
      readonly elementId: string
      readonly origin: Point
    }
  | {
      readonly kind: "erase"
      readonly markedIds: Set<string>
      readonly trail: Point[]
    }

const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z * 1000) / 1000))

const toolCursor = (tool: ToolType, spaceHeld: boolean, panning: boolean): string => {
  if (panning) return "grabbing"
  if (spaceHeld || tool === "hand") return "grab"
  if (tool === "selection") return "default"
  if (tool === "text") return "text"
  if (tool === "eraser") return "crosshair"
  return "crosshair"
}

const isSameVersion = (left: BoardElement, right: BoardElement) =>
  left.version === right.version && left.versionNonce === right.versionNonce

const VERSION_FIELDS: ReadonlySet<string> = new Set(["version", "versionNonce", "updated"])

const hasSameContent = (left: BoardElement, right: BoardElement) => {
  const other = new Map(Object.entries(right))
  const entries = Object.entries(left)
  return (
    entries.length === other.size &&
    entries.every(([key, value]) => VERSION_FIELDS.has(key) || (other.has(key) && other.get(key) === value))
  )
}

export class WhiteboardController {
  private elements: readonly BoardElement[]
  private files: BinaryFiles
  private appState: CanvasAppState
  private past: HistoryEntry[] = []
  private future: HistoryEntry[] = []
  private clipboard: readonly BoardElement[] = []
  private interaction: Interaction = { kind: "none" }
  private overlays: RenderOverlays = {}
  private spaceHeld = false
  private hoverCursor = "default"
  private animFrame: number | null = null
  private listeners = new Set<() => void>()
  private renderListeners = new Set<() => void>()
  private onChange?: (elements: readonly BoardElement[], appState: CanvasAppState, files: BinaryFiles) => void
  private onRequestImage?: () => void
  private cachedSnapshot: ControllerSnapshot

  constructor(options: {
    readonly elements: readonly BoardElement[]
    readonly files: BinaryFiles
    readonly theme: "light" | "dark"
    readonly onChange?: (elements: readonly BoardElement[], appState: CanvasAppState, files: BinaryFiles) => void
    readonly onRequestImage?: () => void
  }) {
    this.elements = options.elements
    this.files = options.files
    this.onChange = options.onChange
    this.onRequestImage = options.onRequestImage
    this.appState = {
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
      width: 0,
      height: 0,
      selectedElementIds: {},
      activeTool: "selection",
      toolLocked: false,
      gridEnabled: false,
      gridSize: 20,
      theme: options.theme,
      editingTextId: null,
      defaults: { ...DEFAULT_STYLE },
    }
    this.cachedSnapshot = this.buildSnapshot()
  }

  private buildSnapshot(): ControllerSnapshot {
    return {
      elements: this.elements,
      files: this.files,
      appState: this.appState,
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
      hasClipboard: this.clipboard.length > 0,
      cursor: this.computeCursor(),
    }
  }

  private computeCursor(): string {
    const base = toolCursor(this.appState.activeTool, this.spaceHeld, this.interaction.kind === "pan")
    if (this.appState.activeTool === "selection" && !this.spaceHeld && this.interaction.kind === "none") {
      return this.hoverCursor
    }
    return base
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly subscribeRender = (listener: () => void) => {
    this.renderListeners.add(listener)
    return () => {
      this.renderListeners.delete(listener)
    }
  }

  readonly getSnapshot = (): ControllerSnapshot => this.cachedSnapshot

  readonly getOverlays = (): RenderOverlays => this.overlays

  private notifyRender() {
    for (const listener of this.renderListeners) listener()
  }

  private emit(notifyChange = true) {
    this.cachedSnapshot = this.buildSnapshot()
    for (const listener of this.listeners) listener()
    this.notifyRender()
    if (notifyChange) {
      this.onChange?.(this.elements, this.appState, this.files)
    }
  }

  private pushHistory() {
    this.past = [...this.past.slice(-(MAX_HISTORY - 1)), { elements: this.elements }]
    this.future = []
  }

  private rebaseHistory(incoming: readonly BoardElement[]) {
    const current = new Map(this.elements.map((el) => [el.id, el]))
    const next = new Map(incoming.map((el) => [el.id, el]))
    const added = incoming.filter((el) => !current.has(el.id))
    const rebase = (entry: HistoryEntry): HistoryEntry => {
      const known = new Set(entry.elements.map((el) => el.id))
      const kept = entry.elements.flatMap((el) => {
        const now = current.get(el.id)
        const theirs = next.get(el.id)
        if (theirs === undefined) return now === undefined ? [el] : []
        return now === undefined || !isSameVersion(now, theirs) || isSameVersion(el, theirs) ? [theirs] : [el]
      })
      return { elements: [...kept, ...added.filter((el) => !known.has(el.id))] }
    }
    this.past = this.past.map(rebase)
    this.future = this.future.map(rebase)
  }

  private restoreElements(target: readonly BoardElement[]) {
    const current = new Map(this.elements.map((el) => [el.id, el]))
    const restored = target.map((el) => {
      const now = current.get(el.id)
      current.delete(el.id)
      if (now === undefined) return bumpElement(el)
      return hasSameContent(now, el) ? now : bumpElement({ ...el, version: Math.max(el.version, now.version) })
    })
    const undone = [...current.values()].map((el) => (el.isDeleted ? el : bumpElement(el, { isDeleted: true })))
    this.elements = [...restored, ...undone]
  }

  private cancelAnimation() {
    if (this.animFrame !== null) {
      cancelAnimationFrame(this.animFrame)
      this.animFrame = null
    }
  }

  destroy() {
    this.cancelAnimation()
    this.listeners.clear()
    this.renderListeners.clear()
  }

  setCallbacks(callbacks: {
    readonly onChange?: (elements: readonly BoardElement[], appState: CanvasAppState, files: BinaryFiles) => void
    readonly onRequestImage?: () => void
  }) {
    this.onChange = callbacks.onChange
    this.onRequestImage = callbacks.onRequestImage
  }

  setImageRequester(onRequestImage: () => void) {
    this.onRequestImage = onRequestImage
  }

  setChangeHandler(
    onChange: (elements: readonly BoardElement[], appState: CanvasAppState, files: BinaryFiles) => void,
  ) {
    this.onChange = onChange
  }

  setTheme(theme: "light" | "dark") {
    if (this.appState.theme === theme) return
    this.appState = { ...this.appState, theme }
    this.emit(false)
  }

  setViewportSize(width: number, height: number) {
    const w = Math.max(0, Math.round(width))
    const h = Math.max(0, Math.round(height))
    if (this.appState.width === w && this.appState.height === h) return
    this.appState = { ...this.appState, width: w, height: h }
    this.emit(true)
  }

  getApi(): WhiteboardApi {
    return {
      getSceneElements: () => this.elements.filter((el) => !el.isDeleted),
      getSceneElementsIncludingDeleted: () => this.elements,
      getFiles: () => this.files,
      getAppState: () => this.appState,
      updateScene: ({ elements, appState, recordHistory }) => {
        if (recordHistory) this.pushHistory()
        else if (elements !== undefined) this.rebaseHistory(elements)
        if (elements !== undefined) this.elements = elements
        if (appState !== undefined) this.appState = { ...this.appState, ...appState }
        this.emit(true)
      },
      addFiles: (incoming) => {
        if (incoming.length === 0) return
        const next: Record<string, BinaryFileData> = { ...this.files }
        let changed = false
        for (const file of incoming) {
          if (next[file.id]?.dataURL !== file.dataURL) {
            next[file.id] = file
            changed = true
          }
        }
        if (changed) {
          this.files = next
          this.emit(true)
        }
      },
      scrollToContent: (targets, options) => this.scrollToContent(targets, options),
    }
  }

  scrollToContent(targets?: readonly BoardElement[], options?: ScrollToContentOptions) {
    this.cancelAnimation()
    const list = (targets && targets.length > 0 ? targets : this.elements).filter((el) => !el.isDeleted)
    if (list.length === 0) return
    const width = this.appState.width
    const height = this.appState.height
    if (width <= 0 || height <= 0) return
    const bounds = getCommonBounds(list)
    if (bounds === null) return

    const fit = options?.fitToViewport ?? true
    const factor = options?.viewportZoomFactor ?? 0.85
    const maxZoom = options?.maxZoom ?? 1
    let targetZoom = this.appState.zoom.value
    if (fit) {
      const zx = bounds.width > 0 ? (width * factor) / bounds.width : maxZoom
      const zy = bounds.height > 0 ? (height * factor) / bounds.height : maxZoom
      targetZoom = clampZoom(Math.min(maxZoom, zx, zy))
    }
    const cx = bounds.x + bounds.width / 2
    const cy = bounds.y + bounds.height / 2
    const targetScrollX = width / (2 * targetZoom) - cx
    const targetScrollY = height / (2 * targetZoom) - cy

    if (!options?.animate) {
      this.appState = {
        ...this.appState,
        scrollX: targetScrollX,
        scrollY: targetScrollY,
        zoom: { value: targetZoom },
      }
      this.emit(true)
      return
    }

    const startScrollX = this.appState.scrollX
    const startScrollY = this.appState.scrollY
    const startZoom = this.appState.zoom.value
    const duration = 220
    const startTime = performance.now()

    const step = (now: number) => {
      const raw = Math.min(1, (now - startTime) / duration)
      const t = 1 - (1 - raw) ** 3
      this.appState = {
        ...this.appState,
        scrollX: startScrollX + (targetScrollX - startScrollX) * t,
        scrollY: startScrollY + (targetScrollY - startScrollY) * t,
        zoom: { value: startZoom + (targetZoom - startZoom) * t },
      }
      this.emit(true)
      if (raw < 1) {
        this.animFrame = requestAnimationFrame(step)
      } else {
        this.animFrame = null
      }
    }
    this.animFrame = requestAnimationFrame(step)
  }

  setTool(tool: ToolType) {
    if (tool === "image") {
      this.onRequestImage?.()
      return
    }
    this.commitTextEdit()
    this.appState = {
      ...this.appState,
      activeTool: tool,
      ...(tool !== "selection" ? { selectedElementIds: {} } : {}),
    }
    this.emit(true)
  }

  toggleToolLock() {
    this.appState = { ...this.appState, toolLocked: !this.appState.toolLocked }
    this.emit(false)
  }

  toggleGrid() {
    this.appState = { ...this.appState, gridEnabled: !this.appState.gridEnabled }
    this.emit(false)
  }

  zoomBy(factor: number, anchorScreen?: Point) {
    this.cancelAnimation()
    const oldZoom = this.appState.zoom.value
    const nextZoom = clampZoom(oldZoom * factor)
    if (nextZoom === oldZoom) return
    const ax = anchorScreen ? anchorScreen[0] : this.appState.width / 2
    const ay = anchorScreen ? anchorScreen[1] : this.appState.height / 2
    const worldX = ax / oldZoom - this.appState.scrollX
    const worldY = ay / oldZoom - this.appState.scrollY
    this.appState = {
      ...this.appState,
      zoom: { value: nextZoom },
      scrollX: ax / nextZoom - worldX,
      scrollY: ay / nextZoom - worldY,
    }
    this.emit(true)
  }

  resetZoom() {
    this.cancelAnimation()
    const oldZoom = this.appState.zoom.value
    const cx = this.appState.width / 2
    const cy = this.appState.height / 2
    const worldX = cx / oldZoom - this.appState.scrollX
    const worldY = cy / oldZoom - this.appState.scrollY
    this.appState = {
      ...this.appState,
      zoom: { value: 1 },
      scrollX: cx - worldX,
      scrollY: cy - worldY,
    }
    this.emit(true)
  }

  panBy(dxScreen: number, dyScreen: number) {
    this.cancelAnimation()
    const zoom = this.appState.zoom.value
    this.appState = {
      ...this.appState,
      scrollX: this.appState.scrollX + dxScreen / zoom,
      scrollY: this.appState.scrollY + dyScreen / zoom,
    }
    this.emit(true)
  }

  undo() {
    if (this.past.length === 0) return
    this.commitTextEdit()
    const previous = this.past.at(-1)!
    this.past = this.past.slice(0, -1)
    this.future = [{ elements: this.elements }, ...this.future.slice(0, MAX_HISTORY - 1)]
    this.restoreElements(previous.elements)
    this.pruneSelection()
    this.emit(true)
  }

  redo() {
    if (this.future.length === 0) return
    this.commitTextEdit()
    const next = this.future[0]!
    this.future = this.future.slice(1)
    this.past = [...this.past.slice(-(MAX_HISTORY - 1)), { elements: this.elements }]
    this.restoreElements(next.elements)
    this.pruneSelection()
    this.emit(true)
  }

  private pruneSelection() {
    const liveIds = new Set(this.elements.filter((el) => !el.isDeleted).map((el) => el.id))
    const next: Record<string, true> = {}
    for (const id of Object.keys(this.appState.selectedElementIds)) {
      if (liveIds.has(id)) next[id] = true
    }
    this.appState = { ...this.appState, selectedElementIds: next }
  }

  getSelectedElements(): BoardElement[] {
    return this.elements.filter((el) => !el.isDeleted && this.appState.selectedElementIds[el.id] === true)
  }

  selectAll() {
    const next: Record<string, true> = {}
    for (const el of this.elements) {
      if (el.isDeleted) continue
      if (el.type === "text" && el.containerId !== null) continue
      next[el.id] = true
    }
    this.appState = { ...this.appState, selectedElementIds: next }
    this.emit(true)
  }

  clearSelection() {
    if (Object.keys(this.appState.selectedElementIds).length === 0) return
    this.appState = { ...this.appState, selectedElementIds: {} }
    this.emit(true)
  }

  private syncBoundElements(elements: readonly BoardElement[], changedIds: ReadonlySet<string>): BoardElement[] {
    if (changedIds.size === 0) return [...elements]
    const byId = new Map(elements.map((el) => [el.id, el]))
    const updatedArrows = new Set<string>()
    let next = elements.map((el) => {
      if (el.isDeleted) return el
      if (
        el.type === "arrow" &&
        ((el.startBinding && changedIds.has(el.startBinding.elementId)) ||
          (el.endBinding && changedIds.has(el.endBinding.elementId)))
      ) {
        const updated = updateBoundArrowGeometry(el, byId)
        if (updated !== el) {
          updatedArrows.add(el.id)
          return bumpElement(updated)
        }
      }
      return el
    })
    const nextById = new Map(next.map((el) => [el.id, el]))
    next = next.map((el) => {
      if (el.isDeleted || el.type !== "text" || el.containerId === null) return el
      if (!changedIds.has(el.containerId) && !updatedArrows.has(el.containerId)) return el
      const container = nextById.get(el.containerId)
      if (container === undefined || container.isDeleted) return el
      const maxWidth = isLinearElement(container)
        ? 240
        : Math.max(24, getElementLocalBox(container).width - LABEL_PADDING)
      const measured = measureTextBlock(el.text, el.fontSize, el.fontFamily, el.lineHeight, maxWidth)
      const resized: TextElement = { ...el, width: measured.width, height: measured.height }
      return bumpElement(positionBoundText(resized, container))
    })
    return linkBoundArrows(next)
  }

  updateStyle(patch: Partial<ElementStyleDefaults>) {
    const defaults = { ...this.appState.defaults, ...patch }
    this.appState = { ...this.appState, defaults }
    const selectedIds = new Set(Object.keys(this.appState.selectedElementIds))
    if (selectedIds.size === 0) {
      this.emit(false)
      return
    }
    this.pushHistory()
    const changedIds = new Set<string>()
    const next = this.elements.map((el) => {
      if (el.isDeleted || el.locked) return el
      const isSelected = selectedIds.has(el.id)
      const isBoundLabelOfSelected = el.type === "text" && el.containerId !== null && selectedIds.has(el.containerId)
      if (!isSelected && !isBoundLabelOfSelected) return el

      let updated: BoardElement = el
      if (isSelected) {
        if (patch.strokeColor !== undefined) updated = { ...updated, strokeColor: patch.strokeColor }
        if (patch.backgroundColor !== undefined) updated = { ...updated, backgroundColor: patch.backgroundColor }
        if (patch.fillStyle !== undefined) updated = { ...updated, fillStyle: patch.fillStyle }
        if (patch.strokeWidth !== undefined) updated = { ...updated, strokeWidth: patch.strokeWidth }
        if (patch.strokeStyle !== undefined) updated = { ...updated, strokeStyle: patch.strokeStyle }
        if (patch.roughness !== undefined) updated = { ...updated, roughness: patch.roughness }
        if (patch.opacity !== undefined) updated = { ...updated, opacity: patch.opacity }
        if (patch.rounded !== undefined && (updated.type === "rectangle" || updated.type === "diamond")) {
          updated = { ...updated, roundness: patch.rounded ? { type: 3 } : null }
        }
        if (updated.type === "arrow") {
          if (patch.startArrowhead !== undefined) updated = { ...updated, startArrowhead: patch.startArrowhead }
          if (patch.endArrowhead !== undefined) updated = { ...updated, endArrowhead: patch.endArrowhead }
          if (patch.arrowRouting !== undefined) {
            const abs = getLinearAbsolutePoints(updated)
            const first = abs[0]!
            const last = abs.at(-1)!
            if (patch.arrowRouting === "elbow") {
              const elbowPts = computeElbowPoints(first, last)
              const rel: Point[] = elbowPts.map(([px, py]): Point => [px - first[0], py - first[1]])
              updated = normalizeLinearPoints({ ...updated, elbowed: true, roundness: null, points: rel })
            } else if (patch.arrowRouting === "curved") {
              const mid: Point = [
                (first[0] + last[0]) / 2,
                (first[1] + last[1]) / 2 - Math.min(48, Math.hypot(last[0] - first[0], last[1] - first[1]) * 0.2),
              ]
              const pts: readonly Point[] =
                abs.length >= 3
                  ? updated.points
                  : [
                      [0, 0],
                      [mid[0] - first[0], mid[1] - first[1]],
                      [last[0] - first[0], last[1] - first[1]],
                    ]
              updated = normalizeLinearPoints({ ...updated, elbowed: false, roundness: { type: 2 }, points: pts })
            } else {
              const pts: Point[] = [
                [0, 0],
                [last[0] - first[0], last[1] - first[1]],
              ]
              updated = normalizeLinearPoints({ ...updated, elbowed: false, roundness: null, points: pts })
            }
          }
        }
      }

      if (updated.type === "text" && (isSelected || isBoundLabelOfSelected)) {
        let textChanged = false
        let nextText: TextElement = updated
        if (patch.fontFamily !== undefined) {
          nextText = { ...nextText, fontFamily: patch.fontFamily }
          textChanged = true
        }
        if (patch.fontSize !== undefined) {
          nextText = { ...nextText, fontSize: patch.fontSize }
          textChanged = true
        }
        if (patch.textAlign !== undefined) {
          nextText = { ...nextText, textAlign: patch.textAlign }
          textChanged = true
        }
        if (patch.strokeColor !== undefined && isBoundLabelOfSelected) {
          nextText = { ...nextText, strokeColor: patch.strokeColor }
          textChanged = true
        }
        if (textChanged) {
          const measured = measureTextBlock(nextText.text, nextText.fontSize, nextText.fontFamily, nextText.lineHeight)
          updated = { ...nextText, width: measured.width, height: measured.height }
        }
      }

      if (updated !== el) {
        changedIds.add(el.id)
        return bumpElement(updated)
      }
      return el
    })
    this.elements = this.syncBoundElements(next, changedIds)
    this.emit(true)
  }

  deleteSelected() {
    const selectedIds = new Set(Object.keys(this.appState.selectedElementIds))
    if (selectedIds.size === 0) return
    const toDelete = new Set<string>()
    for (const el of this.elements) {
      if (el.isDeleted || el.locked) continue
      if (selectedIds.has(el.id)) toDelete.add(el.id)
      if (el.type === "text" && el.containerId !== null && selectedIds.has(el.containerId)) {
        toDelete.add(el.id)
      }
    }
    if (toDelete.size === 0) return
    this.pushHistory()
    this.elements = this.elements.map((el) => {
      if (toDelete.has(el.id)) return bumpElement(el, { isDeleted: true })
      if ((el.type === "arrow" || el.type === "line") && !el.isDeleted) {
        const dropStart = el.startBinding !== null && toDelete.has(el.startBinding.elementId)
        const dropEnd = el.endBinding !== null && toDelete.has(el.endBinding.elementId)
        if (dropStart || dropEnd) {
          return bumpElement(el, {
            startBinding: dropStart ? null : el.startBinding,
            endBinding: dropEnd ? null : el.endBinding,
          })
        }
      }
      if (el.boundElements !== null) {
        const remaining = el.boundElements.filter((ref) => !toDelete.has(ref.id))
        if (remaining.length !== el.boundElements.length) {
          return bumpElement(el, { boundElements: remaining.length === 0 ? null : remaining })
        }
      }
      return el
    })
    this.appState = { ...this.appState, selectedElementIds: {} }
    this.emit(true)
  }

  nudgeSelected(dx: number, dy: number) {
    const selectedIds = new Set(Object.keys(this.appState.selectedElementIds))
    if (selectedIds.size === 0) return
    const movingIds = this.collectMovingIds(selectedIds)
    if (movingIds.size === 0) return
    this.pushHistory()
    const next = this.elements.map((el) => {
      if (el.isDeleted || !movingIds.has(el.id)) return el
      return bumpElement(el, { x: el.x + dx, y: el.y + dy })
    })
    this.elements = this.syncBoundElements(next, movingIds)
    this.emit(true)
  }

  private collectMovingIds(selectedIds: ReadonlySet<string>): Set<string> {
    const moving = new Set<string>()
    for (const el of this.elements) {
      if (el.isDeleted || el.locked) continue
      if (selectedIds.has(el.id)) moving.add(el.id)
    }
    for (const el of this.elements) {
      if (el.isDeleted || el.locked) continue
      if (el.frameId !== null && moving.has(el.frameId)) moving.add(el.id)
      if (el.type === "text" && el.containerId !== null && moving.has(el.containerId)) moving.add(el.id)
    }
    return moving
  }

  copySelected() {
    const selectedIds = new Set(Object.keys(this.appState.selectedElementIds))
    if (selectedIds.size === 0) return
    const included = this.collectMovingIds(selectedIds)
    this.clipboard = this.elements.filter((el) => !el.isDeleted && included.has(el.id))
    this.emit(false)
  }

  cutSelected() {
    this.copySelected()
    this.deleteSelected()
  }

  paste(offset = 24) {
    if (this.clipboard.length === 0) return
    this.cloneAndInsert(this.clipboard, offset, offset)
  }

  duplicateSelected() {
    const selectedIds = new Set(Object.keys(this.appState.selectedElementIds))
    if (selectedIds.size === 0) return
    const included = this.collectMovingIds(selectedIds)
    const source = this.elements.filter((el) => !el.isDeleted && included.has(el.id))
    if (source.length === 0) return
    this.cloneAndInsert(source, 24, 24)
  }

  private cloneAndInsert(source: readonly BoardElement[], dx: number, dy: number) {
    this.pushHistory()
    const idMap = new Map<string, string>()
    const groupMap = new Map<string, string>()
    for (const el of source) {
      idMap.set(el.id, createElementId())
      for (const gid of el.groupIds) {
        if (!groupMap.has(gid)) groupMap.set(gid, createElementId())
      }
    }
    const clones: BoardElement[] = source
      .map((el) => {
        const id =
          el.type === "text" && el.containerId !== null && idMap.has(el.containerId)
            ? labelId(idMap.get(el.containerId)!)
            : idMap.get(el.id)!
        idMap.set(el.id, id)
        return el
      })
      .map((el): BoardElement => {
        const id = idMap.get(el.id)!
        const groupIds = el.groupIds.map((gid) => groupMap.get(gid) ?? gid)
        const frameId = el.frameId !== null ? (idMap.get(el.frameId) ?? el.frameId) : null
        const boundElements =
          el.boundElements === null
            ? null
            : el.boundElements.filter((ref) => idMap.has(ref.id)).map((ref) => ({ ...ref, id: idMap.get(ref.id)! }))
        const base = {
          ...el,
          id,
          x: el.x + dx,
          y: el.y + dy,
          seed: createSeed(),
          version: 1,
          versionNonce: createVersionNonce(),
          updated: Date.now(),
          locked: false,
          groupIds,
          frameId,
          boundElements: boundElements !== null && boundElements.length > 0 ? boundElements : null,
        }
        if (base.type === "text" && base.containerId !== null) {
          return { ...base, containerId: idMap.get(base.containerId) ?? null }
        }
        if (base.type === "arrow" || base.type === "line") {
          return {
            ...base,
            startBinding:
              base.startBinding !== null && idMap.has(base.startBinding.elementId)
                ? { ...base.startBinding, elementId: idMap.get(base.startBinding.elementId)! }
                : null,
            endBinding:
              base.endBinding !== null && idMap.has(base.endBinding.elementId)
                ? { ...base.endBinding, elementId: idMap.get(base.endBinding.elementId)! }
                : null,
          }
        }
        return base
      })

    const nextSelected: Record<string, true> = {}
    for (const clone of clones) {
      if (!(clone.type === "text" && clone.containerId !== null)) {
        nextSelected[clone.id] = true
      }
    }
    this.elements = linkBoundArrows([...this.elements, ...clones])
    this.appState = { ...this.appState, selectedElementIds: nextSelected }
    this.emit(true)
  }

  groupSelected() {
    const selected = this.getSelectedElements().filter((el) => !el.locked)
    if (selected.length < 2) return
    this.pushHistory()
    const groupId = createElementId()
    const ids = new Set(selected.map((el) => el.id))
    this.elements = this.elements.map((el) => {
      if (el.isDeleted) return el
      if (ids.has(el.id) || (el.type === "text" && el.containerId !== null && ids.has(el.containerId))) {
        return bumpElement(el, { groupIds: [...el.groupIds, groupId] })
      }
      return el
    })
    this.emit(true)
  }

  ungroupSelected() {
    const selected = this.getSelectedElements().filter((el) => !el.locked)
    const groupsToRemove = new Set<string>()
    for (const el of selected) {
      const outermost = el.groupIds.at(-1)
      if (outermost !== undefined) groupsToRemove.add(outermost)
    }
    if (groupsToRemove.size === 0) return
    this.pushHistory()
    this.elements = this.elements.map((el) => {
      if (el.isDeleted) return el
      const nextGroups = el.groupIds.filter((gid) => !groupsToRemove.has(gid))
      if (nextGroups.length === el.groupIds.length) return el
      return bumpElement(el, { groupIds: nextGroups })
    })
    this.emit(true)
  }

  toggleLockSelected() {
    const selected = this.getSelectedElements()
    if (selected.length === 0) return
    const anyUnlocked = selected.some((el) => !el.locked)
    const ids = new Set(selected.map((el) => el.id))
    this.pushHistory()
    this.elements = this.elements.map((el) => {
      if (el.isDeleted) return el
      if (ids.has(el.id) || (el.type === "text" && el.containerId !== null && ids.has(el.containerId))) {
        return bumpElement(el, { locked: anyUnlocked })
      }
      return el
    })
    this.emit(true)
  }

  reorderSelected(direction: LayerDirection) {
    const ids = new Set(Object.keys(this.appState.selectedElementIds))
    if (ids.size === 0) return
    this.pushHistory()
    const next = reorderElements(this.elements, ids, direction)
    this.elements = next.map((el, index) => (el === this.elements[index] ? el : bumpElement(el)))
    this.emit(true)
  }

  alignSelected(mode: AlignMode) {
    const targets = this.getSelectedElements().filter((el) => !el.locked)
    const deltas = alignElementDeltas(targets, mode)
    if (deltas.size === 0) return
    this.pushHistory()
    const moved = new Set(deltas.keys())
    const next = this.elements.map((el) => {
      const delta = deltas.get(el.id)
      if (delta === undefined) return el
      return bumpElement(el, { x: el.x + delta.dx, y: el.y + delta.dy })
    })
    this.elements = this.syncBoundElements(next, moved)
    this.emit(true)
  }

  distributeSelected(axis: DistributeAxis) {
    const targets = this.getSelectedElements().filter((el) => !el.locked)
    const deltas = distributeElementDeltas(targets, axis)
    if (deltas.size === 0) return
    this.pushHistory()
    const moved = new Set(deltas.keys())
    const next = this.elements.map((el) => {
      const delta = deltas.get(el.id)
      if (delta === undefined) return el
      return bumpElement(el, { x: el.x + delta.dx, y: el.y + delta.dy })
    })
    this.elements = this.syncBoundElements(next, moved)
    this.emit(true)
  }

  insertImage(dataURL: string, mimeType: string, naturalWidth: number, naturalHeight: number, atPoint?: Point) {
    this.pushHistory()
    const fileId = createElementId()
    const maxDim = 480
    const scale = Math.min(1, maxDim / Math.max(naturalWidth, naturalHeight, 1))
    const width = Math.max(24, Math.round(naturalWidth * scale))
    const height = Math.max(24, Math.round(naturalHeight * scale))
    const cx = atPoint ? atPoint[0] : -this.appState.scrollX + this.appState.width / (2 * this.appState.zoom.value)
    const cy = atPoint ? atPoint[1] : -this.appState.scrollY + this.appState.height / (2 * this.appState.zoom.value)
    const file: BinaryFileData = {
      id: fileId,
      mimeType,
      dataURL,
      created: Date.now(),
    }
    const element: ImageElement = {
      id: createElementId(),
      type: "image",
      x: Math.round(cx - width / 2),
      y: Math.round(cy - height / 2),
      width,
      height,
      angle: 0,
      strokeColor: "transparent",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 0,
      strokeStyle: "solid",
      roughness: 0,
      opacity: 100,
      roundness: null,
      seed: createSeed(),
      version: 1,
      versionNonce: createVersionNonce(),
      index: null,
      isDeleted: false,
      groupIds: [],
      frameId: null,
      boundElements: null,
      updated: Date.now(),
      link: null,
      locked: false,
      fileId,
      status: "saved",
      scale: [1, 1],
    }
    this.files = { ...this.files, [fileId]: file }
    this.elements = [...this.elements, element]
    this.appState = {
      ...this.appState,
      activeTool: "selection",
      selectedElementIds: { [element.id]: true },
    }
    this.emit(true)
  }

  insertTextAt(point: Point, initialText = "") {
    this.pushHistory()
    const d = this.appState.defaults
    const measured = measureTextBlock(initialText || " ", d.fontSize, d.fontFamily)
    const element: TextElement = {
      id: createElementId(),
      type: "text",
      x: snapToGrid(point[0], this.appState.gridSize, this.appState.gridEnabled),
      y: snapToGrid(point[1], this.appState.gridSize, this.appState.gridEnabled),
      width: measured.width,
      height: measured.height,
      angle: 0,
      strokeColor: d.strokeColor,
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 0,
      opacity: d.opacity,
      roundness: null,
      seed: createSeed(),
      version: 1,
      versionNonce: createVersionNonce(),
      index: null,
      isDeleted: false,
      groupIds: [],
      frameId: null,
      boundElements: null,
      updated: Date.now(),
      link: null,
      locked: false,
      text: initialText,
      originalText: initialText,
      fontSize: d.fontSize,
      fontFamily: d.fontFamily,
      textAlign: d.textAlign,
      verticalAlign: "top",
      lineHeight: 1.25,
      containerId: null,
      autoResize: true,
    }
    this.elements = [...this.elements, element]
    this.appState = {
      ...this.appState,
      activeTool: this.appState.toolLocked ? this.appState.activeTool : "selection",
      selectedElementIds: { [element.id]: true },
      editingTextId: initialText === "" ? element.id : null,
    }
    this.emit(true)
    return element.id
  }

  startEditingElementLabel(target: BoardElement) {
    if (target.locked) return
    if (target.type === "text") {
      this.appState = { ...this.appState, editingTextId: target.id, selectedElementIds: { [target.id]: true } }
      this.emit(false)
      return
    }
    if (target.type === "frame") {
      this.appState = { ...this.appState, editingTextId: target.id, selectedElementIds: { [target.id]: true } }
      this.emit(false)
      return
    }
    if (!isShapeElement(target) && !isLinearElement(target)) return

    const existing = this.elements.find(
      (el): el is TextElement => !el.isDeleted && el.type === "text" && el.containerId === target.id,
    )
    if (existing !== undefined) {
      this.appState = { ...this.appState, editingTextId: existing.id, selectedElementIds: { [target.id]: true } }
      this.emit(false)
      return
    }

    this.pushHistory()
    const d = this.appState.defaults
    const id = labelId(target.id)
    const measured = measureTextBlock(" ", d.fontSize, d.fontFamily)
    const created: TextElement = positionBoundText(
      {
        id,
        type: "text",
        x: target.x,
        y: target.y,
        width: measured.width,
        height: measured.height,
        angle: isLinearElement(target) ? 0 : target.angle,
        strokeColor: target.strokeColor,
        backgroundColor: "transparent",
        fillStyle: "solid",
        strokeWidth: 2,
        strokeStyle: "solid",
        roughness: 0,
        opacity: target.opacity,
        roundness: null,
        seed: createSeed(),
        version: 1,
        versionNonce: createVersionNonce(),
        index: null,
        isDeleted: false,
        groupIds: target.groupIds,
        frameId: target.frameId,
        boundElements: null,
        updated: Date.now(),
        link: null,
        locked: false,
        text: "",
        originalText: "",
        fontSize: d.fontSize,
        fontFamily: d.fontFamily,
        textAlign: "center",
        verticalAlign: "middle",
        lineHeight: 1.25,
        containerId: target.id,
        autoResize: true,
      },
      target,
    )
    const nextElements = this.elements.map((el) => {
      if (el.id !== target.id) return el
      const bound = el.boundElements ?? []
      return bumpElement(el, { boundElements: [...bound, { id, type: "text" }] })
    })
    this.elements = [...nextElements, created]
    this.appState = {
      ...this.appState,
      editingTextId: id,
      selectedElementIds: { [target.id]: true },
    }
    this.emit(true)
  }

  updateEditingText(value: string) {
    const id = this.appState.editingTextId
    if (id === null) return
    const target = this.elements.find((el) => el.id === id)
    if (target === undefined) return
    if (target.type === "frame") {
      this.elements = this.elements.map((el) => (el.id === id ? bumpElement(el as FrameElement, { name: value }) : el))
      this.emit(true)
      return
    }
    if (target.type !== "text") return
    const container = target.containerId !== null ? this.elements.find((el) => el.id === target.containerId) : undefined
    const maxWidth =
      container !== undefined && !isLinearElement(container)
        ? Math.max(24, getElementLocalBox(container).width - LABEL_PADDING)
        : container !== undefined
          ? 240
          : undefined
    const measured = measureTextBlock(value || " ", target.fontSize, target.fontFamily, target.lineHeight, maxWidth)
    const resized: TextElement = {
      ...target,
      text: value,
      originalText: value,
      width: measured.width,
      height: measured.height,
    }
    const positioned = container !== undefined ? positionBoundText(resized, container) : resized
    this.elements = this.elements.map((el) => (el.id === id ? bumpElement(positioned) : el))
    this.emit(true)
  }

  commitTextEdit() {
    const id = this.appState.editingTextId
    if (id === null) return
    const target = this.elements.find((el) => el.id === id)
    if (target !== undefined && target.type === "text" && target.text.trim() === "") {
      this.elements = this.elements
        .filter((el) => el.id !== id)
        .map((el) => {
          if (target.containerId === el.id && el.boundElements !== null) {
            const remaining = el.boundElements.filter((ref) => ref.id !== id)
            return bumpElement(el, { boundElements: remaining.length === 0 ? null : remaining })
          }
          return el
        })
      const nextSelected = { ...this.appState.selectedElementIds }
      delete nextSelected[id]
      this.appState = { ...this.appState, editingTextId: null, selectedElementIds: nextSelected }
      this.emit(true)
      return
    }
    this.appState = { ...this.appState, editingTextId: null }
    this.emit(true)
  }

  handlePointerDown(
    scenePoint: Point,
    event: {
      readonly clientX: number
      readonly clientY: number
      readonly button: number
      readonly shiftKey: boolean
      readonly altKey: boolean
      readonly pressure: number
    },
  ) {
    this.cancelAnimation()
    if (this.appState.editingTextId !== null) {
      this.commitTextEdit()
    }

    if (event.button === 1 || this.spaceHeld || this.appState.activeTool === "hand") {
      this.interaction = {
        kind: "pan",
        startClientX: event.clientX,
        startClientY: event.clientY,
        startScrollX: this.appState.scrollX,
        startScrollY: this.appState.scrollY,
      }
      this.emit(false)
      return
    }

    if (event.button !== 0) return

    const tool = this.appState.activeTool
    const zoom = this.appState.zoom.value

    if (tool === "eraser") {
      const hit = hitTestElements(scenePoint, this.elements, zoom)
      const marked = new Set<string>()
      if (hit !== null && !hit.locked) marked.add(hit.id)
      this.interaction = { kind: "erase", markedIds: marked, trail: [scenePoint] }
      this.overlays = { erasingIds: marked, eraserTrail: [scenePoint] }
      this.notifyRender()
      return
    }

    if (tool === "text") {
      this.insertTextAt(scenePoint)
      return
    }

    if (tool === "rectangle" || tool === "diamond" || tool === "ellipse" || tool === "frame") {
      this.pushHistory()
      const sx = snapToGrid(scenePoint[0], this.appState.gridSize, this.appState.gridEnabled)
      const sy = snapToGrid(scenePoint[1], this.appState.gridSize, this.appState.gridEnabled)
      const d = this.appState.defaults
      const id = createElementId()
      const common = {
        id,
        x: sx,
        y: sy,
        width: 0,
        height: 0,
        angle: 0,
        strokeColor: d.strokeColor,
        backgroundColor: d.backgroundColor,
        fillStyle: d.fillStyle,
        strokeWidth: d.strokeWidth,
        strokeStyle: d.strokeStyle,
        roughness: d.roughness,
        opacity: d.opacity,
        roundness: tool === "ellipse" || tool === "frame" ? null : d.rounded ? { type: 3 } : null,
        seed: createSeed(),
        version: 1,
        versionNonce: createVersionNonce(),
        index: null,
        isDeleted: false,
        groupIds: [],
        frameId: null,
        boundElements: null,
        updated: Date.now(),
        link: null,
        locked: false,
      }
      const created: BoardElement =
        tool === "frame"
          ? {
              ...common,
              type: "frame",
              name: `Frame ${this.elements.filter((e) => !e.isDeleted && e.type === "frame").length + 1}`,
            }
          : { ...common, type: tool }
      this.elements = [...this.elements, created]
      this.interaction = { kind: "createShape", elementId: id, tool, origin: [sx, sy] }
      this.appState = { ...this.appState, selectedElementIds: { [id]: true } }
      this.emit(false)
      return
    }

    if (tool === "arrow" || tool === "line") {
      this.pushHistory()
      const d = this.appState.defaults
      const bindTarget = tool === "arrow" ? findBindableShape(scenePoint, this.elements, zoom) : null
      const startPt: Point =
        bindTarget !== null
          ? getShapeEdgePoint(bindTarget, scenePoint, 4)
          : [
              snapToGrid(scenePoint[0], this.appState.gridSize, this.appState.gridEnabled),
              snapToGrid(scenePoint[1], this.appState.gridSize, this.appState.gridEnabled),
            ]
      const id = createElementId()
      const common = {
        id,
        x: startPt[0],
        y: startPt[1],
        width: 0,
        height: 0,
        angle: 0,
        strokeColor: d.strokeColor,
        backgroundColor: "transparent",
        fillStyle: d.fillStyle,
        strokeWidth: d.strokeWidth,
        strokeStyle: d.strokeStyle,
        roughness: d.roughness,
        opacity: d.opacity,
        roundness:
          tool === "arrow" && d.arrowRouting === "curved"
            ? { type: 2 }
            : tool === "arrow" && d.arrowRouting === "elbow"
              ? null
              : null,
        seed: createSeed(),
        version: 1,
        versionNonce: createVersionNonce(),
        index: null,
        isDeleted: false,
        groupIds: [],
        frameId: null,
        boundElements: null,
        updated: Date.now(),
        link: null,
        locked: false,
        points: [
          [0, 0],
          [0, 0],
        ] as readonly Point[],
        startBinding: bindTarget !== null ? { elementId: bindTarget.id, focus: 0, gap: 4 } : null,
        endBinding: null,
        startArrowhead: tool === "arrow" ? d.startArrowhead : null,
        endArrowhead: tool === "arrow" ? d.endArrowhead : null,
      }
      const created: ArrowElement | LineElement =
        tool === "arrow"
          ? { ...common, type: "arrow", ...(d.arrowRouting === "elbow" ? { elbowed: true } : {}) }
          : { ...common, type: "line" }
      this.elements = linkBoundArrows([...this.elements, created])
      this.interaction = {
        kind: "createLinear",
        elementId: id,
        tool,
        origin: startPt,
        startTargetId: bindTarget?.id ?? null,
      }
      this.overlays = { bindingTargetId: bindTarget?.id ?? null }
      this.appState = { ...this.appState, selectedElementIds: { [id]: true } }
      this.emit(false)
      return
    }

    if (tool === "freedraw") {
      this.pushHistory()
      const d = this.appState.defaults
      const id = createElementId()
      const created: FreedrawElement = {
        id,
        type: "freedraw",
        x: scenePoint[0],
        y: scenePoint[1],
        width: 0,
        height: 0,
        angle: 0,
        strokeColor: d.strokeColor,
        backgroundColor: "transparent",
        fillStyle: "solid",
        strokeWidth: d.strokeWidth,
        strokeStyle: "solid",
        roughness: 0,
        opacity: d.opacity,
        roundness: null,
        seed: createSeed(),
        version: 1,
        versionNonce: createVersionNonce(),
        index: null,
        isDeleted: false,
        groupIds: [],
        frameId: null,
        boundElements: null,
        updated: Date.now(),
        link: null,
        locked: false,
        points: [[0, 0]],
        pressures: [event.pressure > 0 ? event.pressure : 0.5],
        simulatePressure: event.pressure === 0 || event.pressure === 0.5,
      }
      this.elements = [...this.elements, created]
      this.interaction = { kind: "freedraw", elementId: id, origin: scenePoint }
      this.emit(false)
      return
    }

    const selected = this.getSelectedElements()
    const unlockedSelected = selected.filter((el) => !el.locked)
    if (unlockedSelected.length > 0) {
      const hitHandle = hitTestHandle(scenePoint, unlockedSelected, zoom)
      if (hitHandle !== null) {
        if (hitHandle.id === "rotation" && unlockedSelected.length === 1) {
          const target = unlockedSelected[0]!
          const box = getElementLocalBox(target)
          const center: Point = [box.x + box.width / 2, box.y + box.height / 2]
          this.pushHistory()
          this.interaction = {
            kind: "rotate",
            elementId: target.id,
            center,
            startAngle: target.angle,
            startPointerAngle: Math.atan2(scenePoint[1] - center[1], scenePoint[0] - center[0]),
          }
          return
        }
        if (
          hitHandle.id.startsWith("point:") &&
          unlockedSelected.length === 1 &&
          isLinearElement(unlockedSelected[0]!)
        ) {
          const index = Number(hitHandle.id.slice(6))
          this.pushHistory()
          this.interaction = {
            kind: "dragPoint",
            elementId: unlockedSelected[0]!.id,
            pointIndex: index,
            startElement: unlockedSelected[0]!,
          }
          return
        }
        const resizeHandle = hitHandle.id
        if (
          resizeHandle === "nw" ||
          resizeHandle === "n" ||
          resizeHandle === "ne" ||
          resizeHandle === "e" ||
          resizeHandle === "se" ||
          resizeHandle === "s" ||
          resizeHandle === "sw" ||
          resizeHandle === "w"
        ) {
          const single = unlockedSelected.length === 1 ? unlockedSelected[0]! : null
          const startBounds = single ? getElementLocalBox(single) : getCommonBounds(unlockedSelected)
          if (startBounds !== null) {
            this.pushHistory()
            const targetIds = new Set(unlockedSelected.map((el) => el.id))
            const startElements = new Map(unlockedSelected.map((el) => [el.id, el]))
            this.interaction = {
              kind: "resize",
              handle: resizeHandle,
              origin: scenePoint,
              startBounds,
              startElements,
              targetIds,
              singleAngle: single ? single.angle : 0,
            }
            return
          }
        }
      }
    }

    const hit = hitTestElements(scenePoint, this.elements, zoom)
    if (hit !== null) {
      const expanded = expandSelectionWithGroups([hit.id], this.elements)
      let nextSelected: Record<string, true>
      if (event.shiftKey) {
        nextSelected = { ...this.appState.selectedElementIds }
        const already = expanded.every((id) => nextSelected[id] === true)
        for (const id of expanded) {
          if (already) delete nextSelected[id]
          else nextSelected[id] = true
        }
      } else if (this.appState.selectedElementIds[hit.id] === true) {
        nextSelected = { ...this.appState.selectedElementIds }
      } else {
        nextSelected = Object.fromEntries(expanded.map((id) => [id, true as const]))
      }
      this.appState = { ...this.appState, selectedElementIds: nextSelected }
      const movingIds = this.collectMovingIds(new Set(Object.keys(nextSelected)))
      if (movingIds.size > 0 && !event.shiftKey) {
        const startElements = new Map(this.elements.filter((el) => movingIds.has(el.id)).map((el) => [el.id, el]))
        this.interaction = {
          kind: "move",
          origin: scenePoint,
          startElements,
          movingIds,
          moved: false,
        }
      }
      this.emit(true)
      return
    }

    const initialSelected = event.shiftKey ? new Set(Object.keys(this.appState.selectedElementIds)) : new Set<string>()
    if (!event.shiftKey) {
      this.appState = { ...this.appState, selectedElementIds: {} }
    }
    this.interaction = { kind: "marquee", origin: scenePoint, additive: event.shiftKey, initialSelected }
    this.overlays = { marquee: { x: scenePoint[0], y: scenePoint[1], width: 0, height: 0 } }
    this.emit(true)
  }

  handleDoubleClick(scenePoint: Point) {
    if (this.appState.activeTool !== "selection") return
    const hit = hitTestElements(scenePoint, this.elements, this.appState.zoom.value)
    if (hit !== null) {
      this.startEditingElementLabel(hit)
    } else {
      this.insertTextAt(scenePoint)
    }
  }

  handlePointerMove(
    scenePoint: Point,
    event: {
      readonly clientX: number
      readonly clientY: number
      readonly shiftKey: boolean
      readonly pressure: number
    },
  ) {
    const inter = this.interaction
    if (inter.kind === "none") {
      if (this.appState.activeTool === "selection" && !this.spaceHeld) {
        const selected = this.getSelectedElements().filter((el) => !el.locked)
        const handle = hitTestHandle(scenePoint, selected, this.appState.zoom.value)
        let nextCursor = "default"
        if (handle !== null) {
          nextCursor = handle.cursor
        } else if (hitTestElements(scenePoint, this.elements, this.appState.zoom.value) !== null) {
          nextCursor = "move"
        }
        if (nextCursor !== this.hoverCursor) {
          this.hoverCursor = nextCursor
          this.emit(false)
        }
      }
      return
    }

    if (inter.kind === "pan") {
      const zoom = this.appState.zoom.value
      this.appState = {
        ...this.appState,
        scrollX: inter.startScrollX + (event.clientX - inter.startClientX) / zoom,
        scrollY: inter.startScrollY + (event.clientY - inter.startClientY) / zoom,
      }
      this.emit(true)
      return
    }

    if (inter.kind === "marquee") {
      const x = Math.min(inter.origin[0], scenePoint[0])
      const y = Math.min(inter.origin[1], scenePoint[1])
      const width = Math.abs(scenePoint[0] - inter.origin[0])
      const height = Math.abs(scenePoint[1] - inter.origin[1])
      const rect: Bounds = { x, y, width, height }
      const matched = this.elements.filter((el) => isElementInMarquee(el, rect)).map((el) => el.id)
      const expanded = expandSelectionWithGroups([...inter.initialSelected, ...matched], this.elements)
      this.overlays = { marquee: rect }
      this.appState = {
        ...this.appState,
        selectedElementIds: Object.fromEntries(expanded.map((id) => [id, true as const])),
      }
      this.emit(false)
      return
    }

    if (inter.kind === "move") {
      if (!inter.moved) {
        this.pushHistory()
        this.interaction = { ...inter, moved: true }
      }
      let dx = scenePoint[0] - inter.origin[0]
      let dy = scenePoint[1] - inter.origin[1]
      if (this.appState.gridEnabled) {
        dx = snapToGrid(dx, this.appState.gridSize, true)
        dy = snapToGrid(dy, this.appState.gridSize, true)
      }
      const next = this.elements.map((el) => {
        const start = inter.startElements.get(el.id)
        if (start === undefined) return el
        return bumpElement(start, { x: start.x + dx, y: start.y + dy })
      })
      this.elements = this.syncBoundElements(next, inter.movingIds)
      this.notifyRender()
      return
    }

    if (inter.kind === "resize") {
      const { handle, startBounds, startElements, targetIds } = inter
      const sx = snapToGrid(scenePoint[0], this.appState.gridSize, this.appState.gridEnabled)
      const sy = snapToGrid(scenePoint[1], this.appState.gridSize, this.appState.gridEnabled)
      let left = startBounds.x
      let top = startBounds.y
      let right = startBounds.x + startBounds.width
      let bottom = startBounds.y + startBounds.height

      if (handle.includes("w")) left = Math.min(right - 12, sx)
      if (handle.includes("e")) right = Math.max(left + 12, sx)
      if (handle.includes("n")) top = Math.min(bottom - 12, sy)
      if (handle.includes("s")) bottom = Math.max(top + 12, sy)

      let newW = Math.max(12, right - left)
      let newH = Math.max(12, bottom - top)

      if (event.shiftKey && startBounds.width > 0 && startBounds.height > 0 && handle.length === 2) {
        const aspect = startBounds.width / startBounds.height
        if (newW / newH > aspect) {
          newW = newH * aspect
          if (handle.includes("w")) left = right - newW
        } else {
          newH = newW / aspect
          if (handle.includes("n")) top = bottom - newH
        }
      }

      const scaleX = startBounds.width > 0 ? newW / startBounds.width : 1
      const scaleY = startBounds.height > 0 ? newH / startBounds.height : 1

      const next = this.elements.map((el) => {
        const start = startElements.get(el.id)
        if (start === undefined) return el
        const relX = start.x - startBounds.x
        const relY = start.y - startBounds.y
        const nx = left + relX * scaleX
        const ny = top + relY * scaleY
        const nw = Math.max(12, start.width * scaleX)
        const nh = Math.max(12, start.height * scaleY)
        if (start.type === "freedraw" || start.type === "arrow" || start.type === "line") {
          const pts: Point[] = start.points.map(([px, py]): Point => [px * scaleX, py * scaleY])
          return bumpElement(start, { x: nx, y: ny, width: nw, height: nh, points: pts })
        }
        return bumpElement(start, { x: nx, y: ny, width: nw, height: nh })
      })
      this.elements = this.syncBoundElements(next, targetIds)
      this.notifyRender()
      return
    }

    if (inter.kind === "rotate") {
      const currentAngle = Math.atan2(scenePoint[1] - inter.center[1], scenePoint[0] - inter.center[0])
      let nextAngle = inter.startAngle + (currentAngle - inter.startPointerAngle)
      if (event.shiftKey) {
        const snap = Math.PI / 12
        nextAngle = Math.round(nextAngle / snap) * snap
      }
      const next = this.elements.map((el) => (el.id === inter.elementId ? bumpElement(el, { angle: nextAngle }) : el))
      this.elements = this.syncBoundElements(next, new Set([inter.elementId]))
      this.notifyRender()
      return
    }

    if (inter.kind === "dragPoint") {
      const target = this.elements.find((el) => el.id === inter.elementId)
      if (target === undefined || !isLinearElement(target)) return
      const isEndpoint = inter.pointIndex === 0 || inter.pointIndex === target.points.length - 1
      const bindTarget =
        target.type === "arrow" && isEndpoint
          ? findBindableShape(scenePoint, this.elements, this.appState.zoom.value)
          : null
      const abs = getLinearAbsolutePoints(target)
      const otherPoint = inter.pointIndex === 0 ? (abs[1] ?? scenePoint) : (abs[inter.pointIndex - 1] ?? scenePoint)
      const snappedPt: Point =
        bindTarget !== null
          ? getShapeEdgePoint(bindTarget, otherPoint, 4)
          : [
              snapToGrid(scenePoint[0], this.appState.gridSize, this.appState.gridEnabled),
              snapToGrid(scenePoint[1], this.appState.gridSize, this.appState.gridEnabled),
            ]
      abs[inter.pointIndex] = snappedPt
      let finalAbs = abs
      if (target.type === "arrow" && target.elbowed) {
        finalAbs = computeElbowPoints(abs[0]!, abs.at(-1)!)
      }
      const origin = finalAbs[0]!
      const rel: Point[] = finalAbs.map(([px, py]): Point => [px - origin[0], py - origin[1]])
      const updated = normalizeLinearPoints({
        ...target,
        x: origin[0],
        y: origin[1],
        points: rel,
        startBinding:
          inter.pointIndex === 0
            ? bindTarget !== null
              ? { elementId: bindTarget.id, focus: 0, gap: 4 }
              : null
            : target.startBinding,
        endBinding:
          inter.pointIndex === target.points.length - 1
            ? bindTarget !== null
              ? { elementId: bindTarget.id, focus: 0, gap: 4 }
              : null
            : target.endBinding,
      })
      this.overlays = { bindingTargetId: bindTarget?.id ?? null }
      const next = this.elements.map((el) => (el.id === target.id ? bumpElement(updated) : el))
      this.elements = this.syncBoundElements(next, new Set([target.id]))
      this.notifyRender()
      return
    }

    if (inter.kind === "createShape") {
      const sx = snapToGrid(scenePoint[0], this.appState.gridSize, this.appState.gridEnabled)
      const sy = snapToGrid(scenePoint[1], this.appState.gridSize, this.appState.gridEnabled)
      let w = sx - inter.origin[0]
      let h = sy - inter.origin[1]
      if (event.shiftKey) {
        const size = Math.max(Math.abs(w), Math.abs(h))
        w = w < 0 ? -size : size
        h = h < 0 ? -size : size
      }
      const x = w < 0 ? inter.origin[0] + w : inter.origin[0]
      const y = h < 0 ? inter.origin[1] + h : inter.origin[1]
      this.elements = this.elements.map((el) =>
        el.id === inter.elementId ? bumpElement(el, { x, y, width: Math.abs(w), height: Math.abs(h) }) : el,
      )
      this.notifyRender()
      return
    }

    if (inter.kind === "createLinear") {
      const target = this.elements.find((el) => el.id === inter.elementId)
      if (target === undefined || !isLinearElement(target)) return
      const endTarget =
        inter.tool === "arrow" ? findBindableShape(scenePoint, this.elements, this.appState.zoom.value) : null
      const startShape = inter.startTargetId
        ? this.elements.find((el): el is ShapeElement => el.id === inter.startTargetId && isShapeElement(el))
        : undefined
      const endPt: Point =
        endTarget !== null && endTarget.id !== inter.startTargetId
          ? getShapeEdgePoint(endTarget, startShape ? getShapeCenter(startShape) : inter.origin, 4)
          : [
              snapToGrid(scenePoint[0], this.appState.gridSize, this.appState.gridEnabled),
              snapToGrid(scenePoint[1], this.appState.gridSize, this.appState.gridEnabled),
            ]
      const startPt: Point =
        startShape !== undefined
          ? getShapeEdgePoint(
              startShape,
              endTarget && endTarget.id !== startShape.id ? getShapeCenter(endTarget) : endPt,
              4,
            )
          : inter.origin

      let absPoints: Point[]
      if (target.type === "arrow" && target.elbowed) {
        absPoints = computeElbowPoints(startPt, endPt)
      } else if (target.type === "arrow" && target.roundness !== null) {
        const dist = Math.hypot(endPt[0] - startPt[0], endPt[1] - startPt[1])
        const mid: Point = [(startPt[0] + endPt[0]) / 2, (startPt[1] + endPt[1]) / 2 - Math.min(40, dist * 0.16)]
        absPoints = [startPt, mid, endPt]
      } else {
        absPoints = [startPt, endPt]
      }
      const origin = absPoints[0]!
      const rel: Point[] = absPoints.map(([px, py]): Point => [px - origin[0], py - origin[1]])
      const updated = normalizeLinearPoints({
        ...target,
        x: origin[0],
        y: origin[1],
        points: rel,
        endBinding:
          endTarget !== null && endTarget.id !== inter.startTargetId
            ? { elementId: endTarget.id, focus: 0, gap: 4 }
            : null,
      })
      this.overlays = { bindingTargetId: endTarget?.id ?? null }
      this.elements = linkBoundArrows(
        this.elements.map((el) => (el.id === inter.elementId ? bumpElement(updated) : el)),
      )
      this.notifyRender()
      return
    }

    if (inter.kind === "freedraw") {
      const target = this.elements.find((el) => el.id === inter.elementId)
      if (target === undefined || target.type !== "freedraw") return
      const relX = scenePoint[0] - inter.origin[0]
      const relY = scenePoint[1] - inter.origin[1]
      const last = target.points.at(-1)
      if (last !== undefined && Math.hypot(relX - last[0], relY - last[1]) < 1.5) return
      const nextPoints: Point[] = [...target.points, [relX, relY]]
      const nextPressures = [...target.pressures, event.pressure > 0 ? event.pressure : 0.5]
      this.elements = this.elements.map((el) =>
        el.id === inter.elementId ? bumpElement(target, { points: nextPoints, pressures: nextPressures }) : el,
      )
      this.notifyRender()
      return
    }

    if (inter.kind === "erase") {
      const hit = hitTestElements(scenePoint, this.elements, this.appState.zoom.value)
      if (hit !== null && !hit.locked) {
        inter.markedIds.add(hit.id)
      }
      inter.trail.push(scenePoint)
      if (inter.trail.length > 24) inter.trail.shift()
      this.overlays = { erasingIds: inter.markedIds, eraserTrail: inter.trail }
      this.notifyRender()
    }
  }

  handlePointerUp() {
    const inter = this.interaction
    this.interaction = { kind: "none" }
    this.overlays = {}

    if (inter.kind === "none") return

    if (inter.kind === "pan" || inter.kind === "marquee") {
      this.emit(true)
      return
    }

    if (inter.kind === "move") {
      if (inter.moved) {
        this.elements = this.elements.map((el) => {
          if (!inter.movingIds.has(el.id) || el.type === "frame") return el
          const nextFrame = computeFrameContainment(el, this.elements)
          return nextFrame === el.frameId ? el : bumpElement(el, { frameId: nextFrame })
        })
        this.emit(true)
      }
      return
    }

    if (inter.kind === "createShape") {
      const created = this.elements.find((el) => el.id === inter.elementId)
      if (created !== undefined && created.width < 4 && created.height < 4) {
        this.elements = this.elements.filter((el) => el.id !== inter.elementId)
        this.past = this.past.slice(0, -1)
        this.appState = { ...this.appState, selectedElementIds: {} }
        this.emit(false)
        return
      }
      if (created !== undefined && created.type === "frame") {
        const frameBox = getElementLocalBox(created)
        this.elements = this.elements.map((el) => {
          if (el.isDeleted || el.id === created.id || el.type === "frame") return el
          const b = getElementBounds(el)
          const cx = b.x + b.width / 2
          const cy = b.y + b.height / 2
          if (
            cx >= frameBox.x &&
            cx <= frameBox.x + frameBox.width &&
            cy >= frameBox.y &&
            cy <= frameBox.y + frameBox.height
          ) {
            return bumpElement(el, { frameId: created.id })
          }
          return el
        })
      } else if (created !== undefined) {
        const frameId = computeFrameContainment(created, this.elements)
        if (frameId !== null) {
          this.elements = this.elements.map((el) => (el.id === created.id ? bumpElement(el, { frameId }) : el))
        }
      }
      if (!this.appState.toolLocked) {
        this.appState = { ...this.appState, activeTool: "selection" }
      }
      this.emit(true)
      return
    }

    if (inter.kind === "createLinear") {
      const created = this.elements.find((el) => el.id === inter.elementId)
      if (created !== undefined && isLinearElement(created)) {
        const abs = getLinearAbsolutePoints(created)
        const dist = Math.hypot(abs.at(-1)![0] - abs[0]![0], abs.at(-1)![1] - abs[0]![1])
        if (dist < 4) {
          this.elements = this.elements.filter((el) => el.id !== inter.elementId)
          this.past = this.past.slice(0, -1)
          this.appState = { ...this.appState, selectedElementIds: {} }
          this.emit(false)
          return
        }
      }
      if (!this.appState.toolLocked) {
        this.appState = { ...this.appState, activeTool: "selection" }
      }
      this.emit(true)
      return
    }

    if (inter.kind === "freedraw") {
      const created = this.elements.find((el) => el.id === inter.elementId)
      if (created !== undefined && created.type === "freedraw") {
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        for (const [px, py] of created.points) {
          if (px < minX) minX = px
          if (py < minY) minY = py
          if (px > maxX) maxX = px
          if (py > maxY) maxY = py
        }
        const shifted: Point[] = created.points.map(([px, py]): Point => [px - minX, py - minY])
        this.elements = this.elements.map((el) =>
          el.id === inter.elementId
            ? bumpElement(created, {
                x: created.x + minX,
                y: created.y + minY,
                width: Math.max(1, maxX - minX),
                height: Math.max(1, maxY - minY),
                points: shifted,
              })
            : el,
        )
      }
      this.emit(true)
      return
    }

    if (inter.kind === "erase") {
      if (inter.markedIds.size > 0) {
        const toDelete = new Set(inter.markedIds)
        for (const el of this.elements) {
          if (el.type === "text" && el.containerId !== null && toDelete.has(el.containerId)) {
            toDelete.add(el.id)
          }
        }
        this.pushHistory()
        this.elements = this.elements.map((el) => (toDelete.has(el.id) ? bumpElement(el, { isDeleted: true }) : el))
        this.pruneSelection()
        this.emit(true)
      } else {
        this.notifyRender()
      }
      return
    }

    this.emit(true)
  }

  setSpaceHeld(held: boolean) {
    if (this.spaceHeld === held) return
    this.spaceHeld = held
    this.emit(false)
  }

  handleKeyDown(event: KeyboardEvent): boolean {
    if (this.appState.editingTextId !== null) return false

    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()

    if (event.code === "Space" && !event.repeat) {
      this.setSpaceHeld(true)
      return true
    }

    if (mod && key === "a") {
      this.selectAll()
      return true
    }
    if (mod && key === "z" && !event.shiftKey) {
      this.undo()
      return true
    }
    if (mod && (key === "y" || (key === "z" && event.shiftKey))) {
      this.redo()
      return true
    }
    if (mod && key === "c") {
      this.copySelected()
      return true
    }
    if (mod && key === "x") {
      this.cutSelected()
      return true
    }
    if (mod && key === "v") {
      if (this.clipboard.length > 0) {
        this.paste()
        return true
      }
      return false
    }
    if (mod && key === "d") {
      this.duplicateSelected()
      return true
    }
    if (mod && key === "g" && !event.shiftKey) {
      this.groupSelected()
      return true
    }
    if (mod && key === "g" && event.shiftKey) {
      this.ungroupSelected()
      return true
    }
    if (mod && key === "l" && event.shiftKey) {
      this.toggleLockSelected()
      return true
    }
    if (mod && event.key === "'") {
      this.toggleGrid()
      return true
    }
    if (mod && (event.key === "=" || event.key === "+")) {
      this.zoomBy(1.2)
      return true
    }
    if (mod && event.key === "-") {
      this.zoomBy(1 / 1.2)
      return true
    }
    if (mod && event.key === "0") {
      this.resetZoom()
      return true
    }
    if (mod && event.key === "]") {
      this.reorderSelected(event.shiftKey ? "front" : "forward")
      return true
    }
    if (mod && event.key === "[") {
      this.reorderSelected(event.shiftKey ? "back" : "backward")
      return true
    }

    if (mod || event.altKey) return false

    if (event.shiftKey && event.key === "!") {
      this.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9, maxZoom: 1, animate: true })
      return true
    }

    if (event.key === "Delete" || event.key === "Backspace") {
      if (Object.keys(this.appState.selectedElementIds).length > 0) {
        this.deleteSelected()
        return true
      }
      return false
    }

    if (event.key === "Escape") {
      if (Object.keys(this.appState.selectedElementIds).length > 0) {
        this.clearSelection()
        return true
      }
      if (this.appState.activeTool !== "selection") {
        this.setTool("selection")
        return true
      }
      return false
    }

    if (event.key === "Enter") {
      const selected = this.getSelectedElements()
      if (selected.length === 1) {
        this.startEditingElementLabel(selected[0]!)
        return true
      }
      return false
    }

    const step = event.shiftKey ? 10 : 1
    if (event.key === "ArrowLeft") {
      this.nudgeSelected(-step, 0)
      return true
    }
    if (event.key === "ArrowRight") {
      this.nudgeSelected(step, 0)
      return true
    }
    if (event.key === "ArrowUp") {
      this.nudgeSelected(0, -step)
      return true
    }
    if (event.key === "ArrowDown") {
      this.nudgeSelected(0, step)
      return true
    }

    const toolMap: Record<string, ToolType> = {
      h: "hand",
      v: "selection",
      "1": "selection",
      r: "rectangle",
      "2": "rectangle",
      d: "diamond",
      "3": "diamond",
      o: "ellipse",
      "4": "ellipse",
      a: "arrow",
      "5": "arrow",
      l: "line",
      "6": "line",
      p: "freedraw",
      "7": "freedraw",
      t: "text",
      "8": "text",
      f: "frame",
      e: "eraser",
      "0": "eraser",
    }
    const nextTool = toolMap[key]
    if (nextTool !== undefined) {
      this.setTool(nextTool)
      return true
    }
    return false
  }

  getEditingTextOverlayBox(): {
    readonly element: TextElement | FrameElement
    readonly screenX: number
    readonly screenY: number
    readonly width: number
    readonly height: number
    readonly fontSize: number
    readonly fontFamily: number
    readonly textAlign: TextElement["textAlign"]
    readonly color: string
    readonly isFrame: boolean
    readonly value: string
  } | null {
    const id = this.appState.editingTextId
    if (id === null) return null
    const target = this.elements.find((el) => el.id === id)
    if (target === undefined) return null
    const zoom = this.appState.zoom.value
    if (target.type === "frame") {
      const box = getElementLocalBox(target)
      return {
        element: target,
        screenX: (box.x + this.appState.scrollX) * zoom,
        screenY: (box.y - 24 + this.appState.scrollY) * zoom,
        width: Math.max(140, box.width * zoom),
        height: 24 * zoom,
        fontSize: 13 * zoom,
        fontFamily: 2,
        textAlign: "left",
        color: this.appState.theme === "dark" ? "#e5e5e5" : "#1e1e1e",
        isFrame: true,
        value: target.name ?? "",
      }
    }
    if (target.type !== "text") return null
    const container = target.containerId !== null ? this.elements.find((el) => el.id === target.containerId) : undefined
    if (container !== undefined && !isLinearElement(container)) {
      const box = getElementLocalBox(container)
      return {
        element: target,
        screenX: (box.x + 8 + this.appState.scrollX) * zoom,
        screenY: (box.y + 8 + this.appState.scrollY) * zoom,
        width: Math.max(40, (box.width - 16) * zoom),
        height: Math.max(24, (box.height - 16) * zoom),
        fontSize: target.fontSize * zoom,
        fontFamily: target.fontFamily,
        textAlign: target.textAlign,
        color: target.strokeColor,
        isFrame: false,
        value: target.originalText,
      }
    }
    if (container !== undefined && isLinearElement(container)) {
      const [mx, my] = getLinearMidpoint(container)
      const w = Math.max(120, target.width + 24)
      const h = Math.max(32, target.height + 8)
      return {
        element: target,
        screenX: (mx - w / 2 + this.appState.scrollX) * zoom,
        screenY: (my - h / 2 + this.appState.scrollY) * zoom,
        width: w * zoom,
        height: h * zoom,
        fontSize: target.fontSize * zoom,
        fontFamily: target.fontFamily,
        textAlign: "center",
        color: target.strokeColor,
        isFrame: false,
        value: target.originalText,
      }
    }
    const box = getElementLocalBox(target)
    return {
      element: target,
      screenX: (box.x + this.appState.scrollX) * zoom,
      screenY: (box.y + this.appState.scrollY) * zoom,
      width: Math.max(120, (box.width + 40) * zoom),
      height: Math.max(32, (box.height + 16) * zoom),
      fontSize: target.fontSize * zoom,
      fontFamily: target.fontFamily,
      textAlign: target.textAlign,
      color: target.strokeColor,
      isFrame: false,
      value: target.text,
    }
  }
}
