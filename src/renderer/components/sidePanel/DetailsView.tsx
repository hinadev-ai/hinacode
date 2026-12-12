import { RiGitPullRequestLine } from "react-icons/ri"
import { useAtomValue } from "@effect/atom-react"
import { useAutoAnimate } from "@formkit/auto-animate/react"
import { listMotion } from "../../lib/listMotion.ts"
import { useParams } from "@tanstack/react-router"
import { AsyncResult, Atom } from "effect/reactivity"
import { useState, useTransition } from "react"
import {
  type CheckoutState,
  type PullRequest,
  type Thread,
  threadFolder,
  type WorkspaceStatus,
  workspaceStatus,
  type Worktree,
} from "../../../shared/domain.ts"
import { environmentName, useClouds, usePullRequestHref, useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage, toastError } from "../../lib/errorMessage.ts"
import { inBrowser } from "../../lib/runtime.ts"
import {
  branchPullRequestAtom,
  callPromise,
  projectRepositoriesAtom,
  projectsAtom,
  type RpcError,
  worktreeCheckoutStateAtom,
} from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { useWorktrees } from "../../stores/worktrees.ts"
import { ThreadPorts } from "../ThreadPorts.tsx"
import { pullRequestStatusLabel } from "../ThreadPullRequests.tsx"
import { WorktreeSetupLog } from "../WorktreeSetupLog.tsx"
import { Badge } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { FieldError } from "../ui/field.tsx"
import { ScrollArea } from "../ui/scroll-area.tsx"
import { Section } from "./Section.tsx"
import { BranchIcon, CloudIcon, FolderOpenIcon, PlusIcon } from "@hinacode/icons"

export function DetailsView({ thread }: { thread: Thread }) {
  const worktree = useWorktrees((state) => (thread.worktreeId ? state.byId[thread.worktreeId] : undefined))
  const [sectionsRef] = useAutoAnimate<HTMLDivElement>(listMotion)
  const environment = useThreadEnvironment(thread.id)
  const clouds = useClouds()
  const local = environment === null
  const checkout = useCheckoutState(worktree, local)
  const status = worktree && workspaceStatus(worktree.status, checkout)
  const folderGone = status === "removed" || status === "missing"

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div ref={sectionsRef} className="flex flex-col gap-6 p-4">
        <Section title={m.panel_workspace()}>
          {!local && (
            <p className="flex items-center gap-1.5 text-sm">
              <CloudIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {m.environment_on({ environment: environmentName(environment, clouds) })}
            </p>
          )}
          {worktree && status ? (
            <WorktreeWorkspace worktree={worktree} status={status} canReveal={local} />
          ) : (
            <RootWorkspace thread={thread} canReveal={local} />
          )}
        </Section>
        {worktree && worktree.repositories.length > 0 && (
          <WorktreeRepositories worktree={worktree} canAdd={!folderGone} />
        )}
        {worktree && worktree.status !== "removed" && (
          <Section title={m.panel_setup_log()}>
            <WorktreeSetupLog worktree={worktree} />
          </Section>
        )}
        {!folderGone && (
          <Section title={m.ports_title()}>
            <ThreadPorts threadId={thread.id} />
          </Section>
        )}
      </div>
    </ScrollArea>
  )
}

function WorktreeRepositories({ worktree, canAdd }: { worktree: Worktree; canAdd: boolean }) {
  const [error, setError] = useState<string | null>(null)
  const [adding, startAdding] = useTransition()
  const add = (name: string) =>
    startAdding(async () => {
      setError(null)
      try {
        useWorktrees
          .getState()
          .upsert(await callPromise("worktrees.addRepositories", { id: worktree.id, names: [name] }))
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })

  return (
    <Section
      title={m.panel_repositories()}
      action={canAdd && <AddRepositoryMenu worktree={worktree} disabled={adding} onAdd={add} />}
    >
      <ul aria-label={m.panel_repositories()} className="flex flex-col gap-1">
        {worktree.repositories.map((repository) => (
          <li key={repository.name} className="flex min-w-0 items-center gap-2 text-sm">
            <span className="min-w-0 truncate font-mono" title={repository.name}>
              {repository.name}
            </span>
            <span
              className="ml-auto flex min-w-0 shrink items-center gap-1 text-xs text-muted-foreground"
              title={repository.baseRef}
            >
              <BranchIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate font-mono">{repository.baseRef}</span>
            </span>
          </li>
        ))}
      </ul>
      {error && (
        <FieldError className="max-h-24 scrollbar-gutter-stable overflow-y-auto text-xs wrap-anywhere">
          {error}
        </FieldError>
      )}
    </Section>
  )
}

function AddRepositoryMenu({
  worktree,
  disabled,
  onAdd,
}: {
  worktree: Worktree
  disabled: boolean
  onAdd: (name: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={disabled} render={<Button variant="ghost" size="xs" />}>
        <PlusIcon aria-hidden />
        {m.panel_add_repository()}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <AddableRepositories worktree={worktree} onAdd={onAdd} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function AddableRepositories({ worktree, onAdd }: { worktree: Worktree; onAdd: (name: string) => void }) {
  const listed = AsyncResult.getOrElse(useAtomValue(projectRepositoriesAtom(worktree.projectId)), () => null)
  if (listed === null) return null
  const addable = listed.filter(
    (repository) =>
      repository.hasCommits &&
      !repository.ignored &&
      worktree.repositories.every((checkout) => checkout.name !== repository.name),
  )
  if (addable.length === 0)
    return <p className="px-1.5 py-1 text-xs text-muted-foreground">{m.panel_add_repository_none()}</p>
  return addable.map((repository) => (
    <DropdownMenuItem key={repository.name} onClick={() => onAdd(repository.name)} className="font-mono text-xs">
      <span className="truncate" title={repository.name}>
        {repository.name}
      </span>
    </DropdownMenuItem>
  ))
}

function RevealButton({ path, disabled }: { path: string; disabled?: boolean }) {
  if (inBrowser()) return null
  return (
    <Button
      variant="outline"
      size="xs"
      className="self-start"
      disabled={disabled}
      action={() => callPromise("shell.reveal", { path }).catch(toastError)}
    >
      <FolderOpenIcon aria-hidden />
      {m.panel_reveal()}
    </Button>
  )
}

function RootWorkspace({ thread, canReveal }: { thread: Thread; canReveal: boolean }) {
  const projects = useAtomValue(projectsAtom)
  const project = AsyncResult.getOrElse(projects, () => []).find((candidate) => candidate.id === thread.projectId)
  const folder = project && threadFolder(project, thread.id)

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{m.panel_workspace_root()}</p>
      {folder && (
        <>
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{folder}</p>
          {canReveal && <RevealButton path={folder} />}
        </>
      )}
    </div>
  )
}

const statusLabel = {
  preparing: m.worktree_status_preparing,
  ready: m.worktree_status_ready,
  failed: m.worktree_status_failed,
  removed: m.worktree_status_removed,
  missing: m.worktree_status_missing,
} satisfies Record<WorkspaceStatus, () => string>

const statusVariant = {
  preparing: "outline",
  ready: "secondary",
  failed: "destructive",
  removed: "ghost",
  missing: "outline",
} as const satisfies Record<WorkspaceStatus, string>

const unknownCheckout = Atom.make(AsyncResult.initial<CheckoutState, RpcError>())

const useCheckoutState = (worktree: Worktree | undefined, local: boolean) =>
  AsyncResult.getOrElse(
    useAtomValue(local && worktree?.status === "ready" ? worktreeCheckoutStateAtom(worktree.id) : unknownCheckout),
    () => null,
  )

function WorktreeWorkspace({
  worktree,
  status,
  canReveal,
}: {
  worktree: Worktree
  status: WorkspaceStatus
  canReveal: boolean
}) {
  const removed = status === "removed"
  const gone = removed || status === "missing"
  const pullRequest = useBranchPullRequest(removed ? undefined : worktree.id)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <BranchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate font-mono text-sm" title={worktree.branch}>
          {worktree.branch}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {pullRequest && <PullRequestBadge pullRequest={pullRequest} />}
          <Badge
            variant={statusVariant[status]}
            className={status === "missing" ? "border-attention/30 text-attention" : undefined}
          >
            {statusLabel[status]()}
          </Badge>
        </span>
      </div>
      <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{worktree.path}</p>
      {removed && <p className="text-xs text-muted-foreground">{m.panel_removed_hint()}</p>}
      {status === "missing" && <p className="text-xs text-muted-foreground">{m.panel_missing_hint()}</p>}
      {pullRequest?.status === "merged" && <p className="text-xs text-muted-foreground">{m.panel_pr_merged_hint()}</p>}
      {canReveal && <RevealButton path={worktree.path} disabled={gone} />}
    </div>
  )
}

function PullRequestBadge({ pullRequest }: { pullRequest: PullRequest }) {
  const { threadId } = useParams({ strict: false })
  const href = usePullRequestHref(threadId, pullRequest.url)
  const label = m.panel_pr_badge({ state: pullRequestStatusLabel[pullRequest.status]() })
  return (
    <Badge
      variant={pullRequest.status === "merged" ? "default" : "outline"}
      render={<a href={href} target="_blank" rel="noreferrer" title={href} aria-label={label} />}
    >
      <RiGitPullRequestLine aria-hidden />
      {label}
    </Badge>
  )
}

const useBranchPullRequest = (worktreeId: string | undefined) =>
  AsyncResult.getOrElse(useAtomValue(branchPullRequestAtom(worktreeId ?? null)), () => null)
