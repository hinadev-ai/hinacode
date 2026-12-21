import { startTransition, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { readAsDataUrl } from "../../lib/dataUrl.ts"
import { m } from "../../paraglide/messages.js"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../ui/context-menu.tsx"
import { DropdownMenuItem, DropdownMenuSeparator } from "../ui/dropdown-menu.tsx"
import { exportToPngBlob, exportToSvg } from "./engine/export.ts"
import { screenToScene } from "./engine/geometry.ts"
import { adaptColorForDarkMode, renderWhiteboardCanvas } from "./engine/renderer.ts"
import type { WhiteboardController } from "./engine/store.ts"
import { type Point, resolveFontStack } from "./engine/types.ts"
import { WhiteboardBottomControls } from "./WhiteboardBottomControls.tsx"
import { WhiteboardStylePanel } from "./WhiteboardStylePanel.tsx"
import { WhiteboardToolbar } from "./WhiteboardToolbar.tsx"
import { elementsWithLabels } from "./whiteboardScene.ts"

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const loadImageFile = async (
  file: File,
): Promise<{
  readonly dataURL: string
  readonly mimeType: string
  readonly width: number
  readonly height: number
}> => {
  const dataURL = await readAsDataUrl(file)
  const dims = await new Promise<{ readonly width: number; readonly height: number }>((resolve) => {
    const img = new Image()
    img.addEventListener("load", () => resolve({ width: img.naturalWidth || 240, height: img.naturalHeight || 180 }), {
      once: true,
    })
    img.addEventListener("error", () => resolve({ width: 240, height: 180 }), { once: true })
    img.src = dataURL
  })
  return { dataURL, mimeType: file.type || "image/png", width: dims.width, height: dims.height }
}

const isEditableElement = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  )
}

export function WhiteboardCanvasStage({
  title,
  controller,
  theme,
}: {
  readonly title: string
  readonly controller: WhiteboardController
  readonly theme: "light" | "dark"
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [stylePreference, setStylePreference] = useState<"auto" | "open" | "closed">("auto")

  useEffect(() => {
    controller.setImageRequester(() => fileInputRef.current?.click())
  }, [controller])

  useEffect(() => {
    controller.setTheme(theme)
  }, [controller, theme])

  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)

  useEffect(() => {
    const container = containerRef.current
    if (container === null) return
    const updateSize = () => {
      const rect = container.getBoundingClientRect()
      controller.setViewportSize(rect.width, rect.height)
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(container)
    return () => observer.disconnect()
  }, [controller])

  useEffect(() => {
    let frame = 0
    const paint = () => {
      frame = 0
      const canvas = canvasRef.current
      if (canvas === null) return
      const snap = controller.getSnapshot()
      if (snap.appState.width <= 0 || snap.appState.height <= 0) return
      renderWhiteboardCanvas(canvas, snap.elements, snap.files, snap.appState, controller.getOverlays(), schedulePaint)
    }
    const schedulePaint = () => {
      if (frame === 0) frame = requestAnimationFrame(paint)
    }
    schedulePaint()
    const unsubscribe = controller.subscribeRender(schedulePaint)
    return () => {
      unsubscribe()
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [controller])

  useEffect(() => {
    const handleWindowPointerMove = (event: PointerEvent) => {
      const canvas = canvasRef.current
      if (canvas === null) return
      const pt = screenToScene(
        event.clientX,
        event.clientY,
        canvas.getBoundingClientRect(),
        controller.getSnapshot().appState,
      )
      controller.handlePointerMove(pt, {
        clientX: event.clientX,
        clientY: event.clientY,
        shiftKey: event.shiftKey,
        pressure: event.pressure,
      })
    }
    const handleWindowPointerUp = () => {
      controller.handlePointerUp()
    }
    const handleWindowKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") controller.setSpaceHeld(false)
    }
    const handleWindowBlur = () => {
      controller.setSpaceHeld(false)
    }
    window.addEventListener("pointermove", handleWindowPointerMove)
    window.addEventListener("pointerup", handleWindowPointerUp)
    window.addEventListener("keyup", handleWindowKeyUp)
    window.addEventListener("blur", handleWindowBlur)
    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove)
      window.removeEventListener("pointerup", handleWindowPointerUp)
      window.removeEventListener("keyup", handleWindowKeyUp)
      window.removeEventListener("blur", handleWindowBlur)
    }
  }, [controller])

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) {
        const rect = canvas.getBoundingClientRect()
        const factor = Math.exp(-event.deltaY * 0.005)
        controller.zoomBy(factor, [event.clientX - rect.left, event.clientY - rect.top])
      } else {
        controller.panBy(-event.deltaX, -event.deltaY)
      }
    }
    canvas.addEventListener("wheel", handleWheel, { passive: false })
    return () => canvas.removeEventListener("wheel", handleWheel)
  }, [controller])

  useEffect(() => {
    const container = containerRef.current
    if (container === null) return
    container.tabIndex = 0
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(event.target)) return
      if (controller.handleKeyDown(event)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const handlePaste = (event: ClipboardEvent) => {
      if (isEditableElement(event.target)) return
      const items = event.clipboardData?.items
      if (!items) return
      const images: File[] = []
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile()
          if (file !== null) images.push(file)
        }
      }
      if (images.length > 0) {
        event.preventDefault()
        void (async () => {
          for (const file of images) {
            const loaded = await loadImageFile(file)
            controller.insertImage(loaded.dataURL, loaded.mimeType, loaded.width, loaded.height)
          }
        })()
        return
      }
      const plain = event.clipboardData.getData("text/plain")
      const snap = controller.getSnapshot()
      if (plain && !snap.hasClipboard) {
        event.preventDefault()
        const s = snap.appState
        controller.insertTextAt(
          [-s.scrollX + s.width / (2 * s.zoom.value), -s.scrollY + s.height / (2 * s.zoom.value)],
          plain,
        )
      }
    }
    const handleDragOver = (event: DragEvent) => {
      event.preventDefault()
    }
    const handleDrop = (event: DragEvent) => {
      event.preventDefault()
      const canvas = canvasRef.current
      const files = event.dataTransfer?.files
      if (canvas === null || !files || files.length === 0) return
      const pt = screenToScene(
        event.clientX,
        event.clientY,
        canvas.getBoundingClientRect(),
        controller.getSnapshot().appState,
      )
      const list = [...files]
      void (async () => {
        for (const file of list) {
          if (!file.type.startsWith("image/")) continue
          const loaded = await loadImageFile(file)
          controller.insertImage(loaded.dataURL, loaded.mimeType, loaded.width, loaded.height, pt)
        }
      })()
    }
    container.addEventListener("keydown", handleKeyDown)
    container.addEventListener("paste", handlePaste)
    container.addEventListener("dragover", handleDragOver)
    container.addEventListener("drop", handleDrop)
    return () => {
      container.removeEventListener("keydown", handleKeyDown)
      container.removeEventListener("paste", handlePaste)
      container.removeEventListener("dragover", handleDragOver)
      container.removeEventListener("drop", handleDrop)
    }
  }, [controller])

  const selectedElements = snapshot.elements.filter(
    (el) =>
      !el.isDeleted &&
      snapshot.appState.selectedElementIds[el.id] === true &&
      !(el.type === "text" && el.containerId !== null),
  )

  const handleImageFiles = async (fileList: FileList | readonly File[], atPoint?: Point) => {
    for (const file of fileList) {
      if (!file.type.startsWith("image/")) continue
      const loaded = await loadImageFile(file)
      controller.insertImage(loaded.dataURL, loaded.mimeType, loaded.width, loaded.height, atPoint)
    }
  }

  const exportTargets = (selectionOnly: boolean) => {
    if (!selectionOnly) return snapshot.elements.filter((el) => !el.isDeleted)
    const ids = Object.keys(snapshot.appState.selectedElementIds)
    return elementsWithLabels(ids, snapshot.elements)
  }

  const handleExportPng = async (selectionOnly: boolean) => {
    const blob = await exportToPngBlob({
      elements: exportTargets(selectionOnly),
      files: snapshot.files,
      darkMode: snapshot.appState.theme === "dark",
      padding: 24,
      exportBackground: true,
      scale: 2,
    })
    downloadBlob(blob, `${title || "whiteboard"}.png`)
  }

  const handleExportSvg = (selectionOnly: boolean) => {
    const svg = exportToSvg({
      elements: exportTargets(selectionOnly),
      files: snapshot.files,
      darkMode: snapshot.appState.theme === "dark",
      padding: 24,
      exportBackground: true,
    })
    const blob = new Blob([svg.outerHTML], { type: "image/svg+xml;charset=utf-8" })
    downloadBlob(blob, `${title || "whiteboard"}.svg`)
  }

  const editingOverlay = controller.getEditingTextOverlayBox()
  const activeTool = snapshot.appState.activeTool
  const autoShowStyle =
    snapshot.appState.width >= 680 &&
    (selectedElements.length > 0 || (activeTool !== "selection" && activeTool !== "hand" && activeTool !== "eraser"))
  const showStylePanel = stylePreference === "open" || (stylePreference === "auto" && autoShowStyle)

  return (
    <div
      ref={containerRef}
      aria-label={m.whiteboard_canvas_label()}
      className="relative size-full overflow-hidden bg-background outline-none select-none"
    >
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <canvas
              ref={canvasRef}
              data-whiteboard-canvas
              className="block size-full touch-none"
              style={{ cursor: snapshot.cursor }}
              onPointerDown={(event) => {
                containerRef.current?.focus({ preventScroll: true })
                const rect = event.currentTarget.getBoundingClientRect()
                const pt = screenToScene(event.clientX, event.clientY, rect, controller.getSnapshot().appState)
                controller.handlePointerDown(pt, {
                  clientX: event.clientX,
                  clientY: event.clientY,
                  button: event.button,
                  shiftKey: event.shiftKey,
                  altKey: event.altKey,
                  pressure: event.pressure,
                })
              }}
              onDoubleClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                const pt = screenToScene(event.clientX, event.clientY, rect, controller.getSnapshot().appState)
                controller.handleDoubleClick(pt)
              }}
            />
          }
        />
        <ContextMenuContent>
          {selectedElements.length > 0 && (
            <>
              <DropdownMenuItem onClick={() => controller.copySelected()}>
                {m.whiteboard_action_copy()}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => controller.cutSelected()}>{m.whiteboard_action_cut()}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => controller.duplicateSelected()}>
                {m.whiteboard_action_duplicate()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => controller.reorderSelected("front")}>
                {m.whiteboard_layer_front()}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => controller.reorderSelected("forward")}>
                {m.whiteboard_layer_forward()}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => controller.reorderSelected("backward")}>
                {m.whiteboard_layer_backward()}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => controller.reorderSelected("back")}>
                {m.whiteboard_layer_back()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {selectedElements.length >= 2 && (
                <DropdownMenuItem onClick={() => controller.groupSelected()}>
                  {m.whiteboard_action_group()}
                </DropdownMenuItem>
              )}
              {selectedElements.some((el) => el.groupIds.length > 0) && (
                <DropdownMenuItem onClick={() => controller.ungroupSelected()}>
                  {m.whiteboard_action_ungroup()}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => controller.toggleLockSelected()}>
                {selectedElements.some((el) => el.locked) ? m.whiteboard_action_unlock() : m.whiteboard_action_lock()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => controller.deleteSelected()}>
                {m.whiteboard_action_delete()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {snapshot.hasClipboard && (
            <DropdownMenuItem onClick={() => controller.paste()}>{m.whiteboard_action_paste()}</DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => controller.selectAll()}>{m.whiteboard_action_select_all()}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => controller.toggleGrid()}>{m.whiteboard_toggle_grid()}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void handleExportPng(selectedElements.length > 0)}>
            {selectedElements.length > 0 ? m.whiteboard_export_selection_png() : m.whiteboard_export_png()}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => handleExportSvg(selectedElements.length > 0)}>
            {selectedElements.length > 0 ? m.whiteboard_export_selection_svg() : m.whiteboard_export_svg()}
          </DropdownMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {editingOverlay !== null && (
        <textarea
          ref={(el) => {
            if (el !== null && document.activeElement !== el) {
              el.focus()
              el.selectionStart = el.value.length
              el.selectionEnd = el.value.length
            }
          }}
          aria-label={m.whiteboard_edit_text()}
          value={editingOverlay.value}
          onChange={(event) => controller.updateEditingText(event.target.value)}
          onBlur={() => controller.commitTextEdit()}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === "Escape" || (editingOverlay.isFrame && event.key === "Enter")) {
              event.preventDefault()
              controller.commitTextEdit()
              containerRef.current?.focus({ preventScroll: true })
            }
          }}
          className="absolute z-20 m-0 resize-none overflow-hidden border border-primary/50 bg-transparent p-0 outline-none"
          style={{
            left: editingOverlay.screenX,
            top: editingOverlay.screenY,
            width: editingOverlay.width,
            height: editingOverlay.height,
            fontSize: editingOverlay.fontSize,
            lineHeight: 1.25,
            fontFamily: resolveFontStack(editingOverlay.fontFamily),
            textAlign: editingOverlay.textAlign,
            color: adaptColorForDarkMode(editingOverlay.color, snapshot.appState.theme === "dark"),
          }}
        />
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          if (event.target.files !== null && event.target.files.length > 0) {
            void handleImageFiles(event.target.files)
          }
          event.target.value = ""
        }}
      />

      <div className="pointer-events-none absolute inset-x-0 top-2.5 bottom-12 z-10 flex flex-col items-start gap-2 px-2.5">
        <div className="flex w-full justify-center">
          <WhiteboardToolbar
            activeTool={snapshot.appState.activeTool}
            toolLocked={snapshot.appState.toolLocked}
            styleOpen={showStylePanel}
            onSelectTool={(tool) => controller.setTool(tool)}
            onToggleLock={() => controller.toggleToolLock()}
            onToggleStyle={() =>
              startTransition(() =>
                setStylePreference((pref) =>
                  pref === "open" || (pref === "auto" && autoShowStyle) ? "closed" : "open",
                ),
              )
            }
          />
        </div>

        {showStylePanel && (
          <div className="min-h-0 flex-1">
            <WhiteboardStylePanel
              activeTool={snapshot.appState.activeTool}
              selected={selectedElements}
              allElements={snapshot.elements}
              defaults={snapshot.appState.defaults}
              onUpdateStyle={(patch) => controller.updateStyle(patch)}
              onReorder={(dir) => controller.reorderSelected(dir)}
              onAlign={(mode) => controller.alignSelected(mode)}
              onDistribute={(axis) => controller.distributeSelected(axis)}
              onGroup={() => controller.groupSelected()}
              onUngroup={() => controller.ungroupSelected()}
              onToggleLock={() => controller.toggleLockSelected()}
              onDuplicate={() => controller.duplicateSelected()}
              onDelete={() => controller.deleteSelected()}
            />
          </div>
        )}
      </div>

      <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-10">
        <WhiteboardBottomControls
          zoom={snapshot.appState.zoom.value}
          canUndo={snapshot.canUndo}
          canRedo={snapshot.canRedo}
          gridEnabled={snapshot.appState.gridEnabled}
          hasSelection={selectedElements.length > 0}
          onUndo={() => controller.undo()}
          onRedo={() => controller.redo()}
          onZoomOut={() => controller.zoomBy(1 / 1.2)}
          onZoomIn={() => controller.zoomBy(1.2)}
          onResetZoom={() => controller.resetZoom()}
          onFitView={() =>
            controller.scrollToContent(undefined, {
              fitToViewport: true,
              viewportZoomFactor: 0.9,
              maxZoom: 1,
              animate: true,
            })
          }
          onToggleGrid={() => controller.toggleGrid()}
          onExportPng={handleExportPng}
          onExportSvg={handleExportSvg}
        />
      </div>
    </div>
  )
}
