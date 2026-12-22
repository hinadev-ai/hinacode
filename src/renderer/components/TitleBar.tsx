import { detectPlatform } from "@tanstack/react-hotkeys"
import { Link } from "@tanstack/react-router"
import type { RefObject } from "react"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { m } from "../paraglide/messages.js"
import { inBrowser } from "../lib/runtime.ts"
import { useUi } from "../stores/ui.ts"
import { cn } from "../lib/utils.ts"
import { BotsLink } from "./bots/BotNavigation.tsx"
import { AccountMenu } from "./AccountMenu.tsx"
import { ChordKeys } from "./ChordKeys.tsx"
import { MachineResourcesButton } from "./MachineResources.tsx"
import { PlanUsageButton } from "./PlanUsage.tsx"
import { Button, buttonVariants } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { SettingsIcon, SidebarFillIcon, SidebarIcon } from "@hinacode/icons"

const besideTrafficLights = () => detectPlatform() === "mac" && !inBrowser()

export function TitleBar({
  compact,
  sidebarButtonRef,
  className,
}: {
  compact: boolean
  sidebarButtonRef: RefObject<HTMLButtonElement | null>
  className?: string
}) {
  const sidebarShown = useUi((state) => (compact ? state.sidebarOverlayOpen : state.sidebarOpen))
  const toggleSidebar = useUi((state) => state.toggleSidebar)
  const keymap = useKeymap()
  const chord = keymap["sidebar.toggle"]
  const settingsChord = keymap["settings.open"]
  const sidebarLabel = sidebarShown ? m.sidebar_hide() : m.sidebar_show()

  return (
    <header
      className={cn(
        "flex h-titlebar shrink-0 items-center gap-0.5 bg-sidebar pr-2 text-sidebar-foreground select-none window-drag glass:bg-sidebar/(--glass-chrome-alpha)",
        besideTrafficLights() ? "pl-22" : "pl-4.5",
        className,
      )}
    >
      <span className="mr-3 font-heading text-sm font-semibold">{m.app_name()}</span>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={sidebarButtonRef}
              variant="ghost"
              size="icon-sm"
              aria-label={sidebarLabel}
              aria-expanded={sidebarShown}
              onClick={toggleSidebar}
            />
          }
        >
          {sidebarShown ? <SidebarFillIcon aria-hidden /> : <SidebarIcon aria-hidden />}
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {sidebarLabel}
          {chord && <ChordKeys chord={chord} />}
        </TooltipContent>
      </Tooltip>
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
          {settingsChord && <ChordKeys chord={settingsChord} />}
        </TooltipContent>
      </Tooltip>
      <MachineResourcesButton />
      <PlanUsageButton />
      {compact && <BotsLink />}
      <AccountMenu />
    </header>
  )
}
