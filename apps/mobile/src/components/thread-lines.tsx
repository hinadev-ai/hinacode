import { useAtomValue } from "@effect/atom-react"
import { ownParts } from "@shared/activityFold.ts"
import { isThreadBusy, type Message, type Thread, type ThreadTodo } from "@shared/domain.ts"
import { forwardedRuns, isProjectMessageId } from "@shared/projectMessage.ts"
import { type ThreadContact, threadContacts } from "@shared/threadContacts.ts"
import { stepProgress } from "@shared/threadSteps.ts"
import { AsyncResult } from "effect/reactivity"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { LiveDot } from "@/components/motion"
import { HIT, radius } from "@/constants/theme"
import { useThreadServer } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy, copyPlural } from "@/lib/copy"
import { openThread } from "@/lib/navigation"
import { threadSteps } from "@/lib/thread-reads"
import { useMessages } from "@/stores/messages"
import { useThreads } from "@/stores/threads"

const DOT = 6
const noSteps: readonly ThreadTodo[] = []

const isNamed = ({ threadId, starting }: ThreadContact) => threadId !== null || starting

export const contactsIn = (message: Message) => threadContacts(ownParts(message)).filter(isNamed)

export function ContactedThreads({ message }: { message: Message }) {
  const contacts = contactsIn(message)
  if (contacts.length === 0) return null
  return (
    <View testID="thread-lines">
      {contacts.map((contact) =>
        contact.threadId === null ? (
          <StartingLine key={contact.partIndex} title={contact.title} />
        ) : (
          <ContactLine key={contact.partIndex} threadId={contact.threadId} title={contact.title} />
        ),
      )}
    </View>
  )
}

function StartingLine({ title }: { title: string | null }) {
  const theme = useTheme()
  return (
    <View accessible style={styles.line}>
      <Icon name="Chat" size={14} color={theme.textMuted} />
      <Text numberOfLines={1} style={[styles.title, { color: theme.textMuted }]}>
        {title ?? copy("mobile_home_untitled")}
      </Text>
      <Text style={[styles.note, { color: theme.textMuted }]}>{copy("thread_line_starting")}</Text>
    </View>
  )
}

function ContactLine({ threadId, title }: { threadId: string; title: string | null }) {
  const theme = useTheme()
  const thread = useThreads((state) => state.byId[threadId])
  if (thread !== undefined) return <KnownThreadLine thread={thread} title={thread.title || title} />
  return (
    <View accessible style={styles.line}>
      <Icon name="Chat" size={14} color={theme.textMuted} />
      <Text numberOfLines={1} style={[styles.title, { color: theme.textMuted }]}>
        {title ?? copy("thread_line_unavailable")}
      </Text>
    </View>
  )
}

function KnownThreadLine({ thread, title }: { thread: Thread; title: string | null }) {
  const theme = useTheme()
  const server = useThreadServer(thread.id)?.id ?? null
  const steps = AsyncResult.getOrElse(useAtomValue(threadSteps(thread.id, server)), () => noSteps)
  const name = title ?? copy("mobile_home_untitled")
  const { done } = stepProgress(steps)
  const progress = copy("project_threads_progress", { done: String(done), total: String(steps.length) })
  return (
    <Pressable
      testID={`thread-line-${thread.id}`}
      accessibilityRole="button"
      accessibilityLabel={copy("thread_card_open", { title: name })}
      accessibilityValue={steps.length === 0 ? undefined : { text: progress }}
      onPress={() => openThread(thread.id)}
      style={({ pressed }) => [styles.line, pressed && { backgroundColor: theme.surface }]}
    >
      <Icon name="Chat" size={14} color={theme.textMuted} />
      <Text numberOfLines={1} style={[styles.title, { color: theme.textMuted }]}>
        {name}
      </Text>
      <StepDots steps={steps} live={isThreadBusy(thread.status)} />
    </Pressable>
  )
}

function StepDots({ steps, live }: { steps: readonly ThreadTodo[]; live: boolean }) {
  const theme = useTheme()
  const { dots, solid } = stepProgress(steps)
  return (
    <View testID="step-dots" style={styles.dots}>
      {Array.from({ length: dots }, (_, index) =>
        live && index === solid ? (
          <LiveDot key={index} color={theme.running} size={DOT} />
        ) : (
          <View key={index} style={[styles.dot, { backgroundColor: index < solid ? theme.text : theme.surfaceStrong }]} />
        ),
      )}
    </View>
  )
}

export function ForwardedLine({ message: { id, threadId } }: { message: Message }) {
  const theme = useTheme()
  const count = useMessages((state) => {
    const history = state.byThread[threadId]
    if (!isProjectMessageId(id) || history?.status !== "ready") return undefined
    return forwardedRuns(history.messages).get(id)
  })
  if (count === undefined) return null
  return (
    <Text testID="forwarded-line" style={[styles.note, styles.forwarded, { color: theme.textMuted }]}>
      {copyPlural("thread_line_forwarded", count)}
    </Text>
  )
}

const styles = StyleSheet.create({
  line: { minHeight: HIT, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: radius.sm },
  title: { flexShrink: 1, fontSize: 14, lineHeight: 19 },
  note: { fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
  dots: { flexDirection: "row", alignItems: "center", gap: 4, marginStart: 2 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  forwarded: { textAlign: "right", paddingEnd: 4 },
})
