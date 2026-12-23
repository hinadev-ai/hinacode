import { useAtomValue } from "@effect/atom-react"
import type { RpcError } from "@shared/transport.ts"
import type { BotAsk, BotConnector, BotItem, BotPendingRequest, Project, Thread } from "@shared/domain.ts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { copy } from "@/lib/copy"
import { rpcFamily } from "@/lib/remote"
import { useThreads } from "@/stores/threads"

export type AskingItem = BotItem & { readonly ask: BotAsk }

const botItemsAtom = rpcFamily("bots.items", {
  refreshOn: (event, { projectId }) => event.type === "bot.items.changed" && event.projectId === projectId,
})

const botConnectorsAtom = rpcFamily("bots.connectors", {
  refreshOn: (event, { projectId }) => event.type === "bot.connectors.changed" && event.projectId === projectId,
})

const noConnectors: Atom.Atom<AsyncResult.AsyncResult<readonly BotConnector[], RpcError>> = Atom.make(
  AsyncResult.success([]),
)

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

export const connectorTitle = (config: BotConnector["config"]) => {
  switch (config.kind) {
    case "telegram":
      return copy("bot_connection_telegram", { username: config.username })
    case "slack":
      return copy("bot_connection_slack", { team: config.team })
    case "github":
      return copy("bot_connection_github", { repositories: config.repositories.join(", ") })
    case "linear":
      return config.teamKeys.length === 0
        ? copy("bot_connection_linear_all_teams")
        : copy("bot_connection_linear", { teams: config.teamKeys.join(", ") })
  }
}

export interface WaitingSender {
  readonly projectId: string
  readonly connectorId: string
  readonly service: string
  readonly request: BotPendingRequest
}

export const waitingSenders = (connectors: readonly BotConnector[]): readonly WaitingSender[] =>
  connectors.flatMap(({ id, projectId, config, pending }) =>
    pending.map((request) => ({ projectId, connectorId: id, service: connectorTitle(config), request })),
  )

export function useWaitingSenders(thread: Thread): readonly WaitingSender[] {
  const chat = useThreads((state) => isBotChat(thread, state.projects))
  const result = useAtomValue(chat ? botConnectorsAtom({ projectId: thread.projectId }) : noConnectors)
  return waitingSenders(Option.getOrElse(AsyncResult.value(result), () => []))
}
