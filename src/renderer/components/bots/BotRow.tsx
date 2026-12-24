import { useAtomValue } from "@effect/atom-react"
import { ChevronRightIcon, StackIcon } from "@hinacode/icons"
import { useNavigate, useParams } from "@tanstack/react-router"
import { useState } from "react"
import { useShallow } from "zustand/react/shallow"
import type { Project, Thread } from "../../../shared/domain.ts"
import { environmentOf, useCloud } from "../../lib/environments.ts"
import { askingBotsAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { m } from "../../paraglide/messages.js"
import { selectBotChat, selectBotListThreads, selectOpenableThread, useThreads } from "../../stores/threads.ts"
import { CloudMark } from "../CloudMark.tsx"
import { SidebarThreadList, StatusIndicator, useThreadRowState } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { BotMenu } from "./BotMenu.tsx"

interface BotRowProps {
  readonly bot: Project
  readonly query: string
  readonly onDelete: () => void
}

export function BotRow({ bot, query, onDelete }: BotRowProps) {
  const navigate = useNavigate()
  const cloud = useCloud(environmentOf(bot))
  const chat = useThreads(selectBotChat(bot.id))
  const threads = useThreads(useShallow(selectBotListThreads(bot.id)))
  const { threadId } = useParams({ strict: false })
  const current = useThreads(
    (state) => threadId !== undefined && selectOpenableThread(threadId)(state)?.projectId === bot.id,
  )
  const asking = useAtomValue(askingBotsAtom).has(bot.id)
  const [open, setOpen] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)
  const nameMatches = bot.name.toLocaleLowerCase().includes(query)
  const shown = nameMatches ? threads : threads.filter(({ title }) => title.toLocaleLowerCase().includes(query))

  return (
    <li>
      <Collapsible open={open || query !== ""} onOpenChange={setOpen}>
        <div
          data-menu-open={menuOpen}
          data-current={current}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenuOpen(true)
          }}
          className="group/project flex items-center gap-0.5 rounded-md hover:bg-sidebar-accent data-[current=true]:bg-sidebar-row-selected data-[menu-open=true]:bg-sidebar-accent"
        >
          <CollapsibleTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                className="group/trigger ms-0.5 disabled:opacity-0"
                aria-label={m.sidebar_toggle_project({ project: bot.name })}
              />
            }
            disabled={shown.length === 0}
          >
            <ChevronRightIcon
              aria-hidden
              className="text-muted-foreground transition-transform group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
            />
          </CollapsibleTrigger>
          <Button
            variant="ghost"
            aria-current={current ? "page" : undefined}
            action={() => startThread(bot, navigate)}
            className="h-8 min-w-0 flex-1 justify-start gap-1.5 px-0 text-sm hover:bg-transparent dark:hover:bg-transparent"
          >
            {cloud ? (
              <CloudMark cloud={cloud} className="size-4" />
            ) : (
              <StackIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span dir="auto" className="min-w-0 flex-1 truncate text-start font-medium" title={bot.name}>
              {bot.name}
            </span>
            {chat ? <ChatState chat={chat} /> : asking && <StatusIndicator state="needs_you" />}
          </Button>
          <BotMenu bot={bot} chat={chat} open={menuOpen} onOpenChange={setMenuOpen} onDelete={onDelete} />
        </div>
        <CollapsibleContent>
          <SidebarThreadList group={`bot-list-${bot.id}`} threads={shown} reorderable={false} className="pl-5.5" />
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

function ChatState({ chat }: { chat: Thread }) {
  return <StatusIndicator state={useThreadRowState(chat)} />
}
