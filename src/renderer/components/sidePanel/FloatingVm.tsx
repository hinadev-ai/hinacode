import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { Suspense, useRef, useState } from "react"
import { callPromise, threadVmAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { useUi, VM_FLOATING_BOUNDS } from "../../stores/ui.ts"
import { ResizeHandle } from "../ResizeHandle.tsx"
import {
  ControlButton,
  ControlStatus,
  IconAction,
  type RunningVm,
  ScreenFallback,
  ScreenshotButton,
  showVmFullscreen,
  SoundButton,
  useVmAction,
  VmScreen,
  useVmDrop,
} from "./TinyVmView.tsx"
import { FullscreenIcon, PipExitIcon } from "@hinacode/icons"

export default function FloatingVm({ threadId }: { threadId: string }) {
  const vm = useAtomValue(threadVmAtom(threadId))
  if (!AsyncResult.isSuccess(vm) || vm.value.status !== "running") return null
  return <FloatingScreen threadId={threadId} vm={vm.value} />
}

function FloatingScreen({ threadId, vm }: { threadId: string; vm: RunningVm }) {
  const { pending, error, run } = useVmAction()
  const drop = useVmDrop(threadId, run)
  const width = useUi((state) => state.vmFloatingWidth)
  const setWidth = useUi((state) => state.setVmFloatingWidth)
  const setPlacement = useUi((state) => state.setVmPlacement)
  const sound = useUi((state) => state.vmSounds[threadId])
  const setVmSound = useUi((state) => state.setVmSound)
  const ref = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const listening = sound?.sandboxId === vm.sandboxId && sound.unavailable === null
  const waiting = vm.control === "user" && vm.agentWaiting
  const control = <ControlButton threadId={threadId} vm={vm} pending={pending} run={run} />

  return (
    <div ref={ref} style={{ width }} className="relative max-w-full shrink-0">
      <ResizeHandle
        label={m.vm_floating_resize()}
        edge="left"
        targetRef={ref}
        bounds={VM_FLOATING_BOUNDS}
        onResize={setWidth}
        onReset={() => setWidth(null)}
      />
      <section
        aria-label={m.panel_tab_tiny_vm()}
        className={cn(
          "flex flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg",
          vm.control === "user" && "outline-2 outline-offset-2 outline-working",
          waiting && "border-attention",
        )}
      >
        <div className="@container/vm-controls flex h-8 shrink-0 items-center gap-1 border-b border-border pr-1 pl-2.5">
          <ControlStatus vm={vm} />
          {control}
          <SoundButton threadId={threadId} sandboxId={vm.sandboxId} />
          <ScreenshotButton threadId={threadId} run={run} />
          <IconAction icon={FullscreenIcon} label={m.vm_fullscreen()} onClick={() => showVmFullscreen(threadId)} />
          <IconAction icon={PipExitIcon} label={m.vm_dock()} onClick={() => setPlacement(threadId, "panel")} />
        </div>
        {error && (
          <p role="alert" className="border-b border-border px-2.5 py-1 text-xs text-destructive">
            {error}
          </p>
        )}
        <Suspense fallback={<ScreenFallback />}>
          <VmScreen
            key={`${vm.sandboxId}:${attempt}`}
            threadId={threadId}
            vm={vm}
            bare
            fullscreenControls={control}
            listening={listening}
            onSoundError={(message) => setVmSound(threadId, { sandboxId: vm.sandboxId, unavailable: message })}
            onHandBack={() => run(() => callPromise("vm.control", { threadId, control: "agent" }))}
            // oxlint-disable-next-line hinacode/prefer-start-transition -- a transition would hold this back until every pending async action in the app settles
            onReconnect={() => setAttempt((count) => count + 1)}
            drop={drop}
          />
        </Suspense>
      </section>
    </div>
  )
}
