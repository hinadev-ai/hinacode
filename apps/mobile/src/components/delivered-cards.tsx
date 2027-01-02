import { ownParts } from "@shared/activityFold.ts"
import { outputText, type SharedFile, sharedFileIn, textArgument } from "@shared/agent.ts"
import { type Message, type MessagePart, publishesArtifact, sharesFile } from "@shared/domain.ts"
import { shownVersions } from "@shared/publishedVersions.ts"
import { router } from "expo-router"
import { StyleSheet, Text, View } from "react-native"
import { ArtifactCard } from "@/components/artifact-card"
import { formatBytes } from "@/components/attachment-view"
import { Icon } from "@/components/icon"
import { PressableScale } from "@/components/motion"
import { radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { entryIcon } from "@/lib/file-kinds"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const SUBAGENT_REPLY = "subagent:"

export const subagentReplyId = (callId: string) => `${SUBAGENT_REPLY}${callId}`

// FIXME: a shared file is read by its stored message, and a subagent's reply is put together on the phone.
const sharedFileOf = (message: Message, part: ToolCall) =>
  !message.id.startsWith(SUBAGENT_REPLY) && sharesFile(part) && part.output !== undefined
    ? sharedFileIn(outputText(part.output))
    : null

export const isDelivered = (message: Message, part: MessagePart) =>
  part.type === "tool_call" && (publishesArtifact(part) || sharedFileOf(message, part) !== null)

export function DeliveredCards({ message }: { message: Message }) {
  const parts = ownParts(message).map(({ part }) => part)
  const versions = shownVersions(parts)
  return parts.map((part) => {
    if (part.type !== "tool_call") return null
    const result = versions.get(part)
    if (result !== undefined)
      return <ArtifactCard key={part.callId} part={{ ...part, output: result ?? undefined }} threadId={message.threadId} />
    const file = sharedFileOf(message, part)
    return file === null ? null : <SharedFileCard key={part.callId} message={message} call={part} file={file} />
  })
}

function SharedFileCard({ message, call, file }: { message: Message; call: ToolCall; file: SharedFile }) {
  const theme = useTheme()
  const title = textArgument(call.input, "name") ?? file.name
  const size = formatBytes(file.bytes)
  return (
    <PressableScale
      testID="shared-file-card"
      accessibilityRole="button"
      accessibilityLabel={`${copy("mobile_chat_open_image", { name: title })}, ${size}`}
      onPress={() =>
        router.push({
          pathname: "/thread/[id]/attachment",
          params: {
            id: message.threadId,
            message: message.id,
            call: call.callId,
            name: file.name,
            bytes: String(file.bytes),
          },
        })
      }
      style={[styles.card, { backgroundColor: theme.surface }]}
    >
      <View style={[styles.icon, { backgroundColor: theme.surfaceStrong }]}>
        <Icon name={entryIcon(file.name, "file")} size={20} color={theme.textMuted} />
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>
          {title}
        </Text>
        <Text style={[styles.size, { color: theme.textMuted }]}>{size}</Text>
      </View>
      <Icon name="ChevronRight" size={16} color={theme.textMuted} />
    </PressableScale>
  )
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderRadius: radius.lg,
    padding: 10,
    paddingEnd: 14,
    marginVertical: 2,
  },
  icon: { width: 44, height: 44, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  size: { fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
})
