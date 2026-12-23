import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type FormEvent, startTransition, useActionState, useId, useState, useTransition } from "react"
import type {
  Environment,
  Project,
  Sandbox,
  SandboxAccount,
  SandboxAction,
  SandboxKept,
  SandboxProvider,
  SandboxState,
} from "../../../shared/domain.ts"
import { environmentName, environmentOf, useClouds } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import {
  actOnSandboxAtom,
  connectSandboxMachineAtom,
  projectsAtom,
  sandboxAccountsAtom,
  sandboxKeySecret,
  saveSandboxSnapshotAtom,
  updateSettingsAtom,
} from "../../lib/rpc.ts"
import { useSettings } from "../../lib/settings.ts"
import { conjunctionFormat } from "../../lib/toolCall.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { useThreads } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import {
  type ConfiguredSandboxOptions,
  newSandboxSpec,
  sandboxCreateOf,
  SandboxOptions,
  SandboxProviderLabel,
  sandboxProviderName,
  SandboxSpecFields,
} from "../SandboxSpecFields.tsx"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog.tsx"
import { Button } from "../ui/button.tsx"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx"
import { CloudThreadSettings } from "./CloudThreadSettings.tsx"
import { SecretField } from "./IntegrationSettings.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog.tsx"
import { SettingsGroup, settingsGroupClass, SettingsPageAction } from "./SettingsSection.tsx"

const PROVIDERS: ReadonlyArray<SandboxProvider> = ["boat", "instabox"]
const PAGE_SIZE = 50
const NAME_TAIL = 8

type StateFilter = SandboxState | "all"
const STATE_FILTERS: ReadonlyArray<StateFilter> = [
  "all",
  "running",
  "starting",
  "paused",
  "stopping",
  "stopped",
  "failed",
]

interface SandboxFilter {
  readonly query: string
  readonly state: StateFilter
}

const matches = (sandbox: Sandbox, filter: SandboxFilter, clouds: ReturnType<typeof useClouds>) => {
  if (filter.state !== "all" && sandbox.state !== filter.state) return false
  const query = filter.query.trim().toLocaleLowerCase()
  if (query === "") return true
  const machine = sandbox.environmentId === null ? "" : environmentName(sandbox.environmentId, clouds)
  return [sandbox.name, sandbox.id, machine].some((text) => text.toLocaleLowerCase().includes(query))
}

export function SandboxSettings() {
  const result = useAtomValue(sandboxAccountsAtom)
  const accounts: ReadonlyArray<SandboxAccount | null> = AsyncResult.builder(result)
    .onSuccess((value): ReadonlyArray<SandboxAccount | null> => value)
    .onFailure((cause) => {
      const message = errorMessage(Cause.squash(cause))
      return PROVIDERS.map((provider): SandboxAccount => ({ provider, status: "failed", message }))
    })
    .orElse(() => PROVIDERS.map(() => null))
  const [filter, setFilter] = useState<SandboxFilter>({ query: "", state: "all" })
  const hasSandboxes = accounts.some((account) => account?.status === "ready" && account.sandboxes.length > 0)

  return (
    <div className="flex flex-col gap-12">
      <SettingsPageAction>
        <RefreshButton />
      </SettingsPageAction>
      {accounts.some((account) => account?.provider === "boat" && account.status === "ready") && (
        <CloudThreadSettings />
      )}
      <div className="flex flex-col gap-6">
        {hasSandboxes && <SandboxFilterBar filter={filter} onChange={setFilter} />}
        <div className="flex flex-col gap-12">
          {accounts.map((account, index) => {
            const provider = account?.provider ?? PROVIDERS[index]!
            return <ProviderSection key={provider} provider={provider} account={account} filter={filter} />
          })}
        </div>
      </div>
    </div>
  )
}

function SandboxFilterBar({ filter, onChange }: { filter: SandboxFilter; onChange: (next: SandboxFilter) => void }) {
  const items = STATE_FILTERS.map((value) => ({
    value,
    label: value === "all" ? m.sandboxes_state_all() : stateLabel[value](),
  }))
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        type="search"
        value={filter.query}
        onChange={(event) => onChange({ ...filter, query: event.target.value })}
        aria-label={m.sandboxes_search()}
        placeholder={m.sandboxes_search()}
        spellCheck={false}
        autoComplete="off"
        className="min-w-48 flex-1"
      />
      <Select
        items={items}
        value={filter.state}
        onValueChange={(next) => {
          const state = STATE_FILTERS.find((value) => value === next)
          if (state !== undefined) onChange({ ...filter, state })
        }}
      >
        <SelectTrigger aria-label={m.sandboxes_state_filter()} className="w-auto">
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
    </div>
  )
}

function RefreshButton() {
  const refresh = useAtomRefresh(sandboxAccountsAtom)
  const waiting = useAtomValue(sandboxAccountsAtom).waiting
  return (
    <Button variant="ghost" size="sm" disabled={waiting} onClick={refresh}>
      {m.environment_relay_refresh()}
    </Button>
  )
}

function ProviderSection({
  provider,
  account,
  filter,
}: {
  provider: SandboxProvider
  account: SandboxAccount | null
  filter: SandboxFilter
}) {
  const headingId = useId()
  const keyField = (
    <SettingsGroup>
      <ProviderKeyField provider={provider} />
    </SettingsGroup>
  )

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <header className="sticky top-0 z-10 flex items-start gap-4 bg-background py-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id={headingId} className="text-base font-semibold">
            <SandboxProviderLabel provider={provider} />
          </h2>
          <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
            <AccountStatus provider={provider} account={account} />
          </p>
        </div>
        {account?.status === "ready" && <NewMachineButton provider={provider} />}
      </header>
      {account?.status === "ready" ? (
        <>
          <SandboxList key={`${filter.state}\0${filter.query}`} sandboxes={account.sandboxes} filter={filter} />
          {keyField}
        </>
      ) : (
        keyField
      )}
    </section>
  )
}

function AccountStatus({ provider, account }: { provider: SandboxProvider; account: SandboxAccount | null }) {
  if (account === null) return m.sandboxes_loading({ provider: sandboxProviderName[provider] })
  switch (account.status) {
    case "notConfigured":
      return m.sandboxes_no_key()
    case "failed":
      return <span className="text-destructive">{account.message}</span>
    case "ready":
      return m.sandboxes_count({
        running: String(account.sandboxes.filter((sandbox) => sandbox.state === "running").length),
        total: String(account.sandboxes.length),
      })
  }
}

function ProviderKeyField({ provider }: { provider: SandboxProvider }) {
  return provider === "boat" ? (
    <SecretField
      name={sandboxKeySecret.boat}
      label={m.settings_boat_key_label()}
      placeholder={m.settings_boat_key_placeholder()}
      hint={m.settings_boat_key_hint()}
    />
  ) : (
    <SecretField
      name={sandboxKeySecret.instabox}
      label={m.sandboxes_instabox_key_label()}
      placeholder={m.sandboxes_instabox_key_placeholder()}
      hint={m.sandboxes_instabox_key_hint()}
    />
  )
}

function SandboxList({ sandboxes, filter }: { sandboxes: ReadonlyArray<Sandbox>; filter: SandboxFilter }) {
  const clouds = useClouds()
  const [limit, setLimit] = useState(PAGE_SIZE)
  if (sandboxes.length === 0) return <p className="text-sm text-muted-foreground">{m.sandboxes_empty()}</p>
  const matching = sandboxes.filter((sandbox) => matches(sandbox, filter, clouds))
  if (matching.length === 0) return <p className="text-sm text-muted-foreground">{m.sandboxes_no_match()}</p>
  const hidden = matching.length - limit
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label={m.settings_sandboxes()} className={settingsGroupClass}>
        {matching.slice(0, limit).map((sandbox) => (
          <SandboxRow key={sandbox.id} sandbox={sandbox} />
        ))}
      </ul>
      {hidden > 0 && (
        <Button variant="ghost" size="sm" className="self-start" action={() => setLimit(limit + PAGE_SIZE)}>
          {m.sandboxes_show_more({ count: String(Math.min(hidden, PAGE_SIZE)) })}
        </Button>
      )}
    </div>
  )
}

function SandboxName({ name }: { name: string }) {
  const characters = Array.from(name)
  const split = characters.length > NAME_TAIL * 3
  return (
    <span className="flex min-w-0 text-sm font-medium" title={name}>
      <span className="truncate">{split ? characters.slice(0, -NAME_TAIL).join("") : name}</span>
      {split && <span className="shrink-0 whitespace-pre">{characters.slice(-NAME_TAIL).join("")}</span>}
    </span>
  )
}

const stateLabel: Record<SandboxState, () => string> = {
  starting: m.sandboxes_state_starting,
  running: m.sandboxes_state_running,
  paused: m.sandboxes_state_paused,
  stopping: m.sandboxes_state_stopping,
  stopped: m.sandboxes_state_stopped,
  failed: m.sandboxes_state_failed,
}

const stateDot: Record<SandboxState, string> = {
  starting: "bg-attention",
  running: "bg-success",
  paused: "bg-muted-foreground/50",
  stopping: "bg-attention",
  stopped: "bg-muted-foreground/50",
  failed: "bg-destructive",
}

const workText = (kept: Extract<SandboxKept, { reason: "work" }>) =>
  conjunctionFormat(getLocale()).format(
    [
      kept.uncommitted > 0 && m.sandboxes_work_files({ count: kept.uncommitted }),
      kept.unpushed > 0 && m.sandboxes_work_commits({ count: kept.unpushed }),
      kept.stashes > 0 && m.sandboxes_work_stashes({ count: kept.stashes }),
    ].filter((text) => text !== false),
  )

const keptText = (kept: SandboxKept) =>
  kept.reason === "failed"
    ? m.sandboxes_kept_failed({ message: kept.message })
    : m.sandboxes_kept_work({ work: workText(kept) })

const deleteText = ({ environmentId, use }: Sandbox) => {
  if (environmentId === null) return m.sandboxes_delete_body()
  return use === "thread" ? m.sandboxes_delete_body_thread() : m.sandboxes_delete_body_machine()
}

const gigabytes = (mebibytes: number) => String(Number((mebibytes / 1024).toFixed(1)))

const canStart = (state: SandboxState) => state === "stopped" || state === "paused"
const canConnect = (sandbox: Sandbox) =>
  sandbox.environmentId === null &&
  (sandbox.use === null || sandbox.use === "machine") &&
  (sandbox.state === "running" || canStart(sandbox.state))
const canDelete = (state: SandboxState) => state !== "starting" && state !== "stopping"

function SandboxRow({ sandbox }: { sandbox: Sandbox }) {
  const act = useAtomSet(actOnSandboxAtom, { mode: "promise" })
  const connect = useAtomSet(connectSandboxMachineAtom, { mode: "promise" })
  const [error, setError] = useState<string | null>(null)
  const [pending, startAction] = useTransition()
  const ref = { provider: sandbox.provider, id: sandbox.id }

  const run = (action: () => Promise<unknown>) =>
    startAction(async () => {
      setError(null)
      try {
        await action()
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  const onAct = (action: SandboxAction) => run(() => act({ sandbox: ref, action }))

  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-48 flex-1 flex-col gap-0.5">
          <SandboxName name={sandbox.name} />
          <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden className={cn("size-1.5 rounded-full", stateDot[sandbox.state])} />
              {stateLabel[sandbox.state]()}
            </span>
            {sandbox.cpus !== null && sandbox.memoryMiB !== null && (
              <span className="whitespace-nowrap tabular-nums">
                {m.sandboxes_size({ cpus: String(sandbox.cpus), memory: gigabytes(sandbox.memoryMiB) })}
              </span>
            )}
            <SandboxPurpose sandbox={sandbox} />
          </span>
          {sandbox.kept !== null && (
            <span className="line-clamp-3 text-xs wrap-anywhere" title={keptText(sandbox.kept)}>
              {keptText(sandbox.kept)}
            </span>
          )}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {canStart(sandbox.state) && (
            <Button variant="outline" size="sm" disabled={pending} onClick={() => onAct("start")}>
              {m.sandboxes_start()}
            </Button>
          )}
          {sandbox.state === "running" && (
            <Button variant="outline" size="sm" disabled={pending} onClick={() => onAct("stop")}>
              {m.sandboxes_stop()}
            </Button>
          )}
          {canConnect(sandbox) && (
            <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => connect({ sandbox: ref }))}>
              {m.sandboxes_connect()}
            </Button>
          )}
          {sandbox.provider === "boat" && <SaveSnapshotButton sandbox={sandbox} disabled={pending} />}
          {canDelete(sandbox.state) && (
            <DeleteSandboxButton
              sandbox={sandbox}
              disabled={pending}
              onDelete={() => act({ sandbox: ref, action: "delete" })}
            />
          )}
        </div>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </li>
  )
}

function useThreadOn(environment: string | null) {
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), (): ReadonlyArray<Project> => [])
  const threads = useThreads((state) => state.byId)
  if (environment === null) return undefined
  const ids = new Set(projects.filter((project) => environmentOf(project) === environment).map(({ id }) => id))
  return Object.values(threads).find((thread) => ids.has(thread.projectId))
}

function SandboxPurpose({ sandbox }: { sandbox: Sandbox }) {
  const clouds = useClouds()
  const thread = useThreadOn(sandbox.use === "thread" ? sandbox.environmentId : null)
  if (thread !== undefined) {
    return (
      <Link
        to="/thread/$threadId"
        params={{ threadId: thread.id }}
        title={thread.title}
        className="min-w-0 truncate rounded-xs underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {thread.title}
      </Link>
    )
  }
  if (sandbox.environmentId !== null) {
    const name = environmentName(sandbox.environmentId, clouds)
    return (
      <span className="min-w-0 truncate" title={name}>
        {m.sandboxes_machine({ name })}
      </span>
    )
  }
  switch (sandbox.use) {
    case "thread":
    case "oneShot":
      return <span className="whitespace-nowrap">{m.sandboxes_orphan()}</span>
    case "machine":
      return <span className="whitespace-nowrap">{m.sandboxes_machine_not_connected()}</span>
    case null:
      return null
  }
}

function DeleteSandboxButton({
  sandbox,
  disabled,
  onDelete,
}: {
  sandbox: Sandbox
  disabled: boolean
  onDelete: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [error, remove, isPending] = useActionState<string | null>(async () => {
    try {
      await onDelete()
    } catch (cause) {
      return errorMessage(cause)
    }
    setOpen(false)
    return null
  }, null)

  return (
    <>
      <Button variant="ghost" size="sm" disabled={disabled || isPending} action={() => setOpen(true)}>
        {m.sandboxes_delete()}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">
              {m.sandboxes_delete_title({ name: sandbox.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{deleteText(sandbox)}</AlertDialogDescription>
          </AlertDialogHeader>
          {sandbox.kept?.reason === "work" && (
            <p className="text-sm font-medium text-destructive">
              {m.sandboxes_delete_work({ work: workText(sandbox.kept) })}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={isPending} action={remove}>
              {m.sandboxes_delete()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function SaveSnapshotButton({ sandbox, disabled }: { sandbox: Sandbox; disabled: boolean }) {
  const save = useAtomSet(saveSandboxSnapshotAtom, { mode: "promise" })
  const updateSettings = useAtomSet(updateSettingsAtom(null), { mode: "promise" })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [pending, startSave] = useTransition()
  const inputId = useId()
  const snapshotName = name.trim()

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (snapshotName === "") return
    startSave(async () => {
      setError(null)
      setSaved(null)
      try {
        await save({ sandbox: { provider: sandbox.provider, id: sandbox.id }, name: snapshotName })
        await updateSettings({ sandboxes: { snapshot: snapshotName } })
        setSaved(snapshotName)
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  }

  return (
    <>
      <Button variant="ghost" size="sm" disabled={disabled} action={() => setOpen(true)}>
        {m.boat_snapshot_save()}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{m.boat_snapshot_title_of({ name: sandbox.name })}</DialogTitle>
          </DialogHeader>
          <form onSubmit={onSubmit} className="flex min-w-0 flex-col gap-4">
            <FieldDescription>{m.boat_snapshot_hint()}</FieldDescription>
            <Field>
              <FieldLabel htmlFor={inputId}>{m.boat_snapshot_name()}</FieldLabel>
              <Input
                id={inputId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                spellCheck={false}
                autoComplete="off"
                className="w-full"
              />
            </Field>
            {error && <FieldError className="whitespace-pre-wrap">{error}</FieldError>}
            <output className="text-sm empty:hidden">{saved && m.boat_snapshot_saved({ name: saved })}</output>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>{m.common_close()}</DialogClose>
              <Button type="submit" disabled={pending || snapshotName === ""}>
                {pending ? m.boat_snapshot_saving() : m.boat_snapshot_save()}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

function NewMachineButton({ provider }: { provider: SandboxProvider }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" size="sm" action={() => setOpen(true)}>
        {m.sandboxes_new_machine()}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{m.sandboxes_new_machine_title({ provider: sandboxProviderName[provider] })}</DialogTitle>
          </DialogHeader>
          <SandboxOptions provider={provider}>
            {(options) => <NewMachineForm options={options} onClose={() => startTransition(() => setOpen(false))} />}
          </SandboxOptions>
        </DialogContent>
      </Dialog>
    </>
  )
}

function NewMachineForm({ options, onClose }: { options: ConfiguredSandboxOptions; onClose: () => void }) {
  const connect = useAtomSet(connectSandboxMachineAtom, { mode: "promise" })
  const setAddProjectOpen = useUi((state) => state.setAddProjectOpen)
  const idPrefix = `sandbox-machine-${options.provider}`
  const [name, setName] = useState("")
  const { sandboxes } = useSettings(null)
  const [spec, setSpec] = useState(() => newSandboxSpec(options, { ...sandboxes, autoStopHours: 1 }))
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<Environment | null>(null)
  const [pending, startConnect] = useTransition()
  const create = sandboxCreateOf(spec, name)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (create === null) return
    startConnect(async () => {
      setError(null)
      setAdded(null)
      try {
        setAdded(await connect({ create }))
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  }

  if (added !== null)
    return (
      <div className="flex flex-col gap-4">
        <output className="text-sm">{m.environment_added({ name: added.name })}</output>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{m.common_close()}</DialogClose>
          <Button
            onClick={() => {
              onClose()
              setAddProjectOpen(true, added.id)
            }}
          >
            {m.environment_add_project_on({ name: added.name })}
          </Button>
        </DialogFooter>
      </div>
    )

  return (
    <form onSubmit={onSubmit} className="flex min-w-0 flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-name`}>{m.environment_name_label()}</FieldLabel>
          <Input
            id={`${idPrefix}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="w-full"
          />
        </Field>
        <SandboxSpecFields idPrefix={idPrefix} value={spec} onChange={setSpec} canNeverStop />
      </FieldGroup>
      {error && <FieldError className="whitespace-pre-wrap">{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={pending} />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={pending || create === null}>
          {pending ? m.boat_machine_setting_up() : m.boat_machine_create()}
        </Button>
      </DialogFooter>
    </form>
  )
}
