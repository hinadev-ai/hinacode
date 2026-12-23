import { AccountMenu } from "./AccountMenu.tsx"
import { AppControls } from "./AppControls.tsx"

export function SidebarFooter() {
  return (
    <footer className="flex w-0 min-w-full shrink-0 items-center gap-0.5 border-t border-r border-sidebar-border bg-sidebar py-2 ps-2 pe-3 text-sidebar-foreground glass:bg-sidebar/(--glass-chrome-alpha)">
      <div className="flex min-w-0 flex-1">
        <AccountMenu named />
      </div>
      <AppControls />
    </footer>
  )
}
