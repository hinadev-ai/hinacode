import { useAtomValue } from "@effect/atom-react"
import { defaultSettings, type Settings } from "@shared/domain.ts"
import { Effect } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useThreadServer } from "@/hooks/use-server"
import { rpcFamily } from "@/lib/remote"

const settingsAtom = rpcFamily("settings.get")
const noSettingsAtom = Atom.make(Effect.succeed<Settings>(defaultSettings))

export function useInteractiveReplies(threadId: string | undefined, text: string) {
  const server = useThreadServer(threadId ?? "")
  const asks = threadId !== undefined && /^ {0,3}(?:`{3,}|~{3,})ui[ \t]*$/m.test(text)
  const settings = useAtomValue(asks ? settingsAtom(undefined, server?.id) : noSettingsAtom)
  return AsyncResult.getOrElse(settings, () => defaultSettings).experimental.messageUi
}
