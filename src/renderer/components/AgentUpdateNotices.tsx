import { useAtom } from "@effect/atom-react"
import { useNavigate } from "@tanstack/react-router"
import { Cause, Exit, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { useEffect } from "react"
import { toast } from "sonner"
import type { AgentUpdate, ProviderId, UpdatableProviderId } from "../../shared/agent.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise, installAgentUpdateAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { useDismissedUpdates } from "../stores/dismissedUpdates.ts"
import { ProviderIcon, providerLabel } from "./ProviderIcon.tsx"
import { Button } from "./ui/button.tsx"
import { ArrowDownCircleFillIcon, CloseIcon } from "@hinacode/icons"

const CHECK_EVERY_MS = 4 * 60 * 60_000

const noticeId = (provider: UpdatableProviderId) => `agent-update:${provider}`
const failureId = (provider: UpdatableProviderId) => `agent-update-failed:${provider}`

export function useAgentUpdateNotices() {
  const navigate = useNavigate()
  useEffect(() => {
    const openSettings = (provider: ProviderId) =>
      void navigate({ to: "/settings", search: { page: "providers", provider } })
    const check = () =>
      callPromise("agents.updates", undefined)
        .then((updates) => {
          const dismissed = useDismissedUpdates.getState().byProvider
          for (const update of updates) {
            if (dismissed[update.provider] === update.latest) continue
            toast.custom(
              (id) => (
                <AgentUpdateNotice update={update} toastId={id} onSettings={() => openSettings(update.provider)} />
              ),
              {
                id: noticeId(update.provider),
                duration: Infinity,
              },
            )
          }
        })
        .catch((cause: unknown) => console.error(`Could not check for agent updates: ${errorMessage(cause)}`))
    void check()
    const timer = setInterval(check, CHECK_EVERY_MS)
    return () => clearInterval(timer)
  }, [navigate])
}

const isSameUpdate = (a: AgentUpdate | undefined, b: AgentUpdate) => a?.current === b.current && a.latest === b.latest

export function useInstallAgentUpdate(update: AgentUpdate) {
  const { provider } = update
  const [result, startInstall] = useAtom(installAgentUpdateAtom(provider), { mode: "promiseExit" })

  const install = () => {
    toast.dismiss(failureId(provider))
    void startInstall(update).then((exit) => {
      if (Exit.isSuccess(exit)) {
        const done = provider === "codex" ? m.agent_update_done_restart : m.agent_update_done
        toast.dismiss(noticeId(provider))
        toast.success(done({ agent: providerLabel[provider](), version: exit.value }))
        return
      }
      const failed = Option.getOrNull(Cause.findErrorOption(exit.cause))
      if (failed !== null && failed.remaining === undefined)
        toast.error(errorMessage(failed.error), { id: failureId(provider), duration: Infinity })
    })
  }

  const failure =
    AsyncResult.isFailure(result) && !result.waiting ? Option.getOrNull(Cause.findErrorOption(result.cause)) : null
  const concerns =
    failure !== null && [failure.attempted, failure.remaining].some((known) => isSameUpdate(known, update))
  const error = concerns ? errorMessage(failure.error) : null
  return { install, isInstalling: result.waiting, error }
}

interface AgentUpdateNoticeProps {
  readonly update: AgentUpdate
  readonly toastId: string | number
  readonly onSettings: () => void
}

function AgentUpdateNotice({ update, toastId, onSettings }: AgentUpdateNoticeProps) {
  const { install, isInstalling, error } = useInstallAgentUpdate(update)
  const agent = providerLabel[update.provider]()

  const dismiss = () => {
    useDismissedUpdates.getState().dismiss(update.provider, update.latest)
    toast.dismiss(toastId)
  }

  return (
    <div className="relative flex w-(--width) flex-col gap-1 rounded-lg border bg-popover p-4 text-sm text-popover-foreground shadow-lg">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.agent_update_dismiss()}
        onClick={dismiss}
        className="absolute top-2 right-2 text-muted-foreground"
      >
        <CloseIcon aria-hidden />
      </Button>
      <p className="flex items-center gap-2 pr-6 font-medium">
        <span className="relative shrink-0">
          <ProviderIcon provider={update.provider} className="size-4" />
          <ArrowDownCircleFillIcon
            aria-hidden
            className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-popover text-success"
          />
        </span>
        {m.agent_update_title({ agent, version: update.latest })}
      </p>
      <p className="text-muted-foreground">{m.agent_update_body()}</p>
      {error && (
        <p role="alert" className="text-xs wrap-break-word text-destructive">
          {error}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onSettings}>
          {m.agent_update_settings()}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={install}
          disabled={isInstalling}
          focusableWhenDisabled
          aria-busy={isInstalling || undefined}
        >
          {isInstalling ? m.agent_update_installing() : m.agent_update_install()}
        </Button>
      </div>
    </div>
  )
}
