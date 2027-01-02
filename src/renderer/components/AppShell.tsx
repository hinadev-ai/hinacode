import { Outlet, useMatchRoute, useRouter } from "@tanstack/react-router"
import { lazy, Suspense, useEffect, useRef } from "react"
import { useKeybindings } from "../keybindings/useKeybindings.ts"
import { useShareArtifactTheme } from "../lib/artifactTheme.ts"
import { usePanelLayout } from "../lib/panelLayout.ts"
import { m } from "../paraglide/messages.js"
import { useUi } from "../stores/ui.ts"
import { useAgentUpdateNotices } from "./AgentUpdateNotices.tsx"
import { useGitHubRateLimitNotices } from "./GitHubRateLimitNotices.tsx"
import { CommandPalette } from "./CommandPalette.tsx"
import { ImportSessionDialog } from "./ImportSessionDialog.tsx"
import { CloseTabsDialog } from "./sidePanel/CloseTabsDialog.tsx"
import { ProjectSettingsDialog } from "./bots/ProjectSettingsDialog.tsx"
import { useFileTransferNotices } from "./FileTransferNotices.tsx"
import { SendFilesDialog } from "./SendFilesDialog.tsx"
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
  useFileTransferNotices({ all: true })
  useShareArtifactTheme()
  const compact = usePanelLayout() === "compact"
  const sidebarOpen = useUi((state) => state.sidebarOpen)
  const shortcutsMounted = useUi((state) => state.shortcutsOpenCount > 0)
  const sidebarButtonRef = useRef<HTMLButtonElement>(null)
  const match = useMatchRoute()
  const onSettings = match({ to: "/settings" }) !== false

  const docked = !compact && sidebarOpen
  const titleBar = <TitleBar compact={compact} docked={docked} sidebarButtonRef={sidebarButtonRef} />

  return (
    <div className="relative flex h-dvh flex-col overflow-clip text-foreground">
      <a
        href="#main-content"
        className="pointer-events-none fixed top-2 left-2 z-50 -translate-y-24 rounded-lg bg-popover px-3 py-1.5 text-sm font-medium text-popover-foreground opacity-0 shadow-md ring-2 ring-ring transition-[opacity,translate] duration-150 ease-out outline-none focus:pointer-events-auto focus:translate-y-0 focus:opacity-100 motion-reduce:transition-none"
      >
        {m.skip_to_content()}
      </a>
      {!docked && titleBar}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 shrink-0 flex-col">
          {docked && <div className="w-0 min-w-full overflow-hidden">{titleBar}</div>}
          {docked && onSettings && <SettingsNav />}
          <Sidebar compact={compact} replaced={onSettings} finalFocus={sidebarButtonRef} />
          {docked && <SidebarFooter className="border-r" />}
        </div>
        <main
          id="main-content"
          tabIndex={-1}
          data-workspace-pane="content"
          className="flex min-w-0 flex-1 flex-col bg-background outline-none"
        >
          <div hidden={compact} className="shrink-0">
            <WorkspaceTabBar />
          </div>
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
      <SendFilesDialog />
      <ImportSessionDialog />
      <CloseTabsDialog />
      <ProjectSettingsDialog />
    </div>
  )
}
