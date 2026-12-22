import type { LegendListRef } from "@legendapp/list/react"
import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import {
  lazy,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react"
import { useShallow } from "zustand/react/shallow"
import type { AgentCommand } from "../../shared/agent.ts"
import type { Thread } from "../../shared/domain.ts"
import { findPattern } from "../lib/find.ts"
import { useDebouncedValue } from "../lib/useDebouncedValue.ts"
import { useBotName, useIsChat } from "../lib/useIsChat.ts"
import { artifactSkillCommands } from "../lib/artifactSkills.ts"
import { commandsAtom, completionKey, projectsAtom, repositoryAtom } from "../lib/rpc.ts"
import { ThreadRepository } from "../lib/threadRepository.ts"
import { ThreadFolder, useThreadRoot } from "../lib/threadRoot.ts"
import { threadTitle } from "../lib/threadTitle.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { useMessages } from "../stores/messages.ts"
import { useTerminals } from "../stores/terminals.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { type ThreadAction, useUi } from "../stores/ui.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { CloudNotice } from "./CloudNotice.tsx"
import { Composer, ComposerNotices } from "./Composer.tsx"
import { ThreadEnvironmentSwitch, ThreadProjectSwitch } from "./ComposerControls.tsx"
import { FindBar } from "./FindBar.tsx"
import { FindPatternContext } from "./FindHighlight.tsx"
import { EmptyThread, MessageList } from "./MessageList.tsx"
import { QuestionRequestCard } from "./QuestionCard.tsx"
import { RaceBar } from "./RaceBar.tsx"
import { SecretRequestCard } from "./SecretRequestCard.tsx"
import { SubagentTranscript, useSubagentLabel } from "./SubagentView.tsx"
import { ThreadMenu, ThreadTitleInput, useThreadMenu } from "./ThreadMenu.tsx"
import { ProviderIcon, providerLabel } from "./ProviderIcon.tsx"
import { PutAwayCallout, putAwayOf, putAwayStates } from "./PutAwayCallout.tsx"
import { InterruptedCallout } from "./InterruptedCallout.tsx"
import { UsageLimitCallout } from "./UsageLimitCallout.tsx"
import { AccountLimitNotice } from "./AccountSwitch.tsx"
import { WorktreePreparation } from "./WorktreePreparation.tsx"
import { Badge } from "./ui/badge.tsx"
import { Button } from "./ui/button.tsx"
import { projectName } from "../lib/projectName.ts"
import { ChevronDownIcon, RobotIcon } from "@hinacode/icons"

const FIND_DEBOUNCE_MS = 100
const FloatingDevice = lazy(() => import("./sidePanel/devices/FloatingDevice.tsx"))

interface ThreadViewProps {
  readonly thread: Thread
  readonly agent?: string
  readonly actions?: ReactNode
  readonly overlay?: ReactNode
  readonly headerClassName?: string | undefined
}

export function ThreadView({ thread, agent, actions, overlay, headerClassName }: ThreadViewProps) {
  const repository = AsyncResult.getOrElse(useAtomValue(repositoryAtom(thread.projectId)), () => null)
  const folder = useThreadRoot(thread)?.path ?? null
  const regionRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  useDockHeight(regionRef, dockRef)
  useEffect(() => {
    useTerminals
      .getState()
      .load(thread.id)
      .catch(() => undefined)
  }, [thread.id])
  const findOpen = useUi((state) => state.findThreadId === thread.id)
  const deviceFloating = useUi((state) => state.devicePlacements[thread.id] === "floating")
  const loaded = useMessages((state) => state.byThread[thread.id]?.status === "ready")
  const centered = useMessages((state) => {
    const history = state.byThread[thread.id]
    return agent === undefined && history?.status === "ready" && history.messages.length === 0
  })
  const notices = (
    <>
      <PendingRequests thread={thread} />
      <ThreadStateNotice key={thread.id} thread={thread} />
      <CloudNotice threadId={thread.id} />
    </>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        className={cn(
          "@container/thread flex min-h-12 shrink-0 flex-wrap items-center gap-2 px-3 py-2 window-drag",
          headerClassName,
        )}
      >
        <ThreadBreadcrumb thread={thread} agent={agent} />
        <div className="ms-auto flex shrink-0 items-center gap-2 empty:hidden">{actions}</div>
      </header>
      {agent === undefined && <RaceBar thread={thread} />}
      <div
        ref={regionRef}
        className={cn(
          "relative flex min-h-0 flex-1 flex-col overflow-x-clip",
          agent === undefined ? "[container:thread/size]" : "@container-size",
        )}
      >
        <div className="flex min-h-0 flex-1 scrollbar-gutter-auto flex-col overflow-auto">
          <ThreadRepository value={repository}>
            <ThreadFolder value={folder}>
              <Transcript thread={thread} agent={agent} />
            </ThreadFolder>
          </ThreadRepository>
        </div>
        <div
          className={cn(
            "absolute inset-e-4 z-10 flex max-w-[calc(100%-2rem)] flex-col items-end gap-2 empty:hidden",
            findOpen ? "top-13" : "top-3",
            centered ? "max-h-[calc(50%-var(--dock-height)/2-1.5rem)]" : "max-h-[calc(100%-var(--dock-height)-1.5rem)]",
          )}
        >
          {overlay}
          {agent === undefined && deviceFloating && (
            <Suspense>
              <FloatingDevice threadId={thread.id} />
            </Suspense>
          )}
        </div>
        <div
          ref={dockRef}
          data-composer-dock
          data-centered={centered}
          data-loaded={loaded}
          className={cn(
            "absolute inset-x-0 bottom-0 flex max-h-full clear-overview flex-col data-[centered=true]:translate-y-[calc(var(--dock-height)/2-50cqh)] data-[loaded=false]:opacity-0 data-[loaded=true]:data-[centered=false]:transition-transform data-[loaded=true]:data-[centered=false]:duration-300 data-[loaded=true]:data-[centered=false]:ease-drawer motion-reduce:transition-none",
          )}
        >
          {agent === undefined ? (
            <Composer thread={thread}>{notices}</Composer>
          ) : (
            <div className="px-3 pb-3">
              <ComposerNotices>{notices}</ComposerNotices>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function ThreadStateNotice({ thread }: { thread: Thread }) {
  const putAway = putAwayOf(thread)
  if (thread.status === "limited" && thread.usageLimit !== null)
    return <UsageLimitCallout thread={thread} limit={thread.usageLimit} />
  if (thread.status === "interrupted") return <InterruptedCallout threadId={thread.id} />
  if (putAway !== null) return <PutAwayCallout threadId={thread.id} putAway={putAway} />
  return <AccountLimitNotice thread={thread} />
}

function ThreadBreadcrumb({ thread, agent }: { thread: Thread; agent: string | undefined }) {
  const putAway = putAwayOf(thread)
  const project = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []).find(
    (candidate) => candidate.id === thread.projectId,
  )
  return (
    <nav aria-label={m.thread_breadcrumb()} className="min-w-40 flex-1">
      <ol className="flex min-w-0 items-center gap-1.5 text-sm">
        {project?.kind === "bot" ? (
          <li className="grid size-8 shrink-0 place-items-center rounded-lg bg-sidebar-accent text-sidebar-foreground">
            <RobotIcon aria-hidden className="size-5" />
          </li>
        ) : (
          <li title={providerLabel[thread.provider]()} className="flex shrink-0">
            <ProviderIcon provider={thread.provider} />
            <span className="sr-only">{providerLabel[thread.provider]()}</span>
          </li>
        )}
        {project && project.kind !== "bot" && (
          <li
            dir="auto"
            className="max-w-48 min-w-8 shrink-[100] truncate text-muted-foreground"
            title={projectName(project)}
          >
            {projectName(project)}
          </li>
        )}
        <li className="flex min-w-0 items-center gap-1.5">
          {project && project.kind !== "bot" && <Separator />}
          {project?.kind === "bot" || thread.status === "draft" ? (
            <h1 dir="auto" className="truncate text-base font-semibold" title={threadTitle(thread, project)}>
              {threadTitle(thread, project)}
            </h1>
          ) : (
            <ThreadTitle key={thread.id} thread={thread} />
          )}
          {putAway !== null && <Badge variant="secondary">{putAwayStates[putAway].label()}</Badge>}
        </li>
        {agent !== undefined && <SubagentCrumb threadId={thread.id} callId={agent} />}
      </ol>
    </nav>
  )
}

function ThreadTitle({ thread }: { thread: Thread }) {
  const menu = useThreadMenu(thread, { settled: thread.settledAt !== null })
  const runAction = useEffectEvent((action: ThreadAction) => {
    const actions: Record<ThreadAction, () => unknown> = {
      rename: () => menu.setMode("renaming"),
      regenerateTitle: menu.regenerateTitle,
      fork: menu.fork,
      pin: menu.togglePin,
      settle: menu.settle,
      reopen: menu.reopen,
      archive: menu.archive,
    }
    void actions[action]()
  })
  useEffect(
    () =>
      useUi.subscribe((state, previous) => {
        const request = state.threadActionRequest
        if (request !== previous.threadActionRequest && request?.threadId === thread.id) runAction(request.action)
      }),
    [thread.id],
  )
  if (menu.mode === "renaming") {
    return (
      <ThreadTitleInput
        thread={thread}
        onDone={menu.finishRename}
        inputClassName="-ms-1.5 h-7 min-w-48 field-sizing-content px-1.5 py-0 text-base font-semibold"
      />
    )
  }
  return (
    <>
      <h1 dir="auto" className="truncate text-base font-semibold" title={thread.title}>
        {thread.title}
      </h1>
      <ThreadMenu
        thread={thread}
        menu={menu}
        align="start"
        deleteSide="bottom"
        trigger={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.sidebar_thread_actions({ title: thread.title })}
            className="-ms-1 shrink-0 text-muted-foreground"
          />
        }
      >
        <ChevronDownIcon aria-hidden />
      </ThreadMenu>
    </>
  )
}

function SubagentCrumb({ threadId, callId }: { threadId: string; callId: string }) {
  const label = useSubagentLabel(threadId, callId)
  return (
    <li dir="auto" className="flex min-w-0 items-center gap-1.5">
      <Separator />
      <span className="truncate" title={label}>
        {label}
      </span>
    </li>
  )
}

const Separator = () => (
  <span aria-hidden className="text-muted-foreground/60">
    /
  </span>
)

function Transcript({ thread, agent }: { thread: Thread; agent: string | undefined }) {
  const history = useMessages((state) => state.byThread[thread.id])
  const worktree = useWorktrees((state) => (thread.worktreeId ? state.byId[thread.worktreeId] : undefined))
  const load = useMessages((state) => state.load)
  const label = providerLabel[thread.provider]()
  const agentCommands = useAtomValue(commandsAtom(completionKey(thread)))
  const commands = [
    ...artifactSkillCommands(),
    ...AsyncResult.getOrElse(agentCommands, (): ReadonlyArray<AgentCommand> => []),
  ]
  const isChat = useIsChat(thread.projectId)
  const botName = useBotName(thread.projectId)
  const findOpen = useUi((state) => state.findThreadId === thread.id)
  const findQuery = useDebouncedValue(
    useUi((state) => state.findQuery),
    FIND_DEBOUNCE_MS,
  )
  const pattern = findOpen ? findPattern(findQuery) : null
  const listRef = useRef<LegendListRef>(null)

  useEffect(() => {
    void load(thread.id)
  }, [load, thread.id])

  const retry = () => {
    useUi.getState().requestComposerFocus()
    return load(thread.id)
  }

  if (history === undefined || history.status === "loading") {
    return <p className="m-auto clear-overview animate-reveal text-sm text-muted-foreground">{m.thread_loading()}</p>
  }
  if (history.status === "error") {
    return (
      <div role="alert" className="m-auto flex max-w-3xl clear-overview flex-col items-center gap-2 px-4">
        <p className="text-center text-sm wrap-break-word text-destructive">
          {m.thread_load_failed({ message: history.message })}
        </p>
        <Button variant="outline" size="sm" action={retry}>
          {m.common_retry()}
        </Button>
      </div>
    )
  }
  return (
    <FindPatternContext value={pattern}>
      {findOpen && agent === undefined && (
        <FindBar messages={history.messages} commands={commands} query={findQuery} listRef={listRef} />
      )}
      {agent !== undefined ? (
        <SubagentTranscript
          key={agent}
          thread={thread}
          messages={history.messages}
          callId={agent}
          providerLabel={label}
        />
      ) : history.messages.length === 0 ? (
        <>
          {worktree?.status === "preparing" ? (
            <WorktreePreparation worktree={worktree} />
          ) : (
            <div className="mt-auto clear-overview">
              <EmptyThread
                project={isChat ? null : <ThreadProjectSwitch thread={thread} />}
                bot={botName}
                environment={<ThreadEnvironmentSwitch thread={thread} />}
              />
            </div>
          )}
          <div className="h-[calc(50cqh+var(--dock-height)/2+1.5rem)] shrink-0" />
        </>
      ) : (
        <MessageList
          key={thread.id}
          threadId={thread.id}
          messages={history.messages}
          providerLabel={label}
          commands={commands}
          listRef={listRef}
          turnChanges
          waitingOnUser={thread.status === "awaiting_approval"}
          onQuote={(text) => {
            useDrafts.getState().addQuote(thread.id, text)
            useUi.getState().requestComposerFocus()
          }}
        />
      )}
    </FindPatternContext>
  )
}

function useDockHeight(regionRef: RefObject<HTMLDivElement | null>, dockRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const region = regionRef.current
    const dock = dockRef.current
    if (!region || !dock) return
    let lastHeight = -1
    const observer = new ResizeObserver(() => {
      const height = dock.offsetHeight
      if (height === lastHeight) return
      lastHeight = height
      region.style.setProperty("--dock-height", `${height}px`)
    })
    observer.observe(dock)
    return () => observer.disconnect()
  }, [regionRef, dockRef])
}

// oxlint-disable-next-line hinacode/no-comments
// Focus the remaining cards, not the next Allow button, so a repeated Enter cannot approve an unread request.
function useKeepFocusInPendingRequests() {
  const containerRef = useRef<HTMLDivElement>(null)
  const focusWasInside = useRef(false)

  useEffect(() => {
    const track = (event: FocusEvent) => {
      focusWasInside.current = containerRef.current?.contains(event.target as Node) ?? false
    }
    document.addEventListener("focusin", track)
    return () => document.removeEventListener("focusin", track)
  }, [])

  useLayoutEffect(() => {
    const container = containerRef.current
    const focusLost = document.activeElement === null || document.activeElement === document.body
    if (!focusWasInside.current || !focusLost) return
    focusWasInside.current = false
    if (container === null) return
    if (container.childElementCount > 0) container.focus()
    else
      container
        .closest("[data-composer-dock]")
        ?.querySelector<HTMLElement>("[data-composer-form] [contenteditable=true]")
        ?.focus()
  })

  return containerRef
}

const PRESS_GUARD_MS = 500

function useGuardMovedButtons(containerRef: RefObject<HTMLDivElement | null>, layout: string) {
  const guardedUntil = useRef(0)
  useLayoutEffect(() => {
    if (layout === "") return
    guardedUntil.current = performance.now() + PRESS_GUARD_MS
    const fades = [...(containerRef.current?.querySelectorAll("button") ?? [])].map((button) =>
      button.animate({ opacity: [0.4, 0.4, 1] }, { duration: PRESS_GUARD_MS }),
    )
    return () => fades.forEach((fade) => fade.cancel())
  }, [containerRef, layout])

  return (event: MouseEvent) => {
    const pressed = event.detail > 0 && event.target instanceof Element && event.target.closest("button") !== null
    if (!pressed || performance.now() >= guardedUntil.current) return
    event.preventDefault()
    event.stopPropagation()
  }
}

export function PendingRequests({ thread }: { thread: Thread }) {
  const requests = useMessages(
    useShallow((state) => {
      const history = state.byThread[thread.id]
      if (history?.status !== "ready") return null
      return {
        approvals: history.approvals,
        questions: history.questions,
        secretRequests: history.secretRequests,
      }
    }),
  )
  const label = providerLabel[thread.provider]()
  const containerRef = useKeepFocusInPendingRequests()
  const layout =
    requests === null
      ? ""
      : Object.values(requests)
          .flatMap((kind) => kind.map(({ id }) => id))
          .join()
  const guardMovedButtons = useGuardMovedButtons(containerRef, layout)
  if (requests === null) return null
  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      onClickCapture={guardMovedButtons}
      aria-live="polite"
      className="min-h-0 shrink scrollbar-gutter-auto overflow-auto outline-none empty:hidden"
    >
      {requests.approvals.map((request) => (
        <ApprovalCard key={request.id} request={request} providerLabel={label} />
      ))}
      {requests.questions.map((request) => (
        <QuestionRequestCard key={request.id} request={request} providerLabel={label} />
      ))}
      {requests.secretRequests.map((request) => (
        <SecretRequestCard key={request.id} request={request} providerLabel={label} />
      ))}
    </div>
  )
}
