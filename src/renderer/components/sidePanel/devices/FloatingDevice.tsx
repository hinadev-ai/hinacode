import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { type PointerEvent, startTransition, useEffect, useRef, useState } from "react"
import type { ThreadDevice, ThreadDevices } from "../../../../shared/device.ts"
import { threadDevicesAtom } from "../../../lib/rpc.ts"
import { m } from "../../../paraglide/messages.js"
import { deviceTabKey, selectAfterClosing, useShownDeviceTab } from "../../../stores/deviceTabs.ts"
import { DEVICE_FLOATING_BOUNDS, useUi } from "../../../stores/ui.ts"
import { ResizeHandle } from "../../ResizeHandle.tsx"
import { DeviceReady } from "./DeviceReady.tsx"

type ReadyDevice = Extract<ThreadDevice, { phase: "ready" }>

const FLOATING_ASPECT_RATIO = 1.9

export default function FloatingDevice({ threadId }: { threadId: string }) {
  const result = useAtomValue(threadDevicesAtom(threadId))
  if (!AsyncResult.isSuccess(result)) return null
  return <FloatingDevicePicker threadId={threadId} devices={result.value} />
}

function FloatingDevicePicker({ threadId, devices }: { threadId: string; devices: ThreadDevices }) {
  const shown = useShownDeviceTab(threadId, devices)
  const selected = devices.find(
    (entry): entry is ReadyDevice => entry.phase === "ready" && deviceTabKey(entry) === shown,
  )
  const ready = selected ?? devices.find((entry): entry is ReadyDevice => entry.phase === "ready")
  if (!ready) return null
  return <FloatingDeviceWindow threadId={threadId} devices={devices} ready={ready} />
}

interface FloatingDeviceWindowProps {
  readonly threadId: string
  readonly devices: ThreadDevices
  readonly ready: ReadyDevice
}

function FloatingDeviceWindow({ threadId, devices, ready }: FloatingDeviceWindowProps) {
  const width = useUi((state) => state.deviceFloatingWidth)
  const setWidth = useUi((state) => state.setDeviceFloatingWidth)
  const setPlacement = useUi((state) => state.setDevicePlacement)
  const ref = useRef<HTMLDivElement>(null)
  const stopDragRef = useRef<(() => void) | null>(null)
  const [offset, setOffset] = useState({ x: 0, y: 0 })

  useEffect(() => () => stopDragRef.current?.(), [])

  const onHeaderPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.closest("button, input, a, [role='button']")) return
    event.preventDefault()
    stopDragRef.current?.()
    const startX = event.clientX - offset.x
    const startY = event.clientY - offset.y
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      setOffset({ x: moveEvent.clientX - startX, y: moveEvent.clientY - startY })
    }
    const onUp = () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      stopDragRef.current = null
    }
    stopDragRef.current = onUp
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  const waiting = ready.control === "user" && ready.agentWaiting !== null
  const height = Math.round(width * FLOATING_ASPECT_RATIO)
  const moved = offset.x !== 0 || offset.y !== 0

  return (
    <div
      ref={ref}
      style={{
        width,
        height,
        transform: moved ? `translate3d(${offset.x}px, ${offset.y}px, 0)` : undefined,
      }}
      className="relative flex max-h-full min-h-0 max-w-full shrink flex-col"
    >
      <ResizeHandle
        label={m.devices_floating_label()}
        edge="left"
        targetRef={ref}
        bounds={DEVICE_FLOATING_BOUNDS}
        onResize={setWidth}
        onReset={() => {
          setWidth(null)
          startTransition(() => setOffset({ x: 0, y: 0 }))
        }}
      />
      <section
        aria-label={m.devices_floating_label()}
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg",
          ready.control === "user" && "outline-2 outline-offset-2 outline-working",
          waiting && "border-attention",
        )}
      >
        <DeviceReady
          key={ready.device.id}
          threadId={threadId}
          device={ready}
          bootedOnScreen={false}
          floating
          onHeaderPointerDown={onHeaderPointerDown}
          onDetach={() => {
            selectAfterClosing(threadId, devices, deviceTabKey(ready))
            setPlacement(threadId, "panel")
          }}
        />
      </section>
    </div>
  )
}
