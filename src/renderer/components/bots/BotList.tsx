import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { PlusIcon, RobotIcon } from "@hinacode/icons"
import { useNavigate, useParams } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { startTransition, useRef, useState } from "react"
import type { Project, Thread } from "../../../shared/domain.ts"
import { environmentOf, useCloud } from "../../lib/environments.ts"
import { projectsAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { m } from "../../paraglide/messages.js"
import { lastActivity, selectBotChat, selectOpenableThread, useThreads } from "../../stores/threads.ts"
import { BotDialog } from "../BotDialog.tsx"
import { CloudMark } from "../CloudMark.tsx"
import { DeleteProjectDialog } from "../DeleteProjectDialog.tsx"
import { ActivityTime, StatusIndicator, useThreadRowState } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { useSnoozedUntil } from "../ThreadMenu.tsx"
import { BotMenu } from "./BotMenu.tsx"

export function BotList({ query }: { query: string }) {
  const projects = useAtomValue(projectsAtom)
  const refresh = useAtomRefresh(projectsAtom)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<{ readonly bot: Project; readonly open: boolean } | null>(null)
  const newBotRef = useRef<HTMLButtonElement>(null)
  const { threadId } = useParams({ strict: false })
  const openProjectId = useThreads((state) =>
    threadId === undefined ? undefined : selectOpenableThread(threadId)(state)?.projectId,
  )
  const bots = AsyncResult.getOrElse(projects, (): ReadonlyArray<Project> => []).filter(
    (project) => project.kind === "bot",
  )
  const shown = bots.filter((bot) => bot.name.toLocaleLowerCase().includes(query))

  return (
    <>
      <div className="mx-2 flex h-7 items-center px-2.5">
        <h2 className="text-xs font-medium text-sidebar-meta">{m.sidebar_tab_bots()}</h2>
        <Button
          ref={newBotRef}
          variant="ghost"
          size="icon-xs"
          aria-label={m.bot_dialog_title()}
          title={m.bot_dialog_title()}
          className="ms-auto"
          action={() => setCreating(true)}
        >
          <PlusIcon aria-hidden />
        </Button>
      </div>
      {AsyncResult.builder(projects)
        .onInitial(() => <p className="animate-reveal px-4.5 py-2 text-xs text-sidebar-meta">{m.sidebar_loading()}</p>)
        .onSuccess(() =>
          bots.length === 0 ? (
            <div className="flex flex-col items-start gap-2 px-4.5 py-2">
              <p className="text-sm font-medium">{m.bots_empty()}</p>
              <p className="text-xs text-sidebar-meta">{m.bot_dialog_description()}</p>
              <Button variant="outline" size="sm" action={() => setCreating(true)}>
                <PlusIcon aria-hidden />
                {m.bot_dialog_title()}
              </Button>
            </div>
          ) : shown.length === 0 ? (
            <p className="px-4.5 py-2 text-xs text-sidebar-meta">{m.sidebar_no_matches()}</p>
          ) : (
            <ul className="flex flex-col gap-0.5 px-2">
              {shown.map((bot) => (
                <BotRow
                  key={bot.id}
                  bot={bot}
                  current={bot.id === openProjectId}
                  onDelete={() => startTransition(() => setDeleting({ bot, open: true }))}
                />
              ))}
            </ul>
          ),
        )
        .orElse(() => (
          <div role="alert" className="flex flex-col items-start gap-2 px-4.5 py-2">
            <p className="text-xs text-destructive">{m.sidebar_load_failed()}</p>
            <Button variant="outline" size="xs" onClick={refresh}>
              {m.sidebar_retry()}
            </Button>
          </div>
        ))}
      <BotDialog open={creating} onOpenChange={setCreating} finalFocus={newBotRef} />
      {deleting && (
        <DeleteProjectDialog
          key={deleting.bot.id}
          project={deleting.bot}
          open={deleting.open}
          onOpenChange={(open) => setDeleting({ ...deleting, open })}
          focusAfterDelete={newBotRef}
        />
      )}
    </>
  )
}

function BotRow({ bot, current, onDelete }: { bot: Project; current: boolean; onDelete: () => void }) {
  const navigate = useNavigate()
  const cloud = useCloud(environmentOf(bot))
  const chat = useThreads(selectBotChat(bot.id))
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <li
      data-current={current}
      data-menu-open={menuOpen}
      className="group/bot relative flex items-center rounded-lg text-sidebar-title hover:bg-sidebar-row-hover data-[current=true]:bg-sidebar-row-selected data-[current=true]:text-sidebar-foreground data-[menu-open=true]:bg-sidebar-row-hover"
    >
      <Button
        variant="ghost"
        aria-current={current ? "page" : undefined}
        action={() => startThread(bot, navigate)}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenuOpen(true)
        }}
        className="h-9 min-w-0 flex-1 justify-start gap-2 rounded-lg ps-2.5 pe-1 text-sm font-normal hover:bg-transparent"
      >
        {cloud ? (
          <CloudMark cloud={cloud} className="size-4" />
        ) : (
          <RobotIcon aria-hidden className="size-4 shrink-0 text-sidebar-meta" />
        )}
        <span dir="auto" className="min-w-0 flex-1 truncate text-start" title={bot.name}>
          {bot.name}
        </span>
        {chat && <ChatState chat={chat} />}
      </Button>
      <span className="me-1.5 flex">
        <BotMenu bot={bot} chat={chat} open={menuOpen} onOpenChange={setMenuOpen} onDelete={onDelete} />
      </span>
    </li>
  )
}

function ChatState({ chat }: { chat: Thread }) {
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs text-sidebar-meta">
      <StatusIndicator state={useThreadRowState(chat)} />
      <ActivityTime updatedAt={lastActivity(chat)} snoozedUntil={useSnoozedUntil(chat)} />
    </span>
  )
}
