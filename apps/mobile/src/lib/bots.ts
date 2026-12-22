import { useAtomValue } from "@effect/atom-react"
import type { RpcError } from "@shared/transport.ts"
import type { BotAsk, BotItem, Project, Thread } from "@shared/domain.ts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { rpcFamily } from "@/lib/remote"
import { useThreads } from "@/stores/threads"

export type AskingItem = BotItem & { readonly ask: BotAsk }

const botItemsAtom = rpcFamily("bots.items", {
  refreshOn: (event, { projectId }) => event.type === "bot.items.changed" && event.projectId === projectId,
})

const noItems: Atom.Atom<AsyncResult.AsyncResult<readonly BotItem[], RpcError>> = Atom.make(AsyncResult.success([]))

export const isBotChat = (thread: Pick<Thread, "projectId" | "sideOf">, projects: readonly Project[]) =>
  thread.sideOf === null && projects.some((project) => project.id === thread.projectId && project.kind === "bot")

export const askingItems = (items: readonly BotItem[]) =>
  items.filter((item): item is AskingItem => item.ask !== null)

export function useBotAsks(thread: Thread): readonly AskingItem[] {
  const chat = useThreads((state) => isBotChat(thread, state.projects))
  const result = useAtomValue(chat ? botItemsAtom({ projectId: thread.projectId }) : noItems)
  return askingItems(Option.getOrElse(AsyncResult.value(result), () => []))
}
