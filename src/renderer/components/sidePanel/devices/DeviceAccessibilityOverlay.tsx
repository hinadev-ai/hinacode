import { CloseIcon, RefreshIcon, SpinnerIcon } from "@hinacode/icons"
import { cn } from "cn"
import { type RefObject, startTransition, useEffect, useEffectEvent, useState } from "react"
import {
  type DeviceElement,
  type DeviceId,
  type DeviceScreen as Screen,
  shownScreen,
} from "../../../../shared/device.ts"
import { deviceElementLabel } from "../../../lib/elementPicker.ts"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { callPromise } from "../../../lib/rpc.ts"
import { m } from "../../../paraglide/messages.js"
import { Button } from "../../ui/button.tsx"
import type { FrameShape } from "./deviceSession.ts"

interface ScreenBox {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly borderRadius: string
}

const clampPercent = (value: number) => Math.min(100, Math.max(0, value))

export function useDeviceAccessibility(threadId: string, deviceId: DeviceId) {
  const [elements, setElements] = useState<ReadonlyArray<DeviceElement>>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = () => {
    setLoading(true)
    setError(null)
    startTransition(async () => {
      try {
        const result = await callPromise("device.describe", { threadId, device: deviceId })
        setElements(result)
      } catch (cause) {
        setError(errorMessage(cause))
      } finally {
        setLoading(false)
      }
    })
  }

  return { elements, loading, error, refresh }
}

export type DeviceAccessibilityState = ReturnType<typeof useDeviceAccessibility>

interface DeviceAccessibilityOverlayProps {
  readonly state: DeviceAccessibilityState
  readonly screen: Screen
  readonly shape: FrameShape
  readonly canvasRef: RefObject<HTMLCanvasElement | null>
  readonly stageRef: RefObject<HTMLDivElement | null>
  readonly onSelect: (element: DeviceElement) => void
  readonly onClose: () => void
}

export function DeviceAccessibilityOverlay({
  state,
  screen,
  shape,
  canvasRef,
  stageRef,
  onSelect,
  onClose,
}: DeviceAccessibilityOverlayProps) {
  const [box, setBox] = useState<ScreenBox | null>(null)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const handleClose = useEffectEvent(onClose)

  useEffect(() => {
    const stage = stageRef.current
    const canvas = canvasRef.current
    if (!stage || !canvas) return

    const measure = () => {
      const stageRect = stage.getBoundingClientRect()
      const canvasRect = canvas.getBoundingClientRect()
      if (canvasRect.width <= 0 || canvasRect.height <= 0) return
      const borderRadius = canvas.parentElement ? getComputedStyle(canvas.parentElement).borderRadius : "0px"
      const next: ScreenBox = {
        left: canvasRect.left - stageRect.left,
        top: canvasRect.top - stageRect.top,
        width: canvasRect.width,
        height: canvasRect.height,
        borderRadius,
      }
      setBox((previous) =>
        previous &&
        previous.left === next.left &&
        previous.top === next.top &&
        previous.width === next.width &&
        previous.height === next.height &&
        previous.borderRadius === next.borderRadius
          ? previous
          : next,
      )
    }

    const resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(stage)
    resizeObserver.observe(canvas)

    let mutationObserver: MutationObserver | null = null
    if (canvas.parentElement) {
      mutationObserver = new MutationObserver(measure)
      mutationObserver.observe(canvas.parentElement, { attributes: true, attributeFilter: ["style"] })
    }

    return () => {
      resizeObserver.disconnect()
      mutationObserver?.disconnect()
    }
  }, [stageRef, canvasRef])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      handleClose()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [])

  const dims = shownScreen(shape, screen)
  const visibleElements = state.elements
    .filter((element) => element.frame.width > 0 && element.frame.height > 0)
    .toSorted((left, right) => right.frame.width * right.frame.height - left.frame.width * left.frame.height)

  const activeElement = activeIndex !== null ? (visibleElements[activeIndex] ?? null) : null
  const hudAtTop =
    activeElement !== null &&
    dims.height > 0 &&
    activeElement.frame.y + activeElement.frame.height / 2 > dims.height * 0.6

  return (
    <section aria-label={m.devices_ax_inspect()} className="pointer-events-none absolute inset-0 z-20">
      {box && dims.width > 0 && dims.height > 0 && (
        <div
          style={{
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
            borderRadius: box.borderRadius,
          }}
          className="pointer-events-auto absolute overflow-hidden"
        >
          {visibleElements.map((element, index) => {
            const left = clampPercent((element.frame.x / dims.width) * 100)
            const top = clampPercent((element.frame.y / dims.height) * 100)
            const width = clampPercent((element.frame.width / dims.width) * 100)
            const height = clampPercent((element.frame.height / dims.height) * 100)
            const label = deviceElementLabel(element)
            const active = activeIndex === index
            return (
              <button
                key={`${element.role}-${element.identifier}-${element.frame.x}-${element.frame.y}-${element.frame.width}-${element.frame.height}-${index}`}
                type="button"
                aria-label={`${label} — ${m.devices_ax_attach()}`}
                style={{
                  left: `${left}%`,
                  top: `${top}%`,
                  width: `${Math.min(width, 100 - left)}%`,
                  height: `${Math.min(height, 100 - top)}%`,
                }}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseLeave={() => setActiveIndex((current) => (current === index ? null : current))}
                onFocus={() => setActiveIndex(index)}
                onBlur={() => setActiveIndex((current) => (current === index ? null : current))}
                onClick={() => onSelect(element)}
                className={cn(
                  "absolute cursor-pointer border border-working/70 bg-working/10 transition-colors hover:z-20 hover:border-working hover:bg-working/25 focus-visible:z-20 focus-visible:border-working focus-visible:bg-working/25 focus-visible:outline-none",
                  active && "z-20 border-working bg-working/25",
                )}
              />
            )
          })}
        </div>
      )}

      <div className="pointer-events-auto absolute top-2 right-2 z-30 flex items-center gap-1 rounded-full border border-border bg-popover/95 py-0.5 pr-1 pl-2.5 text-2xs text-popover-foreground shadow-md backdrop-blur-sm">
        {state.loading ? (
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <SpinnerIcon aria-hidden className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
            <span>{m.devices_ax_loading()}</span>
          </span>
        ) : state.error ? (
          <span role="alert" className="max-w-48 truncate text-destructive" title={state.error}>
            {state.error}
          </span>
        ) : visibleElements.length === 0 ? (
          <span className="text-muted-foreground">{m.devices_ax_empty()}</span>
        ) : (
          <span className="font-medium tabular-nums">{m.devices_ax_elements({ count: visibleElements.length })}</span>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.devices_refresh()}
          disabled={state.loading}
          onClick={state.refresh}
          className="rounded-full"
        >
          <RefreshIcon aria-hidden className={cn(state.loading && "animate-spin motion-reduce:animate-none")} />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.devices_remove()}
          onClick={onClose}
          className="rounded-full"
        >
          <CloseIcon aria-hidden />
        </Button>
      </div>

      {activeElement && (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-2 z-30 flex justify-center",
            hudAtTop ? "top-11" : "bottom-2",
          )}
        >
          <div className="flex max-w-full flex-col gap-1 rounded-lg border border-border bg-popover/95 px-2.5 py-2 text-2xs text-popover-foreground shadow-lg backdrop-blur-sm">
            <div className="flex flex-wrap items-center gap-1.5">
              {activeElement.role !== "" && (
                <span className="rounded bg-working/15 px-1.5 py-0.5 font-mono text-2xs font-medium text-working">
                  {activeElement.role}
                </span>
              )}
              {activeElement.label !== "" && (
                <span className="max-w-52 truncate font-medium text-foreground">{activeElement.label}</span>
              )}
              <span className="ml-auto font-mono text-2xs text-muted-foreground tabular-nums">
                {`${Math.round(activeElement.frame.x)},${Math.round(activeElement.frame.y)} · ${Math.round(activeElement.frame.width)}×${Math.round(activeElement.frame.height)}`}
              </span>
            </div>
            {(activeElement.identifier !== "" || activeElement.value !== "") && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-2xs text-muted-foreground">
                {activeElement.identifier !== "" && (
                  <span className="max-w-56 truncate">{activeElement.identifier}</span>
                )}
                {activeElement.value !== "" && (
                  <span className="max-w-56 truncate text-foreground/80">{activeElement.value}</span>
                )}
              </div>
            )}
            <span className="text-2xs text-muted-foreground">{m.devices_ax_attach()}</span>
          </div>
        </div>
      )}
    </section>
  )
}
