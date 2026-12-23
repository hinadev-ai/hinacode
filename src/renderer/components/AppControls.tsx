import { Link } from "@tanstack/react-router"
import { SettingsIcon } from "@hinacode/icons"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { ChordKeys } from "./ChordKeys.tsx"
import { MachineResourcesButton } from "./MachineResources.tsx"
import { PlanUsageButton } from "./PlanUsage.tsx"
import { buttonVariants } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"

export function AppControls() {
  return (
    <>
      <PlanUsageButton />
      <MachineResourcesButton />
      <SettingsLink />
    </>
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
