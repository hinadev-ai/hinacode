import { useAtomValue } from "@effect/atom-react"
import { todosInCall } from "../../shared/todos.ts"
import { TodoRow } from "./TodoActivity.tsx"
import { RiGitPullRequestLine, RiSendToBack } from "react-icons/ri"
import { useShownThreadId } from "../lib/paneThread.ts"
import { createContext, Fragment, type ReactNode, use, useId, useState } from "react"
import { AnimatePresence, m as Motion, type Transition } from "motion/react"
import { toast } from "sonner"
import {
  type AccountProviderId,
  type Compaction,
  createdThreadId,
  outputBlocks,
  type ProviderId,
  toolArgument,
} from "../../shared/agent.ts"
import {
  type Attachment,
  type Message,
  type MessagePart,
  createsThread,
  handsOverVm,
  publishesArtifact,
  rewritesInstructions,
  savesRoutine,
  spawnsSubagent,
  type Thread,
} from "../../shared/domain.ts"
import { ansiSegments } from "../lib/ansi.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { fileInFolder } from "../lib/fileLinks.ts"
import { type FindRevealRequest } from "../lib/find.ts"
import { statusOfCall } from "../../shared/subagents.ts"
import { ownToolName } from "../../shared/toolNames.ts"
import { useOpenSubagent } from "../lib/subagents.ts"
import { sendsToProject } from "../../shared/peerMessage.ts"
import { botProjectsAtom, callPromise } from "../lib/rpc.ts"
import {
  activeActivityState,
  type ActivityPart,
  type ActivitySummaryPhrase,
  countUnfinished,
  describeToolCall,
  formatActivityDuration,
  hasCollapsibleToolDetails,
  type IndexedActivityPart,
  isCollapsibleActivityGroup,
  summarizeActivityPhrases,
  toolOutputImages,
  type SkillLabels as SkillLabelMap,
  skillsUsed,
  toolRowLabel,
  type ToolRowLabel,
} from "../lib/toolCall.ts"
import { observeSharedVisibleAnimation } from "../lib/visibleAnimation.ts"
import { useSecondsNow } from "../lib/useNow.ts"
import { type SteadyActivity, useSteadyActivity } from "../lib/useSteadyActivity.ts"
import { decodeUnicodeEscapes } from "../lib/unicodeEscapes.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { openArtifact } from "../stores/artifacts.ts"
import { useSubagentByCallId } from "../stores/subagents.ts"
import { providerInfo } from "../../shared/providers.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { ArtifactCard } from "./ArtifactCard.tsx"
import { VmHandOverCard } from "./VmHandOverCard.tsx"
import { RoutineCard } from "./RoutineCard.tsx"
import { ActivityImageThumbnail, AttachmentView, formatBytes } from "./AttachmentView.tsx"
import { CopyButton } from "./CopyButton.tsx"
import { FindPartContext, FindPatternContext, Highlighted } from "./FindHighlight.tsx"
import { HighlightedCode } from "./HighlightedCode.tsx"
import { Markdown } from "./Markdown.tsx"
import { PeerMessageRow } from "./PeerMessageRow.tsx"
import { ProviderIcon, providerLabel, SubagentProviderIcon } from "./ProviderIcon.tsx"
import { useThreadRowState } from "./SidebarThreadList.tsx"
import { ThreadGlyph, ThreadPeekLink, ThreadProgress } from "./ThreadPeek.tsx"
import { ShimmerText } from "./ShimmerText.tsx"
import { SubagentStatusIcon } from "./ThreadAgents.tsx"
import { useTranscriptFiles } from "./transcriptFiles.ts"
import { Button } from "./ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx"
import {
  BrainIcon,
  CircleIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  CollapseIcon,
  FileDiffIcon,
  FileTextIcon,
  LayoutIcon,
  GlobeIcon,
  type IconComponent,
  PencilIcon,
  SearchIcon,
  SkillIcon,
  SpinnerIcon,
  TerminalIcon,
  ToolsIcon,
  WarningIcon,
} from "@hinacode/icons"

export function MessagePartView({ part }: { part: MessagePart }) {
  switch (part.type) {
    case "text":
    case "questions":
      return <Markdown text={part.text} />
    case "reasoning":
      return <ReasoningPart text={part.text} />
    case "tool_call":
      return <ToolCallPart part={part} />
    case "file_change":
      return <FileChangePart path={part.path} diff={part.diff} />
    case "attachment":
      return <AttachmentView attachment={part.attachment} />
    case "compaction":
      return <CompactionPart compaction={part.compaction} />
    case "agent_switch":
      return <AgentSwitchPart from={part.from} to={part.to} />
    case "session_import":
      return <SessionImportPart provider={part.provider} history={part.history} />
    case "signed_out":
      return <SignedOutPart message={part.message} loginCommand={part.loginCommand} />
  }
}

const disclosureTrigger =
  "group/trigger flex w-fit max-w-full min-w-0 items-center gap-2 rounded-sm py-0.5 text-left text-sm text-receding-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"

function Chevron() {
  return (
    <ChevronRightIcon
      aria-hidden
      className="size-3.5 shrink-0 opacity-0 transition-[rotate,opacity] group-hover/trigger:opacity-100 group-focus-visible/trigger:opacity-100 group-data-panel-open/trigger:rotate-90 group-data-panel-open/trigger:opacity-100 motion-reduce:transition-none"
    />
  )
}

function ReasoningPart({ text, className = "my-2" }: { text: string; className?: string }) {
  return (
    <Collapsible className={className}>
      <CollapsibleTrigger className={disclosureTrigger}>
        <BrainIcon aria-hidden className="size-4 shrink-0" />
        {m.message_thinking()}
        <Chevron />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 border-l-2 border-border pl-3 text-sm whitespace-pre-wrap text-muted-foreground">
        {text.trim()}
      </CollapsibleContent>
    </Collapsible>
  )
}

const toolIcons: Record<string, IconComponent> = {
  Bash: TerminalIcon,
  Read: FileTextIcon,
  Edit: PencilIcon,
  MultiEdit: PencilIcon,
  Write: PencilIcon,
  NotebookEdit: PencilIcon,
  Glob: SearchIcon,
  Grep: SearchIcon,
  WebFetch: GlobeIcon,
  WebSearch: GlobeIcon,
  TodoWrite: CheckCircleIcon,
  write_todos: CheckCircleIcon,
  update_plan: CheckCircleIcon,
  update_steps: CheckCircleIcon,
  TaskCreate: CheckCircleIcon,
  TaskUpdate: CheckCircleIcon,
  link_pull_request: RiGitPullRequestLine,
  list_thread_pull_requests: RiGitPullRequestLine,
  unlink_pull_request: RiGitPullRequestLine,
  watch_pull_request: RiGitPullRequestLine,
  unwatch_pull_request: RiGitPullRequestLine,
  publish_artifact: LayoutIcon,
  list_artifacts: LayoutIcon,
  read_artifact: LayoutIcon,
  publish_document: FileTextIcon,
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

export function formatOutput(output: unknown): string {
  if (typeof output === "string") return decodeUnicodeEscapes(output)
  const content = outputBlocks(output)
  if (Array.isArray(content)) {
    return content
      .map((block: unknown) => {
        if (field(block, "type") === "image") return m.tool_output_image()
        const text = field(block, "text")
        return typeof text === "string" ? decodeUnicodeEscapes(text) : JSON.stringify(block)
      })
      .join("\n")
  }
  return JSON.stringify(output, null, 2)
}

const runningIcon = <SpinnerIcon aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />

export const SubagentLinks = createContext(true)

export const PartMessage = createContext<Pick<Message, "id" | "threadId">>({ id: "", threadId: "" })

export const SkillLabels = createContext<SkillLabelMap>(new Map())

function ToolCallPart({ part }: { part: Extract<MessagePart, { type: "tool_call" }> }) {
  const linksSubagents = use(SubagentLinks)
  if (linksSubagents && spawnsSubagent(part)) return <SubagentCallPart part={part} />
  if (publishesArtifact(part)) return <ArtifactCallPart part={part} />
  if (createsThread(part)) return <ThreadCallPart part={part} />
  if (sendsToProject(part)) return <PeerCallPart part={part} />
  if (rewritesInstructions(part)) return <InstructionsCallPart />
  if (handsOverVm(part)) return <VmHandOverCallPart part={part} />
  if (savesRoutine(part)) return <RoutineCard call={part} />
  return (
    <div className="my-2">
      <ToolRow call={part} reveal={null} />
    </div>
  )
}

function ToolCallDetails({ call: shipped, summary }: { call: ToolCall; summary: string }) {
  const [call, showFullOutput] = useFullOutput(shipped)
  const todos = todosInCall(call)
  if (todos !== null) {
    return (
      <ul className="flex flex-col gap-1 pl-6">
        {todos.map((todo, index) => (
          <TodoRow key={`${index}-${todo.text}`} todo={todo} />
        ))}
      </ul>
    )
  }
  const fullOutputButton = call.fullOutputBytes !== undefined && (
    <Button variant="link" size="xs" action={showFullOutput} className="-ml-2 font-sans text-muted-foreground">
      {m.tool_output_show_full({ size: formatBytes(call.fullOutputBytes) })}
    </Button>
  )
  if (call.name === "Bash") {
    return <CommandView call={call} command={summary} fullOutputButton={fullOutputButton} />
  }
  return (
    <div className="flex flex-col gap-2">
      {/* oxlint-disable-next-line hinacode/no-json-stringify-in-render -- expanded tool input view */}
      <ToolSection label={m.tool_input()} text={JSON.stringify(call.input, null, 2)} />
      <ToolSection
        label={m.tool_output()}
        text={call.output === undefined ? m.tool_no_output() : formatOutput(call.output)}
        fullOutputButton={fullOutputButton}
      />
    </div>
  )
}

function useFullOutput(shipped: ToolCall) {
  const message = use(PartMessage)
  const [full, setFull] = useState<ToolCall | null>(null)
  const showFullOutput = async () => {
    try {
      const output = await callPromise("threads.toolOutput", {
        threadId: message.threadId,
        messageId: message.id,
        callId: shipped.callId,
      })
      const { fullOutputBytes: _fullOutputBytes, ...call } = shipped
      setFull({ ...call, output })
    } catch (cause) {
      toast.error(m.tool_output_load_failed({ message: errorMessage(cause) }))
    }
  }
  return [full ?? shipped, showFullOutput] as const
}

function SubagentCallPart({ part }: { part: Extract<MessagePart, { type: "tool_call" }> }) {
  const threadId = useShownThreadId() ?? ""
  const provider = useThreads((state) => state.byId[threadId]?.provider)
  const model = useThreads((state) => state.byId[threadId]?.model ?? "")
  const subagent = useSubagentByCallId(threadId, part.callId)
  const open = useOpenSubagent(threadId)
  const { verb, target } = toolRowLabel(part, use(SkillLabels))

  return (
    <button type="button" onClick={() => open(part.callId)} className={`my-2 ${disclosureTrigger}`}>
      {provider ? (
        <SubagentProviderIcon subagent={subagent} thread={{ provider, model }} muted className="text-current" />
      ) : (
        <ToolsIcon aria-hidden className="size-4 shrink-0" />
      )}
      <span className="shrink-0">
        <Highlighted text={verb} />
      </span>
      <span className="min-w-0 truncate" title={target}>
        <Highlighted text={target} />
      </span>
      <SubagentStatusIcon status={subagent?.status ?? statusOfCall[part.status]} className="size-3.5" />
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
    </button>
  )
}

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

function ArtifactCallPart({ part }: { part: ToolCall }) {
  const { threadId } = use(PartMessage)
  const environment = useThreadEnvironment(threadId)
  return (
    <ArtifactCard
      call={part}
      result={part.output === undefined ? null : formatOutput(part.output)}
      environment={environment}
      onOpen={(id) => openArtifact(threadId, id)}
    />
  )
}

function VmHandOverCallPart({ part }: { part: ToolCall }) {
  const { threadId } = use(PartMessage)
  return <VmHandOverCard threadId={threadId} call={part} />
}

const branchRow =
  "relative flex min-h-8 w-full min-w-0 items-center gap-2.5 text-sm before:absolute before:top-0 before:left-[6.5px] before:h-1/2 before:w-px before:bg-foreground/20 has-[+[data-thread-branch]]:before:h-full not-[[data-thread-branch]+*]:mt-1 not-has-[+[data-thread-branch]]:mb-3"
const branchNode = "relative flex size-3.5 shrink-0 items-center justify-center bg-background ring-2 ring-background"

function ThreadCallPart({ part }: { part: ToolCall }) {
  const threadId = part.output === undefined ? null : createdThreadId(formatOutput(part.output))
  const thread = useThreads((state) => (threadId === null ? undefined : state.byId[threadId]))
  if (thread !== undefined) return <ThreadBranch thread={thread} />
  const title = toolArgument(part.input, "title")
  return (
    <div data-thread-branch className={cn(branchRow, "text-muted-foreground")}>
      <span className={branchNode}>
        {part.status === "running" ? runningIcon : <CircleIcon aria-hidden className="size-3.5" />}
      </span>
      <span className="min-w-0 flex-1 truncate">
        <Highlighted text={typeof title === "string" ? title : ""} />
      </span>
    </div>
  )
}

function ThreadBranch({ thread }: { thread: Thread }) {
  const state = useThreadRowState(thread)
  return (
    <div data-thread-branch className={branchRow}>
      <span className={branchNode}>
        <ThreadGlyph state={state} settled={thread.settledAt !== null} />
      </span>
      <ThreadPeekLink
        thread={thread}
        label={m.thread_card_open({ title: thread.title })}
        className="max-w-[60%] min-w-0 shrink-0 truncate rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Highlighted text={thread.title} />
      </ThreadPeekLink>
      <ThreadProgress thread={thread} />
    </div>
  )
}

const textArgument = (input: unknown, name: string) => {
  const value = toolArgument(input, name)
  return typeof value === "string" ? value : ""
}

function PeerCallPart({ part }: { part: ToolCall }) {
  const projectId = textArgument(part.input, "projectId")
  const message = textArgument(part.input, "message")
  const project = useAtomValue(botProjectsAtom).find(({ id }) => id === projectId)
  const name = project?.name ?? m.bot_event_peer_unknown()
  const refused = part.status === "error"
  return (
    <div data-coordinator-event="peer-sent" className="my-2">
      <PeerMessageRow
        projectId={projectId}
        label={refused ? m.bot_event_peer_refused({ project: name }) : m.bot_event_peer_sent({ project: name })}
        body={message}
        note={refused && part.output !== undefined ? formatOutput(part.output) : null}
        noteWraps
      >
        <Highlighted text={message} />
      </PeerMessageRow>
    </div>
  )
}

function InstructionsCallPart() {
  const { threadId } = use(PartMessage)
  return (
    <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      <span className="flex gap-1.5">
        <span>{m.project_instructions_updated()}</span>
        <button
          type="button"
          onClick={() => useUi.getState().showView(threadId, "context", { focus: true })}
          className="rounded-sm text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {m.project_instructions_view()}
        </button>
      </span>
    </div>
  )
}

export function useFindDisclosure(request: FindRevealRequest | null) {
  const id = request?.id ?? null
  const [open, setOpen] = useState(id !== null)
  const [revealedId, setRevealedId] = useState(id)
  if (id !== revealedId) {
    // oxlint-disable-next-line hinacode/no-render-set-state -- expands disclosure when a new find match targets it
    setRevealedId(id)
    // oxlint-disable-next-line hinacode/no-render-set-state -- expands disclosure when a new find match targets it
    if (id !== null) setOpen(true)
  }
  return [open, setOpen] as const
}

const MAX_GROUP_THUMBNAILS = 3

export function WorkingDots({ className }: { className?: string }) {
  return (
    <svg
      ref={observeSharedVisibleAnimation}
      aria-hidden
      viewBox="0 0 14 14"
      fill="currentColor"
      className={cn("size-3.5 shrink-0 text-working", className)}
    >
      <circle cx="4" cy="4" r="1.75" className="animate-working-dot motion-reduce:animate-none" />
      <circle
        cx="10"
        cy="4"
        r="1.75"
        className="animate-working-dot motion-reduce:animate-none"
        style={{ animationDelay: "0.2s" }}
      />
      <circle
        cx="10"
        cy="10"
        r="1.75"
        className="animate-working-dot motion-reduce:animate-none"
        style={{ animationDelay: "0.4s" }}
      />
      <circle
        cx="4"
        cy="10"
        r="1.75"
        className="animate-working-dot motion-reduce:animate-none"
        style={{ animationDelay: "0.6s" }}
      />
    </svg>
  )
}

const SHOW_DURATION_AFTER_MS = 3000

export function RunningDuration({ startedAt }: { startedAt: string }) {
  const now = useSecondsNow()
  const parsed = Date.parse(startedAt)
  if (Number.isNaN(parsed)) return null
  const elapsed = now - parsed
  const label = elapsed < SHOW_DURATION_AFTER_MS ? null : formatActivityDuration(elapsed)
  if (label === null) return null
  return <span className="shrink-0 text-receding-foreground tabular-nums">{label}</span>
}

function SummaryPhrases({ phrases }: { phrases: ReadonlyArray<ActivitySummaryPhrase> }) {
  return (
    <span className="min-w-0 truncate tabular-nums">
      {phrases.map((phrase, position) => (
        <Fragment key={position}>
          {position > 0 && ", "}
          <span>{phrase.prefix}</span>
          {phrase.target !== undefined && (
            <>
              {" "}
              <span className="text-foreground" title={phrase.target}>
                {phrase.target}
              </span>
            </>
          )}
        </Fragment>
      ))}
    </span>
  )
}

function collectGroupImages(parts: ReadonlyArray<IndexedActivityPart>) {
  const seen = new Set<string>()
  const images = []
  for (const { part } of parts) {
    if (part.type !== "tool_call") continue
    for (const image of toolOutputImages(part.output)) {
      if (seen.has(image.id)) continue
      seen.add(image.id)
      images.push(image)
    }
  }
  return images
}

function ActivityGroupThumbnails({ images }: { images: ReadonlyArray<Attachment> }) {
  if (images.length === 0) return null
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {images.slice(0, MAX_GROUP_THUMBNAILS).map((image) => (
        <ActivityImageThumbnail key={image.id} attachment={image} />
      ))}
      {images.length > MAX_GROUP_THUMBNAILS && (
        <span className="text-xs text-muted-foreground tabular-nums">+{images.length - MAX_GROUP_THUMBNAILS}</span>
      )}
    </div>
  )
}

const labelFade: Transition = { duration: 0.15, ease: "easeOut" }

function ActiveActivityLabel({
  activity: { kind, label, startedAt },
  showElapsedTime,
}: {
  activity: SteadyActivity
  showElapsedTime: boolean
}) {
  if (kind === "waiting") return <span className="min-w-0 truncate">{label}</span>
  return (
    <>
      <WorkingDots className="me-0.5" />
      <span className="relative flex min-w-0">
        <AnimatePresence initial={false} mode="popLayout">
          <Motion.span
            key={label}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={labelFade}
            className="flex min-w-0"
          >
            <ShimmerText as="span" text={label} className="min-w-0 truncate" />
          </Motion.span>
        </AnimatePresence>
      </span>
      {showElapsedTime && startedAt !== undefined && <RunningDuration startedAt={startedAt} />}
    </>
  )
}

function FlatActivityLabel({
  item,
  activityParts,
  activity,
  revealHere,
  showElapsedTime,
}: {
  item: IndexedActivityPart
  activityParts: ReadonlyArray<ActivityPart>
  activity: SteadyActivity
  revealHere: FindRevealRequest | null
  showElapsedTime: boolean
}) {
  const skillLabels = use(SkillLabels)
  if (activity.kind !== "done") return <ActiveActivityLabel activity={activity} showElapsedTime={showElapsedTime} />
  if (revealHere !== null && item.part.type === "tool_call") {
    return <RowLabel label={toolRowLabel(item.part, skillLabels)} truncate="wrap-anywhere" />
  }
  if (revealHere !== null && item.part.type === "file_change") {
    return (
      <span className="wrap-anywhere text-foreground">
        <Highlighted text={item.part.path} />
      </span>
    )
  }
  return <SummaryPhrases phrases={summarizeActivityPhrases(activityParts)} />
}

function FlatActivityRow({
  item,
  activityParts,
  activity,
  revealHere,
  showElapsedTime,
  images,
}: {
  item: IndexedActivityPart
  activityParts: ReadonlyArray<ActivityPart>
  activity: SteadyActivity
  revealHere: FindRevealRequest | null
  showElapsedTime: boolean
  images: ReadonlyArray<Attachment>
}) {
  const filePath =
    item.part.type === "tool_call" ? toolFilePath(item.part) : item.part.type === "file_change" ? item.part.path : null
  return (
    <div className="group/file my-3 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 first:mt-0 last:mb-0">
      <div
        data-slot="activity-group"
        className="flex max-w-full min-w-0 items-center gap-1.5 py-0.5 text-sm text-receding-foreground"
      >
        <FindPartContext value={item.index}>
          <FlatActivityLabel
            item={item}
            activityParts={activityParts}
            activity={activity}
            revealHere={revealHere}
            showElapsedTime={showElapsedTime}
          />
        </FindPartContext>
        {filePath !== null && <OpenFileButton path={filePath} />}
      </div>
      <ActivityGroupThumbnails images={images} />
    </div>
  )
}

function ActivityGroupItem({ item, revealHere }: { item: IndexedActivityPart; revealHere: FindRevealRequest | null }) {
  const { part, index } = item
  return (
    <li>
      <FindPartContext value={index}>
        {part.type === "tool_call" ? (
          <ToolRow call={part} reveal={revealHere?.match.partIndex === index ? revealHere : null} />
        ) : part.type === "file_change" ? (
          <FileChangePart path={part.path} diff={part.diff} className="" />
        ) : (
          <ReasoningPart text={part.text} className="" />
        )}
      </FindPartContext>
    </li>
  )
}

export function ActivityGroup({
  messageId,
  parts,
  streaming = false,
  trailing = false,
  waitingOnUser = false,
  startedAt,
  showElapsedTime = true,
}: {
  messageId: string
  parts: ReadonlyArray<IndexedActivityPart>
  streaming?: boolean
  trailing?: boolean
  waitingOnUser?: boolean
  startedAt?: string
  showElapsedTime?: boolean
}) {
  const activityParts = parts.map(({ part }) => part)
  const activity = useSteadyActivity(
    activeActivityState(activityParts, {
      streaming,
      trailing,
      waitingOnUser,
      fallbackStartedAt: startedAt,
    }),
  )
  const { failed, denied } = countUnfinished(activityParts)
  const reveal = useUi((state) => state.findReveal)
  const revealHere =
    reveal !== null &&
    reveal.match.messageId === messageId &&
    parts.some(({ index }) => index === reveal.match.partIndex)
      ? reveal
      : null
  const [open, setOpen] = useFindDisclosure(revealHere)
  const images = collectGroupImages(parts)

  if (!isCollapsibleActivityGroup(activityParts)) {
    return (
      <FlatActivityRow
        item={parts[0]!}
        activityParts={activityParts}
        activity={activity}
        revealHere={revealHere}
        showElapsedTime={showElapsedTime}
        images={images}
      />
    )
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="my-3 first:mt-0 last:mb-0">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <CollapsibleTrigger
          data-slot="activity-group"
          title={open ? m.message_hide_activity() : m.message_show_activity()}
          className="group/trigger flex max-w-full min-w-0 items-center gap-1.5 rounded-sm py-0.5 text-left text-sm text-receding-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {activity.kind !== "done" ? (
            <ActiveActivityLabel activity={activity} showElapsedTime={showElapsedTime} />
          ) : (
            <>
              <SummaryPhrases phrases={summarizeActivityPhrases(activityParts)} />
              {failed > 0 && (
                <span className="flex shrink-0 items-center gap-1 text-destructive tabular-nums">
                  <WarningIcon aria-hidden className="size-3.5" />
                  {m.tool_commands_failed({ count: failed })}
                </span>
              )}
              {denied > 0 && (
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {m.tool_commands_denied({ count: denied })}
                </span>
              )}
            </>
          )}
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 opacity-60 transition-[rotate,opacity] duration-200 ease-out group-hover/trigger:opacity-100 group-focus-visible/trigger:opacity-100 group-data-panel-open/trigger:rotate-90 group-data-panel-open/trigger:opacity-100 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        {!open && <ActivityGroupThumbnails images={images} />}
      </div>
      <CollapsibleContent>
        <ul className="ms-1.5 mt-1.5 flex flex-col gap-1 border-s border-border ps-3.5">
          {parts.map((item) => (
            <ActivityGroupItem
              key={item.part.type === "tool_call" ? item.part.callId : item.index}
              item={item}
              revealHere={revealHere}
            />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

function ToolRow({ call, reveal }: { call: ToolCall; reveal: FindRevealRequest | null }) {
  const truncate = reveal === null ? "truncate" : "wrap-anywhere"
  const { summary } = describeToolCall(call)
  const skills = skillsUsed(call)
  const Icon = skills === null ? (toolIcons[ownToolName(call.name)] ?? ToolsIcon) : SkillIcon
  const images = toolOutputImages(call.output)
  const filePath = toolFilePath(call)
  const label = toolRowLabel(call, use(SkillLabels))
  const rowContent = (
    <>
      <Icon aria-hidden className="size-4 shrink-0" />
      <RowLabel label={label} truncate={truncate} />
      {call.status === "running" && (
        <span className="shrink-0" title={m.tool_status_running()}>
          {runningIcon}
          <span className="sr-only">{m.tool_status_running()}</span>
        </span>
      )}
    </>
  )
  const imageList = images.length > 0 && (
    <ul className="mt-1 mb-2 flex flex-wrap gap-2 pl-6">
      {images.map((image) => (
        <li key={image.id}>
          <AttachmentView attachment={image} />
        </li>
      ))}
    </ul>
  )

  if (!hasCollapsibleToolDetails(call)) {
    return (
      <div>
        <div className="group/file @container flex items-center gap-1">
          <div className="flex max-w-full min-w-0 flex-1 items-center gap-2 py-0.5 text-sm text-receding-foreground">
            {rowContent}
          </div>
          {filePath !== null && <OpenFileButton path={filePath} />}
        </div>
        {imageList}
      </div>
    )
  }

  return (
    <Collapsible>
      <div className="group/file @container flex items-center gap-1">
        <CollapsibleTrigger className={cn(disclosureTrigger, "min-w-0 flex-1")}>
          {rowContent}
          <Chevron />
        </CollapsibleTrigger>
        {call.name === "Bash" && call.status === "running" && <MoveToBackgroundButton callId={call.callId} />}
        {filePath !== null && <OpenFileButton path={filePath} />}
      </div>
      {imageList}
      <CollapsibleContent className="mt-1 mb-2 text-xs">
        <ToolCallDetails call={call} summary={summary} />
      </CollapsibleContent>
    </Collapsible>
  )
}

function MoveToBackgroundButton({ callId }: { callId: string }) {
  const { threadId } = use(PartMessage)
  const provider = useThreads((state) => state.byId[threadId]?.provider)
  if (provider === undefined || !providerInfo[provider].movesCommandsToBackground) return null
  const move = async () => {
    try {
      const moved = await callPromise("backgroundTasks.moveCommand", { threadId, callId })
      if (!moved) toast(m.tool_command_already_finished())
    } catch (cause) {
      toast.error(m.tool_command_move_to_background_failed({ message: errorMessage(cause) }))
    }
  }
  return (
    <Button
      variant="ghost"
      size="xs"
      action={move}
      aria-label={m.tool_command_move_to_background()}
      title={m.tool_command_move_to_background()}
      className="shrink-0 reveal-when-slow rounded-full border-border font-normal text-muted-foreground"
    >
      <RiSendToBack aria-hidden />
      <span className="@max-sm:hidden">{m.tool_command_move_to_background()}</span>
    </Button>
  )
}

function RowLabel({ label, truncate }: { label: ToolRowLabel; truncate: string }) {
  const { verb, target, code, failure, denied } = label
  return (
    <>
      <span className={cn("min-w-0", target !== "" && "max-w-3/4 shrink-0", truncate)} title={verb}>
        <Highlighted text={verb} />
      </span>
      {target !== "" && (
        <span className={cn("min-w-0", code && "font-mono", truncate)} title={target}>
          <Highlighted text={target} />
        </span>
      )}
      {failure !== null && (
        <span className="shrink-0 text-destructive">
          <Highlighted text={failure} />
        </span>
      )}
      {denied !== null && (
        <span className="shrink-0 text-muted-foreground">
          <Highlighted text={denied} />
        </span>
      )}
    </>
  )
}

function CommandView({
  call,
  command,
  fullOutputButton,
}: {
  call: ToolCall
  command: string
  fullOutputButton: ReactNode
}) {
  const output = call.output === undefined ? "" : formatOutput(call.output).replace(/\n$/, "")
  return (
    <div className="rounded-md bg-muted/50 p-2 font-mono">
      <section>
        <h4 className="sr-only">{m.tool_command()}</h4>
        <pre className="wrap-anywhere whitespace-pre-wrap">
          <ShellCode code={command} />
        </pre>
      </section>
      {(output !== "" || call.status !== "running") && (
        <section className="mt-2">
          <h4 className="sr-only">{m.tool_output()}</h4>
          {fullOutputButton}
          <pre className="ansi-output wrap-anywhere whitespace-pre-wrap text-muted-foreground">
            {output === "" ? m.tool_no_output() : <AnsiText text={output} />}
          </pre>
        </section>
      )}
    </div>
  )
}

function AnsiText({ text }: { text: string }) {
  return ansiSegments(text).map((segment, index) => (
    <span key={index} style={segment.style}>
      {segment.text}
    </span>
  ))
}

function ShellCode({ code }: { code: string }) {
  return (
    <FindPatternContext value={null}>
      <HighlightedCode code={code} language="shellscript" />
    </FindPatternContext>
  )
}

function ToolSection({ label, text, fullOutputButton }: { label: string; text: string; fullOutputButton?: ReactNode }) {
  return (
    <section>
      <h4 className="mb-1 font-medium text-muted-foreground">{label}</h4>
      {fullOutputButton}
      <pre className="rounded-md bg-muted/50 p-2 font-mono wrap-anywhere whitespace-pre-wrap">{text}</pre>
    </section>
  )
}

function OpenFileButton({ path }: { path: string }) {
  const files = useTranscriptFiles()
  const inFolder = files === null ? null : fileInFolder(path, files.folder)
  if (files === null || inFolder === null) return null
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={m.diff_open_file({ path: inFolder })}
      title={m.diff_open_file({ path: inFolder })}
      onClick={() => files.open({ path: inFolder, line: null })}
      className="shrink-0 text-receding-foreground opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100"
    >
      <FileTextIcon aria-hidden />
    </Button>
  )
}

const toolFilePath = (call: ToolCall) => {
  const path: unknown =
    typeof call.input === "object" && call.input !== null ? Reflect.get(call.input, "file_path") : null
  return typeof path === "string" ? path : null
}

function FileChangePart({ path, diff, className = "my-2" }: { path: string; diff: string; className?: string }) {
  const row = (
    <>
      <FileDiffIcon aria-hidden className="size-4 shrink-0" />
      <span className="shrink-0">{m.file_change_label()}</span>
      <span className="min-w-0 truncate" title={path}>
        <Highlighted text={path} />
      </span>
    </>
  )
  if (diff === "")
    return (
      <div className={cn("group/file flex items-center gap-2 py-0.5 text-sm text-receding-foreground", className)}>
        {row}
        <OpenFileButton path={path} />
      </div>
    )
  return (
    <Collapsible className={className}>
      <div className="group/file flex items-center gap-1">
        <CollapsibleTrigger className={disclosureTrigger}>
          {row}
          <Chevron />
        </CollapsibleTrigger>
        <OpenFileButton path={path} />
      </div>
      <CollapsibleContent className="mt-1">
        <pre className="max-h-80 scrollbar-gutter-stable overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs">
          {diff}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  )
}

const formatTokens = (tokens: number) => new Intl.NumberFormat(getLocale(), { notation: "compact" }).format(tokens)

function CompactionPart({ compaction }: { compaction: Compaction }) {
  return (
    <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <CompactionLabel compaction={compaction} />
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  )
}

function SessionImportPart({
  provider,
  history,
}: {
  provider: AccountProviderId
  history: "replayed" | "unavailable"
}) {
  const agent = providerLabel[provider]()
  return (
    <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="flex max-w-[80%] items-center gap-1.5 text-center">
        <ProviderIcon provider={provider} />
        {history === "replayed" ? m.session_imported({ agent }) : m.session_imported_unavailable({ agent })}
      </span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  )
}

export function LowMemoryNotice({ availableBytes }: { availableBytes: number }) {
  const free = new Intl.NumberFormat(getLocale(), {
    style: "unit",
    unit: "gigabyte",
    maximumFractionDigits: 1,
  }).format(availableBytes / 1024 ** 3)
  return (
    <p className="flex items-center gap-2 rounded-lg border border-attention/30 bg-attention/10 px-3 py-2 text-sm text-attention">
      <WarningIcon aria-hidden className="size-4 shrink-0" />
      {m.thread_low_memory({ free })}
    </p>
  )
}

function AgentSwitchPart({ from, to }: { from: ProviderId; to: ProviderId }) {
  return (
    <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="flex items-center gap-1.5">
        <ProviderIcon provider={to} />
        {m.agent_switched({ from: providerLabel[from](), to: providerLabel[to]() })}
      </span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  )
}

function SignedOutPart({ message, loginCommand }: { message: string; loginCommand: string | undefined }) {
  const titleId = useId()
  return (
    <section
      aria-labelledby={titleId}
      className="my-2 flex flex-col gap-2 rounded-lg border border-attention/30 bg-attention/10 p-3"
    >
      <h3 id={titleId} className="flex items-center gap-2 text-sm font-semibold text-attention">
        <WarningIcon aria-hidden className="size-4 shrink-0" />
        {m.message_signed_out_title()}
      </h3>
      <p className="text-sm wrap-break-word text-muted-foreground">{message}</p>
      {loginCommand === undefined ? (
        <p className="text-sm">{m.message_signed_out_docs_hint()}</p>
      ) : (
        <>
          <p className="text-sm">{m.message_signed_out_hint()}</p>
          <div className="flex min-w-0 items-center gap-1 rounded-md bg-muted py-1 ps-3 pe-1">
            <code className="min-w-0 flex-1 font-mono text-xs wrap-anywhere select-all">{loginCommand}</code>
            <CopyButton value={loginCommand} label={m.message_copy_login_command()} />
          </div>
        </>
      )}
    </section>
  )
}

function CompactionLabel({ compaction }: { compaction: Compaction }) {
  switch (compaction.status) {
    case "running":
      return (
        <span className="flex items-center gap-1.5">
          {runningIcon}
          {m.compaction_running()}
        </span>
      )
    case "done":
      return (
        <span className="flex items-center gap-1.5">
          <CollapseIcon aria-hidden className="size-3.5 shrink-0" />
          {compaction.trigger === "auto" ? m.compaction_done_auto() : m.compaction_done()}
          {compaction.preTokens !== null && compaction.postTokens !== null && (
            <span className="tabular-nums">
              {m.compaction_tokens({
                before: formatTokens(compaction.preTokens),
                after: formatTokens(compaction.postTokens),
              })}
            </span>
          )}
        </span>
      )
    case "failed":
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <WarningIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
          {m.compaction_failed()}
          {compaction.message !== null && <span className="min-w-0">{compaction.message}</span>}
        </span>
      )
  }
}
