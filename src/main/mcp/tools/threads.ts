import { Duration, Effect, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { ProviderId } from "../../../shared/agent.ts"
import { isThreadBusy, type Thread } from "../../../shared/domain.ts"
import { RemoteAccess } from "../../remote/access.ts"
import { Peers } from "../../remote/peers.ts"
import { AgentRunner } from "../../services/AgentRunner.ts"
import { Events } from "../../services/Events.ts"
import { Projects } from "../../services/Projects.ts"
import { PullRequests } from "../../services/PullRequests.ts"
import { Search } from "../../services/Search.ts"
import { Settle } from "../../services/Settle.ts"
import { Threads } from "../../services/Threads.ts"
import { Worktrees } from "../../services/Worktrees.ts"
import {
  Effort,
  HERE,
  listedThread,
  NewWorktree,
  type Place,
  projectLabels,
  ReadLimit,
  readWhenIdle,
  readWhenRemoteIdle,
  renderThread,
  SearchLimit,
  searchThreads,
} from "./threadViews.ts"
import * as McpTool from "./tool.ts"

export const WAIT_LIMIT = Duration.minutes(4)

const TargetThreadId = Schema.String.annotate({
  description:
    "Id of a thread in this project, on this machine or on another of the user's machines, or of a thread that this thread, or in a bot any of its chats, created in another project on this machine.",
})
const AnyThreadId = Schema.String.annotate({
  description: "Id of a thread in any project on this machine, or in this project on another of the user's machines.",
})

export const ThreadTools = Toolkit.make(
  McpTool.make("create_thread", {
    description:
      "Start another thread in this project and send it a first prompt. It appears in the user's sidebar at once and runs on its own; this call returns its id without waiting for it. Defaults to this thread's provider and model, and the model's default effort. It shows nested under this thread in the sidebar unless `nested` is false. Pass `worktree` to run it in a new git worktree, and `machine` to run it on another of the user's machines. A bot thread passes `project` to start a worker in one of the user's folder projects. Follow up with wait_for_thread to get its reply, send_to_thread to steer it, and stop_thread to interrupt it.",
    parameters: Schema.Struct({
      title: Schema.String.annotate({ description: "Shown in the sidebar." }),
      prompt: Schema.String.annotate({ description: "The new thread's first user message." }),
      provider: Schema.optionalKey(ProviderId),
      model: Schema.optionalKey(Schema.String.annotate({ description: "Model id for that provider." })),
      effort: Schema.optionalKey(Effort),
      worktree: Schema.optionalKey(NewWorktree),
      machine: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Id of the machine to run it on, from list_machines. That machine needs a project for this GitHub repository. Defaults to this machine.",
        }),
      ),
      project: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Only for a bot thread: id of the user's folder project to start the worker in, from the projects listed in your <bot> instructions. Runs on this machine, so it cannot be combined with `machine`. Defaults to this project.",
        }),
      ),
      nested: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Show the new thread under this one in the sidebar, for work this thread delegates. Pass false for unrelated work. Nesting is one level deep, so a thread created from a nested thread joins the same parent. Ignored on another machine. Defaults to true.",
        }),
      ),
    }),
  }),
  McpTool.make("list_machines", {
    description:
      "List the user's machines that HinaCode connects: id, name, and whether each has a project for this GitHub repository, which create_thread needs to run a thread there. `self` marks this machine. When a machine has no such project, ask the user to add it there.",
  }),
  McpTool.make("list_threads", {
    description:
      "List the threads in this project that are not archived: id, title, status, provider, model, who created it, and its worktree branch. `self` marks this thread. Threads that this thread, or in a bot any of its chats, created in other projects on this machine are included, with their `project`. Threads of the same GitHub repository on the user's other machines are included, with the `machine` they run on.",
  }),
  McpTool.make("search_threads", {
    description:
      "Search the threads of every project on this machine, archived ones included, by title and message text. Returns JSON with each thread's id, title, status and project, a snippet of its latest matching message when one matches, and `self` on this thread. Title matches come first, then threads with the newest matching message. Pass an id to read_thread to read it.",
    parameters: Schema.Struct({
      query: Schema.String.annotate({ description: "Text to find." }),
      limit: Schema.optionalKey(SearchLimit),
    }),
  }),
  McpTool.make("read_thread", {
    description:
      "Read another thread, of any project on this machine or of this project on another of the user's machines: its status, agent and model, project and workspace, linked pull requests, whether it is waiting on the user, and its latest messages.",
    parameters: Schema.Struct({
      threadId: AnyThreadId,
      limit: Schema.optionalKey(ReadLimit),
    }),
  }),
  McpTool.make("wait_for_thread", {
    description:
      "Wait until another thread stops working, up to four minutes, then read it as read_thread does. Use it after create_thread or send_to_thread instead of sleeping and calling read_thread in a loop. Messages queued behind its turn count as work. It also returns when the thread waits on the user for an approval, a question or a secret. If it is still working after four minutes, the result starts with `Still running.`: call wait_for_thread again. Works for a thread on another of the user's machines too.",
    parameters: Schema.Struct({
      threadId: AnyThreadId,
      limit: Schema.optionalKey(ReadLimit),
    }),
  }),
  McpTool.make("send_to_thread", {
    description:
      "Send a message to another thread of this project, on this machine or on another of the user's machines, or to a thread that this thread, or in a bot any of its chats, created in another project. A running thread gets it as steering input in its current turn; an idle one starts a new turn with it. Call wait_for_thread for its reply. `effort` applies from this message on. `model` can only change before the thread's first turn starts.",
    parameters: Schema.Struct({
      threadId: TargetThreadId,
      prompt: Schema.String.annotate({ description: "The user message to send." }),
      model: Schema.optionalKey(Schema.String.annotate({ description: "Model id for the thread's provider." })),
      effort: Schema.optionalKey(Effort),
    }),
  }),
  McpTool.make("stop_thread", {
    description:
      "Interrupt the running turn of another thread in this project, on this machine or on another of the user's machines, or of a thread that this thread, or in a bot any of its chats, created in another project. Does nothing if it is idle.",
    parameters: Schema.Struct({ threadId: TargetThreadId }),
  }),
  McpTool.make("settle_thread", {
    description:
      "Settle this thread when your current turn ends, to move it out of the user's active threads once the work is finished and nothing waits on the user, such as when its pull request merged or the question is answered. Settling stops this thread's terminals, dev servers, background tasks and sub-agents. A new message from the user reopens it. Fails in a side chat or if the user pinned this thread. Nothing settles if another message starts a turn first.",
  }),
)

export const threadToolsLayer = ThreadTools.toLayer(
  Effect.gen(function* () {
    const runner = yield* AgentRunner
    const threads = yield* Threads
    const events = yield* Events
    const worktrees = yield* Worktrees
    const pullRequests = yield* PullRequests
    const projects = yield* Projects
    const search = yield* Search
    const settle = yield* Settle
    const peers = yield* Peers
    const { identity } = yield* RemoteAccess

    const startedBy = (caller: Thread) =>
      Effect.gen(function* () {
        const isBot = (yield* projects.get(caller.projectId)).kind === "bot"
        const chats = isBot ? (yield* threads.list).filter(({ projectId }) => projectId === caller.projectId) : []
        const creators = new Set([caller, ...chats].map(({ id }) => `thread:${id}`))
        return (thread: Thread) => creators.has(thread.createdBy)
      })

    const projectThread = (targetId: string) =>
      Effect.gen(function* () {
        const caller = yield* threads.get(yield* McpTool.CallingThread)
        const target = yield* threads
          .get(targetId)
          .pipe(
            Effect.catchTag("NotFoundError", () => Effect.fail({ message: `Thread ${targetId} no longer exists.` })),
          )
        if (target.projectId !== caller.projectId && !(yield* startedBy(caller))(target)) {
          return yield* Effect.fail({ message: `Thread ${targetId} is not in this project.` })
        }
        return target
      })

    const anyLocalThread = (targetId: string) =>
      Effect.gen(function* () {
        const caller = yield* threads.get(yield* McpTool.CallingThread)
        const target = yield* threads.get(targetId)
        if (target.projectId === caller.projectId) return { thread: target, place: HERE }
        const place: Place = { here: true, project: (yield* projectLabels(projects)).get(target.projectId) }
        return { thread: target, place }
      })

    const workerProject = (caller: Thread, projectId: string) =>
      Effect.gen(function* () {
        if ((yield* projects.get(caller.projectId)).kind !== "bot") {
          return yield* Effect.fail({
            message:
              "Only a bot thread can start a thread in another project. Leave out `project` to start it in this one.",
          })
        }
        const target = yield* projects.get(projectId).pipe(
          Effect.catchTag("NotFoundError", () =>
            Effect.fail({
              message: `No project has id ${projectId}. Use an id from the projects listed in your <bot> instructions.`,
            }),
          ),
        )
        if (target.kind !== "folder") {
          return yield* Effect.fail({
            message: `Project ${projectId} is not a folder project. Pass the id of one of the user's folder projects from your <bot> instructions.`,
          })
        }
        return target.id
      })

    const repositoryOf = (projectId: string) =>
      Effect.map(projects.listWithRepositories, (all) => all.find((project) => project.id === projectId)?.repository)

    const elsewhere = (repository: string) =>
      Effect.gen(function* () {
        const [known, all, machines] = yield* Effect.all(
          [
            peers.ask("projects.list", undefined),
            peers.ask("threads.list", undefined),
            peers.ask("machines.list", undefined).pipe(Effect.orElseSucceed(() => [])),
          ],
          { concurrency: "unbounded" },
        )
        const same = new Set(known.filter((project) => project.repository === repository).map((project) => project.id))
        const machineOf = new Map(
          machines.flatMap(({ id, name, projectIds }) => projectIds.map((projectId) => [projectId, { id, name }])),
        )
        return all
          .filter((thread) => same.has(thread.projectId))
          .map((thread) => ({ thread, machine: machineOf.get(thread.projectId) }))
      })

    const otherMachines = (repository: string | undefined) =>
      Effect.gen(function* () {
        const [known, machines] = yield* Effect.all(
          [peers.ask("projects.list", undefined), peers.ask("machines.list", undefined)],
          { concurrency: "unbounded" },
        )
        const same = new Set(
          known
            .filter((project) => repository !== undefined && project.repository === repository)
            .map((project) => project.id),
        )
        return machines
          .filter((machine) => machine.id !== identity.id)
          .map(({ id, name, projectIds }) => ({
            id,
            name,
            projectIds: projectIds.filter((projectId) => same.has(projectId)),
          }))
      })

    const locate = (targetId: string, scope: "project" | "anyProject") =>
      Effect.gen(function* () {
        const here = yield* threads
          .get(targetId)
          .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined)))
        if (here !== undefined) {
          return scope === "anyProject"
            ? yield* anyLocalThread(targetId)
            : { thread: yield* projectThread(targetId), place: HERE }
        }
        const caller = yield* threads.get(yield* McpTool.CallingThread)
        const repository = yield* repositoryOf(caller.projectId)
        const gone = { message: `Thread ${targetId} no longer exists.` }
        if (repository === undefined) return yield* Effect.fail(gone)
        const found = (yield* elsewhere(repository).pipe(
          Effect.mapError((error) => ({
            message: `Thread ${targetId} is not on this machine, and the other machines are out of reach: ${error.message}`,
          })),
        )).find(({ thread }) => thread.id === targetId)
        if (found === undefined) return yield* Effect.fail(gone)
        const place: Place = { here: false, machine: found.machine }
        return { thread: found.thread, place }
      })

    const peerThread = (targetId: string) =>
      Effect.flatMap(McpTool.CallingThread, (callerId) =>
        targetId === callerId
          ? Effect.fail({ message: "That is this thread. Use your own turn instead." })
          : locate(targetId, "project"),
      )

    const readThread = (targetId: string, limit: number | undefined) =>
      Effect.gen(function* () {
        const { thread: target, place } = yield* locate(targetId, "anyProject")
        const { worktreeId } = target
        const [transcript, worktree, links] = place.here
          ? yield* Effect.all([
              runner.transcript(targetId),
              worktreeId === null
                ? Effect.succeed(null)
                : worktrees.get(worktreeId).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null))),
              pullRequests.list(targetId),
            ])
          : yield* Effect.all(
              [
                peers.ask("threads.transcript", { threadId: targetId, compact: true }),
                worktreeId === null
                  ? Effect.succeed(null)
                  : Effect.map(
                      peers.ask("worktrees.list", undefined),
                      (all) => all.find((worktree) => worktree.id === worktreeId) ?? null,
                    ),
                peers.ask("pullRequests.list", { threadId: targetId }),
              ],
              { concurrency: "unbounded" },
            )
        return renderThread({
          thread: target,
          place,
          transcript,
          worktree,
          pullRequestUrls: links.map((link) => link.url),
          limit,
        })
      })

    return ThreadTools.of({
      create_thread: ({ title, prompt, provider, model, effort, worktree, machine, project, nested = true }) =>
        Effect.gen(function* () {
          const threadId = yield* McpTool.CallingThread
          const caller = yield* threads.get(threadId)
          const sameProvider = provider === undefined || provider === caller.provider
          if (model === undefined && !sameProvider) {
            return yield* Effect.fail({ message: "Pass `model` when `provider` differs from this thread's." })
          }
          const options = {
            title,
            provider: provider ?? caller.provider,
            model: model ?? caller.model,
            effort,
            accessMode: caller.accessMode,
            worktree,
            createdBy: `thread:${threadId}`,
          }
          if (project !== undefined && machine !== undefined) {
            return yield* Effect.fail({
              message:
                "A worker in another project runs on this machine. Pass either `project` or `machine`, not both.",
            })
          }
          if (machine !== undefined && machine !== identity.id) {
            const repository = yield* repositoryOf(caller.projectId)
            if (repository === undefined) {
              return yield* Effect.fail({
                message: "This project has no GitHub origin, so its threads can only run on this machine.",
              })
            }
            const target = (yield* otherMachines(repository).pipe(
              Effect.mapError((error) => ({ message: `The other machines are out of reach: ${error.message}` })),
            )).find(({ id }) => id === machine)
            if (target === undefined) {
              return yield* Effect.fail({ message: `No machine has id ${machine}. Call list_machines for the ids.` })
            }
            const projectId = target.projectIds[0]
            if (projectId === undefined) {
              return yield* Effect.fail({
                message: `${target.name} has no project for ${repository}. Ask the user to add ${repository} as a project on ${target.name}, then try again.`,
              })
            }
            const thread = yield* peers.ask("threads.create", { projectId, ...options })
            if (worktree !== undefined && thread.worktreeId === null) {
              return yield* Effect.fail({
                message: `${target.name} runs an older HinaCode that ignores \`worktree\`, so thread ${thread.id} was created there without one and not started. Ask the user to update HinaCode on ${target.name}.`,
              })
            }
            yield* peers.ask("threads.steer", { threadId: thread.id, text: prompt }).pipe(
              Effect.mapError((error) => ({
                message: `Created thread ${thread.id} on ${target.name} but could not start its first turn: ${error.message}`,
              })),
            )
            return `Created thread ${thread.id} "${thread.title}" on ${target.name} and sent it the prompt.`
          }
          if (project === undefined && (yield* projects.get(caller.projectId)).kind === "bot") {
            return yield* Effect.fail({
              message: "Pass `project` with the id of the project this work is for, from your <bot> instructions.",
            })
          }
          const thread = yield* threads.create({
            projectId: project === undefined ? caller.projectId : yield* workerProject(caller, project),
            ...options,
            parentId: nested ? threadId : undefined,
          })
          yield* events.publish({ type: "thread.updated", thread })
          yield* runner.send(thread.id, prompt, []).pipe(
            Effect.mapError((error) => ({
              message: `Created thread ${thread.id} but could not start its first turn: ${error.message}`,
            })),
          )
          return `Created thread ${thread.id} "${thread.title}" and sent it the prompt.`
        }),
      list_machines: () =>
        Effect.gen(function* () {
          const caller = yield* threads.get(yield* McpTool.CallingThread)
          const repository = yield* repositoryOf(caller.projectId)
          const others = yield* otherMachines(repository).pipe(Effect.catch(() => Effect.succeed([])))
          return JSON.stringify([
            { id: identity.id, name: identity.name, self: true, hasProject: true },
            ...others.map(({ id, name, projectIds }) => ({ id, name, hasProject: projectIds.length > 0 })),
          ])
        }),
      list_threads: () =>
        Effect.gen(function* () {
          const threadId = yield* McpTool.CallingThread
          const caller = yield* threads.get(threadId)
          const all = yield* threads.list
          const branches = new Map(
            (yield* worktrees.list)
              .filter((worktree) => worktree.status !== "removed")
              .map((worktree) => [worktree.id, worktree.branch]),
          )
          const startedHere = yield* startedBy(caller)
          const local = all.filter((thread) => thread.projectId === caller.projectId || startedHere(thread))
          const labels = local.some((thread) => thread.projectId !== caller.projectId)
            ? yield* projectLabels(projects)
            : new Map<string, string>()
          const repository = yield* repositoryOf(caller.projectId)
          const others =
            repository === undefined ? [] : yield* elsewhere(repository).pipe(Effect.catch(() => Effect.succeed([])))
          const otherBranches = new Map(
            others.length === 0
              ? []
              : (yield* peers.ask("worktrees.list", undefined).pipe(Effect.catch(() => Effect.succeed([])))).map(
                  (worktree) => [worktree.id, worktree.branch],
                ),
          )
          const localIds = new Set(all.map((thread) => thread.id))
          const listed = [
            ...local.map((thread): { thread: Thread; place: Place } => ({
              thread,
              place:
                thread.projectId === caller.projectId ? HERE : { here: true, project: labels.get(thread.projectId) },
            })),
            ...others
              .filter(({ thread }) => !localIds.has(thread.id))
              .map(({ thread, machine }): { thread: Thread; place: Place } => ({
                thread,
                place: { here: false, machine },
              })),
          ]
            .filter(({ thread }) => thread.status !== "archived" && thread.status !== "draft")
            .map(({ thread, place }) => ({
              ...listedThread(
                thread,
                thread.worktreeId && (place.here ? branches : otherBranches).get(thread.worktreeId),
              ),
              ...(thread.id === threadId ? { self: true } : {}),
              ...(place.here
                ? place.project === undefined
                  ? {}
                  : { project: place.project }
                : { machine: place.machine ?? "another machine" }),
            }))
          return JSON.stringify(listed)
        }),
      search_threads: ({ query, limit }) =>
        Effect.gen(function* () {
          const self = yield* McpTool.CallingThread
          const [all, labels] = yield* Effect.all([threads.list, projectLabels(projects)])
          return yield* searchThreads({ threads: all, labels, search }, query, { limit, self })
        }).pipe(Effect.mapError((error) => ({ message: error.message }))),
      read_thread: ({ threadId: targetId, limit }) => readThread(targetId, limit),
      wait_for_thread: ({ threadId: targetId, limit }) =>
        Effect.gen(function* () {
          if (targetId === (yield* McpTool.CallingThread)) {
            return yield* Effect.fail({ message: "That is this thread. Its turn ends when you stop." })
          }
          const { place } = yield* locate(targetId, "anyProject")
          if (!place.here) {
            return yield* readWhenRemoteIdle({
              status: peers.ask("threads.list", undefined).pipe(
                Effect.map((all) => all.find((thread) => thread.id === targetId)?.status),
                Effect.mapError((error) => ({
                  message: `Lost ${place.machine?.name ?? "the other machine"} while waiting: ${error.message}`,
                })),
              ),
              limit: WAIT_LIMIT,
              read: readThread(targetId, limit),
            })
          }
          return yield* readWhenIdle({
            runner,
            threads,
            threadId: targetId,
            limit: WAIT_LIMIT,
            read: readThread(targetId, limit),
          })
        }),
      send_to_thread: ({ threadId: targetId, prompt, model, effort }) =>
        Effect.gen(function* () {
          const {
            thread: target,
            place: { here },
          } = yield* peerThread(targetId)
          if (model !== undefined && model !== target.model && target.providerSessionId !== null) {
            return yield* Effect.fail({
              message: `Thread ${targetId} has started, so its model stays ${target.model}. Pass only \`effort\`.`,
            })
          }
          if (model !== undefined || effort !== undefined) {
            const patch = { id: targetId, model, effort }
            yield* here
              ? threads.update(patch).pipe(Effect.tap((thread) => events.publish({ type: "thread.updated", thread })))
              : peers.ask("threads.update", patch)
          }
          yield* here
            ? runner.steer(targetId, prompt, [])
            : peers.ask("threads.steer", { threadId: targetId, text: prompt })
          return isThreadBusy(target.status)
            ? `Steered the running turn of thread ${targetId}.`
            : `Started a new turn on thread ${targetId}.`
        }),
      stop_thread: ({ threadId: targetId }) =>
        Effect.gen(function* () {
          const {
            place: { here },
          } = yield* peerThread(targetId)
          yield* here ? runner.interrupt(targetId) : peers.ask("threads.interrupt", { threadId: targetId })
          return `Interrupted thread ${targetId}.`
        }),
      settle_thread: () =>
        Effect.gen(function* () {
          const self = yield* threads.get(yield* McpTool.CallingThread)
          if (self.sideOf !== null) {
            return yield* Effect.fail({
              message: "A side chat has nothing to settle. Only its main thread can settle.",
            })
          }
          if (self.pinnedAt !== null) {
            return yield* Effect.fail({ message: "The user pinned this thread, so it stays open." })
          }
          yield* settle.settleAfterTurn(self.id)
          return "This thread settles when your turn ends."
        }),
    })
  }),
)
