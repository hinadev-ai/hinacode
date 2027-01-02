import { useAtomValue } from "@effect/atom-react"
import { ArrowDownIcon, RefreshIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import type { UpdateState } from "../../shared/domain.ts"
import { toastError } from "../lib/errorMessage.ts"
import { openAppUpdate } from "../lib/openAppUpdate.ts"
import { callPromise, updateStatusAtom } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { m } from "../paraglide/messages.js"
import { useUi } from "../stores/ui.ts"
import { Button } from "./ui/button.tsx"
import { FieldError } from "./ui/field.tsx"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"

export function AppUpdateButton() {
  return inBrowser() ? null : <DesktopUpdateButton />
}

function DesktopUpdateButton() {
  const status = AsyncResult.getOrElse(useAtomValue(updateStatusAtom(null)), () => null)
  const open = useUi((state) => state.updateOpen)
  if (status === null) return null
  const { current, state } = status
  const version = `${m.settings_version()} ${current}`
  const label = state.type === "ready" || state.type === "downloading" ? stateText(state) : version

  return (
    <Popover open={open} onOpenChange={(next) => (next ? openAppUpdate() : useUi.getState().setUpdateOpen(false))}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} className="relative" />}>
              <UpdateIcon state={state} />
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-64 gap-2 p-3">
        <PopoverTitle className="text-sm font-medium tabular-nums">{version}</PopoverTitle>
        {state.type === "failed" ? (
          <FieldError>{stateText(state)}</FieldError>
        ) : (
          <output className="text-xs wrap-anywhere text-muted-foreground empty:hidden">{stateText(state)}</output>
        )}
        {state.type === "ready" && (
          <Button size="sm" action={() => callPromise("updates.install", undefined).catch(toastError)}>
            {m.update_restart()}
          </Button>
        )}
        {state.type === "failed" && (
          <Button variant="outline" size="sm" action={() => callPromise("updates.check", undefined).catch(toastError)}>
            {m.common_retry()}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}

function UpdateIcon({ state }: { state: UpdateState }) {
  if (state.type === "downloading")
    return <ArrowDownIcon aria-hidden className="animate-pulse motion-reduce:animate-none" />
  return (
    <>
      <RefreshIcon
        aria-hidden
        className={state.type === "checking" ? "animate-spin motion-reduce:animate-none" : undefined}
      />
      {state.type === "ready" && (
        <span aria-hidden className="absolute inset-e-1 top-1 size-2 rounded-full bg-success ring-2 ring-sidebar" />
      )}
    </>
  )
}

const stateText = (state: UpdateState) => {
  switch (state.type) {
    case "unsupported":
      return m.update_unsupported()
    case "idle":
      return ""
    case "checking":
      return m.update_checking()
    case "upToDate":
      return m.update_up_to_date()
    case "downloading":
      return m.update_downloading({ version: state.version })
    case "ready":
      return m.update_ready_tooltip({ version: state.version })
    case "failed":
      return m.update_failed({ message: state.message })
  }
}
