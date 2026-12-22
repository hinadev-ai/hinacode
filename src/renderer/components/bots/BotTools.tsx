import { useAtomValue } from "@effect/atom-react"
import { ComputerIcon, SpinnerIcon, StackIcon, ToolsIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import type { RefObject } from "react"
import type { Thread, ThreadVm } from "../../../shared/domain.ts"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { askingBotsAtom, threadVmAtom } from "../../lib/rpc.ts"
import { useSettings } from "../../lib/settings.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { useUi } from "../../stores/ui.ts"
import { useSidePanelViews } from "../sidePanel/views.ts"
import { TerminalToggle } from "../TerminalDrawer.tsx"
import { ThreadWindowButton } from "../ThreadWindowControls.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"

const noVm: ThreadVm = { status: "none" }

export function BotTools({ thread, toggleRef }: { thread: Thread; toggleRef: RefObject<HTMLButtonElement | null> }) {
  const environment = useThreadEnvironment(thread.id)
  const { experimental } = useSettings(environment)
  const views = useSidePanelViews(environment)
  const asking = useAtomValue(askingBotsAtom).has(thread.projectId)
  const wide = usePanelLayout() === "wide"
  const activeView = useUi((state) => state.sidePanelViews[thread.id] ?? "bot")
  const panelOpen = useUi((state) => (wide ? state.sidePanelOpen : state.sidePanelOverlayOpen))
  const workShown = wide && panelOpen && activeView === "bot"
  const vmShown = panelOpen && activeView === "tinyVm"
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
            .filter((view) => view.id !== "bot" && view.id !== "tinyVm")
            .map(({ id, icon: Icon, title }) => (
              <DropdownMenuItem key={id} onClick={() => show(thread.id, id, { focus: true })}>
                <Icon aria-hidden />
                {title()}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {experimental.tinyVm && (
        <BotVmButton
          threadId={thread.id}
          shown={vmShown}
          onToggle={() => show(thread.id, vmShown ? "bot" : "tinyVm", { focus: true })}
        />
      )}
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

function BotVmButton({ threadId, shown, onToggle }: { threadId: string; shown: boolean; onToggle: () => void }) {
  const vm = AsyncResult.getOrElse(useAtomValue(threadVmAtom(threadId)), () => noVm)
  const waiting = vm.status === "running" && vm.control === "user" && vm.agentWaiting
  return (
    <Button
      size="sm"
      variant={shown ? "secondary" : "ghost"}
      className={cn(waiting && "text-attention")}
      onClick={onToggle}
    >
      {vm.status === "starting" ? (
        <SpinnerIcon aria-hidden className="animate-spin motion-reduce:animate-none" />
      ) : (
        <span className="relative flex items-center">
          <ComputerIcon aria-hidden />
          {vm.status === "running" && (
            <span
              aria-hidden
              className={cn(
                "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-background",
                waiting ? "bg-attention" : "bg-success",
              )}
            />
          )}
        </span>
      )}
      {m.bot_vm_button()}
    </Button>
  )
}
