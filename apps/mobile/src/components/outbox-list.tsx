import { mayHaveArrived, needsChoice, type OutboxMessage } from "@shared/outbox.ts"
import { checkoutRef, type Thread } from "@shared/domain.ts"
import { ScrollView, StyleSheet, Text, View } from "react-native"
import { Icon, type IconName } from "@/components/icon"
import { PressableScale } from "@/components/motion"
import { useAction } from "@/components/request-cards"
import { HIT, radius } from "@/constants/theme"
import { serverName } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { useConnection } from "@/lib/connection"
import { useMentionNames } from "@/hooks/use-mention-names"
import { draftOf } from "@/lib/attach-files"
import { copy } from "@/lib/copy"
import { deleteDraftFiles, keepsDraftFiles } from "@/lib/draft-file-store"
import { plainMentions } from "@/lib/mentions"
import { flushDocumentStorage } from "@/lib/storage"
import { useBanner } from "@/stores/banner"
import { useDrafts } from "@/stores/drafts"
import { outbox, serverOf, useOutbox } from "@/stores/outbox"

const ACTION_SIZE = 32
const ACTION_SLOP = (HIT - ACTION_SIZE) / 2
const MAX_HEIGHT = 220

const summaryOf = ({ text, attachments, files }: OutboxMessage) =>
  text.trim() || copy("mobile_chat_queue_attachments", { count: String(attachments.length + files.length) })

const problemOf = ({ status }: OutboxMessage) => {
  if (status.type !== "failed") return copy("outbox_maybe_sent")
  return status.reason === "refused"
    ? copy("outbox_refused", { message: status.message })
    : copy(`outbox_${status.reason}`)
}

const retryLabel = ({ status }: OutboxMessage) =>
  copy(status.type === "failed" && status.reason === "refused" ? "outbox_retry" : "outbox_send_anyway")

async function take(id: string, editing = false) {
  const message = await outbox.take(id)
  if (message === null) return null
  const notices = [
    ...(mayHaveArrived(message) ? [copy("outbox_may_have_arrived")] : []),
    ...(editing && !keepsDraftFiles && message.files.length > 0 ? [copy("outbox_files_unsaved")] : []),
  ]
  const [title, body = summaryOf(message)] = notices
  if (title !== undefined) useBanner.getState().show({ kind: "failed", title, body })
  return message
}

async function edit(shown: OutboxMessage) {
  const { id, threadId } = shown
  const drafts = useDrafts.getState()
  if ((drafts.byThreadId[threadId] ?? "").trim() !== "" || drafts.files[threadId] !== undefined)
    throw new Error(copy("outbox_edit_blocked"))
  const files = await draftOf(shown)
  const message = await take(id, true)
  if (message === null) return deleteDraftFiles(files)
  const { text, workspace } = message
  drafts.restore(threadId, { text, files })
  flushDocumentStorage()
  if (workspace !== null)
    drafts.setWorkspace(threadId, { mode: workspace.mode, ref: checkoutRef(workspace.target) })
}

export function OutboxList({ thread }: { thread: Thread }) {
  const theme = useTheme()
  const all = useOutbox((state) => state.messages)
  const servers = useConnection((state) => state.servers)
  const messages = all.filter(({ threadId }) => threadId === thread.id)
  const [first] = messages
  if (first === undefined) return null
  const server = serverOf(servers, first.machine)
  const connected = server?.status === "connected"
  const stuck = messages.some(needsChoice)
  const waiting = connected
    ? copy("outbox_sending")
    : copy("outbox_waiting", { name: server === undefined ? first.machine : serverName(server) })
  return (
    <View
      testID="outbox"
      accessibilityLabel={copy("outbox_label")}
      style={[styles.card, { borderColor: theme.border, backgroundColor: theme.card }]}
    >
      <ScrollView style={styles.rows} contentContainerStyle={styles.rowList}>
        {messages.map((message) => (
          <OutboxRow
            key={message.id}
            message={message}
            thread={thread}
            first={message === first}
            note={stuck ? copy("outbox_blocked") : waiting}
          />
        ))}
      </ScrollView>
    </View>
  )
}

function OutboxRow({ message, thread, first, note }: { message: OutboxMessage; thread: Thread; first: boolean; note: string }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const sending = useOutbox((state) => state.sending.has(message.id))
  const problem = needsChoice(message) && !sending ? problemOf(message) : null
  const summary = plainMentions(summaryOf(message), useMentionNames(message.text))
  const action = (icon: IconName, label: string, work: () => Promise<unknown>) => (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${summary}`}
      disabled={busy}
      hitSlop={{ top: ACTION_SLOP, bottom: ACTION_SLOP }}
      onPress={() => void run(work)}
      style={styles.action}
    >
      <Icon name={icon} size={16} color={theme.textMuted} />
    </PressableScale>
  )
  return (
    <View style={styles.row}>
      <View style={styles.text}>
        <Text numberOfLines={2} style={[styles.summary, { color: theme.text }]}>
          {summary}
        </Text>
        <Text
          numberOfLines={3}
          accessibilityRole={error !== null || problem !== null ? "alert" : undefined}
          style={[styles.note, { color: error !== null || problem !== null ? theme.danger : theme.textMuted }]}
        >
          {error ?? problem ?? note}
        </Text>
      </View>
      {problem !== null && first && action("Refresh", retryLabel(message), () => outbox.retry(message.id, thread))}
      {!sending && (
        <>
          {action("Pencil", copy("outbox_edit"), () => edit(message))}
          {action("Close", copy("outbox_remove"), () => take(message.id))}
        </>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingVertical: 8,
    paddingStart: 12,
    paddingEnd: 6,
  },
  rows: { flexGrow: 0, maxHeight: MAX_HEIGHT },
  rowList: { gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  text: { flex: 1, gap: 2 },
  summary: { fontSize: 14, lineHeight: 19 },
  note: { fontSize: 12, lineHeight: 16 },
  action: { width: ACTION_SIZE, height: ACTION_SIZE, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
})
