import { CloseIcon, PencilIcon, TrashIcon, UndoIcon } from "@hinacode/icons"
import { type FormEvent, type PointerEvent, startTransition, useEffect, useEffectEvent, useRef, useState } from "react"
import { toast } from "sonner"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { callPromise } from "../../../lib/rpc.ts"
import { m } from "../../../paraglide/messages.js"
import { useDrafts } from "../../../stores/drafts.ts"
import { useUi } from "../../../stores/ui.ts"
import { Button } from "../../ui/button.tsx"
import { Input } from "../../ui/input.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip.tsx"

export interface DeviceSnapshot {
  readonly dataUrl: string
  readonly width: number
  readonly height: number
}

interface Point {
  readonly x: number
  readonly y: number
}

type Stroke = ReadonlyArray<Point>

function strokePath(stroke: Stroke): string {
  const first = stroke[0]
  if (!first) return ""
  if (stroke.length === 1) return `M ${first.x} ${first.y} L ${first.x + 0.01} ${first.y + 0.01}`
  let path = `M ${first.x} ${first.y}`
  for (let index = 1; index < stroke.length; index += 1) {
    const point = stroke[index]
    if (point) path += ` L ${point.x} ${point.y}`
  }
  return path
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.addEventListener("load", () => resolve(image), { once: true })
    image.addEventListener("error", reject, { once: true })
    image.src = dataUrl
  })
}

async function compositeAnnotatedImage(
  snapshot: DeviceSnapshot,
  strokes: ReadonlyArray<Stroke>,
  accentColor: string,
  haloColor: string,
): Promise<string> {
  const image = await loadImage(snapshot.dataUrl)
  const canvas = document.createElement("canvas")
  canvas.width = snapshot.width
  canvas.height = snapshot.height
  const context = canvas.getContext("2d")
  if (!context) return snapshot.dataUrl
  context.drawImage(image, 0, 0, snapshot.width, snapshot.height)
  const lineWidth = Math.max(4, Math.round(Math.max(snapshot.width, snapshot.height) * 0.008))
  context.lineCap = "round"
  context.lineJoin = "round"
  for (const stroke of strokes) {
    if (stroke.length === 0) continue
    const trace = () => {
      const first = stroke[0]
      if (!first) return
      context.beginPath()
      context.moveTo(first.x, first.y)
      if (stroke.length === 1) {
        context.lineTo(first.x + 0.01, first.y + 0.01)
      } else {
        for (let index = 1; index < stroke.length; index += 1) {
          const point = stroke[index]
          if (point) context.lineTo(point.x, point.y)
        }
      }
      context.stroke()
    }
    context.strokeStyle = haloColor
    context.lineWidth = lineWidth + Math.max(3, Math.round(lineWidth * 0.5))
    trace()
    context.strokeStyle = accentColor
    context.lineWidth = lineWidth
    trace()
  }
  return canvas.toDataURL("image/png")
}

interface DeviceAnnotatorProps {
  readonly threadId: string
  readonly deviceName: string
  readonly snapshot: DeviceSnapshot
  readonly onClose: () => void
}

export function DeviceAnnotator({ threadId, deviceName, snapshot, onClose }: DeviceAnnotatorProps) {
  const [strokes, setStrokes] = useState<ReadonlyArray<Stroke>>([])
  const [activeStroke, setActiveStroke] = useState<Stroke | null>(null)
  const [note, setNote] = useState("")
  const [attaching, setAttaching] = useState(false)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const drawingRef = useRef(false)
  const activeStrokeRef = useRef<Stroke | null>(null)
  const handleClose = useEffectEvent(onClose)
  const handleUndo = useEffectEvent(() => setStrokes((previous) => previous.slice(0, -1)))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        handleClose()
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
        event.preventDefault()
        handleUndo()
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [])

  const pointFromEvent = (event: PointerEvent<SVGSVGElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.min(
      snapshot.width,
      Math.max(0, ((event.clientX - rect.left) / Math.max(1, rect.width)) * snapshot.width),
    )
    const y = Math.min(
      snapshot.height,
      Math.max(0, ((event.clientY - rect.top) / Math.max(1, rect.height)) * snapshot.height),
    )
    return { x, y }
  }

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drawingRef.current = true
    const next: Stroke = [pointFromEvent(event)]
    activeStrokeRef.current = next
    setActiveStroke(next)
  }

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current) return
    const point = pointFromEvent(event)
    const next: Stroke = activeStrokeRef.current ? [...activeStrokeRef.current, point] : [point]
    activeStrokeRef.current = next
    setActiveStroke(next)
  }

  const finishStroke = (event: PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current) return
    drawingRef.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const finished = activeStrokeRef.current
    activeStrokeRef.current = null
    setActiveStroke(null)
    if (finished && finished.length > 0) setStrokes((previous) => [...previous, finished])
  }

  const attach = () => {
    if (attaching) return
    const svg = svgRef.current
    const accentColor = svg ? getComputedStyle(svg).color : "currentColor"
    const haloColor = getComputedStyle(document.body).backgroundColor
    setAttaching(true)
    startTransition(async () => {
      try {
        const dataUrl = await compositeAnnotatedImage(snapshot, strokes, accentColor, haloColor)
        const staged = await callPromise("attachments.stage", {
          threadId,
          source: {
            dataUrl,
            name: `${deviceName}-annotated.png`,
          },
        })
        const drafts = useDrafts.getState()
        drafts.addAttachments(threadId, [staged])
        const trimmedNote = note.trim()
        if (trimmedNote !== "") drafts.appendBlock(threadId, trimmedNote)
        useUi.getState().requestComposerFocus()
        toast.success(m.devices_annotate_attached())
        onClose()
      } catch (cause) {
        toast.error(errorMessage(cause))
      } finally {
        setAttaching(false)
      }
    })
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    attach()
  }

  const displayStrokes = activeStroke ? [...strokes, activeStroke] : strokes
  const strokeWidth = Math.max(4, Math.round(Math.max(snapshot.width, snapshot.height) * 0.008))
  const haloWidth = strokeWidth + Math.max(3, Math.round(strokeWidth * 0.5))

  return (
    <dialog
      open
      aria-label={m.devices_annotate_title()}
      className="absolute inset-0 z-30 m-0 flex size-full max-h-none max-w-none animate-fade-in flex-col border-0 bg-background/95 p-0 text-foreground backdrop-blur-sm"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2.5">
        <PencilIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{m.devices_annotate_title()}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.devices_annotate_undo()}
                disabled={strokes.length === 0 || attaching}
                action={() => setStrokes((previous) => previous.slice(0, -1))}
              />
            }
          >
            <UndoIcon aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{m.devices_annotate_undo()}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.devices_annotate_clear()}
                disabled={strokes.length === 0 || attaching}
                action={() => setStrokes([])}
              />
            }
          >
            <TrashIcon aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{m.devices_annotate_clear()}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.devices_remove()}
                disabled={attaching}
                onClick={onClose}
              />
            }
          >
            <CloseIcon aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{m.devices_remove()}</TooltipContent>
        </Tooltip>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
        <div
          style={{ aspectRatio: `${snapshot.width} / ${snapshot.height}` }}
          className="relative max-h-full max-w-full overflow-hidden rounded-lg border border-border bg-muted/30 shadow-md"
        >
          <img
            src={snapshot.dataUrl}
            alt={m.devices_screen({ name: deviceName })}
            draggable={false}
            className="block size-full object-contain select-none"
          />
          <svg
            ref={svgRef}
            viewBox={`0 0 ${snapshot.width} ${snapshot.height}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            className="absolute inset-0 size-full cursor-crosshair touch-none text-destructive"
          >
            {displayStrokes.map((stroke, index) => {
              const path = strokePath(stroke)
              return (
                <g key={`${index}-${stroke.length}`}>
                  <path
                    d={path}
                    fill="none"
                    className="stroke-background/80"
                    strokeWidth={haloWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d={path}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              )
            })}
          </svg>
        </div>
      </div>

      <form onSubmit={onSubmit} className="flex shrink-0 items-center gap-1.5 border-t border-border px-2.5 py-2">
        <Input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          aria-label={m.devices_annotate_note_placeholder()}
          placeholder={m.devices_annotate_note_placeholder()}
          disabled={attaching}
          className="h-7 min-w-0 flex-1 text-xs"
        />
        <Button type="submit" variant="default" size="sm" disabled={attaching}>
          {m.devices_annotate_attach()}
        </Button>
      </form>
    </dialog>
  )
}
