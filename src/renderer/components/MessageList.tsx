import { LegendList, type LegendListRef } from "@legendapp/list/react"
import { cn } from "cn"
import { observeVisibleAnimation } from "../lib/visibleAnimation.ts"
import { createContext, Fragment, type ReactElement, type ReactNode, type RefObject, use, useRef } from "react"
import type { AgentCommand } from "../../shared/agent.ts"
import type { Message, MessagePart } from "../../shared/domain.ts"
import {
  parseCoordinatorEvent,
  type WorkerEvent,
  type WorkerStop,
  workerStopState,
} from "../../shared/coordinatorEvents.ts"
import type { PeerMessage } from "../../shared/peerMessage.ts"
import { fenceCode, highlight, isUnorderedBullet, type KnownTokens, type Segment } from "../../shared/composerSyntax.ts"
import { formatWorkDuration } from "../../shared/workDuration.ts"
import {
  blockContainsIndex,
  completedFold,
  ownParts,
  type TranscriptBlock,
  transcriptBlocks,
} from "../lib/assistantPresentation.ts"
import { HoldTranscript, useFollowLatest } from "../lib/followLatest.ts"
import { faviconOrigins, linkify } from "../lib/linkify.ts"
import { MessageUiScope } from "../lib/messageUi.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { useSettings } from "../lib/settings.ts"
import { useThreadRepository } from "../lib/threadRepository.ts"
import { skillLabelsOf } from "../lib/toolCall.ts"
import { m } from "../paraglide/messages.js"
import { useUi } from "../stores/ui.ts"
import { ShimmerText } from "./ShimmerText.tsx"
import { AttachmentView } from "./AttachmentView.tsx"
import { CommandChip } from "./CommandChip.tsx"
import { FindPartContext, Highlighted } from "./FindHighlight.tsx"
import { HighlightedCode } from "./HighlightedCode.tsx"
import { Markdown } from "./Markdown.tsx"
import { WithMentions } from "./Mention.tsx"
import { MentionThread } from "./MentionThread.ts"
import { MessageActions } from "./MessageActions.tsx"
import {
  ActivityGroup,
  LowMemoryNotice,
  MessagePartView,
  PartMessage,
  RunningDuration,
  SkillLabels,
  useFindDisclosure,
  WorkingDots,
} from "./MessagePart.tsx"
import { PeerMessageRow } from "./PeerMessageRow.tsx"
import { PostedQuestionsCard } from "./QuestionCard.tsx"
import { ReplySelectionToolbar } from "./ReplySelectionToolbar.tsx"
import { isTooLargeShare, SharedFileCard, sharedFileOf, TooLargeFileCard } from "./SharedFileCard.tsx"
import { TurnChanges } from "./TurnChanges.tsx"
import { TurnNavigator } from "./TurnNavigator.tsx"
import { ArrowDownIcon, ChevronRightIcon } from "@hinacode/icons"
import { useThreads } from "../stores/threads.ts"
import { ActivityTime } from "./SidebarThreadList.tsx"
import { ThreadGlyph, ThreadPeekLink } from "./ThreadPeek.tsx"
import { lowMemoryOf, turnsOf } from "../../shared/turns.ts"
import { Button } from "./ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx"
import { FaviconOrigins, PullRequestReference, WebLink } from "./WebLink.tsx"

const keyExtractor = (message: Message) => message.id
const ESTIMATED_MESSAGE_SIZE = 500
const getItemType = (message: Message) => message.role
const renderItem = ({ item }: { item: Message }) => <MessageItem message={item} />
// FIXME: LegendList measures its header and footer, but not its padding
const edgeSpacer = <div className="h-4" />
const endSpacer = <div className="h-[calc(var(--dock-height,0px)+1rem)]" />

const TranscriptContext = createContext<{
  readonly providerLabel: string
  readonly showElapsedTime: boolean
  readonly commands: ReadonlyArray<AgentCommand>
  readonly turnChanges: boolean
  readonly waitingOnUser: boolean
}>({
  providerLabel: "",
  showElapsedTime: true,
  commands: [],
  turnChanges: false,
  waitingOnUser: false,
})

const LastMessageContext = createContext<string | undefined>(undefined)

const NO_COMMANDS: ReadonlyArray<AgentCommand> = []

export function MessageList({
  messages,
  providerLabel,
  listRef,
  header,
  alignItemsAtEnd = true,
  showElapsedTime = true,
  commands = NO_COMMANDS,
  turnChanges = false,
  waitingOnUser = false,
  onQuote,
}: {
  messages: ReadonlyArray<Message>
  providerLabel: string
  commands?: ReadonlyArray<AgentCommand>
  listRef?: RefObject<LegendListRef | null>
  header?: ReactElement
  alignItemsAtEnd?: boolean
  showElapsedTime?: boolean
  turnChanges?: boolean
  waitingOnUser?: boolean
  onQuote?: (text: string) => void
}) {
  const transcript = { providerLabel, showElapsedTime, commands, turnChanges, waitingOnUser }
  const ownRef = useRef<LegendListRef>(null)
  const ref = listRef ?? ownRef
  const viewportRef = useRef<HTMLDivElement>(null)
  const turnRailRefreshRef = useRef<(() => void) | null>(null)
  const { listProps, anchored, atEnd, jumpToLatest, release, hold } = useFollowLatest(ref, messages)
  const skillLabels = skillLabelsOf(commands)
  const turns = turnsOf(messages)
  const showsTurnRail = turns.length > 1
  const lastMessage = messages.at(-1)
  return (
    <TranscriptContext value={transcript}>
      <SkillLabels value={skillLabels}>
        <LastMessageContext value={lastMessage?.id}>
          <div
            ref={viewportRef}
            data-turn-rail={showsTurnRail ? "" : undefined}
            className="@container relative flex min-h-0 flex-1 flex-col"
          >
            <TranscriptStatus lastMessage={lastMessage} />
            <HoldTranscript value={hold}>
              <LegendList
                ref={ref}
                data={messages}
                keyExtractor={keyExtractor}
                renderItem={renderItem}
                estimatedItemSize={ESTIMATED_MESSAGE_SIZE}
                getItemType={getItemType}
                alignItemsAtEnd={alignItemsAtEnd && !anchored}
                initialScrollAtEnd
                maintainVisibleContentPosition
                onItemSizeChanged={() => turnRailRefreshRef.current?.()}
                {...listProps}
                ListHeaderComponent={header ?? edgeSpacer}
                ListFooterComponent={endSpacer}
                className="min-h-0 flex-1 scroll-fade scrollbar-gutter-stable"
              />
            </HoldTranscript>
            {onQuote !== undefined && <ReplySelectionToolbar viewportRef={viewportRef} onQuote={onQuote} />}
            {showsTurnRail && (
              <TurnNavigator
                listRef={ref}
                messages={messages}
                turns={turns}
                onNavigate={release}
                refreshRef={turnRailRefreshRef}
              />
            )}
            <JumpToLatest lastMessage={lastMessage} atEnd={atEnd} onJump={jumpToLatest} />
          </div>
        </LastMessageContext>
      </SkillLabels>
    </TranscriptContext>
  )
}

const isStreaming = (message: Message | undefined) => message?.role === "assistant" && message.completedAt === null

function TranscriptStatus({ lastMessage }: { lastMessage: Message | undefined }) {
  const writing = lastMessage?.parts.at(-1)?.type === "text"
  return (
    <output aria-live="polite" className="sr-only">
      {!isStreaming(lastMessage) ? "" : writing ? m.transcript_status_writing() : m.transcript_status_thinking()}
    </output>
  )
}

function JumpToLatest({
  lastMessage,
  atEnd,
  onJump,
}: {
  lastMessage: Message | undefined
  atEnd: boolean
  onJump: () => void
}) {
  const streaming = isStreaming(lastMessage)
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--dock-height,0px)+0.75rem)] flex clear-overview justify-center">
      <Button
        variant="outline"
        size={streaming ? "sm" : "icon"}
        aria-label={m.transcript_scroll_to_latest()}
        inert={atEnd}
        action={onJump}
        className={cn(
          "pointer-events-auto rounded-full bg-popover shadow-md transition-[opacity,scale,translate] duration-150 ease-out motion-reduce:transition-opacity dark:bg-popover dark:hover:bg-muted",
          streaming && "gap-1.5 px-3 text-xs",
          atEnd && "pointer-events-none scale-90 opacity-0 motion-safe:translate-y-2",
        )}
      >
        {streaming && !atEnd && (
          <span
            ref={observeVisibleAnimation}
            aria-hidden
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
          />
        )}
        {streaming && <span>{m.transcript_streaming_pill()}</span>}
        <ArrowDownIcon aria-hidden />
      </Button>
    </div>
  )
}

function MessageItem({ message }: { message: Message }) {
  const faviconSites = faviconOrigins(message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])))
  return (
    <MentionThread value={message.threadId}>
      <FaviconOrigins value={faviconSites}>
        <MessageBody message={message} />
      </FaviconOrigins>
    </MentionThread>
  )
}

const isBlock = (segment: Segment | undefined) => segment?.kind === "fence" || segment?.kind === "rule"

const insetCode = "bg-background font-mono text-[0.91em]"

function SentText({ text, commands }: { text: string; commands: ReadonlyArray<AgentCommand> }) {
  const repository = useThreadRepository()
  const byToken = new Map(commands.map((command) => [command.trigger + command.name, command]))
  const known: KnownTokens = {
    commands: new Set(byToken.keys()),
    files: new Set(),
    threads: new Set(),
    terminals: new Set(),
    artifacts: new Set(),
  }
  const segments = highlight(text, known)
  return segments.map((segment, index) => {
    if (segment.kind === "fence")
      return (
        <pre key={index} className={cn(insetCode, "my-1.5 overflow-x-auto rounded-lg px-3 py-2 whitespace-pre")}>
          <code>
            <HighlightedCode code={fenceCode(segment)} language={segment.language} />
          </code>
        </pre>
      )
    if (segment.kind === "bullet" || segment.kind === "quote")
      return (
        <span key={index} className="text-muted-foreground">
          {isUnorderedBullet(segment.text) ? "•" : segment.text}
        </span>
      )
    if (segment.kind === "rule") return <hr key={index} className="my-2 border-border" />
    if (segment.kind === "strong")
      return (
        <strong key={index} className="font-semibold">
          <Highlighted text={segment.text.slice(2, -2)} />
        </strong>
      )
    if (segment.kind === "code")
      return (
        <code key={index} className={cn(insetCode, "rounded-[0.25em] px-[0.3em] py-[0.1em]")}>
          <Highlighted text={segment.text.slice(1, -1)} />
        </code>
      )
    const command = segment.kind === "command" ? byToken.get(segment.text) : undefined
    if (command !== undefined)
      return (
        <CommandChip key={index} command={command}>
          <Highlighted text={command.label ?? command.name} />
        </CommandChip>
      )
    let prose = segment.text
    if (isBlock(segments[index - 1])) prose = prose.replace(/^\n/, "")
    if (isBlock(segments[index + 1])) prose = prose.replace(/\n$/, "")
    return linkify(prose, repository).map((link, linkIndex) =>
      link.type === "link" ? (
        <WebLink key={`${index}:${linkIndex}`} href={link.href}>
          <Highlighted text={link.text} />
        </WebLink>
      ) : link.type === "reference" ? (
        <PullRequestReference key={`${index}:${linkIndex}`} href={link.href}>
          <Highlighted text={link.text} />
        </PullRequestReference>
      ) : (
        <WithMentions key={`${index}:${linkIndex}`} text={link.text} />
      ),
    )
  })
}

const workerStopLabels: Record<WorkerStop, () => string> = {
  finished: m.bot_event_worker_finished,
  waiting: m.bot_event_worker_waiting,
  limited: m.bot_event_worker_limited,
  failed: m.bot_event_worker_failed,
  interrupted: m.bot_event_worker_interrupted,
}

const eventRow =
  "mx-auto w-full max-w-3xl clear-overview px-4 py-1 text-sm text-muted-foreground in-data-turn-rail:clear-turn-rail"

function WorkerEventRows({ message, workers }: { message: Message; workers: ReadonlyArray<WorkerEvent> }) {
  return (
    <article
      aria-label={m.bot_event_worker_update()}
      data-message-id={message.id}
      data-coordinator-event="worker"
      className={eventRow}
    >
      {workers.map((event) => (
        <WorkerEventRow key={event.threadId} message={message} event={event} />
      ))}
    </article>
  )
}

function WorkerEventRow({ message, event }: { message: Message; event: WorkerEvent }) {
  const thread = useThreads((state) => state.byId[event.threadId])
  const title = thread?.title ?? event.title
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2.5">
      <ThreadGlyph state={workerStopState(event.stop)} settled={false} />
      {thread === undefined ? (
        <span className="min-w-0 truncate text-foreground">{title}</span>
      ) : (
        <ThreadPeekLink
          thread={thread}
          className="min-w-0 truncate rounded-sm text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {title}
        </ThreadPeekLink>
      )}
      <span className="shrink-0 text-xs">{event.stop === null ? event.words : workerStopLabels[event.stop]()}</span>
      {event.machine !== null && <span className="max-w-32 min-w-0 truncate text-xs">{event.machine}</span>}
      <span className="ms-auto shrink-0 text-xs">
        <ActivityTime updatedAt={message.createdAt} snoozedUntil={null} />
      </span>
    </div>
  )
}

function PeerEventRow({
  message,
  peer,
  commands,
}: {
  message: Message
  peer: PeerMessage
  commands: ReadonlyArray<AgentCommand>
}) {
  return (
    <article
      aria-label={m.bot_event_peer_message({ project: peer.fromProject })}
      data-message-id={message.id}
      data-coordinator-event="peer"
      className={eventRow}
    >
      <PeerMessageRow
        projectId={peer.fromProjectId}
        label={
          peer.question === null
            ? m.bot_event_peer_message({ project: peer.fromProject })
            : m.bot_event_peer_answer({ project: peer.fromProject })
        }
        body={peer.body}
        note={peer.question === null ? null : m.bot_event_peer_question({ question: peer.question })}
      >
        <SentText text={peer.body} commands={commands} />
      </PeerMessageRow>
    </article>
  )
}

function MessageBody({ message }: { message: Message }) {
  const { showElapsedTime, commands } = use(TranscriptContext)
  if (message.role === "user") {
    const text = message.parts.map((part) => (part.type === "text" ? part.text : "")).join("")
    const attachments = message.parts.flatMap((part) => (part.type === "attachment" ? [part.attachment] : []))
    const event = attachments.length === 0 ? parseCoordinatorEvent(message.id, text) : null
    if (event?.kind === "workers") return <WorkerEventRows message={message} workers={event.workers} />
    if (event?.kind === "peer") return <PeerEventRow message={message} peer={event.peer} commands={commands} />
    return (
      <article
        aria-label={m.message_you()}
        data-message-id={message.id}
        className="group/message mx-auto flex w-full max-w-3xl clear-overview flex-col items-end gap-1.5 px-4 py-2 in-data-turn-rail:clear-turn-rail"
      >
        {attachments.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
            {attachments.map((attachment) => (
              <AttachmentView key={attachment.id} attachment={attachment} />
            ))}
          </div>
        )}
        {text !== "" && (
          <div className="max-w-[85%] rounded-2xl bg-secondary px-3.5 py-2 text-sm leading-(--leading-message) wrap-break-word whitespace-pre-wrap text-chat-foreground">
            <FindPartContext value={message.parts.findIndex((part) => part.type === "text")}>
              <SentText text={text} commands={commands} />
            </FindPartContext>
          </div>
        )}
        <MessageActions message={message} className="-mt-1" />
      </article>
    )
  }
  const lowMemory = lowMemoryOf(message)
  if (lowMemory !== null) {
    return (
      <article
        data-message-id={message.id}
        className="mx-auto w-full max-w-3xl clear-overview px-4 py-2 in-data-turn-rail:clear-turn-rail"
      >
        <LowMemoryNotice availableBytes={lowMemory.availableBytes} />
      </article>
    )
  }
  return <AssistantBody message={message} showElapsedTime={showElapsedTime} />
}

function AssistantBody({ message, showElapsedTime }: { message: Message; showElapsedTime: boolean }) {
  const parts = ownParts(message)
  const streaming = message.completedAt === null
  const fold = completedFold(message, showElapsedTime)
  const reveal = useUi((state) => (state.findReveal?.match.messageId === message.id ? state.findReveal : null))
  const revealsHidden = fold !== null && reveal !== null && blockContainsIndex(fold.hidden, reveal.match.partIndex)
  const [activityShown, setActivityShown] = useFindDisclosure(revealsHidden ? reveal : null)
  if (!streaming && parts.length === 0) return null
  const last = parts.at(-1)
  const writingIndex = streaming && last?.part.type === "text" && last.part.text.trim() !== "" ? last.index : undefined
  const blocks = (fold === null ? transcriptBlocks(message) : fold.visible).filter(
    (block) => block.type === "activity" || sharedFileOf(block.part) === null,
  )
  return (
    <article
      aria-busy={streaming}
      data-message-id={message.id}
      className="group/message mx-auto w-full max-w-3xl clear-overview px-4 py-2 text-sm leading-(--leading-message) in-data-turn-rail:clear-turn-rail"
    >
      {fold !== null && (
        <WorkedFor
          durationMs={fold.durationMs}
          open={activityShown}
          onOpenChange={fold.hidden.length > 0 ? setActivityShown : undefined}
        >
          <PartMessage value={message}>
            <AssistantParts
              message={message}
              blocks={fold.hidden}
              streaming={false}
              showElapsedTime={showElapsedTime}
            />
          </PartMessage>
        </WorkedFor>
      )}
      <PartMessage value={message}>
        <AssistantParts
          message={message}
          blocks={blocks}
          streaming={streaming}
          showElapsedTime={showElapsedTime}
          writingIndex={writingIndex}
        />
      </PartMessage>
      {streaming && parts.length === 0 && (
        <div
          data-slot="activity-thinking"
          className="my-3 flex min-h-7 items-center gap-1.5 text-sm text-receding-foreground first:mt-0 last:mb-0"
        >
          <WorkingDots className="me-0.5" />
          <ShimmerText as="span" text={m.activity_thinking()} />
          {showElapsedTime && <RunningDuration startedAt={message.createdAt} />}
        </div>
      )}
      <SharedFiles message={message} />
      {!streaming && <LatestTurnChanges message={message} />}
      {!streaming && <MessageActions message={message} className="-ml-2" />}
    </article>
  )
}

function SharedFiles({ message }: { message: Message }) {
  return ownParts(message).map(({ part, index }) => {
    if (part.type !== "tool_call") return null
    if (isTooLargeShare(part)) return <TooLargeFileCard key={part.callId} call={part} />
    const file = sharedFileOf(part)
    return (
      file !== null && (
        <FindPartContext key={part.callId} value={index}>
          <SharedFileCard message={message} call={part} file={file} />
        </FindPartContext>
      )
    )
  })
}

function WorkedFor({
  durationMs,
  open,
  onOpenChange,
  children,
}: {
  durationMs: number
  open: boolean
  onOpenChange: ((open: boolean) => void) | undefined
  children?: ReactNode
}) {
  const label = m.message_worked_for({ duration: formatWorkDuration(durationMs) })
  if (onOpenChange === undefined) {
    return (
      <div
        data-slot="worked-for"
        className="mb-2 flex min-h-7 items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
      >
        <span>{label}</span>
      </div>
    )
  }
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="mb-2 flex flex-col">
      <CollapsibleTrigger
        data-slot="worked-for"
        title={open ? m.message_hide_activity() : m.message_show_activity()}
        className="group/trigger -ms-0.5 flex min-h-7 items-center gap-1.5 self-start rounded-md px-0.5 text-xs text-muted-foreground tabular-nums transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>{label}</span>
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 opacity-60 transition-[rotate,opacity] duration-200 ease-out group-hover/trigger:opacity-100 group-focus-visible/trigger:opacity-100 group-data-panel-open/trigger:rotate-90 group-data-panel-open/trigger:opacity-100 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="ms-1.5 mt-1 border-s border-border ps-3.5">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function LatestTurnChanges({ message }: { message: Message }) {
  const { turnChanges } = use(TranscriptContext)
  const latest = use(LastMessageContext) === message.id
  return turnChanges && latest && <TurnChanges threadId={message.threadId} messageId={message.id} />
}

function AssistantParts({
  message,
  blocks,
  streaming,
  showElapsedTime,
  writingIndex,
}: {
  message: Message
  blocks: ReadonlyArray<TranscriptBlock>
  streaming: boolean
  showElapsedTime: boolean
  writingIndex?: number
}) {
  const interactive = useSettings(useThreadEnvironment(message.threadId)).experimental.messageUi
  const { waitingOnUser } = use(TranscriptContext)
  const latest = use(LastMessageContext) === message.id
  return blocks.map((block, position) => {
    const { index } = block
    if (block.type === "activity") {
      return (
        <ActivityGroup
          key={index}
          messageId={message.id}
          parts={block.parts}
          streaming={streaming}
          trailing={position === blocks.length - 1 && writingIndex === undefined}
          waitingOnUser={waitingOnUser && latest}
          startedAt={message.createdAt}
          showElapsedTime={showElapsedTime}
        />
      )
    }
    const { part } = block
    return (
      <FindPartContext key={index} value={index}>
        {part.type === "text" ? (
          <MessageUiScope value={interactive ? { part: `${message.id}:${index}`, threadId: message.threadId } : null}>
            <Markdown text={part.text} streaming={index === writingIndex} quotable />
          </MessageUiScope>
        ) : part.type === "questions" ? (
          <QuestionsPart message={message} part={part} />
        ) : (
          <MessagePartView part={part} />
        )}
      </FindPartContext>
    )
  })
}

function QuestionsPart({ message, part }: { message: Message; part: Extract<MessagePart, { type: "questions" }> }) {
  const lastMessageId = use(LastMessageContext)
  const { providerLabel } = use(TranscriptContext)
  return message.id === lastMessageId ? (
    <PostedQuestionsCard
      messageId={message.id}
      threadId={message.threadId}
      questions={part.questions}
      providerLabel={providerLabel}
    />
  ) : (
    <MessagePartView part={part} />
  )
}

const PROJECT = "\uE000"
const ENVIRONMENT = "\uE001"

interface EmptyThreadProps {
  readonly project: ReactNode | null
  readonly bot?: string | null
  readonly environment: ReactNode
}

export function EmptyThread({ project, bot = null, environment }: EmptyThreadProps) {
  const sentence =
    bot !== null
      ? m.thread_empty_bot_title({ bot })
      : project === null
        ? m.thread_empty_chat_title({ environment: ENVIRONMENT })
        : m.thread_empty_title({ project: PROJECT, environment: ENVIRONMENT })
  return (
    <div className="m-auto flex max-w-xl flex-col items-center px-4 text-center">
      <h2 className="text-2xl font-semibold text-balance">
        {sentence.split(/([\uE000\uE001])/).map((part, index) => (
          <Fragment key={index}>{part === PROJECT ? project : part === ENVIRONMENT ? environment : part}</Fragment>
        ))}
      </h2>
    </div>
  )
}
