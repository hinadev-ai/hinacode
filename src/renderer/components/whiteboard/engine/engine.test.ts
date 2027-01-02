import { describe, expect, test } from "vitest"
import type { WhiteboardElement } from "../../../../shared/artifact.ts"
import { EMPTY_SNAPSHOT } from "../whiteboardScene.ts"
import {
  alignElementDeltas,
  computeElbowPoints,
  distributeElementDeltas,
  expandSelectionWithGroups,
  getElementBounds,
  getShapeEdgePoint,
  hitTestElement,
  reorderElements,
  snapToGrid,
} from "./geometry.ts"
import { EXCALIDRAW_SCENE } from "./fixtures/excalidrawScene.ts"
import { adaptColorForDarkMode } from "./renderer.ts"
import { hashElementsVersion, mergeScene, reconcileSceneElements } from "./scene.ts"
import { WhiteboardController } from "./store.ts"
import type { ArrowElement, BoardElement, FrameElement, RectangleElement, TextElement } from "./types.ts"

const sampleSkeletons: readonly WhiteboardElement[] = [
  { id: "api", type: "rectangle", x: 0, y: 0, width: 160, height: 80, label: { text: "API Gateway" } },
  { id: "db", type: "ellipse", x: 300, y: 0, width: 140, height: 80, label: { text: "Postgres" } },
  { id: "edge", type: "arrow", x: 160, y: 40, start: { id: "api" }, end: { id: "db" }, label: { text: "queries" } },
  { id: "zone", type: "frame", name: "Backend", children: ["api", "db"] },
]

describe("skeleton conversion & scene merge", () => {
  test("completes shapes, bound labels, bound arrows, and frames from agent skeletons", () => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, sampleSkeletons)
    const api = elements.find((el) => el.id === "api") as RectangleElement | undefined
    const apiLabel = elements.find((el) => el.id === "api:label") as TextElement | undefined
    const edge = elements.find((el) => el.id === "edge") as ArrowElement | undefined
    const edgeLabel = elements.find((el) => el.id === "edge:label") as TextElement | undefined
    const frame = elements.find((el) => el.id === "zone") as FrameElement | undefined

    expect(api).toBeDefined()
    expect(api?.frameId).toBe("zone")
    expect(api?.boundElements).toEqual(
      expect.arrayContaining([
        { id: "api:label", type: "text" },
        { id: "edge", type: "arrow" },
      ]),
    )
    expect(apiLabel?.containerId).toBe("api")
    expect(apiLabel?.text).toBe("API Gateway")

    expect(edge?.startBinding?.elementId).toBe("api")
    expect(edge?.endBinding?.elementId).toBe("db")
    expect(edge?.endArrowhead).toBe("arrow")
    expect(edge?.x).toBeGreaterThan(150)
    expect(edgeLabel?.containerId).toBe("edge")
    expect(edgeLabel?.text).toBe("queries")

    expect(frame).toBeDefined()
    expect(frame!.x).toBeLessThan(0)
    expect(frame!.width).toBeGreaterThan(440)
  })

  test("reconciles elements by higher version and breaks ties with versionNonce", () => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, [
      { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 60 },
    ])
    const base = elements[0]!
    const localOlder = { ...base, x: 10, version: 2, versionNonce: 10 }
    const remoteNewer = { ...base, x: 50, version: 3, versionNonce: 5 }
    expect(reconcileSceneElements([localOlder], [remoteNewer])[0]?.x).toBe(50)

    const tieLocal = { ...base, x: 10, version: 3, versionNonce: 20 }
    const tieRemote = { ...base, x: 50, version: 3, versionNonce: 99 }
    expect(reconcileSceneElements([tieLocal], [tieRemote])[0]?.x).toBe(50)
  })

  test("hashes element version changes deterministically", () => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, sampleSkeletons)
    const before = hashElementsVersion(elements)
    expect(hashElementsVersion(elements)).toBe(before)
    const edited = elements.map((el) => (el.id === "api" ? { ...el, version: el.version + 1 } : el))
    expect(hashElementsVersion(edited)).not.toBe(before)
  })
})

describe("geometry & hit testing", () => {
  test("computes shape edge anchors for rectangle, ellipse, and diamond", () => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, [
      { id: "r", type: "rectangle", x: 0, y: 0, width: 100, height: 100 },
      { id: "e", type: "ellipse", x: 0, y: 0, width: 100, height: 100 },
      { id: "d", type: "diamond", x: 0, y: 0, width: 100, height: 100 },
    ])
    const [rect, ellipse, diamond] = elements as [BoardElement, BoardElement, BoardElement]
    expect(getShapeEdgePoint(rect, [200, 50], 0)).toEqual([100, 50])
    expect(getShapeEdgePoint(ellipse, [200, 50], 0)[0]).toBeCloseTo(100, 3)
    expect(getShapeEdgePoint(diamond, [200, 50], 0)[0]).toBeCloseTo(100, 3)
  })

  test("computes orthogonal elbow path points", () => {
    const pts = computeElbowPoints([0, 0], [200, 100])
    expect(pts).toEqual([
      [0, 0],
      [100, 0],
      [100, 100],
      [200, 100],
    ])
  })

  test("hit tests filled shapes inside and hollow shapes on border only", () => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, [
      { id: "hollow", type: "rectangle", x: 0, y: 0, width: 120, height: 120, backgroundColor: "transparent" },
      { id: "filled", type: "rectangle", x: 200, y: 0, width: 120, height: 120, backgroundColor: "#a5d8ff" },
    ])
    const [hollow, filled] = elements as [BoardElement, BoardElement]
    expect(hitTestElement([60, 60], hollow, 1)).toBe(false)
    expect(hitTestElement([0, 60], hollow, 1)).toBe(true)
    expect(hitTestElement([260, 60], filled, 1)).toBe(true)
  })

  test("computes alignment, distribution, layer ordering, groups, and grid snapping", () => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, [
      { id: "a", type: "rectangle", x: 0, y: 10, width: 40, height: 40 },
      { id: "b", type: "rectangle", x: 30, y: 50, width: 40, height: 40 },
      { id: "c", type: "rectangle", x: 200, y: 90, width: 40, height: 40 },
    ])
    const leftDeltas = alignElementDeltas(elements, "left")
    expect(leftDeltas.get("b")?.dx).toBe(-30)
    expect(leftDeltas.get("c")?.dx).toBe(-200)

    const dist = distributeElementDeltas(elements, "horizontal")
    expect(dist.get("b")?.dx).toBe(70)

    const reordered = reorderElements(elements, new Set(["a"]), "front")
    expect(reordered.map((el) => el.id)).toEqual(["b", "c", "a"])

    const grouped = elements.map((el) => (el.id === "a" || el.id === "b" ? { ...el, groupIds: ["g1"] } : el))
    expect(expandSelectionWithGroups(["a"], grouped).toSorted()).toEqual(["a", "b"])

    expect(snapToGrid(33, 20, true)).toBe(40)
    expect(snapToGrid(33, 20, false)).toBe(33)
  })
})

describe("dark mode color adaptation", () => {
  test("inverts dark ink to light ink in dark mode and preserves transparent", () => {
    expect(adaptColorForDarkMode("#1e1e1e", false)).toBe("#1e1e1e")
    const adapted = adaptColorForDarkMode("#1e1e1e", true)
    expect(adapted).not.toBe("#1e1e1e")
    expect(adapted.startsWith("#")).toBe(true)
    expect(Number.parseInt(adapted.slice(1, 3), 16)).toBeGreaterThan(180)
    expect(adaptColorForDarkMode("transparent", true)).toBe("transparent")
  })
})

describe("WhiteboardController interactions", () => {
  const createController = (skeletons: readonly WhiteboardElement[] = sampleSkeletons) => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, skeletons)
    const ctrl = new WhiteboardController({ elements, files: {}, theme: "light" })
    ctrl.setViewportSize(800, 600)
    return ctrl
  }

  test("moving a bound shape updates connected arrows and bound labels", () => {
    const ctrl = createController()
    const beforeArrow = ctrl.getSnapshot().elements.find((el) => el.id === "edge") as ArrowElement
    const beforeLabel = ctrl.getSnapshot().elements.find((el) => el.id === "api:label") as TextElement
    ctrl.getApi().updateScene({ appState: { selectedElementIds: { api: true } }, recordHistory: false })
    ctrl.nudgeSelected(40, 20)

    const afterArrow = ctrl.getSnapshot().elements.find((el) => el.id === "edge") as ArrowElement
    const afterLabel = ctrl.getSnapshot().elements.find((el) => el.id === "api:label") as TextElement
    expect(afterArrow.x).not.toBe(beforeArrow.x)
    expect(afterArrow.y).not.toBe(beforeArrow.y)
    expect(afterLabel.x).toBeCloseTo(beforeLabel.x + 40, 1)
    expect(afterLabel.y).toBeCloseTo(beforeLabel.y + 20, 1)
  })

  test("supports undo and redo while ignoring external sync updates in history", () => {
    const ctrl = createController()
    ctrl.selectAll()
    ctrl.nudgeSelected(10, 0)
    expect(ctrl.getSnapshot().canUndo).toBe(true)
    expect(ctrl.getSnapshot().elements.find((el) => el.id === "api")?.x).toBe(10)

    ctrl.undo()
    expect(ctrl.getSnapshot().elements.find((el) => el.id === "api")?.x).toBe(0)
    expect(ctrl.getSnapshot().canRedo).toBe(true)

    ctrl.redo()
    expect(ctrl.getSnapshot().elements.find((el) => el.id === "api")?.x).toBe(10)

    const undoCountBefore = ctrl.getSnapshot().canUndo
    ctrl.getApi().updateScene({ elements: ctrl.getSnapshot().elements, recordHistory: false })
    expect(ctrl.getSnapshot().canUndo).toBe(undoCountBefore)
  })

  test("undo and redo keep what an agent wrote after the edit", () => {
    const ctrl = createController()
    const find = (id: string) => ctrl.getSnapshot().elements.find((el) => el.id === id)
    ctrl.getApi().updateScene({ appState: { selectedElementIds: { api: true } }, recordHistory: false })
    ctrl.nudgeSelected(10, 0)
    const written = mergeScene(EMPTY_SNAPSHOT, [
      { id: "queue", type: "rectangle", x: 0, y: 300, width: 120, height: 60 },
    ]).elements
    ctrl.getApi().updateScene({
      elements: [
        ...ctrl.getSnapshot().elements.map((el) => (el.id === "db" ? { ...el, y: 90, version: el.version + 1 } : el)),
        ...written,
      ],
      recordHistory: false,
    })

    const nudged = find("api")!
    ctrl.undo()
    expect(find("api")).toMatchObject({ x: 0 })
    expect(find("api")!.version).toBeGreaterThan(nudged.version)
    expect(find("db")).toMatchObject({ y: 90 })
    expect(find("queue")).toMatchObject({ isDeleted: false })

    ctrl.redo()
    expect(find("api")).toMatchObject({ x: 10 })
    expect(find("db")).toMatchObject({ y: 90 })
    expect(find("queue")).toMatchObject({ isDeleted: false })
  })

  test("undoing a drawing deletes it instead of forgetting it, and redo brings it back", () => {
    const ctrl = createController()
    ctrl.insertTextAt([0, 400], "Note")
    const note = ctrl.getSnapshot().elements.find((el) => el.type === "text" && el.text === "Note")!
    const after = () => ctrl.getSnapshot().elements.find((el) => el.id === note.id)

    ctrl.undo()
    expect(after()).toMatchObject({ isDeleted: true })
    ctrl.redo()
    expect(after()).toMatchObject({ isDeleted: false, text: "Note" })
  })

  test("editing a wrapped Excalidraw label starts from its unwrapped text", () => {
    const { elements } = mergeScene(EMPTY_SNAPSHOT, EXCALIDRAW_SCENE.elements)
    const ctrl = new WhiteboardController({ elements, files: {}, theme: "light" })
    ctrl.startEditingElementLabel(elements.find((el) => el.id === "box")!)
    expect(ctrl.getEditingTextOverlayBox()?.value).toBe("Check out")
  })

  test("duplicates and copies/pastes shapes along with bound labels and internal bindings", () => {
    const ctrl = createController()
    ctrl.selectAll()
    ctrl.duplicateSelected()
    const live = ctrl.getSnapshot().elements.filter((el) => !el.isDeleted)
    expect(live.filter((el) => el.type === "rectangle")).toHaveLength(2)
    expect(live.filter((el) => el.type === "text" && el.text === "API Gateway")).toHaveLength(2)
    expect(live.filter((el) => el.type === "arrow")).toHaveLength(2)
  })

  test("supports grouping, ungrouping, locking, styling, and arrow routing changes", () => {
    const ctrl = createController()
    ctrl.getApi().updateScene({ appState: { selectedElementIds: { api: true, db: true } }, recordHistory: false })
    ctrl.groupSelected()
    const groupedApi = ctrl.getSnapshot().elements.find((el) => el.id === "api")!
    const groupedDb = ctrl.getSnapshot().elements.find((el) => el.id === "db")!
    expect(groupedApi.groupIds.length).toBe(1)
    expect(groupedApi.groupIds).toEqual(groupedDb.groupIds)

    ctrl.ungroupSelected()
    expect(ctrl.getSnapshot().elements.find((el) => el.id === "api")?.groupIds).toEqual([])

    ctrl.toggleLockSelected()
    expect(ctrl.getSnapshot().elements.find((el) => el.id === "api")?.locked).toBe(true)
    ctrl.nudgeSelected(25, 0)
    expect(ctrl.getSnapshot().elements.find((el) => el.id === "api")?.x).toBe(0)
    ctrl.deleteSelected()
    expect(ctrl.getSnapshot().elements.find((el) => el.id === "api")?.isDeleted).toBe(false)

    ctrl.toggleLockSelected()
    ctrl.getApi().updateScene({ appState: { selectedElementIds: { edge: true } }, recordHistory: false })
    ctrl.updateStyle({ arrowRouting: "elbow", startArrowhead: "dot", endArrowhead: "triangle", strokeStyle: "dashed" })
    const arrow = ctrl.getSnapshot().elements.find((el) => el.id === "edge") as ArrowElement
    expect(arrow.elbowed).toBe(true)
    expect(arrow.startArrowhead).toBe("dot")
    expect(arrow.endArrowhead).toBe("triangle")
    expect(arrow.strokeStyle).toBe("dashed")
  })

  test("creates shapes, arrows with live binding, freedraw, text labels, and erases elements", () => {
    const ctrl = createController([])
    ctrl.setTool("rectangle")
    ctrl.handlePointerDown([20, 20], {
      clientX: 20,
      clientY: 20,
      button: 0,
      shiftKey: false,
      altKey: false,
      pressure: 0.5,
    })
    ctrl.handlePointerMove([140, 100], { clientX: 140, clientY: 100, shiftKey: false, pressure: 0.5 })
    ctrl.handlePointerUp()

    const rect = ctrl.getSnapshot().elements.find((el) => el.type === "rectangle")!
    expect(getElementBounds(rect)).toEqual({ x: 20, y: 20, width: 120, height: 80 })

    ctrl.startEditingElementLabel(rect)
    ctrl.updateEditingText("Service")
    ctrl.commitTextEdit()
    const label = ctrl
      .getSnapshot()
      .elements.find((el) => el.type === "text" && el.containerId === rect.id) as TextElement
    expect(label.text).toBe("Service")

    ctrl.setTool("freedraw")
    ctrl.handlePointerDown([200, 200], {
      clientX: 200,
      clientY: 200,
      button: 0,
      shiftKey: false,
      altKey: false,
      pressure: 0.5,
    })
    ctrl.handlePointerMove([220, 210], { clientX: 220, clientY: 210, shiftKey: false, pressure: 0.5 })
    ctrl.handlePointerMove([250, 230], { clientX: 250, clientY: 230, shiftKey: false, pressure: 0.5 })
    ctrl.handlePointerUp()
    expect(ctrl.getSnapshot().elements.some((el) => el.type === "freedraw")).toBe(true)

    ctrl.setTool("eraser")
    ctrl.handlePointerDown([20, 50], {
      clientX: 20,
      clientY: 50,
      button: 0,
      shiftKey: false,
      altKey: false,
      pressure: 0.5,
    })
    ctrl.handlePointerUp()
    expect(ctrl.getSnapshot().elements.filter((el) => !el.isDeleted && el.id === rect.id)).toHaveLength(0)
  })
})
