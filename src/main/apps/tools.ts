import { Context, Duration, Effect, Layer, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { ProviderId } from "../../shared/agent.ts"
import { isThreadBusy, type Project, type Thread } from "../../shared/domain.ts"
import {
  Effort,
  listedThread,
  NewWorktree,
  projectLabels,
  ReadLimit,
  readRemoteThread,
  readWhenIdle,
  readWhenRemoteIdle,
  renderThread,
  SearchLimit,
  searchThreads,
} from "../mcp/tools/threadViews.ts"
import * as McpTool from "../mcp/tools/tool.ts"
import { RemoteAccess } from "../remote/access.ts"
import { Peers } from "../remote/peers.ts"
import { AgentRunner } from "../services/AgentRunner.ts"
import { Events } from "../services/Events.ts"
import { newThreadOptions, newThreadProvider } from "../services/newThread.ts"
import { Projects } from "../services/Projects.ts"
import { PullRequests } from "../services/PullRequests.ts"
import { Search } from "../services/Search.ts"
import { lowMemoryAtFirstTurn, Placement } from "../services/sandboxes/Placement.ts"
import { Sandboxes } from "../services/sandboxes/Sandboxes.ts"
import type { Settings } from "../services/Settings.ts"
import { Threads } from "../services/Threads.ts"
import { Worktrees } from "../services/Worktrees.ts"

export class CallingApp extends Context.Service<CallingApp, string>()("hinacode/apps/CallingApp") {}

const AppTool = McpTool.toolsFor(CallingApp, {
  resolve: Effect.serviceOption(CallingApp),
  invalid: McpTool.text("This app is not connected to HinaCode.", true),
})

export const WAIT_LIMIT = Duration.seconds(60)

const ThreadId = Schema.String.annotate({ description: "Id of a thread, from list_threads or search_threads." })

const AppTools = Toolkit.make(
  AppTool.make("list_projects", {
    description:
      "List the projects on the developer's machines. Returns JSON with each project's id, name and folder path, and `machine` for a project on another of the developer's machines than the one this app connected to. Pass an id to list_threads or create_thread.",
  }),
  AppTool.make("list_threads", {
    description:
      "List the threads that are not archived, across every project on every machine or in one project. A thread is one conversation with a coding agent. Returns JSON with each thread's id, title, status, projectId, provider, model, who created it, its git worktree branch when it has one, and `machine` when it runs on another of the developer's machines.",
    parameters: Schema.Struct({
      projectId: Schema.optionalKey(
        Schema.String.annotate({ description: "Only list this project's threads. An id from list_projects." }),
      ),
    }),
  }),
  AppTool.make("search_threads", {
    description:
      "Search the threads of every project on the machine this app connected to, archived ones included, by title and message text. It does not search the developer's other machines; use list_threads for those. Returns JSON with each thread's id, title, status and project, and a snippet of its latest matching message when one matches. Title matches come first, then threads with the newest matching message.",
    parameters: Schema.Struct({
      query: Schema.String.annotate({ description: "Text to find." }),
      limit: Schema.optionalKey(SearchLimit),
    }),
  }),
  AppTool.make("read_thread", {
    description:
      "Read one thread. Returns text: its status, agent and model, project and workspace, linked pull requests, what it is waiting on the developer for (approvals, questions and secrets can only be answered in HinaCode), and its latest messages. Consecutive tool calls share one line that marks only the ones not done, and edited files are relative to its workspace.",
    parameters: Schema.Struct({ threadId: ThreadId, limit: Schema.optionalKey(ReadLimit) }),
  }),
  AppTool.make("wait_for_thread", {
    description:
      "Wait until a thread stops working, up to one minute, then read it as read_thread does. Use it after create_thread or send_to_thread instead of sleeping and calling read_thread in a loop. Messages queued behind its turn count as work. It also returns when the thread waits on the developer for an approval, a question or a secret. If it is still working after a minute, the result starts with `Still running.`: call wait_for_thread again.",
    parameters: Schema.Struct({ threadId: ThreadId, limit: Schema.optionalKey(ReadLimit) }),
  }),
  AppTool.make("create_thread", {
    description:
      "Start a thread in a project and send it a first prompt. A coding agent then works on the prompt in that project's folder on the machine that holds the project, and can run commands there. Returns the new thread's id at once, without waiting for the agent. Uses the developer's default agent and model unless `provider` and `model` are passed. Pass `worktree` to run it in a new git worktree. Follow up with wait_for_thread to get its answer, send_to_thread to steer it and stop_thread to interrupt it.",
    parameters: Schema.Struct({
      projectId: Schema.String.annotate({ description: "Id of the project to work in, from list_projects." }),
      title: Schema.String.annotate({ description: "Shown in the developer's sidebar." }),
      prompt: Schema.String.annotate({ description: "The thread's first user message." }),
      provider: Schema.optionalKey(ProviderId),
      model: Schema.optionalKey(Schema.String.annotate({ description: "Model id for that provider." })),
      effort: Schema.optionalKey(Effort),
      worktree: Schema.optionalKey(NewWorktree),
    }),
  }),
  AppTool.make("send_to_thread", {
    description:
      "Send a user message to a thread. A running thread gets it as steering input in its current turn, and an idle one starts a new turn with it. Returns which of the two happened; call wait_for_thread for the answer. `effort` applies from this message on. `model` can only change before the thread's first turn starts.",
    parameters: Schema.Struct({
      threadId: ThreadId,
      prompt: Schema.String.annotate({ description: "The user message to send." }),
      model: Schema.optionalKey(Schema.String.annotate({ description: "Model id for the thread's provider." })),
      effort: Schema.optionalKey(Effort),
    }),
  }),
  AppTool.make("stop_thread", {
    description: "Interrupt a thread's running turn. Does nothing if it is idle. Returns a confirmation.",
    parameters: Schema.Struct({ threadId: ThreadId }),
  }),
)

type MachineRef = { readonly id: string; readonly name: string } | undefined

interface Elsewhere {
  readonly projects: ReadonlyArray<{ readonly project: Project; readonly machine: MachineRef }>
  readonly threads: ReadonlyArray<{ readonly thread: Thread; readonly machine: MachineRef }>
}

const NOWHERE_ELSE: Elsewhere = { projects: [], threads: [] }

const machineName = (machine: MachineRef) => machine?.name ?? "another machine"

const appToolsLayer = AppTools.toLayer(
  Effect.gen(function* () {
    const runner = yield* AgentRunner
    const threads = yield* Threads
    const events = yield* Events
    const worktrees = yield* Worktrees
    const pullRequests = yield* PullRequests
    const projects = yield* Projects
    const search = yield* Search
    const peers = yield* Peers
    const { identity } = yield* RemoteAccess
    const defaults = yield* Effect.context<Settings | AgentRunner | Placement | Threads>()
    const placement = yield* Placement
    const sandboxes = yield* Sandboxes

    const elsewhere = Effect.gen(function* () {
      const [known, all, machines, localProjects, localThreads] = yield* Effect.all(
        [
          peers.ask("projects.list", undefined),
          peers.ask("threads.list", undefined),
          peers.ask("machines.list", undefined).pipe(Effect.orElseSucceed(() => [])),
          projects.list,
          threads.list,
        ],
        { concurrency: "unbounded" },
      )
      const localProjectIds = new Set(localProjects.map((project) => project.id))
      const localThreadIds = new Set(localThreads.map((thread) => thread.id))
      const machineOf = new Map(
        machines
          .filter((machine) => machine.id !== identity.id)
          .flatMap(({ id, name, projectIds }) => projectIds.map((projectId) => [projectId, { id, name }] as const)),
      )
      const found: Elsewhere = {
        projects: known
          .filter((project) => !localProjectIds.has(project.id))
          .map((project) => ({ project, machine: machineOf.get(project.id) })),
        threads: all
          .filter((thread) => !localThreadIds.has(thread.id))
          .map((thread) => ({ thread, machine: machineOf.get(thread.projectId) })),
      }
      return found
    })

    const reachableElsewhere = elsewhere.pipe(
      Effect.catch((error) =>
        Effect.logDebug("app tools see only this machine", error.message).pipe(Effect.as(NOWHERE_ELSE)),
      ),
    )

    const outOfReach = (what: string) => (error: { readonly message: string }) => ({
      message: `${what} is not on this machine, and the other machines are out of reach: ${error.message}`,
    })

    const locate = (threadId: string) =>
      Effect.gen(function* () {
        const here = yield* threads.get(threadId).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
        if (here !== null) return { here: true as const, thread: here }
        const other = yield* elsewhere.pipe(Effect.mapError(outOfReach(`Thread ${threadId}`)))
        const found = other.threads.find(({ thread }) => thread.id === threadId)
        if (found === undefined) return yield* Effect.fail({ message: `No thread has id ${threadId}.` })
        return { here: false as const, ...found }
      })

    const readThread = (threadId: string, limit: number | undefined) =>
      Effect.gen(function* () {
        const located = yield* locate(threadId)
        if (!located.here) {
          return yield* readRemoteThread(peers, located.thread, { here: false, machine: located.machine }, limit)
        }
        const { thread } = located
        const { worktreeId } = thread
        const [transcript, worktree, project, links, labels] = yield* Effect.all([
          runner.transcript(threadId),
          worktreeId === null
            ? Effect.succeed(null)
            : worktrees.get(worktreeId).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null))),
          projects.get(thread.projectId),
          pullRequests.list(threadId),
          projectLabels(projects),
        ])
        return renderThread({
          thread,
          place: { here: true, project: labels.get(thread.projectId) },
          transcript,
          worktree,
          project,
          pullRequestUrls: links.map((link) => link.url),
          limit,
        })
      })

    const createElsewhere = (input: {
      readonly projectId: string
      readonly title: string
      readonly prompt: string
      readonly provider: ProviderId | undefined
      readonly model: string | undefined
      readonly effort: string | undefined
      readonly worktree: typeof NewWorktree.Type | undefined
    }) =>
      Effect.gen(function* () {
        const { prompt, ...options } = input
        const other = yield* elsewhere.pipe(Effect.mapError(outOfReach(`Project ${input.projectId}`)))
        const target = other.projects.find(({ project }) => project.id === input.projectId)
        if (target === undefined) {
          return yield* Effect.fail({
            message: `No project has id ${input.projectId}. Call list_projects for the ids.`,
          })
        }
        const name = machineName(target.machine)
        const thread = yield* peers.ask("threads.create", { ...options, createdBy: `app:${yield* CallingApp}` })
        if (input.worktree !== undefined && thread.worktreeId === null) {
          return yield* Effect.fail({
            message: `${name} runs an older HinaCode that ignores \`worktree\`, so thread ${thread.id} was created there without one and not started. Ask the developer to update HinaCode on ${name}.`,
          })
        }
        yield* peers.ask("threads.steer", { threadId: thread.id, text: prompt, by: `app:${yield* CallingApp}` }).pipe(
          Effect.mapError((error) => ({
            message: `Created thread ${thread.id} on ${name} but could not start its first turn: ${error.message}`,
          })),
        )
        return `Created thread ${thread.id} "${thread.title}" on ${name} and sent it the prompt.`
      })

    const createHere = (input: Parameters<typeof createElsewhere>[0]) =>
      Effect.gen(function* () {
        const { projectId, title, prompt, model, effort, worktree } = input
        const provider = input.provider ?? (yield* Effect.provide(newThreadProvider, defaults))
        const options =
          model === undefined
            ? yield* Effect.provide(newThreadOptions(provider), defaults)
            : { model, effort: undefined, fastMode: undefined }
        if (options.model === "") {
          return yield* Effect.fail({
            message: `HinaCode has no default model for ${provider}. Pass \`provider\` and \`model\`.`,
          })
        }
        const chosen = {
          title,
          provider,
          ...options,
          effort: effort ?? options.effort,
          worktree,
          createdBy: `app:${yield* CallingApp}`,
        }
        const place = yield* placement.decide(projectId)
        if (place.on === "cloud") {
          const { thread, machine } = yield* sandboxes
            .startThread({ projectId, options: { ...chosen, effort: chosen.effort ?? undefined }, prompt })
            .pipe(
              Effect.mapError((error) => ({
                message:
                  "threadId" in error && error.threadId !== undefined
                    ? error.message
                    : `No thread was started. ${error.message}`,
              })),
            )
          return `Created thread ${thread.id} "${thread.title}" on the cloud sandbox ${machine.name} and sent it the prompt.`
        }
        const thread = yield* threads.create({ projectId, ...chosen })
        yield* events.publish({ type: "thread.updated", thread })
        yield* runner.send(thread.id, prompt, [], { lowMemory: Effect.succeed(place.lowMemory) }).pipe(
          Effect.mapError((error) => ({
            message: `Created thread ${thread.id} but could not start its first turn: ${error.message}`,
          })),
        )
        return `Created thread ${thread.id} "${thread.title}" and sent it the prompt.`
      })

    return AppTools.of({
      list_projects: () =>
        Effect.gen(function* () {
          const [local, other] = yield* Effect.all([projects.list, reachableElsewhere], { concurrency: "unbounded" })
          return JSON.stringify([
            ...local.map((project) => ({ id: project.id, name: project.name, path: project.rootPath })),
            ...other.projects.map(({ project, machine }) => ({
              id: project.id,
              name: project.name,
              path: project.rootPath,
              machine: machineName(machine),
            })),
          ])
        }),
      list_threads: ({ projectId }) =>
        Effect.gen(function* () {
          const [localProjects, localWorktrees, local, other] = yield* Effect.all(
            [projects.list, worktrees.list, threads.list, reachableElsewhere],
            { concurrency: "unbounded" },
          )
          const known =
            projectId === undefined ||
            localProjects.some((project) => project.id === projectId) ||
            other.projects.some(({ project }) => project.id === projectId)
          if (!known) {
            return yield* Effect.fail({ message: `No project has id ${projectId}. Call list_projects for the ids.` })
          }
          const shown = (thread: Thread) =>
            (projectId === undefined || thread.projectId === projectId) &&
            thread.status !== "archived" &&
            thread.status !== "draft"
          const branches = new Map(
            localWorktrees
              .filter((worktree) => worktree.status !== "removed")
              .map((worktree) => [worktree.id, worktree.branch]),
          )
          const remote = other.threads.filter(({ thread }) => shown(thread))
          const remoteBranches = new Map(
            remote.length === 0
              ? []
              : (yield* peers.ask("worktrees.list", undefined).pipe(Effect.orElseSucceed(() => []))).map((worktree) => [
                  worktree.id,
                  worktree.branch,
                ]),
          )
          return JSON.stringify([
            ...local.filter(shown).map((thread) => ({
              ...listedThread(thread, thread.worktreeId && branches.get(thread.worktreeId)),
              projectId: thread.projectId,
            })),
            ...remote.map(({ thread, machine }) => ({
              ...listedThread(thread, thread.worktreeId && remoteBranches.get(thread.worktreeId)),
              projectId: thread.projectId,
              machine: machineName(machine),
            })),
          ])
        }),
      search_threads: ({ query, limit }) =>
        Effect.gen(function* () {
          const [all, labels] = yield* Effect.all([threads.list, projectLabels(projects)])
          return yield* searchThreads({ threads: all, labels, search }, query, { limit })
        }),
      read_thread: ({ threadId, limit }) => readThread(threadId, limit),
      wait_for_thread: ({ threadId, limit }) =>
        Effect.gen(function* () {
          const located = yield* locate(threadId)
          if (located.here) {
            return yield* readWhenIdle({
              runner,
              threads,
              threadId,
              limit: WAIT_LIMIT,
              read: readThread(threadId, limit),
            })
          }
          return yield* readWhenRemoteIdle({
            status: peers.ask("threads.list", undefined).pipe(
              Effect.map((all) => all.find((thread) => thread.id === threadId)?.status),
              Effect.mapError((error) => ({
                message: `Lost ${machineName(located.machine)} while waiting: ${error.message}`,
              })),
            ),
            limit: WAIT_LIMIT,
            read: readThread(threadId, limit),
          })
        }),
      create_thread: (input) =>
        Effect.gen(function* () {
          const options = {
            projectId: input.projectId,
            title: input.title,
            prompt: input.prompt,
            provider: input.provider,
            model: input.model,
            effort: input.effort,
            worktree: input.worktree,
          }
          const here = yield* projects.get(input.projectId).pipe(
            Effect.as(true),
            Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
          )
          return yield* here ? createHere(options) : createElsewhere(options)
        }),
      send_to_thread: ({ threadId, prompt, model, effort }) =>
        Effect.gen(function* () {
          const { here, thread: target } = yield* locate(threadId)
          if (model !== undefined && model !== target.model && target.providerSessionId !== null) {
            return yield* Effect.fail({
              message: `Thread ${threadId} has started, so its model stays ${target.model}. Pass only \`effort\`.`,
            })
          }
          if (model !== undefined || effort !== undefined) {
            const patch = { id: threadId, model, effort }
            yield* here
              ? threads.update(patch).pipe(Effect.tap((thread) => events.publish({ type: "thread.updated", thread })))
              : peers.ask("threads.update", patch)
          }
          const lowMemory = yield* Effect.provide(lowMemoryAtFirstTurn(threadId), defaults)
          yield* here
            ? runner.steer(threadId, prompt, [], { lowMemory })
            : peers.ask("threads.steer", { threadId, text: prompt, by: `app:${yield* CallingApp}` })
          return isThreadBusy(target.status)
            ? `Steered the running turn of thread ${threadId}.`
            : `Started a new turn on thread ${threadId}.`
        }),
      stop_thread: ({ threadId }) =>
        Effect.gen(function* () {
          const { here } = yield* locate(threadId)
          const by = `app:${yield* CallingApp}`
          yield* here ? runner.interrupt(threadId, by) : peers.ask("threads.interrupt", { threadId, by })
          return `Interrupted thread ${threadId}.`
        }),
    })
  }),
)

export const layer = Layer.effectDiscard(AppTool.register(AppTools)).pipe(Layer.provide(appToolsLayer))
