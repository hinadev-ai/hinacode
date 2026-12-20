import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { type ComponentType, type FormEvent, startTransition, useActionState, useState } from "react"
import { RiGithubFill, RiSlackFill, RiTelegram2Fill } from "react-icons/ri"
import { type BotConnector, type BotConnectRequest, botSlug } from "../../../shared/domain.ts"
import { slackManifest } from "../../../shared/slackManifest.ts"
import { errorMessage, toastError } from "../../lib/errorMessage.ts"
import {
  allowBotSenderAtom,
  botConnectorsAtom,
  connectBotAtom,
  disconnectBotAtom,
  type EnvironmentId,
  forgetBotSenderAtom,
} from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { CopyButton } from "../CopyButton.tsx"
import { LinearIcon } from "../icons/LinearIcon.tsx"
import { Button } from "../ui/button.tsx"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { Section } from "./Section.tsx"
import { CloseIcon } from "@hinacode/icons"

type ConnectKind = BotConnectRequest["kind"]

const serviceIcons: Record<ConnectKind, ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  telegram: RiTelegram2Fill,
  slack: RiSlackFill,
  github: RiGithubFill,
  linear: LinearIcon,
}

const services: ReadonlyArray<{ kind: ConnectKind; label: () => string }> = [
  { kind: "telegram", label: m.bot_service_telegram },
  { kind: "slack", label: m.bot_service_slack },
  { kind: "github", label: m.bot_service_github },
  { kind: "linear", label: m.bot_service_linear },
]

const noConnectors: ReadonlyArray<BotConnector> = []

interface BotConnectionsProps {
  readonly projectId: string
  readonly botName: string
  readonly environment: EnvironmentId
}

export function BotConnections({ projectId, botName, environment }: BotConnectionsProps) {
  const connectors = AsyncResult.getOrElse(useAtomValue(botConnectorsAtom(environment, projectId)), () => noConnectors)
  const [connecting, setConnecting] = useState<ConnectKind | null>(null)

  return (
    <Section
      title={m.bot_connections()}
      action={<ConnectMenu onPick={(kind) => startTransition(() => setConnecting(kind))} />}
    >
      {connectors.length === 0 && <p className="text-sm text-muted-foreground">{m.bot_connections_empty()}</p>}
      <ul className="flex flex-col gap-3">
        {connectors.map((connector) => (
          <li key={connector.id}>
            <ConnectorCard connector={connector} botName={botName} environment={environment} />
          </li>
        ))}
      </ul>
      <ConnectDialog
        kind={connecting}
        projectId={projectId}
        botName={botName}
        environment={environment}
        onClose={() => startTransition(() => setConnecting(null))}
      />
    </Section>
  )
}

function ConnectMenu({ onPick }: { onPick: (kind: ConnectKind) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>{m.bot_connect()}</DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {services.map(({ kind, label }) => {
          const Icon = serviceIcons[kind]
          return (
            <DropdownMenuItem key={kind} onClick={() => onPick(kind)}>
              <Icon aria-hidden className="size-4 shrink-0" />
              {label()}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const connectorTitle = (config: BotConnector["config"]) => {
  switch (config.kind) {
    case "telegram":
      return m.bot_connection_telegram({ username: config.username })
    case "slack":
      return m.bot_connection_slack({ team: config.team })
    case "github":
      return m.bot_connection_github({ repositories: config.repositories.join(", ") })
    case "linear":
      return config.teamKeys.length === 0
        ? m.bot_connection_linear_all_teams()
        : m.bot_connection_linear({ teams: config.teamKeys.join(", ") })
  }
}

const howToAsk = (config: BotConnector["config"], botName: string) => {
  const slug = botSlug(botName)
  if (config.kind === "github")
    return m.bot_connection_how_to_ask_github({ token: `bot:${slug}`, label: `bot:${slug}` })
  if (config.kind === "linear") return m.bot_connection_how_to_ask_linear({ mention: `@${slug}`, label: `bot:${slug}` })
  if (config.kind === "telegram")
    return m.bot_connection_how_to_ask_telegram({
      mention: `@${config.username}`,
      command: `/ask@${config.username}`,
    })
  return null
}

function ConnectionStatus({ connector }: { connector: BotConnector }) {
  if (connector.error !== null) return <p className="text-xs text-destructive">{connector.error}</p>
  if (connector.listening) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden className="size-1.5 rounded-full bg-success" />
        {m.bot_connection_listening()}
      </p>
    )
  }
  return <p className="text-xs text-muted-foreground">{m.bot_connection_connecting()}</p>
}

interface ConnectorCardProps {
  readonly connector: BotConnector
  readonly botName: string
  readonly environment: EnvironmentId
}

function ConnectorCard({ connector, botName, environment }: ConnectorCardProps) {
  const disconnect = useAtomSet(disconnectBotAtom, { mode: "promise" })
  const allow = useAtomSet(allowBotSenderAtom, { mode: "promise" })
  const forget = useAtomSet(forgetBotSenderAtom, { mode: "promise" })
  const target = { environment, projectId: connector.projectId, connectorId: connector.id }
  const askHint = howToAsk(connector.config, botName)
  const Icon = serviceIcons[connector.config.kind]

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <Icon aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{connectorTitle(connector.config)}</span>
          </p>
          {askHint && <p className="text-xs text-muted-foreground">{askHint}</p>}
          <ConnectionStatus connector={connector} />
        </div>
        <Button size="sm" variant="ghost" action={() => disconnect(target).then(() => undefined, toastError)}>
          {m.bot_connection_disconnect()}
        </Button>
      </div>
      {connector.pending.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">{m.bot_connection_waiting()}</h4>
          <ul className="flex flex-col gap-2">
            {connector.pending.map((request) => (
              <li key={request.id} className="flex flex-col gap-1.5 rounded-md bg-muted/50 p-2">
                <p className="text-sm font-medium">{request.name}</p>
                <p className="line-clamp-3 text-sm wrap-break-word whitespace-pre-wrap text-muted-foreground">
                  {request.text}
                </p>
                <div className="flex gap-2 self-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    action={() => forget({ ...target, senderId: request.id }).then(() => undefined, toastError)}
                  >
                    {m.bot_connection_dismiss()}
                  </Button>
                  <Button
                    size="sm"
                    action={() =>
                      allow({ ...target, senderId: request.id, requestId: request.requestId }).then(
                        () => undefined,
                        toastError,
                      )
                    }
                  >
                    {m.bot_connection_allow()}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-medium text-muted-foreground">{m.bot_connection_who_can_ask()}</h4>
        {connector.allowed.length === 0 ? (
          <p className="text-sm text-muted-foreground">{m.bot_connection_nobody()}</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {connector.allowed.map((sender) => (
              <li key={sender.id} className="flex items-center gap-0.5 rounded-md border py-0.5 pr-0.5 pl-2 text-sm">
                <span className="truncate">{sender.name}</span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={m.bot_connection_remove({ name: sender.name })}
                  title={m.bot_connection_remove({ name: sender.name })}
                  action={() => forget({ ...target, senderId: sender.id }).then(() => undefined, toastError)}
                >
                  <CloseIcon aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

interface ConnectDialogProps {
  readonly kind: ConnectKind | null
  readonly projectId: string
  readonly botName: string
  readonly environment: EnvironmentId
  readonly onClose: () => void
}

function ConnectDialog({ kind, projectId, botName, environment, onClose }: ConnectDialogProps) {
  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        {kind === "telegram" && (
          <>
            <DialogHeader>
              <DialogTitle>{m.bot_connect_telegram_title()}</DialogTitle>
              <DialogDescription>{m.bot_connect_telegram_description()}</DialogDescription>
            </DialogHeader>
            <ConnectForm kind="telegram" projectId={projectId} environment={environment} onConnected={onClose} />
          </>
        )}
        {kind === "slack" && (
          <>
            <DialogHeader>
              <DialogTitle>{m.bot_connect_slack_title()}</DialogTitle>
              <DialogDescription>{m.bot_connect_slack_description()}</DialogDescription>
            </DialogHeader>
            <SlackManifest botName={botName} />
            <ConnectForm kind="slack" projectId={projectId} environment={environment} onConnected={onClose} />
          </>
        )}
        {kind === "github" && (
          <>
            <DialogHeader>
              <DialogTitle>{m.bot_connect_github_title()}</DialogTitle>
              <DialogDescription>{m.bot_connect_github_description()}</DialogDescription>
            </DialogHeader>
            <ListConnectForm kind="github" projectId={projectId} environment={environment} onConnected={onClose} />
          </>
        )}
        {kind === "linear" && (
          <>
            <DialogHeader>
              <DialogTitle>{m.bot_connect_linear_title()}</DialogTitle>
              <DialogDescription>{m.bot_connect_linear_description()}</DialogDescription>
            </DialogHeader>
            <ListConnectForm kind="linear" projectId={projectId} environment={environment} onConnected={onClose} />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function SlackManifest({ botName }: { botName: string }) {
  const manifest = slackManifest(botName)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{m.bot_connect_manifest()}</p>
        <CopyButton value={manifest} label={m.bot_connect_copy_manifest()} size="icon-xs" />
      </div>
      <pre className="max-h-48 scrollbar-gutter-stable overflow-auto rounded-md bg-muted p-2 font-mono text-xs">
        {manifest}
      </pre>
    </div>
  )
}

interface ConnectFormProps {
  readonly kind: Extract<ConnectKind, "telegram" | "slack">
  readonly projectId: string
  readonly environment: EnvironmentId
  readonly onConnected: () => void
}

function ConnectForm({ kind, projectId, environment, onConnected }: ConnectFormProps) {
  const connect = useAtomSet(connectBotAtom, { mode: "promise" })
  const [token, setToken] = useState("")
  const [appToken, setAppToken] = useState("")
  const ready = token.trim() !== "" && (kind !== "slack" || appToken.trim() !== "")

  const [error, submit, isPending] = useActionState(async () => {
    try {
      await connect({
        environment,
        projectId,
        config: { kind },
        secrets: { token: token.trim(), ...(kind === "slack" && { appToken: appToken.trim() }) },
      })
      onConnected()
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!ready || isPending) return
    startTransition(() => submit())
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="bot-connect-token">{m.bot_connect_bot_token()}</FieldLabel>
          <Input
            id="bot-connect-token"
            type="password"
            required
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={kind === "slack" ? "xoxb-…" : "123456789:AA…"}
          />
          {kind === "slack" && <FieldDescription>{m.bot_connect_bot_token_hint_slack()}</FieldDescription>}
        </Field>
        {kind === "slack" && (
          <Field>
            <FieldLabel htmlFor="bot-connect-app-token">{m.bot_connect_app_token()}</FieldLabel>
            <Input
              id="bot-connect-app-token"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              value={appToken}
              onChange={(event) => setAppToken(event.target.value)}
              placeholder="xapp-…"
            />
            <FieldDescription>{m.bot_connect_app_token_hint()}</FieldDescription>
          </Field>
        )}
      </FieldGroup>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={!ready || isPending}>
          {isPending ? m.bot_connect_checking() : m.bot_connect_submit()}
        </Button>
      </DialogFooter>
    </form>
  )
}

interface ListConnectFormProps {
  readonly kind: Extract<ConnectKind, "github" | "linear">
  readonly projectId: string
  readonly environment: EnvironmentId
  readonly onConnected: () => void
}

const listEntries = (text: string) =>
  text
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")

function ListConnectForm({ kind, projectId, environment, onConnected }: ListConnectFormProps) {
  const connect = useAtomSet(connectBotAtom, { mode: "promise" })
  const [text, setText] = useState("")
  const entries = listEntries(text)
  const ready = kind === "linear" || entries.length > 0

  const [error, submit, isPending] = useActionState(async () => {
    try {
      await connect({
        environment,
        projectId,
        config: kind === "github" ? { kind, repositories: entries } : { kind, teamKeys: entries },
      })
      onConnected()
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!ready || isPending) return
    startTransition(() => submit())
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="bot-connect-list">
            {kind === "github" ? m.bot_connect_repositories() : m.bot_connect_team_keys()}
          </FieldLabel>
          {kind === "github" ? (
            <Textarea
              id="bot-connect-list"
              required
              spellCheck={false}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="owner/name"
            />
          ) : (
            <Input
              id="bot-connect-list"
              autoComplete="off"
              spellCheck={false}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          )}
          <FieldDescription>
            {kind === "github" ? m.bot_connect_repositories_hint() : m.bot_connect_team_keys_hint()}
          </FieldDescription>
        </Field>
      </FieldGroup>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={!ready || isPending}>
          {isPending ? m.bot_connect_checking() : m.bot_connect_submit()}
        </Button>
      </DialogFooter>
    </form>
  )
}
