import { useAtomValue } from "@effect/atom-react"
import { FolderIcon, PlusIcon } from "@hinacode/icons"
import { useNavigate, useParams } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { useState } from "react"
import { RiPauseLine } from "react-icons/ri"
import { useShallow } from "zustand/react/shallow"
import type { Project, Thread } from "../../../shared/domain.ts"
import { projectIconId } from "../../../shared/projectIcons.ts"
import { environmentOf, useCloud } from "../../lib/environments.ts"
import { projectsAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { m } from "../../paraglide/messages.js"
import {
  isStartedByBot,
  selectBotChat,
  selectBotListThreads,
  selectOpenableThread,
  useThreads,
} from "../../stores/threads.ts"
import { CloudMark } from "../CloudMark.tsx"
import { ProjectMark } from "../ProjectMark.tsx"
import { SidebarThreadList, StatusIndicator, useThreadRowState } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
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
  const matches = useThreads(
    useShallow((state) =>
      query === ""
        ? []
        : selectBotListThreads(bot.id)(state).filter(({ title }) => title.toLocaleLowerCase().includes(query)),
    ),
  )
  const { threadId } = useParams({ strict: false })
  const current = useThreads((state) => {
    const thread = threadId === undefined ? undefined : selectOpenableThread(threadId)(state)
    return thread !== undefined && (thread.projectId === bot.id || isStartedByBot(state, new Set([bot.id]), thread))
  })
  const allProjects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const linkedFolders = allProjects.filter(
    (project) =>
      project.kind === "folder" && environmentOf(project) === environmentOf(bot) && bot.folderIds.includes(project.id),
  )
  const hasIcon = projectIconId(bot) !== null
  const paused = bot.paused === true
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <li>
      <div
        data-menu-open={menuOpen}
        data-current={current}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenuOpen(true)
        }}
        className="group/project flex items-center gap-0.5 rounded-md hover:bg-sidebar-accent data-[current=true]:bg-sidebar-row-selected data-[menu-open=true]:bg-sidebar-accent"
      >
        <Button
          variant="ghost"
          aria-current={current ? "page" : undefined}
          action={() => startThread(bot, navigate)}
          className="h-8 min-w-0 flex-1 justify-start gap-1.5 ps-1.5 pe-0 text-sm hover:bg-transparent dark:hover:bg-transparent"
        >
          {cloud && !hasIcon ? (
            <CloudMark cloud={cloud} className="size-4" />
          ) : (
            <ProjectMark project={bot} className="size-4 text-muted-foreground" />
          )}
          <span
            dir="auto"
            className={
              paused
                ? "min-w-0 flex-1 truncate text-start font-medium text-muted-foreground"
                : "min-w-0 flex-1 truncate text-start font-medium"
            }
            title={bot.name}
          >
            {bot.name}
          </span>
          {cloud && hasIcon && <CloudMark cloud={cloud} className="size-3.5" />}
          {paused && (
            <span title={m.bot_paused_badge()} className="inline-flex shrink-0 items-center text-muted-foreground">
              <RiPauseLine aria-hidden className="size-3.5" />
              <span className="sr-only">{m.bot_paused_badge()}</span>
            </span>
          )}
          {chat && <ChatState chat={chat} />}
        </Button>
        {linkedFolders.length === 1 ? (
          <Button
            variant="ghost"
            size="icon-xs"
            className="opacity-0 group-hover/project:opacity-100 group-data-[menu-open=true]/project:opacity-100 focus:opacity-100"
            aria-label={m.sidebar_new_thread_in({ project: bot.name })}
            action={() => startThread(linkedFolders[0]!, navigate, undefined, bot.id)}
          >
            <PlusIcon aria-hidden />
          </Button>
        ) : linkedFolders.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="opacity-0 group-hover/project:opacity-100 group-data-[menu-open=true]/project:opacity-100 focus:opacity-100"
                  aria-label={m.sidebar_new_thread_in({ project: bot.name })}
                />
              }
            >
              <PlusIcon aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {linkedFolders.map((folder) => (
                <DropdownMenuItem key={folder.id} onClick={() => void startThread(folder, navigate, undefined, bot.id)}>
                  <FolderIcon aria-hidden />
                  <span className="truncate">{folder.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <BotMenu bot={bot} chat={chat} open={menuOpen} onOpenChange={setMenuOpen} onDelete={onDelete} />
      </div>
      {matches.length > 0 && (
        <SidebarThreadList group={`bot-list-${bot.id}`} threads={matches} reorderable={false} className="pl-5.5" />
      )}
    </li>
  )
}

function ChatState({ chat }: { chat: Thread }) {
  return <StatusIndicator state={useThreadRowState(chat)} />
}
