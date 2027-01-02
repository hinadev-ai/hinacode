import { Stack, useLocalSearchParams } from "expo-router"
import { useHeaderHeight } from "expo-router/react-navigation"
import { StyleSheet, View } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { FilesPanel, Loading } from "@/components/files"
import { KeyboardPadding } from "@/components/keyboard-padding"
import { PullRequests } from "@/components/pull-requests"
import { EmptyState } from "@/components/ui"
import { READABLE_WIDTH } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { useThreads } from "@/stores/threads"

export default function ThreadPanelScreen() {
  const theme = useTheme()
  const headerHeight = useHeaderHeight()
  const { id, show } = useLocalSearchParams<{ id: string; show: "files" | "prs" }>()
  const thread = useThreads((state) => state.byId[id])
  const loaded = useThreads((state) => state.status === "ready")
  const Panel = show === "prs" ? PullRequests : FilesPanel
  return (
    <SafeAreaView edges={["bottom"]} style={[styles.fill, { backgroundColor: theme.background }]}>
      <Stack.Screen options={{ title: copy(show === "prs" ? "mobile_thread_tab_prs" : "mobile_thread_tab_files") }} />
      <KeyboardPadding top={headerHeight}>
        <View style={styles.column}>
          {thread !== undefined ? (
            <Panel thread={thread} />
          ) : loaded ? (
            <EmptyState icon="Question" title={copy("mobile_thread_missing")} />
          ) : (
            <Loading label={copy("mobile_thread_loading")} />
          )}
        </View>
      </KeyboardPadding>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { flex: 1, width: "100%", maxWidth: READABLE_WIDTH, alignSelf: "center" },
})
