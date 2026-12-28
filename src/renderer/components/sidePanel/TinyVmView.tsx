import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import {
  type DragEvent,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
} from "react"
import type { RpcRequest } from "../../../shared/contract.ts"
import type { Thread, ThreadVm, VmControl, VmTemplate } from "../../../shared/domain.ts"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, threadVmAtom, vmHostAtom } from "../../lib/rpc.ts"
import { inBrowser } from "../../lib/runtime.ts"
import { useSettings } from "../../lib/settings.ts"
import { m } from "../../paraglide/messages.js"
import { useUi } from "../../stores/ui.ts"
import { isSnapshotMissing, PlainSelect, snapshotItems } from "../BoatSpecFields.tsx"
import { ChordKeys } from "../ChordKeys.tsx"
import { Button } from "../ui/button.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx"
import {
  CameraIcon,
  ComputerIcon,
  CursorIcon,
  FullscreenIcon,
  HeadphonesIcon,
  type IconComponent,
  PipExitIcon,
  PipIcon,
  RobotIcon,
  SaveIcon,
  SpinnerIcon,
  UploadIcon,
  WarningIcon,
} from "@hinacode/icons"
import { withCode } from "../withCode.tsx"
import { Link } from "@tanstack/react-router"
import { isLabelCollapsed, VmStopButton } from "./VmStopButton.tsx"
import { VmSound } from "./vmSound.ts"

export const TinyVmScreen = lazy(() => import("./TinyVmScreen.tsx"))
const BoatVmScreen = lazy(() => import("./BoatVmScreen.tsx"))

interface VmScreenProps {
  readonly threadId: string
  readonly vm: RunningVm
  readonly bare?: boolean
  readonly screenId?: string
  readonly fullscreenControls?: ReactNode
  readonly listening?: boolean
  readonly onSoundError?: (message: string) => void
  readonly onHandBack: () => void
  readonly onReconnect: () => void
  readonly drop: VmDrop
}

export const vmScreenKind = (vm: RunningVm) => (vm.provider === "boat" ? "boat" : "noVnc")

export function VmScreen({ vm, listening = false, onSoundError, ...rest }: VmScreenProps) {
  const reportSoundError = useEffectEvent((message: string) => onSoundError?.(message))

  useEffect(() => {
    if (!listening) return
    const player = new VmSound(rest.threadId, reportSoundError)
    return () => player.dispose()
  }, [listening, rest.threadId])

  switch (vmScreenKind(vm)) {
    case "boat":
      return <BoatVmScreen control={vm.control} sandboxId={vm.sandboxId} {...rest} />
    case "noVnc":
      return <TinyVmScreen control={vm.control} {...rest} />
  }
}

export const HAND_BACK_CHORD = "Mod+Escape"

export const vmScreenId = (threadId: string) => `tiny-vm-screen-${threadId}`

export const showVmFullscreen = (threadId: string) =>
  void document.getElementById(vmScreenId(threadId))?.requestFullscreen()

export type RunningVm = Extract<ThreadVm, { status: "running" }>

export function TinyVmView({ thread }: { thread: Thread }) {
  const vm = useAtomValue(threadVmAtom(thread.id))
  const refresh = useAtomRefresh(threadVmAtom(thread.id))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {AsyncResult.builder(vm)
        .onInitial(() => null)
        .onSuccess((state) => <VmState key={thread.id} threadId={thread.id} vm={state} />)
        .onError((cause) => <Failure message={errorMessage(cause)} retry={m.sidebar_retry()} onRetry={refresh} />)
        .orElse(() => null)}
    </div>
  )
}

const carriesFiles = (event: DragEvent<HTMLElement>) => event.dataTransfer.types.includes("Files")

export function useVmDrop(threadId: string, run: (action: () => Promise<unknown>) => void) {
  const dragDepth = useRef(0)
  const [fileDrag, setFileDrag] = useState(false)
  const [dropping, setDropping] = useState(false)

  const copyIntoVm = (paths: ReadonlyArray<string>) => {
    setDropping(true)
    run(async () => {
      try {
        if (paths.length === 0) throw new Error(m.vm_drop_unsupported())
        await callPromise("vm.files.drop", { threadId, paths: [...paths] })
      } finally {
        setDropping(false)
      }
    })
  }

  const dropTarget = {
    onDragEnter: (event: DragEvent<HTMLElement>) => {
      if (!carriesFiles(event)) return
      dragDepth.current += 1
      setFileDrag(true)
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!carriesFiles(event)) return
      dragDepth.current -= 1
      if (dragDepth.current <= 0) {
        dragDepth.current = 0
        setFileDrag(false)
      }
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (carriesFiles(event)) event.preventDefault()
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragDepth.current = 0
      setFileDrag(false)
      const paths = [...event.dataTransfer.files].map((file) => window.hinacode.pathForFile(file))
      copyIntoVm(paths.filter((path) => path !== ""))
    },
  }

  return { fileDrag, dropping, dropTarget }
}

export type VmDrop = ReturnType<typeof useVmDrop>

export function VmDropOverlay({ drop }: { drop: VmDrop }) {
  if (drop.fileDrag) {
    return (
      <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background/80 p-6 text-center outline-2 -outline-offset-8 outline-working outline-dashed">
        <UploadIcon aria-hidden className="size-6" />
        <p className="text-sm">{m.vm_drop_hint()}</p>
      </div>
    )
  }
  if (drop.dropping) {
    return (
      <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/60">
        <Spinner label={m.vm_drop_copying()} />
      </div>
    )
  }
  return null
}

export function useVmAction() {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<unknown>) =>
    startTransition(async () => {
      setError(null)
      try {
        await action()
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  return { pending, error, run }
}

const templateLabel = (template: VmTemplate) =>
  `${template.name} · ${String(Math.round((template.memoryMiB / 1024) * 10) / 10)} GiB`

interface VmTemplateSelectProps {
  readonly id: string
  readonly templates: ReadonlyArray<VmTemplate>
  readonly value: string
  readonly onChange: (name: string) => void
  readonly className?: string
}

export function VmTemplateSelect({ id, templates, value, onChange, className }: VmTemplateSelectProps) {
  const listed = templates.map((template) => ({ value: template.name, label: templateLabel(template) }))
  const items = listed.some((item) => item.value === value) ? listed : [{ value, label: value }, ...listed]
  return (
    <Select items={items} value={value} onValueChange={(next) => typeof next === "string" && onChange(next)}>
      <SelectTrigger id={id} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

type VmStartPick = Omit<RpcRequest<"vm.start">, "threadId">

function VmState({ threadId, vm }: { threadId: string; vm: ThreadVm }) {
  const { pending, error, run } = useVmAction()
  const [pick, setPick] = useState<VmStartPick>({})
  const start = () => run(() => callPromise("vm.start", { threadId, ...pick }))

  // oxlint-disable-next-line hinacode/prefer-start-transition -- a transition would hold this back until every pending async action in the app settles
  const pickers = <VmPickers threadId={threadId} pick={pick} onPick={(next) => setPick({ ...pick, ...next })} />

  switch (vm.status) {
    case "none":
      return (
        <NoVm threadId={threadId} pending={pending} error={error} onStart={start}>
          {pickers}
        </NoVm>
      )
    case "starting":
      return <Spinner label={m.vm_starting()} />
    case "failed":
      return (
        <Failure
          title={m.vm_failed_title()}
          message={error ?? vm.message}
          retry={m.vm_retry()}
          pending={pending}
          onRetry={start}
        >
          {pickers}
        </Failure>
      )
    case "running":
      return <Running threadId={threadId} vm={vm} />
  }
}

function VmPickers({
  threadId,
  pick,
  onPick,
}: {
  threadId: string
  pick: VmStartPick
  onPick: (next: VmStartPick) => void
}) {
  const environment = useThreadEnvironment(threadId)
  const { experimental } = useSettings(environment)
  const host = useAtomValue(vmHostAtom(environment))
  const connected =
    AsyncResult.isSuccess(host) &&
    host.value.status === "connected" &&
    host.value.provider === experimental.tinyVmProvider
      ? host.value
      : null
  const templates = connected?.templates ?? []
  const snapshots = connected?.snapshots ?? null
  const isBoat = experimental.tinyVmProvider === "boat"
  const template = pick.template ?? (isBoat ? experimental.tinyVmBoatSize : experimental.tinyVmTemplate)
  const savedSnapshot = isBoat ? experimental.tinyVmBoatSnapshot : null
  const snapshot = (pick.snapshot === undefined ? savedSnapshot : pick.snapshot) ?? ""

  return (
    <>
      {templates.length > 1 && (
        <div className="flex w-56 flex-col gap-1.5 text-left">
          <label htmlFor={`vm-template-${threadId}`} className="text-xs text-muted-foreground">
            {m.vm_template_label()}
          </label>
          <VmTemplateSelect
            id={`vm-template-${threadId}`}
            templates={templates}
            value={template}
            onChange={(name) => onPick({ template: name })}
            className="w-full"
          />
        </div>
      )}
      {((snapshots !== null && snapshots.length > 0) || savedSnapshot !== null) && (
        <div className="flex w-56 flex-col gap-1.5 text-left">
          <label htmlFor={`vm-snapshot-${threadId}`} className="text-xs text-muted-foreground">
            {m.vm_snapshot_label()}
          </label>
          <PlainSelect
            id={`vm-snapshot-${threadId}`}
            items={snapshotItems(snapshots, snapshot)}
            value={snapshot}
            isInvalid={isSnapshotMissing(snapshots, snapshot)}
            onChange={(name) => onPick({ snapshot: name || null })}
            className="w-full"
          />
          <p className="text-xs text-pretty text-muted-foreground">{m.vm_snapshot_resume_note()}</p>
        </div>
      )}
    </>
  )
}

function NoVm({
  threadId,
  pending,
  error,
  onStart,
  children,
}: {
  threadId: string
  pending: boolean
  error: string | null
  onStart: () => void
  children: ReactNode
}) {
  const environment = useThreadEnvironment(threadId)
  const { experimental } = useSettings(environment)
  const host = useAtomValue(vmHostAtom(environment))
  const hostProblem =
    AsyncResult.isSuccess(host) && host.value.provider === experimental.tinyVmProvider
      ? host.value.status === "notConfigured"
        ? host.value.provider === "boat"
          ? withCode(m.settings_tiny_vm_boat_not_configured())
          : withCode(m.settings_tiny_vm_not_configured())
        : host.value.status === "unreachable"
          ? m.settings_tiny_vm_unreachable({ url: host.value.url, message: host.value.message })
          : null
      : null
  return (
    <Centered>
      <ComputerIcon aria-hidden className="size-6 text-muted-foreground" />
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">{m.vm_empty_title()}</h3>
        {hostProblem === null ? (
          <p className="max-w-64 text-xs text-pretty text-muted-foreground">{m.vm_empty_body()}</p>
        ) : (
          <p role="alert" className="max-w-64 text-xs text-pretty wrap-anywhere text-attention">
            {hostProblem}
          </p>
        )}
      </div>
      {children}
      {hostProblem === null ? (
        <Button variant="outline" size="sm" disabled={pending} onClick={onStart}>
          {m.vm_start()}
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          render={<Link to="/settings" search={{ page: "experimental" }} />}
          nativeButton={false}
        >
          {m.vm_open_settings()}
        </Button>
      )}
      <ActionError error={error} />
    </Centered>
  )
}

function Running({ threadId, vm }: { threadId: string; vm: RunningVm }) {
  const { pending, error, run } = useVmAction()
  const drop = useVmDrop(threadId, run)
  const floating = useUi((state) => state.vmPlacements[threadId] === "floating")
  const setPlacement = useUi((state) => state.setVmPlacement)
  const sound = useUi((state) => state.vmSounds[threadId])
  const setVmSound = useUi((state) => state.setVmSound)
  const [attempt, setAttempt] = useState(0)
  const listening = sound?.sandboxId === vm.sandboxId && sound.unavailable === null
  const control = <ControlButton threadId={threadId} vm={vm} pending={pending} run={run} />
  const request = vm.control === "user" && vm.agentWaiting ? vm.request : undefined

  return (
    <>
      <div className="@container/vm-controls flex h-10 shrink-0 items-center gap-0.5 border-b border-border px-2">
        {control}
        <ControlStatus vm={vm} requestBelow className="mx-1" />
        {vm.profile === "owner" && (
          <IconAction
            icon={SaveIcon}
            label={m.vm_profile_save()}
            onClick={() => run(() => callPromise("vm.profile.save", { threadId }))}
          />
        )}
        <SoundButton threadId={threadId} sandboxId={vm.sandboxId} />
        <ScreenshotButton threadId={threadId} run={run} />
        {!floating && (
          <>
            <IconAction icon={PipIcon} label={m.vm_float()} onClick={() => setPlacement(threadId, "floating")} />
            <IconAction icon={FullscreenIcon} label={m.vm_fullscreen()} onClick={() => showVmFullscreen(threadId)} />
          </>
        )}
        <VmStopButton
          key={vm.sandboxId}
          disabled={pending}
          onStop={() => run(() => callPromise("vm.stop", { threadId }))}
        />
      </div>
      <div aria-live="polite" className="shrink-0">
        {request && (
          <p
            dir="auto"
            className="max-h-24 scrollbar-gutter-auto overflow-y-auto border-b border-border bg-attention/10 px-3 py-1.5 text-xs text-pretty wrap-anywhere text-attention"
          >
            {request}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="border-b border-border px-3 py-1.5 text-xs text-destructive">
          {error}
        </p>
      )}
      {vm.profile === "copy" && (
        <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">{m.vm_profile_copy_note()}</p>
      )}
      {vm.provider === "boat" && (
        <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">{m.vm_boat_keeps_disk()}</p>
      )}
      {floating ? (
        <Centered>
          <PipIcon aria-hidden className="size-6 text-muted-foreground" />
          <p className="max-w-64 text-sm text-pretty">{m.vm_floating_body()}</p>
          <Button variant="outline" size="sm" onClick={() => setPlacement(threadId, "panel")}>
            <PipExitIcon aria-hidden />
            {m.vm_dock()}
          </Button>
        </Centered>
      ) : (
        <div className="min-h-0 flex-1 scrollbar-gutter-stable overflow-auto p-3">
          <Suspense fallback={<ScreenFallback />}>
            <VmScreen
              key={`${vm.sandboxId}:${attempt}`}
              threadId={threadId}
              vm={vm}
              fullscreenControls={control}
              listening={listening}
              onSoundError={(message) => setVmSound(threadId, { sandboxId: vm.sandboxId, unavailable: message })}
              onHandBack={() => run(() => callPromise("vm.control", { threadId, control: "agent" }))}
              // oxlint-disable-next-line hinacode/prefer-start-transition -- a transition would hold this back until every pending async action in the app settles
              onReconnect={() => setAttempt((count) => count + 1)}
              drop={drop}
            />
          </Suspense>
        </div>
      )}
    </>
  )
}

interface ControlStatusProps {
  readonly vm: RunningVm
  readonly requestBelow?: boolean
  readonly className?: string
}

export function ControlStatus({ vm, requestBelow = false, className }: ControlStatusProps) {
  const waiting = vm.control === "user" && vm.agentWaiting
  const request = waiting && !requestBelow ? vm.request : undefined
  const label = waiting
    ? (request ?? m.vm_agent_waiting())
    : vm.control === "user"
      ? m.vm_control_user()
      : m.vm_control_agent()
  const Icon = waiting ? WarningIcon : vm.control === "user" ? CursorIcon : RobotIcon
  return (
    <p
      aria-live="polite"
      title={label}
      className={cn(
        "@container/vm-status flex min-w-3.5 flex-1 items-center gap-1.5 text-xs",
        waiting ? "font-medium text-attention" : vm.control === "user" ? "text-foreground" : "text-muted-foreground",
        className,
      )}
    >
      <Icon aria-hidden className={cn("size-3.5 shrink-0", !waiting && "hidden @max-[4rem]/vm-status:block")} />
      <span className="truncate @max-[4rem]/vm-status:sr-only">{label}</span>
    </p>
  )
}

interface ControlButtonProps {
  readonly threadId: string
  readonly vm: RunningVm
  readonly pending: boolean
  readonly run: (action: () => Promise<unknown>) => void
}

export function ControlButton({ threadId, vm, pending, run }: ControlButtonProps) {
  const labelRef = useRef<HTMLSpanElement>(null)
  const [hinted, setHinted] = useState(false)
  const agentControls = vm.control === "agent"
  const label = agentControls ? m.vm_take_control() : m.vm_hand_back()
  const chord = !agentControls && vmScreenKind(vm) === "noVnc" && <ChordKeys chord={HAND_BACK_CHORD} />
  const Icon = agentControls ? CursorIcon : RobotIcon
  const setControl = (control: VmControl) => run(() => callPromise("vm.control", { threadId, control }))
  return (
    <Tooltip open={hinted} onOpenChange={(open) => setHinted(open && isLabelCollapsed(labelRef.current))}>
      <TooltipTrigger
        render={
          <Button
            variant="outline"
            size="xs"
            disabled={pending}
            onClick={() => setControl(agentControls ? "user" : "agent")}
            className="@max-[22.75rem]/vm-controls:w-7 @max-[22.75rem]/vm-controls:px-0"
          />
        }
      >
        <Icon aria-hidden className="hidden size-3.5 @max-[22.75rem]/vm-controls:block" />
        <span ref={labelRef} className="@max-[22.75rem]/vm-controls:sr-only">
          {label}
        </span>
        {chord && <span className="inline-flex @max-2xl/vm-controls:sr-only">{chord}</span>}
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {chord}
      </TooltipContent>
    </Tooltip>
  )
}

interface VmActionButtonProps {
  readonly threadId: string
  readonly run: (action: () => Promise<unknown>) => void
}

export function SoundButton({ threadId, sandboxId }: { readonly threadId: string; readonly sandboxId: string }) {
  const sound = useUi((state) => state.vmSounds[threadId])
  const setVmSound = useUi((state) => state.setVmSound)
  const unavailable = sound?.sandboxId === sandboxId ? sound.unavailable : null
  const listening = sound?.sandboxId === sandboxId && unavailable === null

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={listening ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label={m.vm_sound()}
            aria-pressed={listening}
            onClick={() => setVmSound(threadId, listening ? null : { sandboxId, unavailable: null })}
            className={cn(listening && "text-primary", unavailable !== null && "text-destructive")}
          />
        }
      >
        <HeadphonesIcon aria-hidden />
      </TooltipTrigger>
      <TooltipContent>
        {unavailable !== null
          ? m.vm_sound_unavailable({ reason: unavailable })
          : listening
            ? m.vm_sound_stop()
            : m.vm_sound_play()}
      </TooltipContent>
    </Tooltip>
  )
}

export function ScreenshotButton({ threadId, run }: VmActionButtonProps) {
  if (inBrowser()) return null
  const save = () =>
    run(async () => {
      const attachment = await callPromise("vm.screenshot.save", { threadId })
      await callPromise("shell.reveal", { path: attachment.path })
    })
  return <IconAction icon={CameraIcon} label={m.vm_screenshot_save()} onClick={save} />
}

interface IconActionProps {
  readonly icon: IconComponent
  readonly label: string
  readonly onClick?: () => void
  readonly disabled?: boolean
  readonly className?: string
}

export function IconAction({ icon: Icon, label, onClick, disabled = false, className }: IconActionProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            onClick={onClick}
            disabled={disabled}
            className={className}
          />
        }
      >
        <Icon aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function ScreenFallback() {
  return (
    <div className="flex aspect-16/10 w-full items-center justify-center rounded-md bg-muted">
      <Spinner label={m.vm_connecting()} />
    </div>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">{children}</div>
}

export function Spinner({ label }: { label: string }) {
  return (
    <output className="flex flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
      <SpinnerIcon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
      {label}
    </output>
  )
}

interface FailureProps {
  readonly children?: ReactNode
  readonly title?: string
  readonly message: string
  readonly retry: string
  readonly pending?: boolean
  readonly onRetry: () => void
}

function Failure({ title, message, retry, pending = false, onRetry, children }: FailureProps) {
  return (
    <Centered>
      <WarningIcon aria-hidden className="size-6 text-destructive" />
      <div role="alert" className="flex flex-col gap-1">
        {title && <h3 className="text-sm font-medium">{title}</h3>}
        <p className="max-w-80 font-mono text-xs wrap-break-word text-muted-foreground">{message}</p>
      </div>
      {children}
      <Button variant="outline" size="sm" disabled={pending} onClick={onRetry}>
        {retry}
      </Button>
    </Centered>
  )
}

function ActionError({ error }: { error: string | null }) {
  if (!error) return null
  return (
    <p role="alert" className="max-w-80 text-xs text-destructive">
      {error}
    </p>
  )
}
