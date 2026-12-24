import { useAtomValue } from "@effect/atom-react"
import { Outlet, useMatchRoute, useParams, useRouter } from "@tanstack/react-router"
import { lazy, Suspense, useEffect, useRef } from "react"
import { useKeybindings } from "../keybindings/useKeybindings.ts"
import { useShareArtifactTheme } from "../lib/artifactTheme.ts"
import { usePanelLayout } from "../lib/panelLayout.ts"
import { m } from "../paraglide/messages.js"
import { botProjectsAtom } from "../lib/rpc.ts"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { BotNavigation, BotsLink } from "./bots/BotNavigation.tsx"
import { useUi } from "../stores/ui.ts"
import { useAgentUpdateNotices } from "./AgentUpdateNotices.tsx"
import { useGitHubRateLimitNotices } from "./GitHubRateLimitNotices.tsx"
import { CommandPalette } from "./CommandPalette.tsx"
import { ImportSessionDialog } from "./ImportSessionDialog.tsx"
import { CloseTabsDialog } from "./sidePanel/CloseTabsDialog.tsx"
import { SnoozeDialog } from "./SnoozeDialog.tsx"
import { SettingsNav } from "./settings/SettingsNav.tsx"
import { Sidebar } from "./Sidebar.tsx"
import { SidebarFooter } from "./SidebarFooter.tsx"
import { ThreadSwitcher } from "./ThreadSwitcher.tsx"
import { TitleBar } from "./TitleBar.tsx"
import { WorkspaceTabBar } from "./WorkspaceTabBar.tsx"

const ShortcutsDialog = lazy(() =>
  import("./ShortcutsDialog.tsx").then((module) => ({ default: module.ShortcutsDialog })),
)

function useMouseHistoryButtons() {
  const { history } = useRouter()
  useEffect(() => {
    const listener = (event: MouseEvent) => {
      if (event.button === 3) history.back()
      else if (event.button === 4) history.forward()
    }
    window.addEventListener("mouseup", listener)
    return () => window.removeEventListener("mouseup", listener)
  }, [history])
}

export function AppShell() {
  useKeybindings()
  useMouseHistoryButtons()
  useAgentUpdateNotices()
  useGitHubRateLimitNotices()
  useShareArtifactTheme()
  const compact = usePanelLayout() === "compact"
  const sidebarOpen = useUi((state) => state.sidebarOpen)
  const shortcutsMounted = useUi((state) => state.shortcutsOpenCount > 0)
  const sidebarButtonRef = useRef<HTMLButtonElement>(null)
  const match = useMatchRoute()
  const onSettings = match({ to: "/settings" }) !== false
  const directory = match({ to: "/bots" }) !== false
  const { threadId } = useParams({ strict: false })
  const projectId = useThreads((state) => threadId && selectOpenableThread(threadId)(state)?.projectId)
  const bots = useAtomValue(botProjectsAtom)
  const onBots = directory || bots.some((bot) => bot.id === projectId)
  useEffect(() => {
    if (!bots.length) return
    const botIds = new Set(bots.map((bot) => bot.id))
    const { tabs, closed, removeThread } = useWorkspaceTabs.getState()
    for (const tab of [...tabs, ...closed]) {
      if (tab.kind !== "thread") continue
      const thread = selectOpenableThread(tab.threadId)(useThreads.getState())
      if (thread && botIds.has(thread.projectId)) removeThread(thread.id)
    }
  }, [bots])

  const docked = !onBots && !compact && sidebarOpen
  const titleBar = <TitleBar compact={compact} docked={docked} sidebarButtonRef={sidebarButtonRef} />

  return (
    <div className="relative flex h-dvh flex-col overflow-clip text-foreground">
      <a
        href="#main-content"
        className="pointer-events-none fixed top-2 left-2 z-50 -translate-y-24 rounded-lg bg-popover px-3 py-1.5 text-sm font-medium text-popover-foreground opacity-0 shadow-md ring-2 ring-ring transition-[opacity,translate] duration-150 ease-out outline-none focus:pointer-events-auto focus:translate-y-0 focus:opacity-100 motion-reduce:transition-none"
      >
        {m.skip_to_content()}
      </a>
      {onBots ? <BotNavigation directory={directory} /> : !docked && titleBar}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 shrink-0 flex-col">
          {docked && <div className="w-0 min-w-full overflow-hidden">{titleBar}</div>}
          {docked && onSettings && <SettingsNav />}
          <Sidebar compact={compact} replaced={onSettings || onBots} finalFocus={sidebarButtonRef} />
          {docked && <SidebarFooter className="border-r" />}
        </div>
        <main
          id="main-content"
          tabIndex={-1}
          data-workspace-pane="content"
          className="flex min-w-0 flex-1 flex-col bg-background outline-none"
        >
          {!onBots && (
            <div hidden={compact} className="flex shrink-0 items-center">
              <div className="min-w-0 flex-1">
                <WorkspaceTabBar />
              </div>
              <div className="flex h-titlebar items-end border-b bg-sidebar/40 px-2 pb-px window-drag">
                <BotsLink />
              </div>
            </div>
          )}
          <Outlet />
        </main>
      </div>
      <CommandPalette />
      {shortcutsMounted && (
        <Suspense>
          <ShortcutsDialog />
        </Suspense>
      )}
      <ThreadSwitcher />
      <SnoozeDialog />
      <ImportSessionDialog />
      <CloseTabsDialog />
    </div>
  )
}
