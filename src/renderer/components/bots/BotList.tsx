import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { PlusIcon, RobotIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { startTransition, useRef, useState } from "react"
import type { Project, Thread } from "../../../shared/domain.ts"
import { environmentOf, useCloud } from "../../lib/environments.ts"
import { botItemsAtom, botProjectsAtom, projectsAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { m } from "../../paraglide/messages.js"
import { lastActivity, selectBotChat, useThreads } from "../../stores/threads.ts"
import { BotDialog } from "../BotDialog.tsx"
import { CloudMark } from "../CloudMark.tsx"
import { DeleteProjectDialog } from "../DeleteProjectDialog.tsx"
import { ActivityTime, StatusIndicator, useThreadRowState } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { Input } from "../ui/input.tsx"
import { BotMenu } from "./BotMenu.tsx"
import { useBotAttention } from "./useBotAttention.ts"

export function BotList() {
  const projects = useAtomValue(projectsAtom)
  const refresh = useAtomRefresh(projectsAtom)
  const attention = useBotAttention()
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<Project | null>(null)
  const newBotRef = useRef<HTMLButtonElement>(null)
  const bots = useAtomValue(botProjectsAtom)
  const search = query.trim().toLocaleLowerCase()
  const shown = bots
    .filter((bot) => bot.name.toLocaleLowerCase().includes(search))
    .toSorted((a, b) => Number(attention.has(b.id)) - Number(attention.has(a.id)))

  return (
    <div className="@container min-h-0 flex-1 scrollbar-gutter-both overflow-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-5 py-8 @lg:px-8 @lg:py-14">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="me-auto font-heading text-2xl font-semibold">{m.bots_title()}</h1>
          {bots.length > 0 && (
            <Input
              type="search"
              className="@max-lg:order-last @lg:w-48"
              placeholder={m.bots_search()}
              aria-label={m.bots_search()}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          <Button ref={newBotRef} action={() => setCreating(true)}>
            <PlusIcon aria-hidden />
            {m.bot_dialog_title()}
          </Button>
        </div>
        {AsyncResult.builder(projects)
          .onInitial(() => <output className="text-sm text-muted-foreground">{m.bots_loading()}</output>)
          .onSuccess(() =>
            bots.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-16 text-center">
                <RobotIcon aria-hidden className="mb-2 size-9 text-muted-foreground" />
                <h2 className="font-medium">{m.bots_empty()}</h2>
                <p className="max-w-xs text-sm text-pretty text-muted-foreground">{m.bot_dialog_description()}</p>
              </div>
            ) : shown.length === 0 ? (
              <output className="text-sm text-muted-foreground">{m.bots_no_matches()}</output>
            ) : (
              <ul className="-mx-3 flex flex-col gap-1">
                {shown.map((bot) => (
                  <BotRow key={bot.id} bot={bot} onDelete={() => startTransition(() => setDeleting(bot))} />
                ))}
              </ul>
            ),
          )
          .orElse(() => (
            <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
              {m.bots_load_failed()}
              <Button variant="outline" size="sm" onClick={refresh}>
                {m.common_retry()}
              </Button>
            </div>
          ))}
      </div>
      <BotDialog open={creating} onOpenChange={setCreating} finalFocus={newBotRef} />
      {deleting && (
        <DeleteProjectDialog
          project={deleting}
          open
          onOpenChange={(open) => {
            if (!open) setDeleting(null)
          }}
          focusAfterDelete={newBotRef}
        />
      )}
    </div>
  )
}

function BotRow({ bot, onDelete }: { bot: Project; onDelete: () => void }) {
  const navigate = useNavigate()
  const cloud = useCloud(environmentOf(bot))
  const chat = useThreads(selectBotChat(bot.id))
  const result = useAtomValue(botItemsAtom(environmentOf(bot), bot.id))
  const items = AsyncResult.getOrElse(result, () => [])
  const question = items.find((item) => item.ask)?.ask
  const task = items.find((item) => item.status === "in_progress") ?? items.find((item) => item.status === "waiting")
  const statusLabel =
    chat?.status === "awaiting_approval"
      ? m.thread_status_awaiting_approval()
      : chat?.status === "running"
        ? m.thread_status_running()
        : null
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <li
      data-menu-open={menuOpen}
      className="flex items-center gap-1 rounded-xl pe-3 hover:bg-muted/60 data-[menu-open=true]:bg-muted/60"
    >
      <Button
        variant="ghost"
        action={() => startThread(bot, navigate)}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenuOpen(true)
        }}
        className="h-auto min-w-0 flex-1 justify-start gap-4 px-3 py-4 text-start whitespace-normal hover:bg-transparent dark:hover:bg-transparent"
      >
        <span
          aria-hidden
          className="grid size-11 shrink-0 place-items-center rounded-xl bg-sidebar-accent text-lg font-semibold text-sidebar-foreground uppercase"
        >
          {Array.from(bot.name)[0]}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-center gap-2">
            <span dir="auto" className="truncate text-base font-semibold" title={bot.name}>
              {bot.name}
            </span>
            {cloud && <CloudMark cloud={cloud} className="size-4" />}
            {question && <span className="shrink-0 text-xs text-attention">{m.bot_items_needs_you()}</span>}
            {chat && <ChatState chat={chat} showStatus={!!task || !!question || !statusLabel} />}
          </span>
          <span dir="auto" className="line-clamp-2 text-sm font-normal wrap-anywhere text-muted-foreground">
            {AsyncResult.builder(result)
              .onInitial(() => m.bots_loading())
              .onSuccess(() => question?.question ?? task?.title ?? statusLabel ?? m.bots_idle())
              .orElse(() => m.bots_work_unavailable())}
          </span>
        </span>
      </Button>
      <BotMenu bot={bot} chat={chat} open={menuOpen} onOpenChange={setMenuOpen} onDelete={onDelete} />
    </li>
  )
}

function ChatState({ chat, showStatus }: { chat: Thread; showStatus: boolean }) {
  const state = useThreadRowState(chat)
  return (
    <span className="ms-auto flex shrink-0 items-center gap-2 text-xs font-normal text-muted-foreground">
      {showStatus && state !== "needs_you" && <StatusIndicator state={state} />}
      <ActivityTime updatedAt={lastActivity(chat)} snoozedUntil={chat.snoozedUntil} />
    </span>
  )
}
