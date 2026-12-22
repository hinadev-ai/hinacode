import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { ArrowUpRightIcon, ChevronRightIcon, ClockIcon, ComputerIcon, PlayIcon, SpinnerIcon } from "@hinacode/icons"
import { Link } from "@tanstack/react-router"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type KeyboardEvent, startTransition, useActionState, useId, useState } from "react"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import {
  type BotItem,
  type BotItemStatus,
  type BotItemStep,
  isBotItemOpen,
  isThreadBusy,
  type Project,
  type Routine,
  type Thread,
  type ThreadVm,
} from "../../../shared/domain.ts"
import type { RowState } from "../../../shared/threadStatus.ts"
import { environmentOf, useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import {
  answerBotAtom,
  botItemsAtom,
  callPromise,
  type EnvironmentId,
  projectsAtom,
  routinesAtom,
  threadTodosAtom,
  threadVmAtom,
} from "../../lib/rpc.ts"
import { useSettings } from "../../lib/settings.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { lastActivity, selectThreadsStartedByBot, useThreads } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { scheduleLabel } from "../settings/routines/shared.tsx"
import { SidebarThreadList, StatusIndicator, useRowDetail, useThreadRowState } from "../SidebarThreadList.tsx"
import { TodoIcon, TodoRow } from "../TodoActivity.tsx"
import { Badge } from "../ui/badge.tsx"
import { Button, buttonVariants } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { FieldError } from "../ui/field.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { BotConnections } from "./BotConnections.tsx"
import { Section, ViewBody } from "./Section.tsx"

const noItems: ReadonlyArray<BotItem> = []
const noTodos: ReadonlyArray<BotItemStep> = []
const noProjects: ReadonlyArray<Project> = []
const noRoutines: ReadonlyArray<Routine> = []
const noVm: ThreadVm = { status: "none" }

const STARTED_PAGE_SIZE = 8
const ATTENTION_PAGE_SIZE = 6

const sectionTitle = {
  needs_you: m.bot_items_needs_you,
  in_progress: m.bot_items_in_progress,
  waiting: m.bot_items_waiting,
} satisfies Partial<Record<BotItemStatus, () => string>>

const attentionRank = (status: Thread["status"]) => {
  if (status === "awaiting_approval") return 0
  if (status === "limited") return 1
  if (status === "interrupted") return 2
  return 3
}

export function BotView({ thread }: { thread: Thread }) {
  const environment = useThreadEnvironment(thread.id)
  const result = useAtomValue(botItemsAtom(environment, thread.projectId))
  const refresh = useAtomRefresh(botItemsAtom(environment, thread.projectId))
  const items = AsyncResult.getOrElse(result, () => noItems)
  const started = useThreads(useShallow(selectThreadsStartedByBot(thread.projectId)))
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)
  const botName = projects.find((project) => project.id === thread.projectId)?.name ?? ""

  return (
    <ViewBody>
      <WorkspaceFleet thread={thread} projects={projects} environment={environment} />
      <BotVmSection threadId={thread.id} environment={environment} />
      {AsyncResult.isFailure(result) ? (
        <div className="flex flex-col items-start gap-2">
          <ErrorNotice
            cause={Cause.squash(result.cause)}
            describe={(message) => m.bot_items_load_failed({ message })}
          />
          <Button variant="outline" size="sm" onClick={refresh}>
            {m.common_retry()}
          </Button>
        </div>
      ) : AsyncResult.isInitial(result) ? (
        <output className="text-sm text-muted-foreground">{m.bots_loading()}</output>
      ) : (
        <BotItemSections items={items} environment={environment} />
      )}
      {items.length === 0 && started.length === 0 && AsyncResult.isSuccess(result) && (
        <p className="text-sm text-muted-foreground">{m.bot_items_empty()}</p>
      )}
      {started.length > 0 && (
        <Section
          title={m.bots_started_threads()}
          action={<span className="text-xs text-muted-foreground tabular-nums">{started.length}</span>}
        >
          <SidebarThreadList
            group={`bot-${thread.projectId}`}
            threads={started}
            reorderable={false}
            showProject
            pageSize={STARTED_PAGE_SIZE}
            className="-mx-2.5"
          />
        </Section>
      )}
      <BotRoutines projectId={thread.projectId} />
      <BotConnections projectId={thread.projectId} botName={botName} environment={environment} />
    </ViewBody>
  )
}

function WorkspaceFleet({
  thread,
  projects,
  environment,
}: {
  thread: Thread
  projects: ReadonlyArray<Project>
  environment: EnvironmentId
}) {
  const projectIds = new Set(
    projects.filter((project) => project.kind !== "bot" && environmentOf(project) === environment).map((p) => p.id),
  )
  const workspaceThreads = useThreads(
    useShallow((state) =>
      Object.values(state.byId).filter(
        (candidate) => candidate.status !== "archived" && projectIds.has(candidate.projectId),
      ),
    ),
  )
  const activeCount = workspaceThreads.filter((candidate) => candidate.settledAt === null).length
  const runningCount = workspaceThreads.filter((candidate) => candidate.status === "running").length
  const waitingCount = workspaceThreads.filter((candidate) => candidate.status === "awaiting_approval").length
  const limitedCount = workspaceThreads.filter((candidate) => candidate.status === "limited").length
  const interruptedCount = workspaceThreads.filter((candidate) => candidate.status === "interrupted").length
  const attention = workspaceThreads
    .filter(
      (candidate) =>
        candidate.status === "awaiting_approval" ||
        candidate.status === "limited" ||
        candidate.status === "interrupted",
    )
    .toSorted(
      (a, b) => attentionRank(a.status) - attentionRank(b.status) || lastActivity(b).localeCompare(lastActivity(a)),
    )

  if (activeCount === 0 && attention.length === 0) return null

  const triage = async () => {
    try {
      await callPromise("threads.steer", {
        threadId: thread.id,
        text: m.bot_conductor_triage_prompt({ count: attention.length }),
      })
      useUi.getState().setSidePanelOverlayOpen(false)
      useUi.getState().requestComposerFocus()
    } catch (cause) {
      toast.error(m.bot_conductor_triage_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <Section
      title={m.bot_conductor_workspace()}
      action={
        attention.length > 0 && (
          <Button size="xs" variant="secondary" className="text-attention" action={triage}>
            {m.bot_conductor_triage()}
          </Button>
        )
      }
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary" className="tabular-nums">
          {m.bot_conductor_active_count({ count: activeCount })}
        </Badge>
        {runningCount > 0 && (
          <Badge variant="outline" className="tabular-nums">
            {m.bot_conductor_running_count({ count: runningCount })}
          </Badge>
        )}
        {attention.length > 0 && (
          <Badge variant="outline" className="border-attention/40 bg-attention/10 text-attention tabular-nums">
            {m.bot_conductor_attention_count({ count: attention.length })}
          </Badge>
        )}
      </div>
      {attention.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          {waitingCount > 0 && <span>{m.bot_conductor_waiting_count({ count: waitingCount })}</span>}
          {limitedCount > 0 && <span>{m.bot_conductor_limited_count({ count: limitedCount })}</span>}
          {interruptedCount > 0 && <span>{m.bot_conductor_interrupted_count({ count: interruptedCount })}</span>}
        </div>
      )}
      {attention.length > 0 && (
        <Collapsible defaultOpen={attention.length <= ATTENTION_PAGE_SIZE}>
          <CollapsibleTrigger className="group/trigger -ml-1 flex items-center gap-1 rounded-sm px-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-panel-open:text-foreground">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
            />
            {m.bot_conductor_attention_list({ count: attention.length })}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarThreadList
              group={`bot-attention-${thread.projectId}`}
              threads={attention}
              reorderable={false}
              showProject
              pageSize={ATTENTION_PAGE_SIZE}
              className="-mx-2.5 mt-1"
            />
          </CollapsibleContent>
        </Collapsible>
      )}
    </Section>
  )
}

function BotVmSection({ threadId, environment }: { threadId: string; environment: EnvironmentId }) {
  const { experimental } = useSettings(environment)
  if (!experimental.tinyVm) {
    return (
      <Section title={m.bot_vm_title()}>
        <div className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-2">
          <ComputerIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{m.bot_vm_disabled_hint()}</p>
          <Link
            to="/settings"
            search={{ page: "experimental" }}
            className={cn(buttonVariants({ variant: "outline", size: "xs" }), "shrink-0")}
          >
            {m.bot_vm_settings()}
          </Link>
        </div>
      </Section>
    )
  }
  return <BotVmCard threadId={threadId} />
}

const vmStatusText = (vm: ThreadVm) => {
  switch (vm.status) {
    case "none":
      return m.bot_vm_status_none()
    case "starting":
      return m.bot_vm_status_starting()
    case "failed":
      return vm.message || m.bot_vm_status_failed()
    case "running":
      if (vm.control === "user" && vm.agentWaiting) return vm.request ?? m.bot_vm_status_waiting()
      return vm.control === "user" ? m.bot_vm_status_running_user() : m.bot_vm_status_running_agent()
  }
}

function BotVmCard({ threadId }: { threadId: string }) {
  const vm = AsyncResult.getOrElse(useAtomValue(threadVmAtom(threadId)), () => noVm)
  const showView = useUi((state) => state.showView)
  const waiting = vm.status === "running" && vm.control === "user" && vm.agentWaiting

  const startVm = async () => {
    try {
      await callPromise("vm.start", { threadId })
      showView(threadId, "tinyVm", { focus: true })
    } catch (cause) {
      toast.error(m.bot_vm_start_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <Section title={m.bot_vm_title()}>
      <div
        className={cn(
          "flex items-center gap-2.5 rounded-lg border px-2.5 py-2",
          waiting ? "border-attention/40 bg-attention/5" : "border-border/60",
        )}
      >
        {vm.status === "starting" ? (
          <SpinnerIcon
            aria-hidden
            className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
        ) : (
          <span className="relative flex shrink-0">
            <ComputerIcon aria-hidden className={cn("size-4", waiting ? "text-attention" : "text-muted-foreground")} />
            {vm.status === "running" && (
              <span
                aria-hidden
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-background",
                  waiting ? "bg-attention" : "bg-success",
                )}
              />
            )}
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate text-xs font-medium", waiting && "text-attention")}>{vmStatusText(vm)}</span>
          {vm.status === "running" && <span className="truncate text-xs text-muted-foreground">{vm.template}</span>}
        </div>
        {vm.status === "none" ? (
          <Button size="xs" variant="outline" action={startVm}>
            {m.vm_start()}
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={() => showView(threadId, "tinyVm", { focus: true })}>
            {m.bot_vm_open()}
          </Button>
        )}
      </div>
    </Section>
  )
}

function BotRoutines({ projectId }: { projectId: string }) {
  const routines = AsyncResult.getOrElse(useAtomValue(routinesAtom), () => noRoutines).filter(
    (routine) => routine.projectId === projectId,
  )
  if (routines.length === 0) return null

  return (
    <Section
      title={m.bot_conductor_routines()}
      action={
        <Link
          to="/settings"
          search={{ page: "routines" }}
          className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "text-muted-foreground")}
        >
          {m.bot_conductor_routines_manage()}
          <ChevronRightIcon aria-hidden />
        </Link>
      }
    >
      <ul className="flex flex-col gap-1.5">
        {routines.map((routine) => (
          <BotRoutineRow key={routine.id} routine={routine} />
        ))}
      </ul>
    </Section>
  )
}

function BotRoutineRow({ routine }: { routine: Routine }) {
  const runNow = async () => {
    try {
      await callPromise("routines.run", { id: routine.id })
      toast.success(m.bot_conductor_routine_started({ name: routine.name }))
    } catch (cause) {
      toast.error(m.bot_conductor_routine_failed({ name: routine.name, message: errorMessage(cause) }))
    }
  }
  const subtitle = !routine.enabled
    ? m.bot_conductor_routine_paused()
    : routine.schedule === null
      ? m.bot_conductor_routine_manual()
      : scheduleLabel(routine.schedule)

  return (
    <li className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-2">
      <ClockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span dir="auto" className="truncate text-sm font-medium" title={routine.name}>
          {routine.name}
        </span>
        <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.bot_conductor_routine_run({ name: routine.name })}
        title={m.bot_conductor_routine_run({ name: routine.name })}
        action={runNow}
      >
        <PlayIcon aria-hidden />
      </Button>
    </li>
  )
}

function BotItemSections({ items, environment }: { items: ReadonlyArray<BotItem>; environment: EnvironmentId }) {
  const closed = items.filter((item) => !isBotItemOpen(item))

  return (
    <>
      {(["needs_you", "in_progress", "waiting"] as const).map((status) => {
        const shown = items.filter((item) => item.status === status)
        return (
          shown.length > 0 && (
            <Section key={status} title={sectionTitle[status]()}>
              <ul className="flex flex-col gap-2">
                {shown.map((item) => (
                  <li key={item.id}>
                    {item.ask ? (
                      <AskCard key={item.ask.question} item={item} ask={item.ask} environment={environment} />
                    ) : (
                      <ItemRow item={item} />
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )
        )
      })}
      {closed.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group/trigger -ml-1 flex items-center gap-1 rounded-sm px-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-panel-open:text-foreground">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
            />
            {m.bot_items_closed({ count: closed.length })}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-2 flex flex-col gap-2">
              {closed.map((item) => (
                <li key={item.id}>
                  <ItemRow item={item} />
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}

function ItemTitle({ item }: { item: BotItem }) {
  const doneSteps = item.steps.filter((step) => step.status === "completed").length
  return (
    <p dir="auto" className="flex items-baseline gap-1.5 text-sm font-medium wrap-anywhere">
      <span className="min-w-0 flex-1">
        <span className="text-muted-foreground tabular-nums">#{item.number}</span> {item.title}
        {item.status === "cancelled" && <span className="text-muted-foreground"> · {m.bot_items_cancelled()}</span>}
      </span>
      {item.steps.length > 0 && (
        <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
          {m.composer_todos_progress({ done: String(doneSteps), total: String(item.steps.length) })}
        </span>
      )}
    </p>
  )
}

function LinkedThread({ threadId, live }: { threadId: string; live: boolean }) {
  const target = useThreads((state) => state.byId[threadId])
  if (target === undefined) return null
  return <LinkedThreadCard thread={target} live={live} />
}

function LinkedThreadCard({ thread, live }: { thread: Thread; live: boolean }) {
  const state = useThreadRowState(thread)
  const progressId = useId()
  const working = live && thread.status !== "archived" && thread.settledAt === null
  return (
    <Link
      to="/thread/$threadId"
      params={{ threadId: thread.id }}
      aria-label={m.bot_conductor_open_thread({ title: thread.title })}
      aria-describedby={working ? progressId : undefined}
      onClick={() => useUi.getState().setSidePanelOverlayOpen(false)}
      className="mt-1 flex max-w-full min-w-0 flex-col gap-0.5 self-start rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <StatusIndicator state={state} />
        <span dir="auto" className="truncate">
          {thread.title}
        </span>
        <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      </span>
      {working && <WorkerProgress id={progressId} thread={thread} state={state} />}
    </Link>
  )
}

function WorkerProgress({ id, thread, state }: { id: string; thread: Thread; state: RowState }) {
  const environment = useThreadEnvironment(thread.id)
  const todos = AsyncResult.getOrElse(useAtomValue(threadTodosAtom(environment, thread.id)), () => noTodos)
  const detail = useRowDetail(thread, state, true, true)
  const done = todos.filter((todo) => todo.status === "completed").length
  const current = todos.find((todo) => todo.status === "in_progress") ?? todos.find((todo) => todo.status === "pending")

  return (
    <span id={id} className="flex min-w-0 flex-col gap-0.5">
      {todos.length > 0 && (
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="shrink-0 tabular-nums">
            {m.composer_todos_progress({ done: String(done), total: String(todos.length) })}
          </span>
          {current && (
            <>
              <TodoIcon status={current.status} busy={isThreadBusy(thread.status)} />
              <span dir="auto" className="truncate text-foreground">
                {current.text}
              </span>
            </>
          )}
        </span>
      )}
      {detail && (
        <span title={detail.text} className={cn("truncate text-muted-foreground", detail.code && "font-mono")}>
          {detail.text}
        </span>
      )}
    </span>
  )
}

function ItemRow({ item }: { item: BotItem }) {
  const seen = new Map<string, number>()
  const keyedSteps = item.steps.map((step) => {
    const count = (seen.get(step.text) ?? 0) + 1
    seen.set(step.text, count)
    return { key: count === 1 ? step.text : `${step.text}#${count}`, step }
  })
  return (
    <div className="flex flex-col gap-0.5">
      <ItemTitle item={item} />
      {item.note && <p className="text-xs wrap-anywhere text-muted-foreground">{item.note}</p>}
      {item.targetThreadId !== null && <LinkedThread threadId={item.targetThreadId} live={isBotItemOpen(item)} />}
      {keyedSteps.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-1 text-xs">
          {keyedSteps.map(({ key, step }) => (
            <TodoRow key={key} todo={step} busy={item.status === "in_progress"} />
          ))}
        </ul>
      )}
    </div>
  )
}

interface AskCardProps {
  readonly item: BotItem
  readonly ask: NonNullable<BotItem["ask"]>
  readonly environment: EnvironmentId
}

function AskCard({ item, ask, environment }: AskCardProps) {
  const answerBot = useAtomSet(answerBotAtom, { mode: "promise" })
  const [text, setText] = useState("")
  const [error, answer, isPending] = useActionState(async (_: string | null, reply: string) => {
    try {
      await answerBot({
        environment,
        projectId: item.projectId,
        number: item.number,
        question: ask.question,
        text: reply,
      })
      useUi.getState().setSidePanelOverlayOpen(false)
      useUi.getState().requestComposerFocus()
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)
  const send = (reply: string) => {
    if (reply.trim() === "" || isPending) return
    startTransition(() => answer(reply.trim()))
  }
  const sendOnEnter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return
    event.preventDefault()
    send(text)
  }

  return (
    <section
      aria-label={ask.question}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-attention/30 bg-attention/5 p-3"
    >
      <ItemRow item={item} />
      <p dir="auto" className="text-sm wrap-anywhere">
        {ask.question}
      </p>
      {ask.options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {ask.options.map((option) => (
            <Button
              key={option}
              size="sm"
              variant="outline"
              className="h-auto max-w-full py-1 text-start wrap-anywhere whitespace-normal"
              disabled={isPending}
              onClick={() => send(option)}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        <Textarea
          className="min-h-8 flex-1 bg-background"
          aria-label={m.bot_items_answer_label({ item: `#${item.number}` })}
          placeholder={m.bot_items_answer_placeholder()}
          rows={1}
          value={text}
          disabled={isPending}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={sendOnEnter}
        />
        <Button disabled={text.trim() === "" || isPending} onClick={() => send(text)}>
          {m.bot_items_send()}
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </section>
  )
}
