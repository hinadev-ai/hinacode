import { useAtomValue } from "@effect/atom-react"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Stack, useLocalSearchParams } from "expo-router"
import { StyleSheet, View } from "react-native"
import { Spinner } from "@/components/motion"
import { RoutineForm } from "@/components/routine-form"
import { RoutineScreenMessage } from "@/components/routine-screen-message"
import { Notice } from "@/components/ui"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { asLoaded } from "@/lib/remote"
import { routineProjectsAtom, routinesAtom } from "@/lib/routines"

const ERROR_LINES = 6

export default function EditRoutineScreen() {
  const theme = useTheme()
  const { id, server } = useLocalSearchParams<{ id: string; server: string }>()
  const result = useAtomValue(routinesAtom(undefined, server))
  const routines = Option.getOrUndefined(AsyncResult.value(result))
  const loaded = asLoaded(result)
  const projects = Option.getOrElse(AsyncResult.value(useAtomValue(routineProjectsAtom(undefined, server))), () => [])
  const routine = routines?.find((candidate) => candidate.id === id)

  const body = () => {
    if (routine !== undefined)
      return <RoutineForm key={routine.id} server={server} projects={projects} routine={routine} />
    if (routines !== undefined)
      return <RoutineScreenMessage icon="Warning" title={copy("mobile_routines_not_found")} />
    if (loaded !== null && "error" in loaded)
      return (
        <View style={[styles.screen, styles.failed, { backgroundColor: theme.background }]}>
          <Notice
            tone="danger"
            text={copy("routines_load_failed", { message: loaded.error })}
            numberOfLines={ERROR_LINES}
          />
        </View>
      )
    return (
      <View style={[styles.screen, styles.loading, { backgroundColor: theme.background }]}>
        <Spinner color={theme.textMuted} />
      </View>
    )
  }

  return (
    <>
      <Stack.Screen options={{ title: copy("routines_dialog_edit_title") }} />
      {body()}
    </>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  failed: { padding: 16 },
  loading: { alignItems: "center", justifyContent: "center" },
})
