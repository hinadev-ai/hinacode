import { useAtomValue } from "@effect/atom-react"
import { Stack, useLocalSearchParams } from "expo-router"
import { StyleSheet, View } from "react-native"
import { Spinner } from "@/components/motion"
import { RoutineForm } from "@/components/routine-form"
import { RoutineScreenMessage } from "@/components/routine-screen-message"
import { Notice } from "@/components/ui"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { asLoaded } from "@/lib/remote"
import { routineProjectsAtom } from "@/lib/routines"

const ERROR_LINES = 6

export default function NewRoutineScreen() {
  const theme = useTheme()
  const { server } = useLocalSearchParams<{ server: string }>()
  const loaded = asLoaded(useAtomValue(routineProjectsAtom(undefined, server)))

  const body = () => {
    if (loaded === null)
      return (
        <View style={[styles.screen, styles.loading, { backgroundColor: theme.background }]}>
          <Spinner color={theme.textMuted} />
        </View>
      )
    if ("error" in loaded)
      return (
        <View style={[styles.screen, styles.failed, { backgroundColor: theme.background }]}>
          <Notice tone="danger" text={loaded.error} numberOfLines={ERROR_LINES} />
        </View>
      )
    if (loaded.value.length === 0)
      return <RoutineScreenMessage icon="FolderAdd" title={copy("routines_empty_no_project")} />
    return <RoutineForm server={server} projects={loaded.value} />
  }

  return (
    <>
      <Stack.Screen options={{ title: copy("routines_dialog_create_title") }} />
      {body()}
    </>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  failed: { padding: 16 },
  loading: { alignItems: "center", justifyContent: "center" },
})
