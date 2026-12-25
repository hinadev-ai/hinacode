import { Effect, Option } from "effect"
import { authorThreadIdOf, type EnvironmentStatus, type Thread } from "../../../shared/domain.ts"
import { Peers } from "../../remote/peers.ts"
import { Environments } from "../../services/Environments.ts"
import { Projects } from "../../services/Projects.ts"
import { Threads } from "../../services/Threads.ts"

export type MachinePowerState = "running" | "sleeping" | "starting" | "offline"

const powerOfStatus = (status: EnvironmentStatus | undefined): MachinePowerState => {
  switch (status) {
    case "connected":
      return "running"
    case "stopped":
      return "sleeping"
    case "starting":
    case "connecting":
      return "starting"
    default:
      return "offline"
  }
}

export const threadReach = Effect.gen(function* () {
  const threads = yield* Threads
  const projects = yield* Projects
  const peers = yield* Peers
  const environments = yield* Effect.serviceOption(Environments)

  const startedBy = (caller: Thread, isBot: boolean) =>
    Effect.gen(function* () {
      const chats = isBot ? (yield* threads.list).filter(({ projectId }) => projectId === caller.projectId) : []
      const creators = new Set([caller, ...chats].map(({ id }) => id))
      const ownerId = isBot ? caller.projectId : null
      return (thread: Thread) => {
        if (thread.ownerProjectId !== undefined) {
          if (ownerId !== null && thread.ownerProjectId === ownerId && thread.projectId !== ownerId) return true
          return !isBot && creators.has(authorThreadIdOf(thread) ?? "")
        }
        return creators.has(authorThreadIdOf(thread) ?? "")
      }
    })

  const repositoriesOf = (projectIds: ReadonlyArray<string>) =>
    Effect.map(
      projects.listWithRepositories,
      (all) =>
        new Set(
          all.flatMap(({ id, repository }) =>
            repository !== undefined && projectIds.includes(id) ? [repository] : [],
          ),
        ),
    )

  const repositoryOf = (projectId: string) =>
    Effect.map(repositoriesOf([projectId]), (repositories) => [...repositories].at(0))

  const powerByMachine = Option.isNone(environments)
    ? Effect.succeed(new Map<string, MachinePowerState>())
    : environments.value.list.pipe(
        Effect.map(
          ({ clouds }) =>
            new Map<string, MachinePowerState>(clouds.map((cloud) => [cloud.id, powerOfStatus(cloud.status)])),
        ),
        Effect.orElseSucceed(() => new Map<string, MachinePowerState>()),
      )

  const elsewhere = (caller: Thread) =>
    Effect.gen(function* () {
      const own = yield* projects.get(caller.projectId)
      const isBot = own.kind === "bot"
      const repositories = yield* repositoriesOf(isBot ? own.folderIds : [own.id])
      if (!isBot && repositories.size === 0) return []
      const startedHere = yield* startedBy(caller, isBot)
      const [known, all, machines, powerMap] = yield* Effect.all(
        [
          peers.ask("projects.list", undefined),
          peers.ask("threads.list", undefined),
          peers.ask("machines.list", undefined).pipe(Effect.orElseSucceed(() => [])),
          powerByMachine,
        ],
        { concurrency: "unbounded" },
      )
      const owners = new Map(known.map((project) => [project.id, project]))
      const isReachable = (thread: Thread) => {
        const project = owners.get(thread.projectId)
        if (project === undefined) return false
        return startedHere(thread) || (project.repository !== undefined && repositories.has(project.repository))
      }
      const machineOf = new Map(
        machines.flatMap(({ id, name, projectIds }) => projectIds.map((projectId) => [projectId, { id, name }])),
      )
      return all.filter(isReachable).map((thread) => {
        const machine = machineOf.get(thread.projectId)
        return {
          thread,
          project: owners.get(thread.projectId)!,
          machine,
          power: machine === undefined ? undefined : powerMap.get(machine.id),
        }
      })
    })

  return { startedBy, repositoryOf, elsewhere }
})
