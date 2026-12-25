import { Effect, Option } from "effect"
import { enabledProviders, narrowerAccess, type Project } from "../../shared/domain.ts"
import { installedProviders } from "../agents/binary.ts"
import { Events } from "./Events.ts"
import { newThreadOptions, newThreadProvider } from "./newThread.ts"
import { Settings } from "./Settings.ts"
import { Threads } from "./Threads.ts"

export const coordinatorOptions = (projectId: string) =>
  Effect.gen(function* () {
    const settings = yield* Settings.use((service) => service.get)
    const usable = enabledProviders(settings, yield* installedProviders)
    const chats = (yield* Threads.use((threads) => threads.list))
      .filter((thread) => thread.projectId === projectId)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    const { defaultAccessMode } = settings
    const accessMode = narrowerAccess(chats[0]?.accessMode ?? defaultAccessMode, defaultAccessMode)
    const last = chats.find((thread) => usable.includes(thread.provider))
    if (last !== undefined) {
      const { provider, model, effort, fastMode } = last
      return { provider, model, effort, fastMode, accessMode }
    }
    const provider = yield* newThreadProvider
    return { provider, ...(yield* newThreadOptions(provider)), accessMode }
  })

export const botChat = (bot: Pick<Project, "id" | "name">) =>
  Effect.gen(function* () {
    const threads = yield* Threads
    const current = yield* threads.latestActive(bot.id)
    if (Option.isSome(current)) return current.value
    const options = yield* coordinatorOptions(bot.id)
    const thread = yield* threads.latestActiveOrDraft({ projectId: bot.id, title: bot.name, ...options })
    yield* Events.use((events) => events.publish({ type: "thread.updated", thread }))
    return thread
  })
