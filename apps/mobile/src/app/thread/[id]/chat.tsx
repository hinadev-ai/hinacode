import { router, useLocalSearchParams, useNavigation, useRoute } from "expo-router"
import { CommonActions } from "expo-router/react-navigation"
import { useEffect } from "react"
import { StyleSheet, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Chat } from "@/components/chat"
import { isIOS } from "@/components/glass"
import { EmptyState, IconButton } from "@/components/ui"
import { useKeyboard } from "@/hooks/use-keyboard"
import { useReturnToThread } from "@/hooks/use-return-to-thread"
import { useTheme } from "@/hooks/use-theme"
import { useThreadTitle } from "@/hooks/use-thread-title"
import { copy } from "@/lib/copy"
import { openThread } from "@/lib/navigation"
import { useThreads } from "@/stores/threads"
import { useUnseen } from "@/stores/unseen"

const GRABBER_ROOM = 12

export default function ThreadSheet() {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboard()
  const { id } = useLocalSearchParams<{ id: string }>()
  const thread = useThreads((state) => state.byId[id])
  const title = useThreadTitle(thread, copy("mobile_home_untitled"))
  const returnToThread = useReturnToThread()
  useRemovedWhenCovered()
  useEffect(() => useUnseen.getState().clear(id), [id])

  const openFullScreen = () => {
    if (returnToThread(id, "chat")) return
    router.back()
    openThread(id)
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
        <IconButton
          testID="thread-sheet-full"
          icon="External"
          accessibilityLabel={copy("mobile_thread_full_screen")}
          onPress={openFullScreen}
        />
        <IconButton
          testID="thread-sheet-close"
          icon="Close"
          accessibilityLabel={copy("mobile_sheet_close")}
          onPress={() => router.back()}
        />
      </View>
      {thread === undefined ? (
        <EmptyState icon="Question" title={copy("mobile_thread_missing")} />
      ) : (
        <View style={styles.chat}>
          <Chat thread={thread} active />
        </View>
      )}
    </View>
  )
}

// FIXME: iOS shows every screen pushed above a sheet as another sheet without a back button, so the sheet leaves the stack first.
function useRemovedWhenCovered() {
  const navigation = useNavigation()
  const { key } = useRoute()
  useEffect(
    () =>
      navigation.addListener("blur", () => {
        const state = navigation.getState()
        if (state === undefined || state.routes.at(-1)?.key === key) return
        const routes = state.routes.filter((route) => route.key !== key)
        if (routes.length < state.routes.length)
          navigation.dispatch(CommonActions.reset({ ...state, routes, index: routes.length - 1 }))
      }),
    [navigation, key],
  )
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 8 },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  chat: { flex: 1 },
})
