import { parseCoordinatorEvent, type WorkerEvent, workerStopState } from "@shared/coordinatorEvents.ts"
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
import { useNow } from "@/hooks/use-now"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { peerMessageLabel, workerStopLabel } from "@/lib/message-preview"
import { openThread } from "@/lib/navigation"
import { relativeTime } from "@/lib/relative-time"
import { useMessages } from "@/stores/messages"
import { useThreads } from "@/stores/threads"

function useDisclosure(revealed: boolean) {
  const [open, setOpen] = useState(revealed)
  const [wasRevealed, setWasRevealed] = useState(revealed)
  if (revealed !== wasRevealed) {
    setWasRevealed(revealed)
    if (revealed) setOpen(true)
  }
  return [open, setOpen] as const
}

const GLYPH = 16
const SHOWN_REPORTS = 3

interface Report {
  readonly key: string
  readonly message: Message
  readonly worker: WorkerEvent | null
}

const reportsIn = (message: Message): readonly Report[] => {
  const event = parseCoordinatorEvent(message.id, messageText(message))
  if (event?.kind !== "workers") return [{ key: message.id, message, worker: null }]
  return event.workers.map((worker) => ({ key: `${message.id}:${worker.threadId}`, message, worker }))
}

export function ThreadReports({
  threadId,
  messageIds,
  revealed,
  renderMessage,
}: {
  threadId: string
  messageIds: readonly string[]
  revealed: boolean
  renderMessage: (message: Message) => ReactNode
}) {
  const theme = useTheme()
  const [opened, setOpened] = useDisclosure(revealed)
  const messages = useMessages(
    useShallow((state) => {
      const history = state.byThread[threadId]
      if (history?.status !== "ready") return []
      return messageIds.flatMap((id) => history.byId[id] ?? [])
    }),
  )
  const reports = messages.flatMap(reportsIn)
  const hidden = opened || reports.length <= SHOWN_REPORTS + 1 ? 0 : reports.length - SHOWN_REPORTS
  return (
    <View testID="thread-reports">
      {hidden > 0 && (
        <Pressable
          testID="earlier-reports"
          accessibilityRole="button"
          onPress={() => startTransition(() => setOpened(true))}
          style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surface }]}
        >
          <Icon name="ChevronDown" size={GLYPH} color={theme.textMuted} />
          <Text style={[styles.meta, { color: theme.textMuted }]}>
            {copy("mobile_chat_earlier_updates", { count: String(hidden) })}
          </Text>
        </Pressable>
      )}
      {reports
        .slice(hidden)
        .map(({ key, message, worker }) =>
          worker === null ? (
            <View key={key}>{renderMessage(message)}</View>
          ) : (
            <ReportRow key={key} worker={worker} at={message.createdAt} />
          ),
        )}
    </View>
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
  return (
    <Pressable
      testID={`thread-report-${worker.threadId}`}
      accessible
      accessibilityRole={thread === undefined ? "text" : "button"}
      accessibilityLabel={[title, ...detail].join(", ")}
      disabled={thread === undefined}
      onPress={() => openThread(worker.threadId)}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surface }]}
    >
      <Icon {...glyph} size={GLYPH} />
      <View style={styles.body}>
        <Text numberOfLines={large ? 2 : 1} style={[styles.title, { color: theme.text }]}>
          {title}
        </Text>
        <Text numberOfLines={2} style={[styles.meta, { color: theme.textMuted }]}>
          {detail.join(" · ")}
        </Text>
      </View>
      {thread !== undefined && <Icon name="ChevronRight" size={14} color={theme.textMuted} />}
    </Pressable>
  )
}

export function PeerMessageRow({
  peer,
  threadId,
  revealed,
}: {
  peer: PeerMessage
  threadId: string
  revealed: boolean
}) {
  const theme = useTheme()
  const [open, setOpen] = useDisclosure(revealed)
  const label = peerMessageLabel(peer)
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
              <MentionText text={peerMessageSummary(peer)} threadId={threadId} />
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
              {copy("bot_event_peer_question", { question: peer.question })}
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
  body: { flex: 1, minWidth: 0 },
  title: { fontSize: 14, lineHeight: 19 },
  meta: { fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
  detail: { gap: 6, paddingStart: GLYPH + 10, paddingBottom: 6 },
  text: { fontSize: 15, lineHeight: 22 },
})
