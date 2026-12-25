import { Outlet, useRouter } from "@tanstack/react-router"
import { useEffect, useRef } from "react"
import { threadIdOfWindowEntry } from "../../shared/threadWindows.ts"
import { useKeybindings } from "../keybindings/useKeybindings.ts"
import { closeWindow } from "../lib/pendingSaves.ts"
import { callPromise } from "../lib/rpc.ts"
import { dismissThreadNotification } from "../lib/threadNotifications.ts"
import { useThreads } from "../stores/threads.ts"
import { CloseTabsDialog } from "./sidePanel/CloseTabsDialog.tsx"
import { useFileTransferNotices } from "./FileTransferNotices.tsx"
import { SendFilesDialog } from "./SendFilesDialog.tsx"
import { SnoozeDialog } from "./SnoozeDialog.tsx"

function useStayOnThread(threadId: string) {
  const { history } = useRouter()
  useEffect(
    () =>
      history.block({
        blockerFn: ({ nextLocation }) => {
          const target = threadIdOfWindowEntry(nextLocation.pathname)
          if (target === threadId) return false
          if (target !== null) void callPromise("threads.reveal", { threadId: target })
          return true
        },
        enableBeforeUnload: false,
      }),
    [history, threadId],
  )
}

export function ThreadWindowShell({ threadId }: { threadId: string }) {
  useKeybindings()
  useStayOnThread(threadId)
  useFileTransferNotices({ all: false })
  const thread = useThreads((state) => state.byId[threadId])
  useEffect(() => {
    dismissThreadNotification(threadId)
    const onFocus = () => dismissThreadNotification(threadId)
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [threadId])
  const shown = useRef(false)
  useEffect(() => {
    if (thread === undefined ? shown.current : thread.status === "archived") void closeWindow()
    if (thread !== undefined) shown.current = true
  }, [thread])

  return (
    <div className="relative flex h-dvh flex-col overflow-clip text-foreground">
      {thread !== undefined && <title>{thread.title}</title>}
      <main
        id="main-content"
        tabIndex={-1}
        data-workspace-pane="content"
        className="flex min-w-0 flex-1 flex-col bg-background outline-none"
      >
        <Outlet />
      </main>
      <SnoozeDialog />
      <SendFilesDialog />
      <CloseTabsDialog />
    </div>
  )
}
