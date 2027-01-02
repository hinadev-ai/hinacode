import { ArrowLeftIcon, ExpandIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { createElement, type ReactNode, Suspense, useEffect, useEffectEvent } from "react"
import { flushSync } from "react-dom"
import type { Thread } from "../../../shared/domain.ts"
import { PaneThread } from "../../lib/paneThread.ts"
import { dismissThreadNotification } from "../../lib/threadNotifications.ts"
import { useMarkSeen } from "../../lib/useMarkSeen.ts"
import { m } from "../../paraglide/messages.js"
import { isCovered, showsComposer, useProjectPanels } from "../../stores/projectPanels.ts"
import { useThreadWindows } from "../../stores/threadWindows.ts"
import { useUi } from "../../stores/ui.ts"
import { FloatingTinyVm } from "../FloatingTinyVm.tsx"
import { MissingThread } from "../OutboxBar.tsx"
import { TerminalDrawer, TerminalToggle } from "../TerminalDrawer.tsx"
import { ThreadHeader, ThreadView } from "../ThreadView.tsx"
import { ThreadInOtherWindow } from "../ThreadWindowControls.tsx"
import { Button } from "../ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx"
import { threadRowId } from "./ProjectThreadRow.tsx"
import { focusSidePanel } from "./surfaces.ts"
import type { SidePanelView } from "./views.ts"

const backToList = (hostId: string, threadId: string) => {
  flushSync(() => useProjectPanels.getState().closeThread(hostId))
  const row = document.getElementById(threadRowId(threadId))
  if (row === null) focusSidePanel()
  else row.focus()
}

function BackButton({ hostId, threadId }: { hostId: string; threadId: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="-ms-1 shrink-0"
            aria-label={m.project_panel_back()}
            onClick={() => backToList(hostId, threadId)}
          />
        }
      >
        <ArrowLeftIcon aria-hidden className="rtl:-scale-x-100" />
      </TooltipTrigger>
      <TooltipContent side="bottom">{m.project_panel_back()}</TooltipContent>
    </Tooltip>
  )
}

function FullPageButton({ threadId }: { threadId: string }) {
  const navigate = useNavigate()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.project_panel_full_page()}
            action={() => navigate({ to: "/thread/$threadId", params: { threadId } })}
          />
        }
      >
        <ExpandIcon aria-hidden />
      </TooltipTrigger>
      <TooltipContent side="bottom">{m.project_panel_full_page()}</TooltipContent>
    </Tooltip>
  )
}

interface ProjectThreadPaneProps {
  readonly hostId: string
  readonly threadId: string
  readonly thread: Thread | undefined
  readonly title: string
  readonly view: SidePanelView | null
}

export function ProjectThreadPane({ hostId, threadId, thread, title, view }: ProjectThreadPaneProps) {
  const inOtherWindow = useThreadWindows((state) => state.threadIds.has(threadId))
  const back = <BackButton hostId={hostId} threadId={threadId} />
  useEffect(() => () => useProjectPanels.getState().leavePane(threadId), [threadId])

  return (
    <PaneThread value={threadId}>
      <section aria-label={title} data-thread-pane className="flex min-h-0 min-w-0 flex-1 flex-col">
        {thread === undefined || inOtherWindow ? (
          <>
            <header className="flex min-h-12 shrink-0 items-center gap-2 px-3 py-2">{back}</header>
            {inOtherWindow ? <ThreadInOtherWindow threadId={threadId} /> : <MissingThread threadId={threadId} />}
          </>
        ) : (
          <>
            {showsComposer(view?.id ?? null) ? (
              <Conversation thread={thread} leading={back} view={view} />
            ) : (
              view !== null && (
                <>
                  <ThreadHeader thread={thread} leading={back} actions={<PaneActions threadId={threadId} />} />
                  {view.header && (
                    <div className="flex h-10 shrink-0 items-center gap-2 px-2">
                      {createElement(view.header, { key: threadId, thread })}
                    </div>
                  )}
                  <Suspense>{createElement(view.component, { key: threadId, thread })}</Suspense>
                </>
              )
            )}
            <TerminalDrawer threadId={threadId} />
          </>
        )}
      </section>
    </PaneThread>
  )
}

function PaneActions({ threadId }: { threadId: string }) {
  return (
    <>
      <TerminalToggle threadId={threadId} />
      <FullPageButton threadId={threadId} />
    </>
  )
}

const inTabList = () => document.activeElement?.closest("[role=tablist]") != null

function Conversation({ thread, leading, view }: { thread: Thread; leading: ReactNode; view: SidePanelView | null }) {
  const agent = useProjectPanels((state) => state.agent)
  const transcriptShown = view === null
  const focusOnOpen = useEffectEvent((threadId: string) => {
    if (transcriptShown && !inTabList() && useProjectPanels.getState().focusedThreadId === threadId)
      useUi.getState().requestComposerFocus()
  })
  useEffect(() => focusOnOpen(thread.id), [thread.id])
  useEffect(() => useProjectPanels.getState().showComposer(thread.id), [thread.id])

  return (
    <>
      {transcriptShown && <TranscriptSeen threadId={thread.id} />}
      <ThreadView
        key={thread.id}
        thread={thread}
        {...(transcriptShown && agent !== null && { agent })}
        leading={leading}
        overlay={<FloatingTinyVm threadId={thread.id} />}
        actions={<PaneActions threadId={thread.id} />}
        content={view && <Suspense>{createElement(view.component, { key: thread.id, thread })}</Suspense>}
      />
    </>
  )
}

export function TranscriptSeen({ threadId }: { threadId: string }) {
  const covered = useProjectPanels((state) => isCovered(threadId, state))
  useMarkSeen(threadId)
  useEffect(() => useProjectPanels.getState().showTranscript(threadId), [threadId])
  useEffect(() => {
    if (covered) return undefined
    const dismiss = () => dismissThreadNotification(threadId)
    dismiss()
    window.addEventListener("focus", dismiss)
    return () => window.removeEventListener("focus", dismiss)
  }, [threadId, covered])
  return null
}
