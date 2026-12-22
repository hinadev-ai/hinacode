import { cn } from "cn"
import { type Device, type DeviceScreen as Screen, shownScreen } from "../../../../shared/device.ts"
import { m } from "../../../paraglide/messages.js"
import type { FrameShape } from "./deviceSession.ts"

interface DeviceTelemetryPillProps {
  readonly device: Device
  readonly screen: Screen
  readonly shape: FrameShape | null
  readonly stalled: boolean
  readonly compact?: boolean
}

function formatOs(platformLabel: string, osVersion: string) {
  const trimmed = osVersion.trim()
  if (trimmed === "") return platformLabel
  if (trimmed.toLowerCase().startsWith(platformLabel.toLowerCase())) return trimmed
  return `${platformLabel} ${trimmed}`
}

export function DeviceTelemetryPill({ device, screen, shape, stalled, compact = false }: DeviceTelemetryPillProps) {
  const orientation = shape?.orientation ?? "portrait"
  const displayed = shownScreen(shape ?? { orientation }, screen)
  const platformLabel = device.platform === "ios" ? m.devices_ios() : m.devices_android()
  const osLabel = formatOs(platformLabel, device.osVersion)
  const orientationLabel =
    orientation === "landscape" ? m.devices_telemetry_landscape() : m.devices_telemetry_portrait()
  const width = Math.round(displayed.width)
  const height = Math.round(displayed.height)
  const scale = Number.isInteger(screen.scale) ? String(screen.scale) : screen.scale.toFixed(1)
  const summary = `${device.name} · ${osLabel} · ${width}×${height} @${scale}x · ${orientationLabel}`

  return (
    <div className={cn("flex shrink-0 justify-center", compact ? "px-1 pt-1" : "px-2 pt-1.5")}>
      <div
        title={summary}
        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-popover/85 px-2.5 py-0.5 text-2xs text-muted-foreground tabular-nums shadow-xs backdrop-blur-sm"
      >
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", stalled ? "bg-attention" : "bg-success")} />
        <span className="truncate">{summary}</span>
      </div>
    </div>
  )
}
