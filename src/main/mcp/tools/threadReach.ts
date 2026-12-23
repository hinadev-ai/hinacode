import { Effect } from "effect"
import type { Thread } from "../../../shared/domain.ts"
import { Peers } from "../../remote/peers.ts"
import { Projects } from "../../services/Projects.ts"
import { Threads } from "../../services/Threads.ts"

export const threadReach = Effect.gen(function* () {
  const threads = yield* Threads
  const projects = yield* Projects
  const peers = yield* Peers

  const startedBy = (caller: Thread, isBot: boolean) =>
    Effect.gen(function* () {
      const chats = isBot ? (yield* threads.list).filter(({ projectId }) => projectId === caller.projectId) : []
      const creators = new Set([caller, ...chats].map(({ id }) => `thread:${id}`))
      return (thread: Thread) => creators.has(thread.createdBy)
    })

  const repositoryOf = (projectId: string) =>
    Effect.map(projects.listWithRepositories, (all) => all.find((project) => project.id === projectId)?.repository)

  const elsewhere = (caller: Thread) =>
    Effect.gen(function* () {
      const isBot = (yield* projects.get(caller.projectId)).kind === "bot"
      const repository = yield* repositoryOf(caller.projectId)
      if (!isBot && repository === undefined) return []
      const startedHere = yield* startedBy(caller, isBot)
      const [known, all, machines] = yield* Effect.all(
        [
          peers.ask("projects.list", undefined),
          peers.ask("threads.list", undefined),
          peers.ask("machines.list", undefined).pipe(Effect.orElseSucceed(() => [])),
        ],
        { concurrency: "unbounded" },
      )
      const owners = new Map(known.map((project) => [project.id, project]))
      const isReachable = (thread: Thread) => {
        const project = owners.get(thread.projectId)
        if (project === undefined) return false
        if (isBot) return project.kind !== "bot"
        return startedHere(thread) || project.repository === repository
      }
      const machineOf = new Map(
        machines.flatMap(({ id, name, projectIds }) => projectIds.map((projectId) => [projectId, { id, name }])),
      )
      return all.filter(isReachable).map((thread) => ({
        thread,
        project: owners.get(thread.projectId)!,
        machine: machineOf.get(thread.projectId),
      }))
    })

  return { startedBy, repositoryOf, elsewhere }
})
