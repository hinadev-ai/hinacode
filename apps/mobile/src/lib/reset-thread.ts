import type { Thread } from "@shared/domain.ts"
import { RpcError } from "@shared/transport.ts"
import { Alert, Platform } from "react-native"
import { call } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { useBanner } from "@/stores/banner"
import { useThreads } from "@/stores/threads"

const confirmReset = (isProject: boolean) =>
  new Promise<boolean>((resolve) => {
    const title = copy("reset_title")
    const body = [
      copy("reset_clears"),
      copy(isProject ? "reset_keeps_project" : "reset_keeps"),
      copy("reset_recovery"),
    ].join("\n\n")
    if (Platform.OS === "web") return resolve(window.confirm(`${title}\n\n${body}`))
    Alert.alert(
      title,
      body,
      [
        { text: copy("mobile_thread_actions_cancel"), style: "cancel", onPress: () => resolve(false) },
        { text: copy("reset_confirm"), style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    )
  })

export const resetThread = async (thread: Thread, serverName: string) => {
  const store = useThreads.getState()
  const isProject = store.projects.some(({ id, kind }) => id === thread.projectId && kind === "bot")
  if (!(await confirmReset(isProject))) return false
  try {
    const { thread: emptied, archived } = await call("threads.reset", { threadId: thread.id })
    store.upsert(emptied)
    if (archived !== null) store.upsert(archived)
  } catch (cause) {
    // FIXME: a machine from before threads.reset answers it as a payload outside its contract
    if (cause instanceof RpcError && cause.tag === "SchemaError")
      throw new Error(copy("reset_needs_update", { name: serverName }), { cause })
    throw cause
  }
  useBanner.getState().show({ kind: "reset", title: thread.title, body: copy("reset_done") })
  return true
}
