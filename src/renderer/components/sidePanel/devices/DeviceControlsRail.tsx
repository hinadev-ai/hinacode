import {
  BookIcon,
  CodeIcon,
  HomeIcon,
  KeyboardIcon,
  LockIcon,
  MoonIcon,
  PencilIcon,
  PhoneIcon,
  RotateIcon,
  StackIcon,
  SunIcon,
  TabletIcon,
  UndoIcon,
  VolumeDownIcon,
  VolumeUpIcon,
} from "@hinacode/icons"
import { cn } from "cn"
import type { ComponentType } from "react"
import { RiVolumeVibrateLine } from "react-icons/ri"
import type { DeviceButton, DevicePlatform, DevicePosture } from "../../../../shared/device.ts"
import { m } from "../../../paraglide/messages.js"
import { Button } from "../../ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip.tsx"

type RailIcon = ComponentType<{ readonly className?: string; readonly "aria-hidden"?: boolean }>

interface DeviceControlsRailProps {
  readonly platform: DevicePlatform
  readonly posture?: DevicePosture
  readonly appearance: "light" | "dark"
  readonly softwareKeyboard: boolean
  readonly inspecting?: boolean
  readonly canInspect?: boolean
  readonly canAnnotate?: boolean
  readonly compact?: boolean
  readonly onButton: (button: DeviceButton) => void
  readonly onRotate: () => void
  readonly onShake: () => void
  readonly onPosture: (posture: DevicePosture) => void
  readonly onToggleAppearance: () => void
  readonly onToggleSoftwareKeyboard: () => void
  readonly onToggleInspect?: () => void
  readonly onAnnotate?: () => void
}

const postures: ReadonlyArray<{
  readonly posture: DevicePosture
  readonly icon: RailIcon
  readonly label: () => string
  readonly turned?: boolean
}> = [
  { posture: "closed", icon: PhoneIcon, label: m.devices_posture_closed },
  { posture: "halfOpen", icon: BookIcon, label: m.devices_posture_half_open },
  { posture: "flat", icon: TabletIcon, label: m.devices_posture_flat, turned: true },
]

export function DeviceControlsRail({
  platform,
  posture,
  appearance,
  softwareKeyboard,
  inspecting = false,
  canInspect = false,
  canAnnotate = false,
  compact = false,
  onButton,
  onRotate,
  onShake,
  onPosture,
  onToggleAppearance,
  onToggleSoftwareKeyboard,
  onToggleInspect,
  onAnnotate,
}: DeviceControlsRailProps) {
  return (
    <div
      role="toolbar"
      aria-orientation="vertical"
      aria-label={m.devices_controls_rail()}
      className={cn(
        "flex max-h-full shrink-0 scrollbar-none flex-col items-center gap-0.5 overflow-y-auto rounded-full border border-border/80 bg-popover/90 shadow-sm backdrop-blur-sm",
        compact ? "p-0.5" : "p-1",
      )}
    >
      <RailButton icon={HomeIcon} label={m.devices_home()} compact={compact} onClick={() => onButton("home")} />
      {platform === "android" && (
        <>
          <RailButton icon={UndoIcon} label={m.devices_back()} compact={compact} onClick={() => onButton("back")} />
          <RailButton
            icon={StackIcon}
            label={m.devices_recents()}
            compact={compact}
            onClick={() => onButton("recents")}
          />
        </>
      )}
      <RailButton icon={LockIcon} label={m.devices_lock()} compact={compact} onClick={() => onButton("lock")} />
      <RailDivider />
      <RailButton
        icon={VolumeUpIcon}
        label={m.devices_volume_up()}
        compact={compact}
        onClick={() => onButton("volumeUp")}
      />
      <RailButton
        icon={VolumeDownIcon}
        label={m.devices_volume_down()}
        compact={compact}
        onClick={() => onButton("volumeDown")}
      />
      <RailButton icon={RotateIcon} label={m.devices_rotate()} compact={compact} onClick={onRotate} />
      <RailButton icon={RiVolumeVibrateLine} label={m.devices_shake()} compact={compact} onClick={onShake} />
      {posture !== undefined && (
        <>
          <RailDivider />
          {postures.map((item) => (
            <RailButton
              key={item.posture}
              icon={item.icon}
              label={item.label()}
              pressed={posture === item.posture}
              turned={item.turned}
              compact={compact}
              onClick={() => onPosture(item.posture)}
            />
          ))}
        </>
      )}
      <RailDivider />
      <RailButton
        icon={appearance === "dark" ? SunIcon : MoonIcon}
        label={appearance === "dark" ? m.devices_appearance_light() : m.devices_appearance_dark()}
        compact={compact}
        onClick={onToggleAppearance}
      />
      <RailButton
        icon={KeyboardIcon}
        label={m.devices_software_keyboard()}
        pressed={softwareKeyboard}
        compact={compact}
        onClick={onToggleSoftwareKeyboard}
      />
      {(onToggleInspect || onAnnotate) && (
        <>
          <RailDivider />
          {onToggleInspect && (
            <RailButton
              icon={CodeIcon}
              label={m.devices_ax_inspect()}
              pressed={inspecting}
              disabled={!canInspect}
              compact={compact}
              onClick={onToggleInspect}
            />
          )}
          {onAnnotate && (
            <RailButton
              icon={PencilIcon}
              label={m.devices_annotate()}
              disabled={!canAnnotate}
              compact={compact}
              onClick={onAnnotate}
            />
          )}
        </>
      )}
    </div>
  )
}

interface RailButtonProps {
  readonly icon: RailIcon
  readonly label: string
  readonly pressed?: boolean
  readonly disabled?: boolean
  readonly turned?: boolean
  readonly compact: boolean
  readonly onClick: () => void
}

function RailButton({
  icon: Icon,
  label,
  pressed,
  disabled = false,
  turned = false,
  compact,
  onClick,
}: RailButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={pressed ? "secondary" : "ghost"}
            size={compact ? "icon-xs" : "icon-sm"}
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
            className={cn("rounded-full", pressed && "text-primary")}
          />
        }
      >
        <Icon aria-hidden className={cn(turned && "rotate-90")} />
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  )
}

function RailDivider() {
  return <span aria-hidden className="my-0.5 h-px w-4 shrink-0 bg-border" />
}
