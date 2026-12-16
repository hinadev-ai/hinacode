import { useAtomSet } from "@effect/atom-react"
import { toast } from "sonner"
import type { ThreadGroups } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { errorMessage } from "./errorMessage.ts"
import { updateClientSettingsAtom } from "./rpc.ts"
import { useClientSettings } from "./settings.ts"

export function useThreadGroups() {
  const { threadGroups } = useClientSettings()
  const save = useAtomSet(updateClientSettingsAtom, { mode: "promise" })
  const update = async (change: (state: ThreadGroups) => ThreadGroups) => {
    try {
      await save({ threadGroups: change(threadGroups) })
    } catch (cause) {
      toast.error(m.sidebar_group_save_failed({ message: errorMessage(cause) }))
    }
  }
  return [threadGroups, update] as const
}
