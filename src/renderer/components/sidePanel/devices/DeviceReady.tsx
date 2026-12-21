import {
  CameraIcon,
  CopyIcon,
  CursorIcon,
  HeadphonesIcon,
  ImageIcon,
  KeyboardIcon,
  MoreVerticalIcon,
  PencilIcon,
  PipExitIcon,
  PipIcon,
  SaveIcon,
  TerminalIcon,
  ToolsIcon,
  WarningIcon,
} from "@hinacode/icons"
import { cn } from "cn"
import { type PointerEvent, startTransition, useEffect, useEffectEvent, useId, useRef, useState } from "react"
import { RiAndroidLine, RiAppleLine } from "react-icons/ri"
import { toast } from "sonner"
import type {
  DeviceButton,
  DeviceCommand,
  DeviceElement,
  DeviceId,
  DeviceScreen as Screen,
  ThreadDevice,
} from "../../../../shared/device.ts"
import { deviceElementLabel } from "../../../lib/elementPicker.ts"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { callPromise, onPushEvent } from "../../../lib/rpc.ts"
import { inBrowser } from "../../../lib/runtime.ts"
import { m } from "../../../paraglide/messages.js"
import { useDrafts } from "../../../stores/drafts.ts"
import { useUi } from "../../../stores/ui.ts"
import { Button } from "../../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../ui/dropdown-menu.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip.tsx"
import { IconAction, useVmAction } from "../TinyVmView.tsx"
import { AgentCaption, type ShownAgentAction } from "./AgentActivity.tsx"
import { DeleteDeviceDialog, deleteDeviceLabel } from "./DeleteDeviceDialog.tsx"
import { DeviceAccessibilityOverlay, useDeviceAccessibility } from "./DeviceAccessibilityOverlay.tsx"
import { DeviceAnnotator, type DeviceSnapshot } from "./DeviceAnnotator.tsx"
import { DeviceControlsRail } from "./DeviceControlsRail.tsx"
import { DeviceLogsDrawer, useDeviceLogs } from "./DeviceLogsDrawer.tsx"
import { DeviceScreen } from "./DeviceScreen.tsx"
import { DeviceTelemetryPill } from "./DeviceTelemetryPill.tsx"
import { DeviceToolsDrawer } from "./DeviceToolsDrawer.tsx"
import { type FrameShape, openDeviceSession, type ScreenSession } from "./deviceSession.ts"
import { DeviceSound } from "./deviceSound.ts"

type ReadyDevice = Extract<ThreadDevice, { phase: "ready" }>
type Appearance = "light" | "dark"

const appearanceKey = (deviceId: string) => `hinacode.deviceAppearance.${deviceId}`
const hardwareKeyboardKey = "hinacode.deviceHardwareKeyboard"

const PICK_PADDING = 4
const STACKED_DRAWER_MIN_HEIGHT = 680

function fileNameOf(path: string) {
  const normalized = path.replace(/[\\/]+$/, "")
  const index = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"))
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

function cropScreen(canvas: HTMLCanvasElement, screen: Screen, shape: FrameShape, element: DeviceElement | null) {
  const long = Math.max(screen.width, screen.height)
  const short = Math.min(screen.width, screen.height)
  const landscape = shape.orientation === "landscape"
  const scaleX = canvas.width / (landscape ? long : short)
  const scaleY = canvas.height / (landscape ? short : long)
  let rect = { x: 0, y: 0, width: canvas.width, height: canvas.height }
  if (element) {
    const { frame } = element
    const left = Math.max(0, Math.floor(frame.x * scaleX - PICK_PADDING))
    const top = Math.max(0, Math.floor(frame.y * scaleY - PICK_PADDING))
    const right = Math.min(canvas.width, Math.ceil((frame.x + frame.width) * scaleX + PICK_PADDING))
    const bottom = Math.min(canvas.height, Math.ceil((frame.y + frame.height) * scaleY + PICK_PADDING))
    if (right - left >= 1 && bottom - top >= 1) rect = { x: left, y: top, width: right - left, height: bottom - top }
  }
  const crop = document.createElement("canvas")
  crop.width = rect.width
  crop.height = rect.height
  crop.getContext("2d")?.drawImage(canvas, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height)
  return crop.toDataURL("image/png")
}

function canvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
}

interface DeviceReadyProps {
  readonly threadId: string
  readonly device: ReadyDevice
  readonly onDetach: () => void
  readonly bootedOnScreen: boolean
  readonly floating?: boolean
  readonly compact?: boolean
  readonly onHeaderPointerDown?: (event: PointerEvent<HTMLDivElement>) => void
}

export function DeviceReady({
  threadId,
  device: ready,
  onDetach,
  bootedOnScreen,
  floating = false,
  compact = false,
  onHeaderPointerDown,
}: DeviceReadyProps) {
  const { device, screen, control, agentWaiting } = ready
  const { pending, error, run } = useVmAction()
  const [commandError, setCommandError] = useState<string | null>(null)
  const [frameError, setFrameError] = useState<string | null>(null)
  const [shape, setShape] = useState<FrameShape | null>(null)
  const [stalled, setStalled] = useState(false)
  const [picking, setPicking] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const [annotatingSnapshot, setAnnotatingSnapshot] = useState<DeviceSnapshot | null>(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [logsOpen, setLogsOpen] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [announcement, setAnnouncement] = useState("")
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [agentAction, setAgentAction] = useState<ShownAgentAction | null>(null)
  const [appearance, setAppearance] = useState<Appearance>(() =>
    localStorage.getItem(appearanceKey(device.id)) === "dark" ? "dark" : "light",
  )
  const [hardwareKeyboard, setHardwareKeyboard] = useState(() => localStorage.getItem(hardwareKeyboardKey) === "on")
  const [softwareKeyboard, setSoftwareKeyboard] = useState(false)
  const [sound, setSound] = useState<{ readonly deviceId: DeviceId; readonly unavailable: string | null } | null>(null)
  const setDevicePlacement = useUi((state) => state.setDevicePlacement)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sessionRef = useRef<ScreenSession | null>(null)
  const hintId = useId()
  const owned = device.ownerThreadId === threadId
  const deviceId = device.id
  const condensed = floating || compact
  const soundSupported = device.platform === "android"
  const soundUnavailable = sound?.deviceId === deviceId ? sound.unavailable : null
  const listening = soundSupported && sound?.deviceId === deviceId && soundUnavailable === null
  const logs = useDeviceLogs(threadId, deviceId)
  const accessibility = useDeviceAccessibility(threadId, deviceId)

  useEffect(() => {
    if (!listening) return
    const player = new DeviceSound(threadId, deviceId, (message) => setSound({ deviceId, unavailable: message }))
    return () => player.dispose()
  }, [listening, threadId, deviceId])

  useEffect(() => {
    const session = openDeviceSession(threadId, deviceId, {
      onShape: setShape,
      onStalled: setStalled,
      onCommandError: setCommandError,
      onFrameError: setFrameError,
    })
    session.setCanvas(canvasRef.current)
    sessionRef.current = session
    const update = () => session.setVisible(document.visibilityState === "visible")
    update()
    document.addEventListener("visibilitychange", update)
    return () => {
      document.removeEventListener("visibilitychange", update)
      session.dispose()
      sessionRef.current = null
    }
  }, [threadId, deviceId])

  useEffect(
    () =>
      onPushEvent((event) => {
        if (event.type !== "device.agentAction" || event.threadId !== threadId || event.deviceId !== deviceId) return
        setAgentAction((previous) => ({ id: (previous?.id ?? 0) + 1, action: event.action }))
      }),
    [threadId, deviceId],
  )

  const handBack = useEffectEvent(() => {
    if (control === "user") void callPromise("device.control", { threadId, deviceId, control: "agent" }).catch(() => {})
  })
  useEffect(
    () => () => {
      handBack()
    },
    [],
  )

  const onCanvas = (canvas: HTMLCanvasElement | null) => {
    canvasRef.current = canvas
    sessionRef.current?.setCanvas(canvas)
  }

  const send = (command: DeviceCommand) => {
    setCommandError(null)
    sessionRef.current?.command(command)
  }
  const press = (button: DeviceButton) => send({ kind: "button", button })

  const toggleAppearance = () => {
    const next: Appearance = appearance === "dark" ? "light" : "dark"
    startTransition(() => setAppearance(next))
    localStorage.setItem(appearanceKey(device.id), next)
    send({ kind: "appearance", mode: next })
  }

  const toggleHardwareKeyboard = () => {
    const next = !hardwareKeyboard
    setHardwareKeyboard(next)
    localStorage.setItem(hardwareKeyboardKey, next ? "on" : "off")
  }

  const toggleSoftwareKeyboard = () => {
    const next = !softwareKeyboard
    startTransition(() => setSoftwareKeyboard(next))
    send({ kind: "softwareKeyboard", shown: next })
  }

  const toggleTools = () => {
    startTransition(() => {
      if (!toolsOpen) {
        if (logsOpen && rootRef.current && rootRef.current.clientHeight < STACKED_DRAWER_MIN_HEIGHT) {
          setLogsOpen(false)
        }
        setToolsOpen(true)
      } else {
        setToolsOpen(false)
      }
    })
  }

  const toggleLogs = () => {
    if (!logsOpen) {
      startTransition(() => {
        if (toolsOpen && rootRef.current && rootRef.current.clientHeight < STACKED_DRAWER_MIN_HEIGHT) {
          setToolsOpen(false)
        }
        setLogsOpen(true)
      })
      logs.refresh()
    } else {
      startTransition(() => setLogsOpen(false))
    }
  }

  const toggleInspect = () => {
    if (shape === null) return
    if (!inspecting) {
      startTransition(() => {
        setPicking(false)
        setAnnotatingSnapshot(null)
        setInspecting(true)
      })
      accessibility.refresh()
    } else {
      startTransition(() => setInspecting(false))
    }
  }

  const openAnnotator = () => {
    const canvas = canvasRef.current
    if (!canvas || shape === null || canvas.width <= 0 || canvas.height <= 0) return
    const snapshot: DeviceSnapshot = {
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
    }
    startTransition(() => {
      setPicking(false)
      setInspecting(false)
      setAnnotatingSnapshot(snapshot)
    })
  }

  const shake = () => {
    if (device.platform === "android") {
      send({ kind: "key", phase: "down", code: "ControlLeft" })
      send({ kind: "key", phase: "down", code: "KeyM" })
      send({ kind: "key", phase: "up", code: "KeyM" })
      send({ kind: "key", phase: "up", code: "ControlLeft" })
    } else {
      send({ kind: "key", phase: "down", code: "ControlLeft" })
      send({ kind: "key", phase: "down", code: "MetaLeft" })
      send({ kind: "key", phase: "down", code: "KeyZ" })
      send({ kind: "key", phase: "up", code: "KeyZ" })
      send({ kind: "key", phase: "up", code: "MetaLeft" })
      send({ kind: "key", phase: "up", code: "ControlLeft" })
    }
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      stageRef.current?.animate(
        [
          { transform: "translateX(0)" },
          { transform: "translateX(-6px)" },
          { transform: "translateX(6px)" },
          { transform: "translateX(-4px)" },
          { transform: "translateX(4px)" },
          { transform: "translateX(0)" },
        ],
        { duration: 280, easing: "ease-out" },
      )
    }
    toast.success(m.devices_shake_sent())
  }

  const pick = (x: number, y: number) =>
    run(async () => {
      try {
        const picked = await callPromise("device.pick", { threadId, deviceId, x, y })
        const canvas = canvasRef.current
        if (!canvas || !shape) return
        const label = picked ? deviceElementLabel(picked.element) : m.devices_pick_screen({ device: device.name })
        const staged = await callPromise("attachments.stage", {
          threadId,
          source: {
            dataUrl: cropScreen(canvas, { ...screen, ...shape.screen }, shape, picked?.element ?? null),
            name: `${label}.png`,
          },
        })
        useDrafts.getState().addAttachments(threadId, [picked ? { ...staged, deviceElement: picked } : staged])
        startTransition(() => setAnnouncement(m.devices_pick_added({ element: label })))
        useUi.getState().requestComposerFocus()
      } finally {
        startTransition(() => setPicking(false))
      }
    })

  const attachInspectedElement = (element: DeviceElement) =>
    run(async () => {
      const canvas = canvasRef.current
      if (!canvas || !shape) return
      const label = deviceElementLabel(element)
      const staged = await callPromise("attachments.stage", {
        threadId,
        source: {
          dataUrl: cropScreen(canvas, { ...screen, ...shape.screen }, shape, element),
          name: `${label}.png`,
        },
      })
      useDrafts.getState().addAttachments(threadId, [
        {
          ...staged,
          deviceElement: { device: device.name, platform: device.platform, element },
        },
      ])
      startTransition(() => {
        setAnnouncement(m.devices_pick_added({ element: label }))
        setInspecting(false)
      })
      useUi.getState().requestComposerFocus()
      toast.success(m.devices_pick_added({ element: label }))
    })

  const attachScreenshot = () =>
    run(async () => {
      const canvas = canvasRef.current
      if (!canvas) return
      const staged = await callPromise("attachments.stage", {
        threadId,
        source: {
          dataUrl: canvas.toDataURL("image/png"),
          name: `${device.name}.png`,
        },
      })
      useDrafts.getState().addAttachments(threadId, [staged])
      useUi.getState().requestComposerFocus()
      toast.success(m.devices_screenshot_attached())
    })

  const copyScreenshot = () =>
    run(async () => {
      const canvas = canvasRef.current
      if (!canvas) return
      const blob = await canvasToBlob(canvas)
      if (!blob) return
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
      toast.success(m.devices_screenshot_copied())
    })

  const saveScreenshot = () =>
    run(async () => {
      const canvas = canvasRef.current
      if (!canvas) return
      const attachment = await callPromise("device.screenshot.save", {
        threadId,
        dataUrl: canvas.toDataURL("image/png"),
        name: `${device.name}.png`,
      })
      await callPromise("shell.reveal", { path: attachment.path })
    })

  const downloadScreenshot = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const link = document.createElement("a")
    link.href = canvas.toDataURL("image/png")
    link.download = `${device.name}.png`
    link.click()
  }

  const installApp = (path: string) => {
    startTransition(async () => {
      setInstalling(true)
      try {
        const result = await callPromise("device.install.path", { threadId, device: deviceId, path })
        toast.success(m.devices_installed_app({ app: result.app ?? fileNameOf(path) }))
      } catch (cause) {
        toast.error(errorMessage(cause))
      } finally {
        setInstalling(false)
      }
    })
  }

  const detach = () =>
    run(async () => {
      await callPromise("device.detach", { threadId, deviceId })
      onDetach()
    })
  const shutdown = () => run(() => callPromise("device.shutdown", { threadId, deviceId }))
  const remove = () =>
    run(async () => {
      await callPromise(owned ? "device.detach" : "device.delete", { threadId, deviceId })
      onDetach()
    })
  const handBackToAgent = () => run(() => callPromise("device.control", { threadId, deviceId, control: "agent" }))

  const waiting = control === "user" ? agentWaiting : null
  const status = waiting
    ? m.devices_agent_waiting()
    : control === "user"
      ? m.devices_control_user()
      : m.devices_control_agent()
  const shownError = error ?? commandError ?? frameError
  const PlatformIcon = device.platform === "android" ? RiAndroidLine : RiAppleLine

  const screenshotMenu = (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size={condensed ? "icon-xs" : "icon-sm"}
                  aria-label={m.devices_screenshot_save()}
                  disabled={shape === null || pending}
                />
              }
            >
              <CameraIcon aria-hidden />
            </DropdownMenuTrigger>
          }
        />
        <TooltipContent>{m.devices_screenshot_save()}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onClick={attachScreenshot}>
          <ImageIcon aria-hidden />
          {m.devices_screenshot_attach()}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={openAnnotator}>
          <PencilIcon aria-hidden />
          {m.devices_annotate()}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={copyScreenshot}>
          <CopyIcon aria-hidden />
          {m.devices_screenshot_copy()}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={inBrowser() ? downloadScreenshot : saveScreenshot}>
          <SaveIcon aria-hidden />
          {m.devices_screenshot_save()}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <div ref={rootRef} className={cn("relative flex min-h-0 flex-1 flex-col", bootedOnScreen && "animate-fade-in")}>
      {condensed ? (
        <div
          role="toolbar"
          aria-label={m.devices_toolbar({ name: device.name })}
          onPointerDown={floating ? onHeaderPointerDown : undefined}
          className={cn(
            "flex h-8 shrink-0 items-center gap-1 border-b border-border pr-1 pl-2 select-none",
            floating && "cursor-grab active:cursor-grabbing",
          )}
        >
          <PlatformIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium" title={device.name}>
            {device.name}
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  aria-label={status}
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    waiting ? "bg-attention" : control === "user" ? "bg-working" : "bg-muted-foreground/50",
                  )}
                />
              }
            />
            <TooltipContent>{status}</TooltipContent>
          </Tooltip>
          {control === "user" && (
            <Button variant="outline" size="xs" disabled={pending} onClick={handBackToAgent}>
              {m.devices_hand_back()}
            </Button>
          )}
          {screenshotMenu}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={toolsOpen ? "secondary" : "ghost"}
                  size="icon-xs"
                  aria-label={m.devices_tools()}
                  aria-pressed={toolsOpen}
                  onClick={toggleTools}
                  className={cn(toolsOpen && "text-primary")}
                />
              }
            >
              <ToolsIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.devices_tools()}</TooltipContent>
          </Tooltip>
          {!floating && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant={logsOpen ? "secondary" : "ghost"}
                    size="icon-xs"
                    aria-label={m.devices_logs()}
                    aria-pressed={logsOpen}
                    onClick={toggleLogs}
                    className={cn(logsOpen && "text-primary")}
                  />
                }
              >
                <TerminalIcon aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{m.devices_logs()}</TooltipContent>
            </Tooltip>
          )}
          {floating && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={m.devices_dock()}
                    onClick={() => setDevicePlacement(threadId, "panel")}
                  />
                }
              >
                <PipExitIcon aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{m.devices_dock()}</TooltipContent>
            </Tooltip>
          )}
        </div>
      ) : (
        <div
          role="toolbar"
          aria-label={m.devices_toolbar({ name: device.name })}
          className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border px-2"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5 pr-1">
            <span
              aria-live="polite"
              title={status}
              className={cn(
                "flex min-w-0 items-center gap-1.5 text-xs",
                waiting
                  ? "font-medium text-attention"
                  : control === "user"
                    ? "text-foreground"
                    : "text-muted-foreground",
              )}
            >
              {waiting ? (
                <WarningIcon aria-hidden className="size-3.5 shrink-0" />
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    control === "user" ? "bg-working" : "bg-muted-foreground/60",
                  )}
                />
              )}
              <span className="truncate">{status}</span>
            </span>
            {control === "user" && (
              <Button variant="outline" size="xs" disabled={pending} onClick={handBackToAgent} className="shrink-0">
                {m.devices_hand_back()}
              </Button>
            )}
          </div>
          {screenshotMenu}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={picking ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={m.devices_pick()}
                  aria-pressed={picking}
                  disabled={shape === null || pending}
                  onClick={() => {
                    startTransition(() => {
                      if (!picking) {
                        setInspecting(false)
                        setAnnotatingSnapshot(null)
                      }
                      setPicking(!picking)
                    })
                  }}
                  className={cn(picking && "text-primary")}
                />
              }
            >
              <CursorIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{picking ? m.devices_pick_cancel() : m.devices_pick()}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={toolsOpen ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={m.devices_tools()}
                  aria-pressed={toolsOpen}
                  onClick={toggleTools}
                  className={cn(toolsOpen && "text-primary")}
                />
              }
            >
              <ToolsIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.devices_tools()}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={logsOpen ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={m.devices_logs()}
                  aria-pressed={logsOpen}
                  onClick={toggleLogs}
                  className={cn(logsOpen && "text-primary")}
                />
              }
            >
              <TerminalIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.devices_logs()}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={hardwareKeyboard ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={m.devices_hardware_keyboard()}
                  aria-pressed={hardwareKeyboard}
                  action={toggleHardwareKeyboard}
                  className={cn(hardwareKeyboard && "text-primary")}
                />
              }
            >
              <KeyboardIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.devices_hardware_keyboard_hint()}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={listening ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={m.devices_sound()}
                  aria-pressed={soundSupported ? listening : undefined}
                  disabled={!soundSupported}
                  focusableWhenDisabled={!soundSupported}
                  onClick={
                    soundSupported ? () => setSound(listening ? null : { deviceId, unavailable: null }) : undefined
                  }
                  className={cn(listening && "text-primary", soundUnavailable !== null && "text-destructive")}
                />
              }
            >
              <HeadphonesIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent>
              {!soundSupported
                ? m.devices_sound_android_only()
                : soundUnavailable !== null
                  ? m.devices_sound_unavailable({ reason: soundUnavailable })
                  : listening
                    ? m.devices_sound_stop()
                    : m.devices_sound_play()}
            </TooltipContent>
          </Tooltip>
          <IconAction
            icon={PipIcon}
            label={m.devices_float()}
            onClick={() => setDevicePlacement(threadId, "floating")}
          />
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <DropdownMenuTrigger
                    render={<Button variant="ghost" size="icon-sm" aria-label={m.devices_more()} disabled={pending} />}
                  >
                    <MoreVerticalIcon aria-hidden />
                  </DropdownMenuTrigger>
                }
              />
              <TooltipContent>{m.devices_more()}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-44">
              {!owned && <DropdownMenuItem onClick={detach}>{m.devices_detach()}</DropdownMenuItem>}
              <DropdownMenuItem onClick={shutdown}>{m.devices_shutdown()}</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => startTransition(() => setConfirmingDelete(true))}>
                {deleteDeviceLabel(device.platform)}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      {shownError && (
        <p role="alert" className="border-b border-border px-3 py-1.5 text-xs text-destructive">
          {shownError}
        </p>
      )}
      {toolsOpen && (
        <DeviceToolsDrawer
          threadId={threadId}
          deviceId={deviceId}
          onOpenUrl={(url) => send({ kind: "openUrl", url })}
        />
      )}
      <div
        className={cn(
          "relative flex flex-1 items-center",
          floating ? "min-h-0 gap-2 p-2" : compact ? "min-h-48 gap-1.5 p-2" : "min-h-48 gap-2 p-3",
        )}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col self-stretch">
          <div ref={stageRef} className="relative flex min-h-0 flex-1 flex-col">
            <DeviceScreen
              canvasRef={canvasRef}
              onCanvas={onCanvas}
              sessionRef={sessionRef}
              name={device.name}
              platform={device.platform}
              screen={screen}
              shape={shape}
              control={control}
              hardwareKeyboard={hardwareKeyboard}
              stalled={stalled}
              picking={picking}
              installing={installing}
              hintId={hintId}
              agentAction={agentAction}
              agentWaiting={waiting}
              onPick={pick}
              onCancelPick={() => startTransition(() => setPicking(false))}
              onInstallPath={installApp}
            />
            {inspecting && shape && (
              <DeviceAccessibilityOverlay
                state={accessibility}
                screen={screen}
                shape={shape}
                canvasRef={canvasRef}
                stageRef={stageRef}
                onSelect={attachInspectedElement}
                onClose={() => startTransition(() => setInspecting(false))}
              />
            )}
            {picking ? (
              <output className="pointer-events-none absolute inset-x-3 bottom-3 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
                {m.devices_pick_hint()}
              </output>
            ) : !inspecting ? (
              <AgentCaption
                shown={agentAction}
                waiting={waiting}
                onDone={() => startTransition(() => setAgentAction(null))}
              />
            ) : null}
          </div>
          <DeviceTelemetryPill device={device} screen={screen} shape={shape} stalled={stalled} compact={condensed} />
        </div>
        <DeviceControlsRail
          platform={device.platform}
          posture={shape?.posture}
          appearance={appearance}
          softwareKeyboard={softwareKeyboard}
          inspecting={inspecting}
          canInspect={shape !== null && !pending}
          canAnnotate={shape !== null && !pending}
          compact={condensed}
          onButton={press}
          onRotate={() => send({ kind: "rotate" })}
          onShake={shake}
          onPosture={(posture) => send({ kind: "posture", posture })}
          onToggleAppearance={toggleAppearance}
          onToggleSoftwareKeyboard={toggleSoftwareKeyboard}
          onToggleInspect={toggleInspect}
          onAnnotate={openAnnotator}
        />
      </div>
      {logsOpen && !floating && (
        <DeviceLogsDrawer
          threadId={threadId}
          deviceName={device.name}
          logs={logs}
          onClose={() => startTransition(() => setLogsOpen(false))}
        />
      )}
      {annotatingSnapshot && (
        <DeviceAnnotator
          threadId={threadId}
          deviceName={device.name}
          snapshot={annotatingSnapshot}
          onClose={() => startTransition(() => setAnnotatingSnapshot(null))}
        />
      )}
      <span id={hintId} className="sr-only">
        {m.devices_screen_hint()}
      </span>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <DeleteDeviceDialog
        device={confirmingDelete ? { name: device.name, platform: device.platform, owned } : null}
        onCancel={() => startTransition(() => setConfirmingDelete(false))}
        onDelete={() => {
          startTransition(() => setConfirmingDelete(false))
          remove()
        }}
      />
    </div>
  )
}
