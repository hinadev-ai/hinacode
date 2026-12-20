import { Effect, Option } from "effect"
import type { Project } from "../../shared/domain.ts"
import { Events } from "./Events.ts"
import { newThreadOptions, newThreadProvider } from "./newThread.ts"
import { Threads } from "./Threads.ts"

export const botChat = (bot: Pick<Project, "id" | "name">) =>
  Effect.gen(function* () {
    const threads = yield* Threads
    const current = yield* threads.latestActive(bot.id)
    if (Option.isSome(current)) return current.value
    const provider = yield* newThreadProvider
    const options = yield* newThreadOptions(provider)
    const thread = yield* threads.latestActiveOrDraft({ projectId: bot.id, title: bot.name, provider, ...options })
    yield* Events.use((events) => events.publish({ type: "thread.updated", thread }))
    return thread
  })
