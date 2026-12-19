import { ArrowLeftIcon, RobotIcon } from "@hinacode/icons"
import { detectPlatform } from "@tanstack/react-hotkeys"
import { Link, useNavigate } from "@tanstack/react-router"
import { useBotAttention } from "./useBotAttention.ts"
import { inBrowser } from "../../lib/runtime.ts"
import { m } from "../../paraglide/messages.js"
import { activeTabOf, navigateToTab, useWorkspaceTabs } from "../../stores/workspaceTabs.ts"
import { Button, buttonVariants } from "../ui/button.tsx"

export function BotsLink() {
  const count = useBotAttention().size
  return (
    <Link to="/bots" className={buttonVariants({ variant: "ghost", size: "sm", className: "gap-1.5" })}>
      <RobotIcon aria-hidden />
      {m.bots_title()}
      {count > 0 && (
        <span className="rounded-full bg-attention/15 px-1.5 text-xs font-semibold text-attention tabular-nums">
          <span aria-hidden>{count}</span>
          <span className="sr-only">{m.bots_attention({ count })}</span>
        </span>
      )}
    </Link>
  )
}

export function BotNavigation({ directory }: { directory: boolean }) {
  const navigate = useNavigate()
  const back = () => navigateToTab(navigate, activeTabOf(useWorkspaceTabs.getState()))
  return (
    <header className="flex h-titlebar shrink-0 items-center gap-2 border-b bg-sidebar px-3 text-sidebar-foreground window-drag">
      {detectPlatform() === "mac" && !inBrowser() && <span className="w-16" />}
      <Button size="sm" variant="ghost" onClick={back}>
        <ArrowLeftIcon aria-hidden />
        {m.settings_back()}
      </Button>
      {!directory && (
        <>
          <span aria-hidden className="h-4 border-s" />
          <BotsLink />
        </>
      )}
    </header>
  )
}
