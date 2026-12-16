import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { ArrowLeftIcon, PlusIcon, QuestionIcon, RobotIcon } from "@hinacode/icons"
import { Link, useNavigate } from "@tanstack/react-router"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { startTransition, useRef, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import type { Project } from "../../../shared/domain.ts"
import { environmentOf, useCloud } from "../../lib/environments.ts"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { projectsAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { useContainerWidth } from "../../lib/useContainerWidth.ts"
import { useWrittenDrafts } from "../../lib/writtenDrafts.ts"
import { m } from "../../paraglide/messages.js"
import { selectBotThreads, selectThreadsStartedByBot, useThreads } from "../../stores/threads.ts"
import { BotDialog } from "../BotDialog.tsx"
import { CloudMark } from "../CloudMark.tsx"
import { DeleteProjectDialog } from "../DeleteProjectDialog.tsx"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { DraftRows, SidebarThreadList } from "../SidebarThreadList.tsx"
import { BotItems, useBotItems } from "../sidePanel/BotView.tsx"
import { Section } from "../sidePanel/Section.tsx"
import { Button } from "../ui/button.tsx"
import { ScrollArea } from "../ui/scroll-area.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { BotMenu } from "./BotMenu.tsx"

const MIN_SPLIT_WIDTH = 640

export function BotsPage({ botId }: { botId: string | undefined }) {
  const projects = useAtomValue(projectsAtom)
  const refreshProjects = useAtomRefresh(projectsAtom)
  const [newBotOpen, setNewBotOpen] = useState(false)
  const newBotRef = useRef<HTMLButtonElement>(null)
  const [deleting, setDeleting] = useState<{ readonly bot: Project; readonly open: boolean } | null>(null)
  const bots = AsyncResult.getOrElse(projects, (): ReadonlyArray<Project> => []).filter(
    (project) => project.kind === "bot",
  )
  const openNewBot = () => setNewBotOpen(true)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-16 shrink-0 items-center gap-3 px-6 window-drag">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{m.bots_title()}</h1>
        <Button ref={newBotRef} size="sm" variant="outline" action={openNewBot}>
          <PlusIcon aria-hidden />
          {m.bot_dialog_title()}
        </Button>
      </header>
      {AsyncResult.builder(projects)
        .onInitial(() => <SkeletonList label={m.bots_loading()} className="p-6" rowClassName="h-9" />)
        .onFailure((cause) => (
          <div className="flex flex-col items-start gap-2 p-6">
            <ErrorNotice cause={Cause.squash(cause)} describe={(message) => m.bots_load_failed({ message })} />
            <Button variant="outline" size="sm" onClick={refreshProjects}>
              {m.common_retry()}
            </Button>
          </div>
        ))
        .onSuccess(() =>
          bots.length === 0 ? (
            <div className="m-auto flex max-w-sm flex-col items-center gap-4 p-6 text-center">
              <div className="flex flex-col gap-1">
                <h2 className="text-sm font-medium">{m.bots_empty()}</h2>
                <p className="text-sm text-balance text-muted-foreground">{m.bot_dialog_description()}</p>
              </div>
              <Button action={openNewBot}>
                <PlusIcon aria-hidden />
                {m.bot_dialog_title()}
              </Button>
            </div>
          ) : (
            <BotsBody
              bots={bots}
              botId={botId}
              onDelete={(bot) => startTransition(() => setDeleting({ bot, open: true }))}
            />
          ),
        )
        .orNull()}
      <BotDialog open={newBotOpen} onOpenChange={setNewBotOpen} finalFocus={newBotRef} />
      {deleting && (
        <DeleteProjectDialog
          key={deleting.bot.id}
          project={deleting.bot}
          open={deleting.open}
          onOpenChange={(open) => setDeleting({ ...deleting, open })}
          focusAfterDelete={newBotRef}
        />
      )}
    </div>
  )
}

interface BotsBodyProps {
  readonly bots: ReadonlyArray<Project>
  readonly botId: string | undefined
  readonly onDelete: (bot: Project) => void
}

function BotsBody({ bots, botId, onDelete }: BotsBodyProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const width = useContainerWidth(bodyRef)
  const compact = usePanelLayout() === "compact"
  const singlePane = compact || (width !== null && width < MIN_SPLIT_WIDTH)
  const picked = bots.find((bot) => bot.id === botId)
  const shown = picked ?? (singlePane ? undefined : bots[0])
  const focusNextPane = useRef(false)
  const requestPaneFocus = () => {
    focusNextPane.current = singlePane
  }
  const takePaneFocus = (pane: HTMLElement | null) => {
    if (pane === null || !focusNextPane.current) return
    focusNextPane.current = false
    pane.focus()
  }

  return (
    <div ref={bodyRef} className="flex min-h-0 flex-1 border-t border-border">
      {(!singlePane || shown === undefined) && (
        <nav
          ref={takePaneFocus}
          tabIndex={-1}
          aria-label={m.bots_title()}
          className="flex min-h-0 w-full shrink-0 flex-col outline-none data-[split=true]:w-60 data-[split=true]:border-e data-[split=true]:border-border"
          data-split={!singlePane}
        >
          <ScrollArea className="min-h-0 flex-1">
            <ul className="flex flex-col gap-0.5 p-2">
              {bots.map((bot) => (
                <li key={bot.id}>
                  <BotLink bot={bot} current={bot === shown} onPick={requestPaneFocus} />
                </li>
              ))}
            </ul>
          </ScrollArea>
        </nav>
      )}
      {shown && (
        <section
          ref={takePaneFocus}
          tabIndex={-1}
          aria-label={shown.name}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
        >
          {singlePane && (
            <div className="shrink-0 px-4 pt-2">
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<Link to="/bots" search={{}} replace onClick={requestPaneFocus} />}
              >
                <ArrowLeftIcon aria-hidden />
                {m.bots_back()}
              </Button>
            </div>
          )}
          <BotDetail key={shown.id} bot={shown} onDelete={() => onDelete(shown)} />
        </section>
      )}
    </div>
  )
}

function BotLink({ bot, current, onPick }: { bot: Project; current: boolean; onPick: () => void }) {
  const environment = environmentOf(bot)
  const cloud = useCloud(environment)
  const asking = useBotItems(environment, bot.id).some((item) => item.status === "needs_you")
  return (
    <Link
      to="/bots"
      search={{ bot: bot.id }}
      replace
      onClick={onPick}
      aria-current={current ? "page" : undefined}
      className="flex h-9 items-center gap-2 rounded-md px-2.5 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted aria-[current=page]:font-medium"
    >
      {cloud ? (
        <CloudMark cloud={cloud} className="size-4" />
      ) : (
        <RobotIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span dir="auto" className="min-w-0 flex-1 truncate" title={bot.name}>
        {bot.name}
      </span>
      {asking && (
        <span title={m.bot_items_needs_you()} className="flex shrink-0 text-attention">
          <QuestionIcon aria-hidden className="size-4" />
          <span className="sr-only">{m.bot_items_needs_you()}</span>
        </span>
      )}
    </Link>
  )
}

function BotDetail({ bot, onDelete }: { bot: Project; onDelete: () => void }) {
  const navigate = useNavigate()
  const environment = environmentOf(bot)
  const threads = useThreads(useShallow(selectBotThreads(bot.id)))
  const started = useThreads(useShallow(selectThreadsStartedByBot(bot.id)))
  const drafts = useWrittenDrafts([bot], "")
  const newThreadRef = useRef<HTMLButtonElement>(null)

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 p-6">
        <div className="flex items-center gap-2">
          <h2 dir="auto" className="min-w-0 flex-1 truncate text-base font-semibold" title={bot.name}>
            {bot.name}
          </h2>
          <Button ref={newThreadRef} size="sm" action={() => startThread(bot, navigate)}>
            <PlusIcon aria-hidden />
            {m.sidebar_project_new_thread()}
          </Button>
          <BotMenu bot={bot} onDelete={onDelete} />
        </div>
        <BotItems environment={environment} projectId={bot.id} empty={null} />
        <Section title={m.sidebar_tab_threads()}>
          {threads.length === 0 && drafts.length === 0 && (
            <p className="text-sm text-muted-foreground">{m.sidebar_no_threads()}</p>
          )}
          <SidebarThreadList
            group={`bot-${bot.id}`}
            threads={threads}
            reorderable={false}
            newThreadButtonRef={newThreadRef}
            className="-mx-2.5"
          />
          {drafts.length > 0 && <DraftRows drafts={drafts} className="-mx-2.5" />}
        </Section>
        {started.length > 0 && (
          <Section title={m.bots_started_threads()}>
            <SidebarThreadList
              group={`bot-started-${bot.id}`}
              threads={started}
              reorderable={false}
              showProject
              className="-mx-2.5"
            />
          </Section>
        )}
      </div>
    </ScrollArea>
  )
}
