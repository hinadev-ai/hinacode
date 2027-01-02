import { Link } from "@tanstack/react-router"
import { SettingsIcon } from "@hinacode/icons"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { AccountMenu } from "./AccountMenu.tsx"
import { AppUpdateButton } from "./AppUpdate.tsx"
import { ChordKeys } from "./ChordKeys.tsx"
import { MachineResourcesButton } from "./MachineResources.tsx"
import { PlanUsageButton } from "./PlanUsage.tsx"
import { buttonVariants } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"

export function SidebarFooter({ className }: { className?: string }) {
  return (
    <footer
      className={cn(
        "flex w-0 min-w-full shrink-0 items-center gap-0.5 border-t border-sidebar-border bg-sidebar py-2 ps-2 pe-3 text-sidebar-foreground glass:bg-sidebar/(--glass-chrome-alpha)",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1">
        <AccountMenu />
      </div>
      <AppUpdateButton />
      <PlanUsageButton />
      <MachineResourcesButton />
      <SettingsLink />
    </footer>
  )
}

function SettingsLink() {
  const chord = useKeymap()["settings.open"]
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/settings"
            aria-label={m.sidebar_settings()}
            className={cn(
              buttonVariants({ variant: "ghost", size: "icon-sm" }),
              "data-[status=active]:bg-sidebar-accent data-[status=active]:text-sidebar-accent-foreground",
            )}
          />
        }
      >
        <SettingsIcon aria-hidden />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {m.sidebar_settings()}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}
