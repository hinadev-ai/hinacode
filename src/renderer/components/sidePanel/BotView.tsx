import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { type KeyboardEvent, startTransition, useActionState, useState } from "react"
import {
  type BotItem,
  type BotItemStatus,
  isBotItemOpen,
  type PullRequestLink,
  type Thread,
} from "../../../shared/domain.ts"
import { useShallow } from "zustand/react/shallow"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { projectNameOf } from "../../lib/projectName.ts"
import { answerBotAtom, botItemsAtom, type EnvironmentId, projectsAtom } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { useThreads } from "../../stores/threads.ts"
import { SidebarPullRequests } from "../SidebarPullRequests.tsx"
import { StatusIndicator, useThreadRowState } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { FieldError } from "../ui/field.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { Section, ViewBody } from "./Section.tsx"
import { BranchIcon, ChevronRightIcon } from "@hinacode/icons"

const noItems: ReadonlyArray<BotItem> = []

const sectionTitle = {
  needs_you: m.bot_items_needs_you,
  in_progress: m.bot_items_in_progress,
  waiting: m.bot_items_waiting,
} satisfies Partial<Record<BotItemStatus, () => string>>

export function BotView({ thread }: { thread: Thread }) {
  const environment = useThreadEnvironment(thread.id)
  const items = AsyncResult.getOrElse(useAtomValue(botItemsAtom(environment, thread.projectId)), () => noItems)
  const closed = items.filter((item) => !isBotItemOpen(item))

  return (
    <ViewBody>
      {items.length === 0 && <p className="text-sm text-muted-foreground">{m.bot_items_empty()}</p>}
      {(["needs_you", "in_progress", "waiting"] as const).map((status) => {
        const shown = items.filter((item) => item.status === status)
        return (
          shown.length > 0 && (
            <Section key={status} title={sectionTitle[status]()}>
              <ul className="flex flex-col gap-2">
                {shown.map((item) => (
                  <li key={item.id}>
                    {item.ask === null ? (
                      <ItemRow item={item} />
                    ) : (
                      <AskCard item={item} ask={item.ask} environment={environment} />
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
    </ViewBody>
  )
}

function ItemTitle({ item }: { item: BotItem }) {
  return (
    <p className="text-sm">
      <span className="text-muted-foreground tabular-nums">#{item.number}</span> {item.title}
      {item.status === "cancelled" && <span className="text-muted-foreground"> · {m.bot_items_cancelled()}</span>}
    </p>
  )
}

function ItemRow({ item }: { item: BotItem }) {
  return (
    <div className="flex flex-col gap-0.5">
      <ItemTitle item={item} />
      {item.note && <p className="text-xs text-muted-foreground">{item.note}</p>}
      <Workers item={item} />
    </div>
  )
}

function Workers({ item }: { item: BotItem }) {
  const workers = useThreads(useShallow((state) => item.workers.flatMap((id) => state.byId[id] ?? [])))
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  if (workers.length === 0) return null
  return (
    <ul aria-label={m.bot_items_workers({ item: `#${item.number}` })} className="mt-1 flex flex-col gap-0.5">
      {workers.map((worker) => (
        <WorkerRow key={worker.id} worker={worker} project={projectNameOf(projects, worker.projectId)} />
      ))}
    </ul>
  )
}

const noLinks: ReadonlyArray<PullRequestLink> = []

function WorkerRow({ worker, project }: { worker: Thread; project: string | undefined }) {
  const state = useThreadRowState(worker)
  const environment = useThreadEnvironment(worker.id)
  const links = usePullRequests((pullRequests) => pullRequests.byThreadId[worker.id]) ?? noLinks
  const archived = worker.status === "archived"
  return (
    <li className="flex min-w-0 items-center gap-2 text-xs">
      <Link
        to="/thread/$threadId"
        params={{ threadId: worker.id }}
        className={cn(
          "-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 py-0.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          archived && "text-muted-foreground",
        )}
      >
        <span className="flex size-3.5 shrink-0">
          <StatusIndicator
            state={state}
            fallback={<BranchIcon aria-hidden className="size-3.5 text-muted-foreground" />}
          />
        </span>
        <span dir="auto" title={worker.title} className="min-w-0 flex-1 truncate">
          {worker.title}
        </span>
        {project && <span className="max-w-32 shrink-0 truncate text-muted-foreground">{project}</span>}
        {archived && <span className="shrink-0 text-muted-foreground">{m.thread_status_archived()}</span>}
      </Link>
      {links.length > 0 && <SidebarPullRequests threadId={worker.id} links={links} environment={environment} />}
    </li>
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
      setText("")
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
    <div className="flex flex-col gap-2 rounded-lg border border-attention/40 bg-attention/5 p-3">
      <ItemTitle item={item} />
      {item.note && <p className="text-xs text-muted-foreground">{item.note}</p>}
      <Workers item={item} />
      <p className="text-sm font-medium">{ask.question}</p>
      {ask.options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {ask.options.map((option) => (
            <Button key={option} size="sm" variant="outline" disabled={isPending} onClick={() => send(option)}>
              {option}
            </Button>
          ))}
        </div>
      )}
      <Textarea
        aria-label={m.bot_items_answer_label({ item: `#${item.number}` })}
        placeholder={m.bot_items_answer_placeholder()}
        rows={2}
        value={text}
        disabled={isPending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={sendOnEnter}
      />
      <Button size="sm" className="self-end" disabled={text.trim() === "" || isPending} onClick={() => send(text)}>
        {m.bot_items_send()}
      </Button>
      {error && <FieldError>{error}</FieldError>}
    </div>
  )
}
