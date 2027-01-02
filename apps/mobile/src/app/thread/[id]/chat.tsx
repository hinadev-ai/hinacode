import { router, useLocalSearchParams, useNavigation } from "expo-router"
import { useState } from "react"
import { StyleSheet, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Chat } from "@/components/chat"
import { Loading } from "@/components/files"
import { isIOS } from "@/components/glass"
import { EmptyState, IconButton } from "@/components/ui"
import { useKeyboard } from "@/hooks/use-keyboard"
import { useRemovedWhenCovered } from "@/hooks/use-removed-when-covered"
import { useReturnToThread } from "@/hooks/use-return-to-thread"
import { useSeenThread } from "@/hooks/use-seen-thread"
import { useTheme } from "@/hooks/use-theme"
import { useThreadTitle } from "@/hooks/use-thread-title"
import { copy } from "@/lib/copy"
import { openThread } from "@/lib/navigation"
import { chatOpenBelow } from "@/lib/thread-stack"
import { useThreads } from "@/stores/threads"

const GRABBER_ROOM = 12

export default function ThreadSheet() {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboard()
  const { id } = useLocalSearchParams<{ id: string }>()
  const thread = useThreads((state) => state.byId[id])
  const loaded = useThreads((state) => state.status === "ready")
  const title = useThreadTitle(thread, copy("mobile_home_untitled"))
  const returnToThread = useReturnToThread()
  const navigation = useNavigation()
  const inProject = useThreads((state) =>
    state.projects.some(({ id: projectId, kind }) => projectId === thread?.projectId && kind === "bot"),
  )
  const [announcedBelow] = useState(() => chatOpenBelow(navigation.getState()?.routes ?? [], id, inProject))
  useRemovedWhenCovered()
  useSeenThread(id)

  const openFullScreen = () => {
    if (!returnToThread(id, "chat")) openThread(id)
  }

  return (
    <View
      style={[
        styles.sheet,
        {
          backgroundColor: theme.background,
          paddingTop: isIOS ? GRABBER_ROOM : insets.top,
          paddingBottom: keyboard?.height ?? insets.bottom,
        },
      ]}
    >
      <View style={styles.header}>
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.text }]}>
          {title}
        </Text>
        {thread !== undefined && (
          <IconButton
            testID="thread-sheet-full"
            icon="External"
            accessibilityLabel={copy("mobile_thread_full_screen")}
            onPress={openFullScreen}
          />
        )}
        <IconButton
          testID="thread-sheet-close"
          icon="Close"
          accessibilityLabel={copy("mobile_sheet_close")}
          onPress={() => router.back()}
        />
      </View>
      {thread !== undefined ? (
        <View style={styles.chat}>
          <Chat thread={thread} active announces={!announcedBelow} />
        </View>
      ) : loaded ? (
        <EmptyState icon="Question" title={copy("mobile_thread_missing")} />
      ) : (
        <Loading label={copy("mobile_thread_loading")} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 8 },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  chat: { flex: 1 },
})
