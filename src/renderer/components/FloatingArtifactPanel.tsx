import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useAtomValue } from "@effect/atom-react"
import {
  ArrowLeftIcon,
  ChatIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  ExpandIcon,
  MoreIcon,
  SidebarFillIcon,
  TrashIcon,
} from "@hinacode/icons"
import { cn } from "cn"
import { AsyncResult, type Atom } from "effect/reactivity"
import { type ReactNode, Suspense, useEffect, useRef } from "react"
import type { Artifact } from "../../shared/artifact.ts"
import type { Thread } from "../../shared/domain.ts"
import { toast } from "sonner"
import { environmentName, useClouds } from "../lib/environments.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { openBeside } from "../lib/openBeside.ts"
import { usePanelLayout, useThreadFitsBeside } from "../lib/panelLayout.ts"
import { InFloatingPanel, PaneThread } from "../lib/paneThread.ts"
import { artifactsAtom } from "../lib/rpc.ts"
import { isInTerminal } from "../lib/terminalScreens.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { type FloatingArtifact, useProjectPanels } from "../stores/projectPanels.ts"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { useThreadWindows } from "../stores/threadWindows.ts"
import { ArtifactKindIcon } from "./sidePanel/ArtifactKindIcon.tsx"
import {
  ArtifactActions,
  ArtifactDetail,
  artifactKey,
  ArtifactsFailed,
  ArtifactTitle,
  copyMention,
  useDeleteArtifact,
} from "./sidePanel/ArtifactsView.tsx"
import { TranscriptSeen } from "./sidePanel/ProjectThreadPane.tsx"
import { ThreadView } from "./ThreadView.tsx"
import { ThreadInOtherWindow } from "./ThreadWindowControls.tsx"
import { Button } from "./ui/button.tsx"
import { Dialog, DialogPortal } from "./ui/dialog.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"
import { SkeletonList } from "./ui/skeleton.tsx"

const noArtifacts: ReadonlyArray<Artifact> = []

const EDITORS = "input, textarea, select, [contenteditable=true], .excalidraw"

const isEditing = (target: EventTarget | null) => target instanceof Element && target.closest(EDITORS) !== null

const clearSelection = (panel: HTMLElement | null) => {
  const selection = window.getSelection()
  const node = selection?.anchorNode ?? null
  const transcript = panel?.querySelector("[data-floating-thread]")
  if (selection === null || selection.isCollapsed || node === null || !transcript?.contains(node)) return false
  selection.removeAllRanges()
  return true
}

const close = () => useProjectPanels.getState().closeFloating()

const forgetWhenClosed = (open: boolean) => {
  if (!open) useProjectPanels.getState().forgetFloating()
}

export function FloatingArtifactPanel({ hostId }: { hostId: string }) {
  const floating = useProjectPanels((state) => state.floating)
  const shown = useProjectPanels((state) => state.floating ?? state.lastFloating)
  const wide = usePanelLayout() === "wide"
  useEffect(() => useProjectPanels.getState().showFloatingThread(wide), [wide])
  const popupRef = useRef<HTMLDivElement>(null)
  const onOpenChange: DialogPrimitive.Root.Props["onOpenChange"] = (_open, { reason, event, cancel }) => {
    if (reason !== "escape-key") return close()
    if (event.defaultPrevented || isInTerminal(event.target)) return cancel()
    if (clearSelection(popupRef.current)) return cancel()
    if (!isEditing(event.target)) return close()
    cancel()
    popupRef.current?.focus()
  }

  return (
    <Dialog open={floating !== null} onOpenChange={onOpenChange} onOpenChangeComplete={forgetWhenClosed}>
      <DialogPortal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/35 transition-opacity duration-200 ease-out [-webkit-app-region:no-drag] data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:opacity-0 motion-reduce:transition-none" />
        <DialogPrimitive.Popup
          ref={popupRef}
          initialFocus={popupRef}
          finalFocus={() => useProjectPanels.getState().floatingReturnsFocus}
          data-floating-artifact
          className={cn(
            "fixed z-50 flex overflow-hidden rounded-xl bg-background text-foreground shadow-xl ring-1 ring-border transition-[opacity,scale] duration-200 ease-out outline-none [-webkit-app-region:no-drag] data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:scale-[0.98] data-starting-style:opacity-0 motion-reduce:transition-none",
            wide ? "inset-11" : "inset-2",
          )}
        >
          {shown !== null && (
            <InFloatingPanel value>
              <PanelContent key={shown.threadId} hostId={hostId} floating={shown} />
            </InFloatingPanel>
          )}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  )
}

const inOrder = (a: Artifact, b: Artifact) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

function PanelContent({ hostId, floating }: { hostId: string; floating: FloatingArtifact }) {
  const { artifactId, threadId } = floating
  const loaded = useAtomValue(artifactsAtom)
  const artifacts = AsyncResult.getOrElse(loaded, () => noArtifacts)
  const artifact = artifacts.find(({ id }) => id === artifactId)
  const thread = useThreads((state) => (threadId === null ? undefined : selectOpenableThread(threadId)(state)))
  const wide = usePanelLayout() === "wide"
  const threadWanted = useProjectPanels((state) => state.floatingThreadShown)
  const showThread = useProjectPanels((state) => state.showFloatingThread)
  const threadShown = threadWanted && thread !== undefined
  const siblings =
    threadId === null ? noArtifacts : artifacts.filter((each) => each.threadId === threadId).toSorted(inOrder)
  const gone = artifact === undefined && AsyncResult.isSuccess(loaded) && !loaded.waiting
  const wasShown = useRef(false)
  useEffect(() => {
    if (artifact !== undefined) wasShown.current = true
  }, [artifact])
  useEffect(() => {
    if (!gone) return
    if (!wasShown.current) toast(m.floating_artifact_gone())
    close()
  }, [gone])
  const closeButton = (
    <Button variant="ghost" size="icon-sm" aria-label={m.common_close()} title={m.common_close()} onClick={close}>
      <CloseIcon aria-hidden />
    </Button>
  )
  const artifactShown = wide || !threadShown
  const threadLabel = threadShown ? m.floating_artifact_hide_thread() : m.floating_artifact_show_thread()
  const threadToggle =
    wide || thread === undefined ? (
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={thread === undefined}
        aria-expanded={threadShown}
        aria-label={threadLabel}
        title={threadLabel}
        onClick={() => showThread(!threadShown)}
      >
        <SidebarFillIcon aria-hidden className="-scale-x-100" />
      </Button>
    ) : (
      <Button variant="outline" size="sm" aria-label={threadLabel} title={threadLabel} onClick={() => showThread(true)}>
        <ChatIcon aria-hidden />
        {m.floating_artifact_thread()}
      </Button>
    )

  return (
    <>
      <DialogPrimitive.Title className="sr-only">{artifact?.title ?? m.panel_tab_artifacts()}</DialogPrimitive.Title>
      <div hidden={!artifactShown} className={cn("min-h-0 min-w-0 flex-2 flex-col", artifactShown && "flex")}>
        <ArtifactBar
          artifact={artifact}
          siblings={siblings}
          threadId={thread === undefined ? null : threadId}
          threadToggle={threadToggle}
          close={!threadShown && closeButton}
        />
        {artifact === undefined ? (
          <ArtifactPending loaded={loaded} />
        ) : (
          <>
            {thread === undefined && <ThreadGone artifact={artifact} />}
            <Suspense>
              <ArtifactDetail
                key={artifactKey(artifact)}
                threadId={thread?.id ?? hostId}
                artifact={artifact}
                canAsk={thread !== undefined}
              />
            </Suspense>
          </>
        )}
      </div>
      {threadShown && thread !== undefined && (
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", wide && "min-w-80 border-s border-border")}>
          <FloatingThread
            hostId={hostId}
            thread={thread}
            leading={
              !wide && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-ms-1 shrink-0"
                  aria-label={m.floating_artifact_show()}
                  title={m.floating_artifact_show()}
                  onClick={() => showThread(false)}
                >
                  <ArrowLeftIcon aria-hidden className="rtl:-scale-x-100" />
                </Button>
              )
            }
            close={closeButton}
          />
        </div>
      )}
    </>
  )
}

function ArtifactPending({ loaded }: { loaded: Atom.Type<typeof artifactsAtom> }) {
  return (
    <div className="p-4">
      {AsyncResult.matchWithWaiting(loaded, {
        onWaiting: () => <SkeletonList label={m.artifacts_loading()} rows={3} rowClassName="h-32" />,
        onError: (error) => <ArtifactsFailed message={errorMessage(error)} />,
        onDefect: () => <ArtifactsFailed message="" />,
        onSuccess: () => null,
      })}
    </div>
  )
}

function ThreadGone({ artifact }: { artifact: Artifact }) {
  const clouds = useClouds()
  const { environmentId } = artifact
  const offline = environmentId !== undefined && clouds.find(({ id }) => id === environmentId)?.status !== "connected"
  return (
    <p role="note" className="shrink-0 border-b border-border bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
      {offline ? m.floating_thread_offline({ name: environmentName(environmentId, clouds) }) : m.floating_thread_gone()}
    </p>
  )
}

function ArtifactBar({
  artifact,
  siblings,
  threadId,
  threadToggle,
  close,
}: {
  artifact: Artifact | undefined
  siblings: ReadonlyArray<Artifact>
  threadId: string | null
  threadToggle: ReactNode
  close: ReactNode
}) {
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-2">
      {artifact === undefined ? (
        <p aria-hidden className="truncate text-sm font-medium">
          {m.panel_tab_artifacts()}
        </p>
      ) : (
        <>
          <ArtifactKindIcon artifact={artifact} className="size-4 shrink-0 text-muted-foreground" />
          <ArtifactTitle key={artifactKey(artifact)} artifact={artifact} />
          <ArtifactMenu artifact={artifact} siblings={siblings} />
        </>
      )}
      <div className="ms-auto flex shrink-0 items-center gap-1">
        {artifact !== undefined && (
          <>
            <ArtifactSteps artifact={artifact} siblings={siblings} />
            <ArtifactActions threadId={threadId} artifact={artifact} />
          </>
        )}
        {threadToggle}
        {close}
      </div>
    </header>
  )
}

const switchTo = (artifact: Artifact | undefined) => {
  if (artifact !== undefined) useProjectPanels.getState().switchFloating(artifact.id)
}

function ArtifactMenu({ artifact, siblings }: { artifact: Artifact; siblings: ReadonlyArray<Artifact> }) {
  const remove = useDeleteArtifact(artifact)
  const index = siblings.indexOf(artifact)
  const removeAndMoveOn = () => {
    switchTo(siblings[index + 1] ?? siblings[index - 1])
    void remove()
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.floating_artifact_actions({ title: artifact.title })}
            title={m.floating_artifact_actions({ title: artifact.title })}
          />
        }
      >
        <MoreIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onClick={() => void copyMention(artifact)}>
          <CopyIcon aria-hidden />
          {m.artifacts_copy_mention()}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={removeAndMoveOn}>
          <TrashIcon aria-hidden />
          {m.artifacts_delete()}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function StepButton({ label, to, children }: { label: string; to: Artifact | undefined; children: ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-disabled={to === undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={() => switchTo(to)}
    >
      {children}
    </Button>
  )
}

function ArtifactSteps({ artifact, siblings }: { artifact: Artifact; siblings: ReadonlyArray<Artifact> }) {
  const index = siblings.indexOf(artifact)
  if (index === -1 || siblings.length < 2) return null
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="tabular-nums" />}>
          {m.floating_artifact_position({ position: index + 1, total: siblings.length })}
          <ChevronDownIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-80 min-w-56">
          <DropdownMenuRadioGroup
            value={artifact.id}
            onValueChange={(id: string) => switchTo(siblings.find((each) => each.id === id))}
          >
            {siblings.map((each) => (
              <DropdownMenuRadioItem key={each.id} value={each.id} closeOnClick>
                <ArtifactKindIcon artifact={each} className="size-4 shrink-0 text-muted-foreground" />
                <span dir="auto" className="min-w-0 truncate">
                  {each.title}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <StepButton label={m.floating_artifact_previous()} to={siblings[index - 1]}>
        <ChevronLeftIcon aria-hidden className="rtl:-scale-x-100" />
      </StepButton>
      <StepButton label={m.floating_artifact_next()} to={siblings[index + 1]}>
        <ChevronRightIcon aria-hidden className="rtl:-scale-x-100" />
      </StepButton>
    </>
  )
}

const draftText = (threadId: string) => useDrafts.getState().byThreadId[threadId]?.text ?? ""

function useSharedDraft(threadId: string) {
  useEffect(() => {
    const before = draftText(threadId)
    return () => {
      if (draftText(threadId) !== before) useDrafts.getState().syncEditors(threadId)
    }
  }, [threadId])
}

function FloatingThread({
  hostId,
  thread,
  leading,
  close,
}: {
  hostId: string
  thread: Thread
  leading: ReactNode
  close: ReactNode
}) {
  const inOtherWindow = useThreadWindows((state) => state.threadIds.has(thread.id))
  useSharedDraft(thread.id)
  if (inOtherWindow)
    return (
      <>
        <header className="flex min-h-12 shrink-0 items-center justify-between gap-2 px-3 py-2">
          {leading}
          <span className="ms-auto">{close}</span>
        </header>
        <ThreadInOtherWindow threadId={thread.id} />
      </>
    )
  return (
    <PaneThread value={thread.id}>
      <section aria-label={thread.title} data-floating-thread className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TranscriptSeen threadId={thread.id} />
        <ThreadView
          thread={thread}
          leading={leading}
          actions={thread.id !== hostId && <OpenElsewhere thread={thread} />}
          trailing={close}
        />
      </section>
    </PaneThread>
  )
}

function OpenElsewhere({ thread }: { thread: Thread }) {
  const fits = useThreadFitsBeside() && windowRole.kind === "main"
  const label = m.floating_thread_open_elsewhere({ title: thread.title })
  const openPage = () => {
    const { openPage: open, closeFloating } = useProjectPanels.getState()
    closeFloating({ returnFocus: false })
    open?.(thread.id)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} title={label} />}>
        <MoreIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {fits && (
          <DropdownMenuItem onClick={() => openBeside(thread.id)}>
            <SidebarFillIcon aria-hidden className="-scale-x-100" />
            {m.floating_thread_beside()}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={openPage}>
          <ExpandIcon aria-hidden />
          {m.project_panel_full_page()}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
