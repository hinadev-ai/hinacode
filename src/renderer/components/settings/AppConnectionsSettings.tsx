import { useAtomValue } from "@effect/atom-react"
import { CheckIcon, CopyIcon, ExternalIcon, PlugIcon, TerminalIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { observeVisibleAnimation } from "../../lib/visibleAnimation.ts"
import { startTransition, useEffect, useId, useState } from "react"
import { RiClaudeFill, RiGrokAiFill, RiOpenaiFill } from "react-icons/ri"
import { toast } from "sonner"
import { appIconForName, appIconForRequest, type AppIconId, HERMES_PNG } from "../../../shared/appIcons.ts"
import type { RpcMethod, RpcRequest } from "../../../shared/contract.ts"
import type { AppConnection, AppConnectionsStatus } from "../../../shared/domain.ts"
import { useClouds } from "../../lib/environments.ts"
import { errorMessage, toastError } from "../../lib/errorMessage.ts"
import { formatRelativeTime } from "../../lib/relativeTime.ts"
import { appConnectionsAtom, callPromise } from "../../lib/rpc.ts"
import { useNow, useSecondsNow } from "../../lib/useNow.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { Button } from "../ui/button.tsx"
import { Field, FieldDescription, FieldError, FieldLabel } from "../ui/field.tsx"
import { APP_CATALOG, type AppCatalogEntry, type AppChoice, type AppId, findCatalogApp } from "./appCatalog.ts"
import { SettingsSection, settingsGroupClass, settingsSurfaceClass } from "./SettingsSection.tsx"

const HERMES_DATA_URI = `data:image/png;base64,${HERMES_PNG}`

const listFormats = new Map<string, Intl.ListFormat>()

function formatMachineList(names: ReadonlyArray<string>, locale: string): string {
  let format = listFormats.get(locale)
  if (!format) {
    format = new Intl.ListFormat(locale, { type: "conjunction", style: "narrow" })
    listFormats.set(locale, format)
  }
  return format.format(names)
}

function formatCountdown(untilIso: string, nowMs: number): string | null {
  const remainingSeconds = Math.ceil((Date.parse(untilIso) - nowMs) / 1000)
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return null
  const minutes = Math.floor(remainingSeconds / 60)
  const seconds = remainingSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

function useReachableMachinesLabel(): string {
  const clouds = useClouds()
  const locale = getLocale()
  const reachable = [
    m.environment_this_machine(),
    ...clouds.filter((cloud) => cloud.status === "connected").map((cloud) => cloud.name),
  ]
  return formatMachineList(reachable, locale)
}

function useAppConnectionsAction() {
  const [error, setError] = useState<string | null>(null)
  const run =
    <M extends Extract<RpcMethod, `appConnections.${string}`>>(method: M, input: RpcRequest<M>) =>
    async () => {
      setError(null)
      try {
        await callPromise(method, input)
        return true
      } catch (cause) {
        setError(errorMessage(cause))
        return false
      }
    }
  return { error, run }
}

function openExternal(url: string) {
  window.open(url, "_blank", "noopener,noreferrer")
}

export function AppConnectionsSettings() {
  const status = useAtomValue(appConnectionsAtom)
  const machinesLabel = useReachableMachinesLabel()

  return (
    <div className="flex flex-col gap-8">
      {AsyncResult.builder(status)
        .onSuccess(({ url, waitingUntil, requests, connections }) => (
          <>
            {requests.length > 0 && <PendingRequestsSection requests={requests} />}
            <ConnectSection
              url={url}
              waitingUntil={requests.length === 0 ? waitingUntil : null}
              machinesLabel={machinesLabel}
            />
            {(connections.length > 0 || url !== null) && (
              <ConnectedAppsSection connections={connections} machinesLabel={machinesLabel} />
            )}
          </>
        ))
        .onError((cause) => <FieldError>{errorMessage(cause)}</FieldError>)
        .orElse(() => null)}
    </div>
  )
}

function PendingRequestsSection({ requests }: { readonly requests: AppConnectionsStatus["requests"] }) {
  const headingId = useId()

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-xl border border-attention/30 bg-attention/5 p-4"
    >
      <div className="flex items-center gap-2">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-attention" />
        <h2 id={headingId} className="text-sm font-semibold">
          {m.apps_requests_title()}
        </h2>
      </div>
      <ul className="flex flex-col gap-2">
        {requests.map((request) => (
          <RequestRow key={request.id} request={request} />
        ))}
      </ul>
    </section>
  )
}

function RequestRow({ request }: { readonly request: AppConnectionsStatus["requests"][number] }) {
  const { error, run } = useAppConnectionsAction()
  const icon = appIconForRequest(request.name, request.redirectHost)

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-background/80 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <AppGlyphTile iconId={icon?.id ?? null} fallbackName={request.name} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium" title={request.name}>
            {m.apps_request({ name: request.name })}
          </span>
          <span className="truncate text-xs text-muted-foreground" title={request.redirectHost}>
            {m.apps_request_returns({ host: request.redirectHost })}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            action={async () => {
              await run("appConnections.answer", { id: request.id, approve: false })()
            }}
          >
            {m.apps_deny()}
          </Button>
          <Button
            size="sm"
            action={async () => {
              await run("appConnections.answer", { id: request.id, approve: true })()
            }}
          >
            {m.apps_approve()}
          </Button>
        </div>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </li>
  )
}

function ConnectSection({
  url,
  waitingUntil,
  machinesLabel,
}: {
  readonly url: string | null
  readonly waitingUntil: string | null
  readonly machinesLabel: string
}) {
  const navigate = useNavigate()
  const [selected, setSelected] = useState<AppChoice | null>(null)
  const clouds = useClouds()
  const hasConnectedClouds = clouds.some((cloud) => cloud.status === "connected")

  if (url === null) {
    return (
      <SettingsSection title={m.apps_connect_title()}>
        <div className={cn(settingsSurfaceClass, "flex flex-wrap items-center justify-between gap-4 p-4")}>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-sm font-medium">{m.apps_needs_relay()}</p>
            <p className="text-sm text-pretty text-muted-foreground">{m.apps_needs_relay_hint()}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            action={() => navigate({ to: "/settings", search: { page: "connections" } })}
          >
            {m.apps_open_connections()}
          </Button>
        </div>
      </SettingsSection>
    )
  }

  return (
    <SettingsSection title={m.apps_connect_title()}>
      <div className={cn(settingsSurfaceClass, "flex flex-col gap-4 p-4")}>
        {waitingUntil !== null && <WaitingBanner until={waitingUntil} />}
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">{m.apps_picker_label()}</legend>
          <div className="grid grid-cols-3 gap-2">
            {APP_CATALOG.map((app) => (
              <button
                key={app.id}
                type="button"
                aria-pressed={selected === app.id}
                onClick={() => startTransition(() => setSelected(app.id))}
                className="flex min-w-0 items-center gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2 text-left text-sm font-medium pressable outline-none hover:bg-background focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-background aria-pressed:ring-1 aria-pressed:ring-primary/25"
              >
                <CatalogAppMark id={app.id} />
                <span className="min-w-0 truncate" title={app.name}>
                  {app.name}
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-pressed={selected === "other"}
            onClick={() => startTransition(() => setSelected("other"))}
            className="flex items-center gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2 text-left text-sm pressable outline-none hover:bg-background focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-background aria-pressed:ring-1 aria-pressed:ring-primary/25"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <PlugIcon aria-hidden className="size-4" />
            </span>
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{m.apps_other()}</span>
              <span className="text-xs text-muted-foreground">{m.apps_other_hint()}</span>
            </span>
          </button>
        </fieldset>
        {selected !== null && (
          <AppSetupPanel key={selected} choice={selected} url={url} waiting={waitingUntil !== null} />
        )}
        {hasConnectedClouds && (
          <p className="text-xs text-muted-foreground">{m.apps_reaches_note({ machines: machinesLabel })}</p>
        )}
      </div>
    </SettingsSection>
  )
}

function WaitingBanner({ until }: { readonly until: string }) {
  const now = useSecondsNow()
  const remaining = formatCountdown(until, now)

  return (
    <output className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-attention/30 bg-attention/10 px-3 py-2.5 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        <span
          ref={observeVisibleAnimation}
          aria-hidden
          className="size-2 shrink-0 animate-working-dot rounded-full bg-attention"
        />
        <span className="font-medium tabular-nums">
          {remaining !== null ? m.apps_waiting_countdown({ remaining }) : m.apps_waiting()}
        </span>
      </span>
      {remaining !== null && <span className="text-xs text-muted-foreground">{m.apps_waiting()}</span>}
    </output>
  )
}

function AppSetupPanel({
  choice,
  url,
  waiting,
}: {
  readonly choice: AppChoice
  readonly url: string
  readonly waiting: boolean
}) {
  const [manual, setManual] = useState(false)
  const { error, run } = useAppConnectionsAction()
  const startWaiting = run("appConnections.start", undefined)

  if (choice === "other") {
    return (
      <div className="flex flex-col gap-3 border-t border-foreground/8 pt-4">
        <ActionUrlField url={url} startWaiting={startWaiting} />
        <FieldDescription>{m.apps_instruction()}</FieldDescription>
        {error && <FieldError>{error}</FieldError>}
      </div>
    )
  }

  const app = findCatalogApp(choice)

  return (
    <div className="flex flex-col gap-3 border-t border-foreground/8 pt-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <CatalogAppMark id={app.id} />
          <span className="truncate text-sm font-medium">{app.name}</span>
        </div>
        <button
          type="button"
          onClick={() => startTransition(() => setManual((previous) => !previous))}
          className="text-xs font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:underline"
        >
          {manual
            ? app.handoff.kind === "commands"
              ? m.apps_back_to_commands()
              : m.apps_back_to_setup()
            : m.apps_manual_steps()}
        </button>
      </div>
      {manual ? (
        <ManualSetup app={app} url={url} startWaiting={startWaiting} />
      ) : (
        <QuickSetup app={app} url={url} waiting={waiting} startWaiting={startWaiting} />
      )}
      {error && <FieldError>{error}</FieldError>}
    </div>
  )
}

function QuickSetup({
  app,
  url,
  waiting,
  startWaiting,
}: {
  readonly app: AppCatalogEntry
  readonly url: string
  readonly waiting: boolean
  readonly startWaiting: () => Promise<boolean>
}) {
  const { handoff } = app

  switch (handoff.kind) {
    case "open":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              action={async () => {
                if (await startWaiting()) openExternal(handoff.link(url))
              }}
            >
              <ExternalIcon aria-hidden />
              {m.apps_open_in({ app: app.name })}
            </Button>
          </div>
          <ActionUrlField url={url} startWaiting={startWaiting} />
        </div>
      )
    case "copy-url":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              action={async () => {
                if (!(await startWaiting())) return
                await navigator.clipboard.writeText(url).then(() => toast.success(m.apps_url_copied()), toastError)
                openExternal(handoff.link)
              }}
            >
              <ExternalIcon aria-hidden />
              {m.apps_copy_url_and_open({ app: app.name })}
            </Button>
          </div>
          <ActionUrlField url={url} startWaiting={startWaiting} />
        </div>
      )
    case "copy-message": {
      const message = handoff.message(url)
      return (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              action={async () => {
                if (!(await startWaiting())) return
                await navigator.clipboard
                  .writeText(message)
                  .then(() => toast.success(m.apps_message_copied()), toastError)
                openExternal(handoff.link)
              }}
            >
              <ExternalIcon aria-hidden />
              {m.apps_copy_message_and_open({ app: app.name })}
            </Button>
          </div>
          <ActionCopyRow
            label={m.apps_message_label()}
            value={message}
            copyLabel={m.apps_message_copy()}
            startWaiting={startWaiting}
          />
        </div>
      )
    }
    case "commands": {
      const commands = handoff.commands(url)
      return (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-2">
            {commands.map((command) => (
              <CommandRow key={command} command={command} startWaiting={startWaiting} />
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FieldDescription>{commands.length > 1 ? m.apps_commands_hint() : m.apps_command_hint()}</FieldDescription>
            {!waiting && (
              <Button
                variant="outline"
                size="sm"
                action={async () => {
                  await startWaiting()
                }}
              >
                {m.apps_start_waiting()}
              </Button>
            )}
          </div>
        </div>
      )
    }
  }
}

function ManualSetup({
  app,
  url,
  startWaiting,
}: {
  readonly app: AppCatalogEntry
  readonly url: string
  readonly startWaiting: () => Promise<boolean>
}) {
  const message = app.handoff.kind === "copy-message" ? app.handoff.message(url) : null

  return (
    <div className="flex flex-col gap-3">
      <ActionUrlField url={url} startWaiting={startWaiting} />
      {message !== null && (
        <ActionCopyRow
          label={m.apps_message_label()}
          value={message}
          copyLabel={m.apps_message_copy()}
          startWaiting={startWaiting}
        />
      )}
      <ol className="list-decimal space-y-1.5 ps-5 text-sm text-muted-foreground">
        {app.steps.map((step, index) => (
          <li key={index}>{step()}</li>
        ))}
      </ol>
    </div>
  )
}

function ActionUrlField({
  url,
  startWaiting,
}: {
  readonly url: string
  readonly startWaiting: () => Promise<boolean>
}) {
  const fieldId = useId()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const copyAndWait = async () => {
    if (!(await startWaiting())) return
    await navigator.clipboard.writeText(url).then(() => setCopied(true), toastError)
  }

  return (
    <Field className="min-w-0">
      <FieldLabel htmlFor={fieldId}>{m.apps_url_label()}</FieldLabel>
      <div className="flex items-center gap-2">
        <output
          id={fieldId}
          className="min-w-0 flex-1 rounded-lg border border-input bg-background/70 px-2.5 py-1.5 font-mono text-xs wrap-anywhere"
          title={url}
        >
          {url}
        </output>
        <Button variant="outline" action={copyAndWait}>
          {copied ? <CheckIcon aria-hidden className="text-success" /> : <CopyIcon aria-hidden />}
          {copied ? m.common_copied() : m.apps_url_copy()}
        </Button>
      </div>
    </Field>
  )
}

function ActionCopyRow({
  label,
  value,
  copyLabel,
  startWaiting,
}: {
  readonly label: string
  readonly value: string
  readonly copyLabel: string
  readonly startWaiting: () => Promise<boolean>
}) {
  const fieldId = useId()

  return (
    <Field className="min-w-0">
      <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
      <div className="flex items-center gap-2">
        <output
          id={fieldId}
          className="min-w-0 flex-1 rounded-lg border border-input bg-background/70 px-2.5 py-1.5 font-mono text-xs wrap-anywhere"
          title={value}
        >
          {value}
        </output>
        <CopyActionIconButton value={value} label={copyLabel} startWaiting={startWaiting} />
      </div>
    </Field>
  )
}

function CommandRow({
  command,
  startWaiting,
}: {
  readonly command: string
  readonly startWaiting: () => Promise<boolean>
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-input bg-background/70 py-1.5 ps-3 pe-1.5">
      <code className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">{command}</code>
      <CopyActionIconButton value={command} label={m.apps_command_copy()} startWaiting={startWaiting} />
    </div>
  )
}

const iconSwap = "absolute inset-0 transition-[opacity,scale,filter] duration-200 ease-swap"
const iconShown = "opacity-100"
const iconHidden = "opacity-0 motion-safe:scale-25 motion-safe:blur-xs"

function CopyActionIconButton({
  value,
  label,
  startWaiting,
}: {
  readonly value: string
  readonly label: string
  readonly startWaiting: () => Promise<boolean>
}) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const title = copied ? m.common_copied() : label

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={title}
      title={title}
      action={async () => {
        if (!(await startWaiting())) return
        await navigator.clipboard.writeText(value).then(() => setCopied(true), toastError)
      }}
    >
      <span aria-hidden className="relative size-4">
        <CopyIcon className={cn(iconSwap, copied ? iconHidden : iconShown)} />
        <CheckIcon className={cn(iconSwap, "text-success", copied ? iconShown : iconHidden)} />
      </span>
      <output className="sr-only">{copied ? m.common_copied() : ""}</output>
    </Button>
  )
}

function ConnectedAppsSection({
  connections,
  machinesLabel,
}: {
  readonly connections: ReadonlyArray<AppConnection>
  readonly machinesLabel: string
}) {
  return (
    <SettingsSection title={m.apps_connected_title()}>
      {connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">{m.apps_connected_empty()}</p>
      ) : (
        <ul className={settingsGroupClass}>
          {connections.map((connection) => (
            <ConnectionRow key={connection.id} connection={connection} machinesLabel={machinesLabel} />
          ))}
        </ul>
      )}
    </SettingsSection>
  )
}

function ConnectionRow({
  connection,
  machinesLabel,
}: {
  readonly connection: AppConnection
  readonly machinesLabel: string
}) {
  const { error, run } = useAppConnectionsAction()
  const now = useNow()
  const icon = appIconForName(connection.name)

  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-3">
        <AppGlyphTile iconId={icon?.id ?? null} fallbackName={connection.name} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-medium" title={connection.name}>
            {connection.name}
          </span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="whitespace-nowrap">
              {connection.lastUsedAt === null
                ? m.apps_connected({ time: formatRelativeTime(connection.createdAt, now, getLocale()) })
                : m.apps_last_used({ time: formatRelativeTime(connection.lastUsedAt, now, getLocale()) })}
            </span>
            <span className="min-w-0 truncate" title={machinesLabel}>
              {m.apps_reaches({ machines: machinesLabel })}
            </span>
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-label={m.apps_remove_label({ name: connection.name })}
          action={async () => {
            await run("appConnections.remove", { id: connection.id })()
          }}
        >
          {m.apps_remove()}
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </li>
  )
}

function CatalogAppMark({ id }: { readonly id: AppId }) {
  switch (id) {
    case "claude":
      return (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
          <RiClaudeFill aria-hidden className="size-4 text-provider-claude" />
        </span>
      )
    case "chatgpt":
      return (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
          <RiOpenaiFill aria-hidden className="size-4 text-provider-codex" />
        </span>
      )
    case "grok-bot":
      return (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
          <RiGrokAiFill aria-hidden className="size-4 text-provider-grok" />
        </span>
      )
    case "claude-code":
      return (
        <span className="relative flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
          <RiClaudeFill aria-hidden className="size-4 text-provider-claude" />
          <TerminalIcon
            aria-hidden
            className="absolute -right-0.5 -bottom-0.5 size-3 rounded-xs bg-background text-muted-foreground"
          />
        </span>
      )
    case "codex":
      return (
        <span className="relative flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
          <RiOpenaiFill aria-hidden className="size-4 text-provider-codex" />
          <TerminalIcon
            aria-hidden
            className="absolute -right-0.5 -bottom-0.5 size-3 rounded-xs bg-background text-muted-foreground"
          />
        </span>
      )
    case "hermes":
      return <img src={HERMES_DATA_URI} alt="" className="size-7 shrink-0 rounded-md object-cover" />
  }
}

function AppGlyphTile({ iconId, fallbackName }: { readonly iconId: AppIconId | null; readonly fallbackName: string }) {
  switch (iconId) {
    case "claude":
      return (
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
          <RiClaudeFill className="size-4 text-provider-claude" />
        </span>
      )
    case "chatgpt":
      return (
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
          <RiOpenaiFill className="size-4 text-provider-codex" />
        </span>
      )
    case "grok":
      return (
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
          <RiGrokAiFill className="size-4 text-provider-grok" />
        </span>
      )
    case "hermes":
      return <img src={HERMES_DATA_URI} alt="" className="size-8 shrink-0 rounded-lg object-cover" />
    case null:
      return (
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-xs font-semibold text-muted-foreground uppercase"
        >
          {Array.from(fallbackName.trim())[0] ?? "?"}
        </span>
      )
  }
}
