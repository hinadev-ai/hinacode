import {
  latestReports,
  parseCoordinatorEvent,
  unfinishedStops,
  type WorkerEvent,
  workerStopState,
} from "@shared/coordinatorEvents.ts"
import type { Message } from "@shared/domain.ts"
import { type PeerMessage, peerMessageSummary } from "@shared/peerMessage.ts"
import { rowStatusIndicator } from "@shared/threadStatus.ts"
import { messageText } from "@shared/turns.ts"
import { type ReactNode, startTransition, useState } from "react"
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { useShallow } from "zustand/react/shallow"
import { Icon } from "@/components/icon"
import { MentionText } from "@/components/mention-text"
import { FadeIn, Rotate } from "@/components/motion"
import { ProjectIcon } from "@/components/project-icon"
import { BAR_TEXT_MAX_SCALE, HIT, indicatorGlyph, radius } from "@/constants/theme"
import { useMentionNames } from "@/hooks/use-mention-names"
import { useNow } from "@/hooks/use-now"
import { useTheme } from "@/hooks/use-theme"
import { copy, copyPlural } from "@/lib/copy"
import { plainMentions } from "@/lib/mentions"
import { peerMessageLabel, workerStopLabel } from "@/lib/message-preview"
import { openThread } from "@/lib/navigation"
import { relativeTime } from "@/lib/relative-time"
import { useMessages } from "@/stores/messages"
import { useThreads } from "@/stores/threads"

function useDisclosure(reveal: string | undefined) {
  const [open, setOpen] = useState(reveal !== undefined)
  const [lastReveal, setLastReveal] = useState(reveal)
  if (reveal !== lastReveal) {
    // oxlint-disable-next-line hinacode/no-render-set-state -- opens disclosure when a new reveal target arrives
    setLastReveal(reveal)
    // oxlint-disable-next-line hinacode/no-render-set-state -- opens disclosure when a new reveal target arrives
    if (reveal !== undefined) setOpen(true)
  }
  return [open, setOpen] as const
}

const GLYPH = 16
const LINE_ICON = 14

const stopCounts = {
  waiting: "thread_line_waiting",
  failed: "thread_line_failed",
  interrupted: "thread_line_interrupted",
  limited: "thread_line_limited",
} as const

interface Report {
  readonly message: Message
  readonly workers: readonly WorkerEvent[]
}

const reportOf = (message: Message): Report => {
  const event = parseCoordinatorEvent(message.id, messageText(message))
  return { message, workers: event?.kind === "workers" ? event.workers : [] }
}

export function ThreadReports({
  threadId,
  messageIds,
  reveal,
  renderMessage,
}: {
  threadId: string
  messageIds: readonly string[]
  reveal: string | undefined
  renderMessage: (message: Message) => ReactNode
}) {
  const theme = useTheme()
  const [open, setOpen] = useDisclosure(reveal)
  const messages = useMessages(
    useShallow((state) => {
      const history = state.byThread[threadId]
      if (history?.status !== "ready") return []
      return messageIds.flatMap((id) => history.byId[id] ?? [])
    }),
  )
  const reports = messages.map(reportOf)
  const reportedAt = new Map(
    reports.flatMap(({ message, workers }) => workers.map((worker) => [worker, message.createdAt] as const)),
  )
  const latest = latestReports([...reportedAt.keys()])
  const [only] = latest
  const trouble = unfinishedStops(latest)
    .map(({ stop, count }) => copy(stopCounts[stop], { count: String(count) }))
    .join(" · ")
  return (
    <View testID="thread-reports">
      {reports.map(
        ({ message, workers }) => workers.length === 0 && <View key={message.id}>{renderMessage(message)}</View>,
      )}
      {only !== undefined && latest.length === 1 && <ReportLine worker={only} at={reportedAt.get(only) ?? ""} />}
      {latest.length > 1 && (
        <>
          <Pressable
            testID="reports-toggle"
            accessibilityRole="button"
            aria-expanded={open}
            onPress={() => startTransition(() => setOpen(!open))}
            style={({ pressed }) => [styles.line, pressed && { backgroundColor: theme.surface }]}
          >
            <Icon name="Chat" size={LINE_ICON} color={theme.textMuted} />
            <Text style={[styles.title, { color: theme.textMuted }]}>
              {copyPlural("thread_line_reports", latest.length)}
            </Text>
            {trouble !== "" && (
              <Text numberOfLines={1} style={[styles.meta, styles.shrinks, { color: theme.textMuted }]}>
                {trouble}
              </Text>
            )}
            <Rotate turned={open}>
              <Icon name="ChevronRight" size={LINE_ICON} color={theme.textMuted} />
            </Rotate>
          </Pressable>
          {open && (
            <FadeIn style={styles.reports}>
              {latest.map((worker) => (
                <ReportRow key={worker.threadId} worker={worker} at={reportedAt.get(worker) ?? ""} />
              ))}
            </FadeIn>
          )}
        </>
      )}
    </View>
  )
}

function ReportLine({ worker, at }: { worker: WorkerEvent; at: string }) {
  const theme = useTheme()
  const now = useNow()
  const thread = useThreads((state) => state.byId[worker.threadId])
  const title = thread?.title || worker.title || copy("mobile_home_untitled")
  const words = workerStopLabel(worker)
  const label = [title, words, relativeTime(at, now)].join(", ")
  const testID = `thread-report-${worker.threadId}`
  const content = (
    <>
      <Icon name="Chat" size={LINE_ICON} color={theme.textMuted} />
      <Text numberOfLines={1} style={[styles.title, styles.shrinks, { color: theme.textMuted }]}>
        {title}
      </Text>
      {worker.stop !== "finished" && <Text style={[styles.meta, { color: theme.textMuted }]}>{words}</Text>}
    </>
  )
  if (thread === undefined)
    return (
      <View testID={testID} accessible accessibilityLabel={label} style={styles.line}>
        {content}
      </View>
    )
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => openThread(worker.threadId)}
      style={({ pressed }) => [styles.line, pressed && { backgroundColor: theme.surface }]}
    >
      {content}
    </Pressable>
  )
}

function ReportRow({ worker, at }: { worker: WorkerEvent; at: string }) {
  const theme = useTheme()
  const now = useNow()
  const large = useWindowDimensions().fontScale > BAR_TEXT_MAX_SCALE
  const thread = useThreads((state) => state.byId[worker.threadId])
  const title = thread?.title || worker.title || copy("mobile_home_untitled")
  const state = workerStopState(worker.stop)
  const glyph =
    state in rowStatusIndicator
      ? indicatorGlyph(theme, rowStatusIndicator[state as keyof typeof rowStatusIndicator])
      : ({ name: "CheckCircle", color: theme.textMuted } as const)
  const detail = [workerStopLabel(worker), worker.machine, relativeTime(at, now)].filter((part) => part !== null)
  const label = [title, ...detail].join(", ")
  const testID = `thread-report-${worker.threadId}`
  const content = (
    <>
      <Icon {...glyph} size={GLYPH} />
      <View style={styles.body}>
        <Text numberOfLines={large ? 2 : 1} style={[styles.title, { color: theme.text }]}>
          {title}
        </Text>
        <Text numberOfLines={2} style={[styles.meta, { color: theme.textMuted }]}>
          {detail.join(" · ")}
        </Text>
      </View>
    </>
  )
  if (thread === undefined)
    return (
      <View testID={testID} accessible accessibilityLabel={label} style={styles.row}>
        {content}
      </View>
    )
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => openThread(worker.threadId)}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surface }]}
    >
      {content}
      <Icon name="ChevronRight" size={14} color={theme.textMuted} />
    </Pressable>
  )
}

export function PeerMessageRow({
  peer,
  threadId,
  reveal,
}: {
  peer: PeerMessage
  threadId: string
  reveal: string | undefined
}) {
  const theme = useTheme()
  const [open, setOpen] = useDisclosure(reveal)
  const label = peerMessageLabel(peer)
  const names = useMentionNames(`${peer.question ?? ""}\n${peer.body}`, threadId)
  return (
    <View testID="peer-message">
      <Pressable
        accessibilityRole="button"
        accessibilityHint={copy(open ? "bot_event_hide_detail" : "bot_event_show_detail")}
        aria-expanded={open}
        onPress={() => startTransition(() => setOpen(!open))}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surface }]}
      >
        <ProjectIcon projectId={peer.fromProjectId ?? ""} kind="bot" size={GLYPH} />
        <View style={styles.body}>
          <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>
            {label}
          </Text>
          {!open && (
            <Text numberOfLines={1} style={[styles.meta, { color: theme.textMuted }]}>
              {plainMentions(peerMessageSummary(peer), names)}
            </Text>
          )}
        </View>
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {open && (
        <FadeIn style={styles.detail}>
          {peer.question !== null && (
            <Text style={[styles.meta, { color: theme.textMuted }]}>
              {copy("bot_event_peer_question", { question: plainMentions(peer.question, names) })}
            </Text>
          )}
          <Text selectable style={[styles.text, { color: theme.text }]}>
            <MentionText text={peer.body} threadId={threadId} />
          </Text>
        </FadeIn>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    minHeight: HIT,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
    borderRadius: radius.sm,
  },
  line: { minHeight: HIT, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: radius.sm },
  shrinks: { flexShrink: 1 },
  reports: { paddingStart: LINE_ICON + 8 },
  body: { flex: 1, minWidth: 0 },
  title: { fontSize: 14, lineHeight: 19 },
  meta: { fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
  detail: { gap: 6, paddingStart: GLYPH + 10, paddingBottom: 6 },
  text: { fontSize: 15, lineHeight: 22 },
})
