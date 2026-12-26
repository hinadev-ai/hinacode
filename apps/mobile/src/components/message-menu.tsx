import { isThreadBusy, type Message, type RewindFilesMode } from "@shared/domain.ts"
import { messageText, rewindModes, titleOf } from "@shared/turns.ts"
import { setStringAsync } from "expo-clipboard"
import { AccessibilityInfo } from "react-native"
import { GroupedCard } from "@/components/grouped-card"
import { useAction } from "@/components/request-cards"
import { ActionRow, Sheet } from "@/components/sheet"
import { Notice } from "@/components/ui"
import { useThreadConnection } from "@/hooks/use-server"
import { useMentionNames } from "@/hooks/use-mention-names"
import { useTheme } from "@/hooks/use-theme"
import { call } from "@/lib/connection"
import { copy, copyPlural } from "@/lib/copy"
import { notifySuccess } from "@/lib/haptics"
import { plainMentions } from "@/lib/mentions"
import { refreshChanges } from "@/lib/thread-changes"
import { useDrafts } from "@/stores/drafts"
import { useThreads } from "@/stores/threads"

const ERROR_LINES = 6

export function MessageMenu({ message, open, onClose }: { message: Message; open: boolean; onClose: () => void }) {
  const theme = useTheme()
  const status = useThreads((state) => state.byId[message.threadId]?.status)
  const isBot = useThreads((state) => {
    const projectId = state.byId[message.threadId]?.projectId
    return state.projects.some((project) => project.id === projectId && project.kind === "bot")
  })
  const modes = status === undefined ? [] : rewindModes(message, status, isBot)
  const restores = modes.includes("restore")
  const text = messageText(message)
  const names = useMentionNames(text)
  const { busy, error, run } = useAction()
  const connected = useThreadConnection(message.threadId) === "connected"
  const blocked = busy || !connected || isThreadBusy(status ?? "idle")

  const copyText = async () => {
    await setStringAsync(text)
    notifySuccess()
    onClose()
  }

  const rewind = (files: RewindFilesMode) =>
    void run(async () => {
      const result = await call("threads.rewind", { threadId: message.threadId, messageId: message.id, files })
      useThreads.getState().upsert(result.thread)
      refreshChanges(message.threadId)
      if (result.restoredPrompt !== "") useDrafts.getState().setText(message.threadId, result.restoredPrompt)
      notifySuccess()
      if (files === "restore" && result.restoredFiles.length > 0) {
        AccessibilityInfo.announceForAccessibility(
          copyPlural("message_rewind_restored", result.restoredFiles.length),
        )
      }
      onClose()
    })

  return (
    <Sheet title={plainMentions(titleOf(message) ?? copy("mobile_chat_you"), names)} open={open} onClose={onClose} fit>
      <GroupedCard inset={16}>
        {text !== "" && (
          <ActionRow
            testID="message-copy"
            label={copy("mobile_copy_action")}
            icon="Copy"
            onPress={() => void copyText()}
          />
        )}
        {modes.length > 0 && (
          <ActionRow
            testID="message-rewind-chat"
            label={copy("message_rewind_chat_only")}
            hint={restores ? copy("rewind_keep_files") : undefined}
            icon="Chat"
            disabled={blocked}
            onPress={() => rewind("keep")}
          />
        )}
        {restores && (
          <ActionRow
            testID="message-rewind-files"
            label={copy("message_rewind_chat_and_files")}
            hint={copy("rewind_file_warning")}
            icon="Undo"
            color={theme.danger}
            disabled={blocked}
            onPress={() => rewind("restore")}
          />
        )}
      </GroupedCard>
      {error !== null && (
        <Notice tone="danger" text={copy("message_rewind_failed", { message: error })} numberOfLines={ERROR_LINES} />
      )}
    </Sheet>
  )
}
