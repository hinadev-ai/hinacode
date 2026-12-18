import type { Message, Thread } from "@shared/domain.ts"
import { useEffect, useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { GroupedCard } from "@/components/grouped-card"
import { SearchField } from "@/components/search-field"
import { Sheet } from "@/components/sheet"
import { ProviderMark } from "@/components/ui"
import { radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy, locale } from "@/lib/copy"
import { useMessages } from "@/stores/messages"

const AVATAR_SIZE = 32

const sentAt = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })

const textOf = (message: Message) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim()

const plainText = (markdown: string) =>
  markdown
    .replace(/```\S*/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*`~]|(?<!\w)_|_(?!\w)/g, "")
    .replace(/\s+/g, " ")
    .trim()

export function ConversationOutline({
  thread,
  open,
  onClose,
  onSelect,
}: {
  thread: Thread
  open: boolean
  onClose: () => void
  onSelect: (messageId: string) => void
}) {
  if (!open) return null
  return <ConversationOutlineSheet thread={thread} onClose={onClose} onSelect={onSelect} />
}

function ConversationOutlineSheet({
  thread,
  onClose,
  onSelect,
}: {
  thread: Thread
  onClose: () => void
  onSelect: (messageId: string) => void
}) {
  const theme = useTheme()
  const history = useMessages((state) => state.byThread[thread.id])
  useEffect(() => {
    useMessages.getState().flush(thread.id)
  }, [thread.id])
  const [query, setQuery] = useState("")
  const needle = query.trim().toLowerCase()
  const agent = copy(`mobile_provider_${thread.provider}`)
  const rows = (history?.status === "ready" ? history.messages : []).flatMap((message) => {
    const text = textOf(message)
    if (text === "" || !text.toLowerCase().includes(needle)) return []
    return [{ message, text: plainText(text), sender: message.role === "user" ? copy("mobile_chat_you") : agent }]
  })
  const close = () => {
    setQuery("")
    onClose()
  }

  return (
    <Sheet
      title={copy("mobile_chat_outline")}
      open
      onClose={close}
      header={
        <SearchField
          testID="outline-search"
          value={query}
          onChange={setQuery}
          placeholder={copy("mobile_chat_outline_search")}
          clearLabel={copy("mobile_search_clear")}
        />
      }
    >
      {rows.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textMuted }]}>
          {copy(needle === "" ? "mobile_chat_empty" : "mobile_chat_outline_empty")}
        </Text>
      ) : (
        <GroupedCard inset={16 + AVATAR_SIZE + 12}>
          {rows.map(({ message, text, sender }) => {
            const time = sentAt.format(new Date(message.createdAt))
            return (
              <Pressable
                key={message.id}
                testID={`outline-${message.id}`}
                accessibilityRole="button"
                accessibilityLabel={[sender, text, time].join(", ")}
                onPress={() => {
                  close()
                  onSelect(message.id)
                }}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.sheetRaised }]}
              >
                <View style={[styles.avatar, { backgroundColor: theme.surface }]}>
                  {message.role === "user" ? (
                    <Text style={[styles.initial, { color: theme.textResting }]}>{copy("mobile_chat_you").at(0)}</Text>
                  ) : (
                    <ProviderMark provider={thread.provider} size={16} />
                  )}
                </View>
                <View style={styles.body}>
                  <Text numberOfLines={1} style={[styles.meta, { color: theme.textMuted }]}>
                    {sender}
                  </Text>
                  <Text numberOfLines={2} style={[styles.text, { color: theme.text }]}>
                    {text}
                  </Text>
                  <Text numberOfLines={1} style={[styles.meta, styles.time, { color: theme.textMuted }]}>
                    {time}
                  </Text>
                </View>
              </Pressable>
            )
          })}
        </GroupedCard>
      )}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  initial: { fontSize: 14, fontWeight: "600" },
  body: { flex: 1, minWidth: 0, gap: 2 },
  meta: { fontSize: 13, lineHeight: 18 },
  time: { fontVariant: ["tabular-nums"] },
  text: { fontSize: 15, lineHeight: 21 },
  empty: { textAlign: "center", padding: 24, fontSize: 15 },
})
