import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type FormEvent, type ReactNode, useState, useTransition } from "react"
import type {
  Project,
  SandboxAccount,
  SandboxCreate,
  SandboxProvider,
  SandboxThreadCreate,
  Thread,
} from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { sandboxAccountsAtom, sandboxThreadAtom } from "../lib/rpc.ts"
import { useSettings } from "../lib/settings.ts"
import { moveDraftTo } from "../lib/startThread.ts"
import type { FollowDraft } from "../lib/useFollowDraft.ts"
import { m } from "../paraglide/messages.js"
import { PlainSelect } from "./BoatSpecFields.tsx"
import {
  type ConfiguredSandboxOptions,
  newSandboxSpec,
  sandboxCreateOf,
  SandboxOptions,
  SandboxProviderLabel,
  SandboxSpecFields,
} from "./SandboxSpecFields.tsx"
import { buttonVariants, Button } from "./ui/button.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx"
import { Field, FieldError, FieldGroup, FieldLabel } from "./ui/field.tsx"

export function SandboxThreadDialog({
  thread,
  project,
  follow,
  open,
  onOpenChange,
}: {
  thread: Thread
  project: Project
  follow: FollowDraft
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.sandbox_thread_title()}</DialogTitle>
        </DialogHeader>
        <ConfiguredProviders onLeave={() => onOpenChange(false)}>
          {(providers) => (
            <ProviderPicker
              providers={providers}
              thread={thread}
              project={project}
              follow={follow}
              onDone={() => onOpenChange(false)}
            />
          )}
        </ConfiguredProviders>
      </DialogContent>
    </Dialog>
  )
}

const threadCreateOf = (create: SandboxCreate | null): SandboxThreadCreate | null => {
  if (create === null || create.provider === "instabox") return create
  const { autoStopHours } = create
  return autoStopHours === null ? null : { ...create, autoStopHours }
}

const configured = (accounts: ReadonlyArray<SandboxAccount>) =>
  accounts.filter((account) => account.status !== "notConfigured").map((account) => account.provider)

function ConfiguredProviders({
  onLeave,
  children,
}: {
  onLeave: () => void
  children: (providers: ReadonlyArray<SandboxProvider>) => ReactNode
}) {
  return AsyncResult.builder(useAtomValue(sandboxAccountsAtom))
    .onInitial(() => <p className="text-sm text-muted-foreground">{m.sandbox_thread_checking()}</p>)
    .onFailure((cause) => <FieldError>{errorMessage(Cause.squash(cause))}</FieldError>)
    .onSuccess((accounts) => {
      const providers = configured(accounts)
      return providers.length === 0 ? <NoProviderHint onLeave={onLeave} /> : children(providers)
    })
    .render()
}

function NoProviderHint({ onLeave }: { onLeave: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3 text-sm">
      <p className="text-muted-foreground">{m.sandbox_thread_no_key()}</p>
      <Link
        to="/settings"
        search={{ page: "sandboxes" }}
        onClick={onLeave}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        {m.sandbox_thread_open_settings()}
      </Link>
    </div>
  )
}

function ProviderPicker({
  providers,
  thread,
  project,
  follow,
  onDone,
}: {
  providers: ReadonlyArray<SandboxProvider>
  thread: Thread
  project: Project
  follow: FollowDraft
  onDone: () => void
}) {
  const [selection, setSelection] = useState<string>()
  const provider = providers.find((item) => item === selection) ?? providers[0]!
  const items = providers.map((value) => ({ value, label: <SandboxProviderLabel provider={value} /> }))

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {providers.length > 1 && (
        <Field>
          <FieldLabel htmlFor="sandbox-thread-provider">{m.sandbox_thread_provider()}</FieldLabel>
          <PlainSelect id="sandbox-thread-provider" items={items} value={provider} onChange={setSelection} />
        </Field>
      )}
      <SandboxOptions key={provider} provider={provider}>
        {(options) => (
          <SandboxThreadForm thread={thread} project={project} follow={follow} options={options} onDone={onDone} />
        )}
      </SandboxOptions>
    </div>
  )
}

function SandboxThreadForm({
  thread,
  project,
  follow,
  options,
  onDone,
}: {
  thread: Thread
  project: Project
  follow: FollowDraft
  options: ConfiguredSandboxOptions
  onDone: () => void
}) {
  const createThread = useAtomSet(sandboxThreadAtom, { mode: "promise" })
  const { sandboxes } = useSettings(null)
  const [spec, setSpec] = useState(() => newSandboxSpec(options, sandboxes))
  const [error, setError] = useState<string | null>(null)
  const [pending, startCreate] = useTransition()
  const create = threadCreateOf(sandboxCreateOf(spec, ""))

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (create === null || project.repository === undefined) return
    const repository = project.repository
    startCreate(async () => {
      setError(null)
      try {
        const draft = await createThread({
          use: "thread",
          repository,
          projectName: project.name,
          setupScript: project.setupScript,
          create,
        })
        await moveDraftTo(thread, draft, follow)
        onDone()
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  }

  return (
    <form onSubmit={onSubmit} className="flex min-w-0 flex-col gap-4">
      <FieldGroup>
        <SandboxSpecFields idPrefix="sandbox-thread" value={spec} onChange={setSpec} canNeverStop={false} />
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
