import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type KeyboardEvent, type ReactNode, startTransition, useActionState, useState } from "react"
import { type BotItem, type BotItemStatus, isBotItemOpen, type Thread } from "../../../shared/domain.ts"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { answerBotAtom, botItemsAtom, type EnvironmentId } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { FieldError } from "../ui/field.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { Section, ViewBody } from "./Section.tsx"
import { ChevronRightIcon } from "@hinacode/icons"

const noItems: ReadonlyArray<BotItem> = []

const sectionTitle = {
  needs_you: m.bot_items_needs_you,
  in_progress: m.bot_items_in_progress,
  waiting: m.bot_items_waiting,
} satisfies Partial<Record<BotItemStatus, () => string>>

export const useBotItems = (environment: EnvironmentId, projectId: string) =>
  AsyncResult.getOrElse(useAtomValue(botItemsAtom(environment, projectId)), () => noItems)

export function BotView({ thread }: { thread: Thread }) {
  const environment = useThreadEnvironment(thread.id)
  return (
    <ViewBody>
      <BotItems
        environment={environment}
        projectId={thread.projectId}
        empty={<p className="text-sm text-muted-foreground">{m.bot_items_empty()}</p>}
      />
    </ViewBody>
  )
}

interface BotItemsProps {
  readonly environment: EnvironmentId
  readonly projectId: string
  readonly empty: ReactNode
}

export function BotItems({ environment, projectId, empty }: BotItemsProps) {
  const result = useAtomValue(botItemsAtom(environment, projectId))
  const refresh = useAtomRefresh(botItemsAtom(environment, projectId))
  const items = AsyncResult.getOrElse(result, () => noItems)

  if (AsyncResult.isFailure(result)) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorNotice cause={Cause.squash(result.cause)} describe={(message) => m.bot_items_load_failed({ message })} />
        <Button variant="outline" size="sm" onClick={refresh}>
          {m.common_retry()}
        </Button>
      </div>
    )
  }
  if (items.length === 0) return empty
  return <BotItemSections items={items} environment={environment} />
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
      await answerBot({ environment, projectId: item.projectId, number: item.number, text: reply })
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
