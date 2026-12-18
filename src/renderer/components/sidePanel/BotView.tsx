import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type KeyboardEvent, startTransition, useActionState, useState } from "react"
import { type BotItem, type BotItemStatus, isBotItemOpen, type Thread } from "../../../shared/domain.ts"
import { useShallow } from "zustand/react/shallow"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { answerBotAtom, botItemsAtom, type EnvironmentId, projectsAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { selectThreadsStartedByBot, useThreads } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { SidebarThreadList } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { FieldError } from "../ui/field.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { BotConnections } from "./BotConnections.tsx"
import { Section, ViewBody } from "./Section.tsx"
import { ChevronRightIcon } from "@hinacode/icons"

const noItems: ReadonlyArray<BotItem> = []

const sectionTitle = {
  needs_you: m.bot_items_needs_you,
  in_progress: m.bot_items_in_progress,
  waiting: m.bot_items_waiting,
} satisfies Partial<Record<BotItemStatus, () => string>>

export function BotView({ thread }: { thread: Thread }) {
  const environment = useThreadEnvironment(thread.id)
  const result = useAtomValue(botItemsAtom(environment, thread.projectId))
  const refresh = useAtomRefresh(botItemsAtom(environment, thread.projectId))
  const items = AsyncResult.getOrElse(result, () => noItems)
  const started = useThreads(useShallow(selectThreadsStartedByBot(thread.projectId)))
  const botName =
    AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []).find((project) => project.id === thread.projectId)
      ?.name ?? ""

  return (
    <ViewBody>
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
      ) : (
        <BotItemSections items={items} />
      )}
      {items.length === 0 && started.length === 0 && !AsyncResult.isFailure(result) && (
        <p className="text-sm text-muted-foreground">{m.bot_items_empty()}</p>
      )}
      {started.length > 0 && (
        <Section title={m.bots_started_threads()}>
          <SidebarThreadList
            group={`bot-${thread.projectId}`}
            threads={started}
            reorderable={false}
            showProject
            className="-mx-2.5"
          />
        </Section>
      )}
      <BotConnections projectId={thread.projectId} botName={botName} environment={environment} />
    </ViewBody>
  )
}

export function BotQuestions({ thread }: { thread: Thread }) {
  const environment = useThreadEnvironment(thread.id)
  const items = AsyncResult.getOrElse(useAtomValue(botItemsAtom(environment, thread.projectId)), () => noItems)
  return (
    <div aria-live="polite" className="min-h-0 shrink scrollbar-gutter-auto overflow-auto empty:hidden">
      {items.map(
        (item) => item.ask !== null && <AskCard key={item.id} item={item} ask={item.ask} environment={environment} />,
      )}
    </div>
  )
}

function BotItemSections({ items }: { items: ReadonlyArray<BotItem> }) {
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
                    <ItemRow item={item} />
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
      {item.ask && <p className="text-sm font-medium">{item.ask.question}</p>}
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
      className="mx-auto mb-2 flex w-full max-w-3xl flex-col gap-2 rounded-xl border border-attention/40 bg-attention/5 p-3 transition-[opacity,translate] duration-200 ease-out starting:opacity-0 motion-safe:starting:translate-y-1"
    >
      <ItemTitle item={item} />
      {item.note && <p className="text-xs text-muted-foreground">{item.note}</p>}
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
        rows={1}
        value={text}
        disabled={isPending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={sendOnEnter}
      />
      <Button size="sm" className="self-end" disabled={text.trim() === "" || isPending} onClick={() => send(text)}>
        {m.bot_items_send()}
      </Button>
      {error && <FieldError>{error}</FieldError>}
    </section>
  )
}
