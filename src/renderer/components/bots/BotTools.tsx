import { useAtomValue } from "@effect/atom-react"
import { StackIcon, ToolsIcon } from "@hinacode/icons"
import type { RefObject } from "react"
import type { Thread } from "../../../shared/domain.ts"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { askingBotsAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { useUi } from "../../stores/ui.ts"
import { useSidePanelViews } from "../sidePanel/views.ts"
import { TerminalToggle } from "../TerminalDrawer.tsx"
import { ThreadWindowButton } from "../ThreadWindowControls.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"

export function BotTools({ thread, toggleRef }: { thread: Thread; toggleRef: RefObject<HTMLButtonElement | null> }) {
  const views = useSidePanelViews(useThreadEnvironment(thread.id))
  const asking = useAtomValue(askingBotsAtom).has(thread.projectId)
  const wide = usePanelLayout() === "wide"
  const workShown = useUi(
    (state) => wide && state.sidePanelOpen && (state.sidePanelViews[thread.id] ?? "bot") === "bot",
  )
  const show = useUi((state) => state.showView)
  return (
    <>
      <ThreadWindowButton thread={thread} />
      <TerminalToggle threadId={thread.id} />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="icon-sm" variant="ghost" aria-label={m.panel_views()} title={m.panel_views()} />}
        >
          <ToolsIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {views
            .filter((view) => view.id !== "bot")
            .map(({ id, icon: Icon, title }) => (
              <DropdownMenuItem key={id} onClick={() => show(thread.id, id, { focus: true })}>
                <Icon aria-hidden />
                {title()}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {!workShown && (
        <Button
          ref={toggleRef}
          size="sm"
          variant="secondary"
          className={asking ? "text-attention" : undefined}
          onClick={() => show(thread.id, "bot", { focus: true })}
        >
          <StackIcon aria-hidden />
          {asking ? m.bot_items_needs_you() : m.panel_tab_bot()}
        </Button>
      )}
    </>
  )
}
