import { useAtomValue } from "@effect/atom-react"
import { useRouter } from "@tanstack/react-router"
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useActionState,
  useId,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"
import { toast } from "sonner"
import { cn } from "cn"
import type { ProviderId } from "../../shared/agent.ts"
import { pullRequestNumberLabelOfUrl } from "../../shared/codeHost.ts"
import { isThreadBusy, type PullRequestLink, type Thread } from "../../shared/domain.ts"
import { errorMessage, toastError } from "../lib/errorMessage.ts"
import { activeBotProjectsAtom, callPromise } from "../lib/rpc.ts"
import { type Cloud, environmentOf, isStale, useCloud, useThreadEnvironment } from "../lib/environments.ts"
import { useSettings } from "../lib/settings.ts"
import { useNow } from "../lib/useNow.ts"
import { useBotName } from "../lib/useIsChat.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { usePullRequests } from "../stores/pullRequests.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { ArchiveDialog, useActiveWorktree } from "./ArchiveDialog.tsx"
import { ProjectMark } from "./ProjectMark.tsx"
import { snoozeThread } from "./SnoozeDialog.tsx"
import { openThreadWindow, opensInWindow } from "../lib/threadWindow.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { Button } from "./ui/button.tsx"
import { Checkbox } from "./ui/checkbox.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"
import { Field, FieldLabel } from "./ui/field.tsx"
import { Input } from "./ui/input.tsx"
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle } from "./ui/popover.tsx"
import {
  AlarmIcon,
  ArchiveIcon,
  CheckIcon,
  CopyIcon,
  EyeOffIcon,
  ForkIcon,
  PencilIcon,
  PinIcon,
  PipIcon,
  PlusIcon,
  RefreshIcon,
  SnoozeIcon,
  StackIcon,
  TrashIcon,
  UnarchiveIcon,
  UnpinIcon,
} from "@hinacode/icons"

type ThreadMenuMode = "idle" | "renaming" | "archive" | "delete"

export const forksSessions = {
  claude: true,
  codex: true,
  muse: false,
  opencode: false,
  magpie: true,
  pi: false,
  antigravity: false,
  sakana: true,
  grok: false,
} satisfies Record<ProviderId, boolean>

const noLinks: ReadonlyArray<PullRequestLink> = []

export function useSnoozedUntil(thread: Thread) {
  const now = useNow()
  return thread.snoozedUntil !== null && Date.parse(thread.snoozedUntil) > now ? thread.snoozedUntil : null
}

interface ThreadMenuOptions {
  readonly settled: boolean
  readonly focusAfterRemoval?: () => HTMLElement | null
}

export function useThreadMenu(thread: Thread, { settled, focusAfterRemoval }: ThreadMenuOptions) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<ThreadMenuMode>("idle")
  const triggerRef = useRef<HTMLButtonElement>(null)
  const worktree = useActiveWorktree(thread)
  const { archive: archiveSettings } = useSettings(useThreadEnvironment(thread.id))
  const archived = thread.status === "archived"
  const reopenable = archived || settled
  const pinned = thread.pinnedAt !== null

  const moveOut = (updated: Thread) => {
    flushSync(() => useThreads.getState().upsert(updated))
    if (document.activeElement === document.body) focusAfterRemoval?.()?.focus({ preventScroll: true })
  }
  const unarchive = async () => {
    try {
      moveOut(await callPromise("threads.unarchive", { threadId: thread.id }))
    } catch (cause) {
      toast.error(m.sidebar_unarchive_failed({ message: errorMessage(cause) }))
    }
  }
  const moveOutArchived = (updated: Thread) => {
    moveOut(updated)
    toast(m.sidebar_thread_archived({ title: updated.title }), {
      action: { label: m.common_undo(), onClick: () => void unarchive() },
    })
  }
  const archive = async () => {
    const worktreeId = archiveSettings.removeWorktree ? worktree?.id : undefined
    try {
      if (worktreeId !== undefined) {
        const checkoutState = await callPromise("worktrees.checkoutState", { id: worktreeId })
        if (checkoutState === "dirty") {
          setMode("archive")
          return
        }
      }
      moveOutArchived(await callPromise("threads.archive", { threadId: thread.id }))
    } catch (cause) {
      toast.error(m.sidebar_archive_failed({ message: errorMessage(cause) }))
    }
  }
  const unsettle = async () => {
    try {
      moveOut(await callPromise("threads.unsettle", { threadId: thread.id }))
    } catch (cause) {
      toast.error(m.sidebar_unarchive_failed({ message: errorMessage(cause) }))
    }
  }
  const settle = async () => {
    try {
      const updated = await callPromise("threads.settle", { threadId: thread.id })
      moveOut(updated)
      toast(m.sidebar_thread_settled({ title: updated.title }), {
        action: { label: m.common_undo(), onClick: () => void unsettle() },
      })
    } catch (cause) {
      toast.error(m.sidebar_settle_failed({ message: errorMessage(cause) }))
    }
  }
  const fork = async () => {
    try {
      const forked = await callPromise("threads.fork", { threadId: thread.id })
      useThreads.getState().upsert(forked)
      await router.navigate({ to: "/thread/$threadId", params: { threadId: forked.id } })
      useUi.getState().requestComposerFocus()
    } catch (cause) {
      toast.error(m.sidebar_fork_failed({ message: errorMessage(cause) }))
    }
  }
  const regenerateTitle = async () => {
    const toastId = toast.loading(m.sidebar_title_regenerating())
    try {
      useThreads.getState().upsert(await callPromise("threads.regenerateTitle", { threadId: thread.id }))
      toast.dismiss(toastId)
    } catch (cause) {
      toast.error(m.sidebar_regenerate_title_failed({ message: errorMessage(cause) }), { id: toastId })
    }
  }
  const togglePin = async () => {
    try {
      moveOut(await callPromise("threads.update", { id: thread.id, pinned: !pinned }))
    } catch (cause) {
      toast.error((pinned ? m.sidebar_unpin_failed : m.sidebar_pin_failed)({ message: errorMessage(cause) }))
    }
  }
  const unwatch = async (url: string) => {
    try {
      await callPromise("pullRequests.unwatch", { threadId: thread.id, url })
    } catch (cause) {
      toast.error(m.pr_watch_failed({ message: errorMessage(cause) }))
    }
  }
  const finishRename = () => {
    flushSync(() => setMode("idle"))
    triggerRef.current?.focus()
  }

  return {
    open,
    setOpen,
    mode,
    setMode,
    triggerRef,
    finishRename,
    focusAfterRemoval,
    worktree,
    archived,
    reopenable,
    pinned,
    reopen: archived ? unarchive : unsettle,
    archive,
    moveOutArchived,
    settle,
    fork,
    regenerateTitle,
    togglePin,
    unwatch,
  }
}

type ThreadMenuState = ReturnType<typeof useThreadMenu>

interface ThreadMenuProps {
  readonly thread: Thread
  readonly menu: ThreadMenuState
  readonly trigger: ReactElement
  readonly children: ReactNode
  readonly align: "start" | "end"
  readonly deleteSide: "right" | "bottom"
}

export function ThreadMenu({ thread, menu, trigger, children, align, deleteSide }: ThreadMenuProps) {
  const threadEnv = useThreadEnvironment(thread.id)
  const cloud = useCloud(threadEnv)
  const botProjects = useAtomValue(activeBotProjectsAtom).filter((project) => environmentOf(project) === threadEnv)
  const links = usePullRequests((state) => state.byThreadId[thread.id]) ?? noLinks
  const snoozedUntil = useSnoozedUntil(thread)
  const busy = isThreadBusy(thread.status)
  const isBot = useBotName(thread.projectId) !== null
  const { archived, reopenable, pinned, worktree, triggerRef } = menu
  const watched = links.filter((link) => link.watch !== null)
  const enter = (next: ThreadMenuMode) => () => menu.setMode(next)
  const renameOnClose = useRef(false)
  const currentOwner = thread.ownerProjectId ?? null

  const moveToProject = async (ownerProjectId: string | null) => {
    try {
      useThreads.getState().upsert(await callPromise("threads.update", { id: thread.id, ownerProjectId }))
    } catch (cause) {
      toast.error(m.sidebar_thread_move_failed({ message: errorMessage(cause) }))
    }
  }

  // FIXME: Base UI returns focus a frame after the menu closes. The rename field replaces the trigger, so that focus would fall back to an element from an earlier popup and blur the field.
  const renameAfterClose = (open: boolean) => {
    if (open || !renameOnClose.current) return
    renameOnClose.current = false
    requestAnimationFrame(() => menu.setMode("renaming"))
  }

  return (
    <>
      <DropdownMenu open={menu.open} onOpenChange={menu.setOpen} onOpenChangeComplete={renameAfterClose}>
        <DropdownMenuTrigger ref={triggerRef} render={trigger}>
          {children}
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-48">
          <DropdownMenuGroup>
            {opensInWindow(thread) && (
              <DropdownMenuItem onClick={() => void openThreadWindow(thread.id)}>
                <PipIcon aria-hidden />
                {m.thread_open_window()}
              </DropdownMenuItem>
            )}
            {windowRole.kind === "main" && (
              <DropdownMenuItem onClick={() => useWorkspaceTabs.getState().open(threadTab(thread.id), "background")}>
                <PlusIcon aria-hidden />
                {m.workspace_tab_open_new()}
              </DropdownMenuItem>
            )}
            {!isBot && (
              <>
                <DropdownMenuItem onClick={() => (renameOnClose.current = true)}>
                  <PencilIcon aria-hidden />
                  {m.sidebar_thread_rename()}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void menu.regenerateTitle()}>
                  <RefreshIcon aria-hidden />
                  {m.sidebar_thread_regenerate_title()}
                </DropdownMenuItem>
              </>
            )}
            {!isBot && forksSessions[thread.provider] && (
              <DropdownMenuItem disabled={busy} onClick={() => void menu.fork()}>
                <ForkIcon aria-hidden />
                {m.sidebar_thread_fork()}
              </DropdownMenuItem>
            )}
            {!isBot && botProjects.length > 0 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <StackIcon aria-hidden />
                  {m.sidebar_thread_move_to_project()}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-48">
                  {botProjects.map((project) => (
                    <DropdownMenuItem
                      key={project.id}
                      disabled={currentOwner === project.id}
                      onClick={() => void moveToProject(project.id)}
                    >
                      <ProjectMark project={project} />
                      <span className="truncate">{project.name}</span>
                    </DropdownMenuItem>
                  ))}
                  {currentOwner !== null && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => void moveToProject(null)}>
                        {m.sidebar_thread_remove_from_project()}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            <DropdownMenuItem
              onClick={() =>
                void navigator.clipboard
                  .writeText(thread.id)
                  .then(() => toast.success(m.common_copied()))
                  .catch(toastError)
              }
            >
              <CopyIcon aria-hidden />
              {m.sidebar_thread_copy_id()}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {!archived && (
              <DropdownMenuItem onClick={() => void menu.togglePin()}>
                {pinned ? <UnpinIcon aria-hidden /> : <PinIcon aria-hidden />}
                {pinned ? m.sidebar_thread_unpin() : m.sidebar_thread_pin()}
              </DropdownMenuItem>
            )}
            {!reopenable && (
              <DropdownMenuItem onClick={() => useUi.getState().setSnoozeThreadId(thread.id)}>
                <SnoozeIcon aria-hidden />
                {m.sidebar_thread_snooze()}
              </DropdownMenuItem>
            )}
            {!archived && snoozedUntil !== null && (
              <DropdownMenuItem onClick={() => void snoozeThread(thread, null)}>
                <AlarmIcon aria-hidden />
                {m.sidebar_thread_unsnooze()}
              </DropdownMenuItem>
            )}
            {watched.length === 0 ? (
              <DropdownMenuItem disabled>
                <EyeOffIcon aria-hidden />
                {m.sidebar_thread_unwatch()}
              </DropdownMenuItem>
            ) : (
              watched.map((link) => (
                <DropdownMenuItem key={link.id} onClick={() => void menu.unwatch(link.url)}>
                  <EyeOffIcon aria-hidden />
                  {watched.length > 1
                    ? m.pr_watch_stop({ name: pullRequestNumberLabelOfUrl(link.url) })
                    : m.sidebar_thread_unwatch()}
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {reopenable ? (
              <DropdownMenuItem onClick={() => void menu.reopen()}>
                <UnarchiveIcon aria-hidden />
                {m.sidebar_thread_unarchive()}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem disabled={busy} onClick={() => void menu.settle()}>
                <CheckIcon aria-hidden />
                {m.sidebar_thread_settle()}
              </DropdownMenuItem>
            )}
            {!archived && !isBot && (
              <DropdownMenuItem disabled={busy} onClick={() => void menu.archive()}>
                <ArchiveIcon aria-hidden />
                {m.sidebar_thread_archive()}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          {(!isBot || archived) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={busy || isStale(cloud)} onClick={enter("delete")}>
                <TrashIcon aria-hidden />
                {m.sidebar_thread_delete()}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteThreadPopover
        thread={thread}
        cloud={cloud}
        anchor={triggerRef}
        side={deleteSide}
        open={menu.mode === "delete"}
        onOpenChange={(open) => menu.setMode(open ? "delete" : "idle")}
        focusAfterDelete={menu.focusAfterRemoval}
      />
      {worktree && (
        <ArchiveDialog
          thread={thread}
          worktree={worktree}
          open={menu.mode === "archive"}
          onOpenChange={(open) => {
            if (!open) menu.setMode("idle")
          }}
          onArchived={menu.moveOutArchived}
        />
      )}
    </>
  )
}

const focusOnMount = (input: HTMLInputElement | null) => input?.focus()

interface ThreadTitleInputProps {
  readonly thread: Thread
  readonly onDone: () => void
  readonly className?: string
  readonly inputClassName?: string
}

export function ThreadTitleInput({ thread, onDone, className, inputClassName }: ThreadTitleInputProps) {
  const [draft, setDraft] = useState(thread.title)
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()

  const commit = async () => {
    const title = draft.trim()
    if (title === "" || title === thread.title) return onDone()
    try {
      useThreads.getState().upsert(await callPromise("threads.update", { id: thread.id, title }))
      onDone()
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      void commit()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      onDone()
    }
  }

  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <Input
        ref={focusOnMount}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={onKeyDown}
        onBlur={() => void commit()}
        aria-label={m.sidebar_thread_rename_label({ title: thread.title })}
        aria-invalid={error !== null}
        aria-describedby={error ? errorId : undefined}
        className={inputClassName}
      />
      {error && (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {m.sidebar_rename_failed({ message: error })}
        </p>
      )}
    </div>
  )
}

interface DeleteThreadPopoverProps {
  readonly thread: Thread
  readonly cloud: Cloud | undefined
  readonly anchor: RefObject<HTMLElement | null>
  readonly side: "right" | "bottom"
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly focusAfterDelete: (() => HTMLElement | null) | undefined
}

function DeleteThreadPopover({
  thread,
  cloud,
  anchor,
  side,
  open,
  onOpenChange,
  focusAfterDelete,
}: DeleteThreadPopoverProps) {
  const activeWorktree = useActiveWorktree(thread)
  const isShared = useThreads((state) =>
    Object.values(state.byId).some((other) => other.id !== thread.id && other.worktreeId === thread.worktreeId),
  )
  const isNeededElsewhere = useThreads((state) =>
    Object.values(state.byId).some(
      (other) =>
        other.id !== thread.id &&
        other.worktreeId === thread.worktreeId &&
        (other.status !== "archived" || thread.status === "archived"),
    ),
  )
  const worktree = isNeededElsewhere ? undefined : activeWorktree
  const router = useRouter()
  const [removeChoice, setRemoveChoice] = useState<boolean | null>(null)
  const removeWorktree = removeChoice ?? !isShared
  const removeWorktreeId = useId()
  const offline = isStale(cloud)

  const [error, remove, isPending] = useActionState(async () => {
    const failure = await callPromise("threads.delete", {
      id: thread.id,
      removeWorktree: worktree !== undefined && removeWorktree,
    }).then(() => null, errorMessage)
    if (failure !== null) return failure
    if (router.matchRoute({ to: "/thread/$threadId", params: { threadId: thread.id } }) !== false) {
      await router.navigate({ to: "/" })
    }
    useThreads.getState().remove(thread.id)
    useDrafts.getState().discard(thread.id)
    return null
  }, null)

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverContent
        side={side}
        align="start"
        anchor={anchor}
        className="w-64"
        finalFocus={() => (useThreads.getState().byId[thread.id] ? anchor.current : (focusAfterDelete?.() ?? null))}
      >
        <PopoverHeader>
          <PopoverTitle>{m.delete_dialog_title()}</PopoverTitle>
          <PopoverDescription>{m.delete_dialog_body({ title: thread.title })}</PopoverDescription>
          {worktree && (
            <PopoverDescription className="wrap-anywhere">
              {m.delete_dialog_worktree({ path: worktree.path })}
            </PopoverDescription>
          )}
        </PopoverHeader>
        {worktree && (
          <Field orientation="horizontal">
            <Checkbox id={removeWorktreeId} checked={removeWorktree} onCheckedChange={setRemoveChoice} />
            <FieldLabel htmlFor={removeWorktreeId}>{m.delete_dialog_remove_worktree()}</FieldLabel>
          </Field>
        )}
        {offline && cloud && <p className="text-muted-foreground">{m.delete_dialog_offline({ name: cloud.name })}</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button variant="destructive" size="sm" disabled={isPending || offline} action={remove}>
            {m.delete_dialog_confirm()}
          </Button>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {m.common_cancel()}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
