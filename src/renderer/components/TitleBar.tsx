import { detectPlatform } from "@tanstack/react-hotkeys"
import type { RefObject } from "react"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { m } from "../paraglide/messages.js"
import { inBrowser } from "../lib/runtime.ts"
import { useUi } from "../stores/ui.ts"
import { cn } from "../lib/utils.ts"
import { BotsLink } from "./bots/BotNavigation.tsx"
import { AccountMenu } from "./AccountMenu.tsx"
import { AppControls } from "./AppControls.tsx"
import { ChordKeys } from "./ChordKeys.tsx"
import { Button } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { SidebarFillIcon, SidebarIcon } from "@hinacode/icons"

const besideTrafficLights = () => detectPlatform() === "mac" && !inBrowser()

export function TitleBar({
  compact,
  docked,
  sidebarButtonRef,
}: {
  compact: boolean
  docked: boolean
  sidebarButtonRef: RefObject<HTMLButtonElement | null>
}) {
  const sidebarShown = useUi((state) => (compact ? state.sidebarOverlayOpen : state.sidebarOpen))
  const toggleSidebar = useUi((state) => state.toggleSidebar)
  const chord = useKeymap()["sidebar.toggle"]
  const sidebarLabel = sidebarShown ? m.sidebar_hide() : m.sidebar_show()

  return (
    <header
      className={cn(
        "flex h-titlebar shrink-0 items-center gap-0.5 bg-sidebar pr-2 text-sidebar-foreground select-none window-drag glass:bg-sidebar/(--glass-chrome-alpha)",
        besideTrafficLights() ? "pl-22" : "pl-4.5",
        docked && "border-r border-sidebar-border",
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
      {!docked && (
        <>
          <AppControls />
          {compact && <BotsLink />}
          <div className="ml-auto flex">
            <AccountMenu />
          </div>
        </>
      )}
    </header>
  )
}
