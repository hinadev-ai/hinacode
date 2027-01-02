import { join } from "node:path"
import { Clock, Duration, Effect, FileSystem, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { ApprovalDecision, ProviderId, QuestionAnswers } from "../../../shared/agent.ts"
import {
  AccessMode,
  INSTRUCTIONS_FILE,
  isThreadBusy,
  MEMORY_FILE,
  RunsOn,
  type Project,
  type ProjectBrief,
  type Thread,
  threadAuthor,
  worksIn,
} from "../../../shared/domain.ts"
import { threadMention } from "../../../shared/mentions.ts"
import { RemoteAccess } from "../../remote/access.ts"
import { Peers } from "../../remote/peers.ts"
import { AgentAccounts } from "../../services/AgentAccounts.ts"
import { AgentRunner } from "../../services/AgentRunner.ts"
import { Events } from "../../services/Events.ts"
import { messageIdFromProject, Messages } from "../../services/Messages.ts"
import { Projects } from "../../services/Projects.ts"
import { PullRequests } from "../../services/PullRequests.ts"
import { lowMemoryAtFirstTurn, Placement } from "../../services/sandboxes/Placement.ts"
import { NO_GITHUB_ORIGIN, Sandboxes } from "../../services/sandboxes/Sandboxes.ts"
import { Search } from "../../services/Search.ts"
import { Settle } from "../../services/Settle.ts"
import { Threads } from "../../services/Threads.ts"
import { Worktrees } from "../../services/Worktrees.ts"
import { threadReach } from "./threadReach.ts"
import {
  DEFAULT_LIST_LIMIT,
  Effort,
  HERE,
  isThreadAttention,
  isThreadSnoozed,
  listedThread,
  ListLimit,
  matchesListStatus,
  NewWorktree,
  type Place,
  projectLabels,
  ReadLimit,
  readRemoteThread,
  readWhenIdle,
  readWhenRemoteIdle,
  renderThread,
  SearchLimit,
  searchThreads,
  sortConductorThreads,
  ThreadListScope,
  ThreadListStatus,
} from "./threadViews.ts"
import {
  agentMayNotStart,
  askedBy,
  FAILURE_LIMIT,
  isStopping,
  userWroteAfterStop,
} from "../../../shared/threadLifecycle.ts"
import * as McpTool from "./tool.ts"

const UserAsked = Schema.Boolean.annotate({
  description:
    "Set to true only when the user asked in this conversation to start this very thread again. Needed for a thread the user stopped, and for one that failed or was interrupted several times in a row. Refused unless the user wrote here after the thread stopped. A message about something else is not a request.",
})

const whyNotRestart = (thread: Thread) => {
  const held = agentMayNotStart(thread)
  if (held === "stopped")
    return `The user stopped thread ${thread.id}. Do not start it again on your own. Pass \`userAsked: true\` only when the user asked for it.`
  if (held === "failing")
    return `Thread ${thread.id} failed or was interrupted ${FAILURE_LIMIT} times in a row, so only the user can start it again. Tell them what went wrong. Pass \`userAsked: true\` once they ask for it.`
  return null
}

export const WAIT_LIMIT = Duration.minutes(4)

const TargetThreadId = Schema.String.annotate({
  description:
    "Id of a thread in this project, on this machine or on another of the user's machines, a thread created by this thread, or, in a project's conversation, a thread in one of its folders.",
})
const AnyThreadId = Schema.String.annotate({
  description:
    "Id of a thread in any project on this machine, or in this project on another of the user's machines. A project's conversation can also pass a thread of one of its folders on another machine.",
})

const RunOn = RunsOn.annotate({
  description:
    "Where the thread runs. `cloud` starts it on a new boat.dev sandbox of its own, with a clone of the project's GitHub repository, from the template in Settings > Sandboxes; the call then takes a minute or two. `here` runs it on this machine even when memory is short. Leave it out to follow the user's setting in Settings > Sandboxes.",
})

const SendMode = Schema.Literals(["steer", "queue"]).annotate({
  description:
    "`steer` (default) delivers into a running turn or starts a new turn. `queue` queues the message to run after the current turn ends.",
})

const ManageThreadAction = Schema.Literals([
  "settle",
  "reopen",
  "archive",
  "snooze",
  "unsnooze",
  "pin",
  "unpin",
  "rename",
  "continue",
  "resume_at_reset",
  "switch_account",
  "switch_model",
  "cancel_scheduled",
]).annotate({
  description:
    "Action to run on the target thread: `settle` (move out of active threads and stop processes), `reopen` (unsettle or unarchive), `archive` (archive thread; fails if worktree is dirty unless `discardChanges` is true), `snooze` (pause until `until` ISO timestamp), `unsnooze`, `pin`, `unpin`, `rename` (with `title`), `continue` (continue an interrupted thread), `resume_at_reset` (enable/disable auto-resume on a quota-limited thread via `enabled`), `switch_account` (move to `accountId` or null for default, optionally `resend`), `switch_model` (update `provider`, `model`, `effort`, or `accessMode`), or `cancel_scheduled` (cancel `scheduledId`).",
})

const RespondKind = Schema.Literals(["approval", "question"]).annotate({
  description:
    "Whether you are responding to a pending `approval` or a pending `question` request shown by `read_thread`.",
})

export const ThreadTools = Toolkit.make(
  McpTool.make("create_thread", {
    description:
      "Start another thread in this project and send it a first prompt. It appears in the user's sidebar at once and runs on its own; this call returns its id without waiting for it. Defaults to this thread's provider and model, and the model's default effort. It shows nested under this thread in the sidebar unless `nested` is false. Pass `worktree` to run it in a new git worktree, `machine` to run it on another of the user's machines, and `runOn: \"cloud\"` to run it on a new cloud sandbox. A project's conversation passes `project` with the id of the folder to start it in. Follow up with wait_for_thread to get its reply, send_to_thread to steer it, and stop_thread to interrupt it.",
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
            'Only in a project\'s conversation: id of the folder to start the thread in, from the folders listed in your <project> instructions. Combine with `runOn: "cloud"` for a boat.dev sandbox or `machine` for a paired machine. Defaults to this project.',
        }),
      ),
      runOn: Schema.optionalKey(RunOn),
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
      "List the user's machines that HinaCode connects: id, name, and whether each has a project for this GitHub repository, which create_thread needs to run a thread there. `self` marks this machine. In a project's conversation, pass `project` with one of your folder ids to check machines for that folder's repository. When a machine has no such project, ask the user to add it there.",
    parameters: Schema.Struct({
      project: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Optional folder id from your <project> instructions to check which machines hold its repository.",
        }),
      ),
    }),
  }),
  McpTool.make("list_threads", {
    description:
      "List threads and their status. Defaults to non-archived threads in this project plus threads this one started and same-repository remote threads. A project's conversation can pass `scope: 'all'` or `project` to see every thread in its folders, `status: 'attention'` to find threads waiting on approval/questions, quota-limited, or interrupted, `limit` to cap results, and `summary: true` to get compact counts by status and project plus the attention list for large workspaces (100+ threads). Returns JSON `{ projects, threads }`. A thread's `project` is a key of `projects`; that entry has the `id` to pass to other tools and the folder `path`, or the `machine` it is on and, when known, its `power`. An absent `project` means this thread's own, `branch` no worktree (null: branch unknown), `createdBy` the user, and any other field no or none.",
    parameters: Schema.Struct({
      scope: Schema.optionalKey(ThreadListScope),
      project: Schema.optionalKey(
        Schema.String.annotate({
          description: "Only in a project's conversation: list the threads of this folder id.",
        }),
      ),
      status: Schema.optionalKey(ThreadListStatus),
      includeSettled: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Include settled threads. Defaults to true unless `status` excludes them.",
        }),
      ),
      includeArchived: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Include archived threads. Defaults to false unless `status` is `archived`.",
        }),
      ),
      limit: Schema.optionalKey(ListLimit),
      summary: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Return a compact fleet summary object (`total`, `counts`, `byProject`, and `attention` threads) instead of a flat list. Ideal when managing dozens or hundreds of threads.",
        }),
      ),
    }),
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
      "Read another thread, of any project on this machine or of this project on another of the user's machines: its status, agent, model, account, usage limit, scheduled messages, active todos, workspace, linked pull requests, pending approvals/questions/secrets (with request_id and question_id), and latest messages. Consecutive tool calls share one line that marks only the ones not done, and edited files are relative to its workspace.",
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
      "Send, queue, or schedule a message on another thread in this project, on another of the user's machines, or, in a project's conversation, in one of its folders. With `mode: 'steer'` (default), a running thread gets it as steering input and an idle one starts a new turn. With `mode: 'queue'`, it waits behind the current turn. With `sendAt` (ISO-8601 timestamp), HinaCode sends it at that time. `effort` applies from this message on. `model` can only change before the thread's first turn starts.",
    parameters: Schema.Struct({
      threadId: TargetThreadId,
      prompt: Schema.String.annotate({ description: "The user message to send." }),
      mode: Schema.optionalKey(SendMode),
      sendAt: Schema.optionalKey(
        Schema.String.annotate({
          description: "Optional ISO-8601 timestamp to schedule delivery for later instead of sending immediately.",
        }),
      ),
      model: Schema.optionalKey(Schema.String.annotate({ description: "Model id for the thread's provider." })),
      effort: Schema.optionalKey(Effort),
      userAsked: Schema.optionalKey(UserAsked),
    }),
  }),
  McpTool.make("stop_thread", {
    description:
      "Interrupt the running turn of another thread in this project, on another of the user's machines, or, in a project's conversation, in one of its folders. Does nothing if it is idle.",
    parameters: Schema.Struct({ threadId: TargetThreadId }),
  }),
  McpTool.make("manage_thread", {
    description:
      "Perform a human-level lifecycle or recovery action on another thread: settle, reopen (unsettle/unarchive), archive, snooze/unsnooze, pin/unpin, rename, continue an interrupted turn, enable/disable auto-resume at quota reset, switch account (to recover from quota limits), switch provider/model/effort/accessMode, or cancel a scheduled message.",
    parameters: Schema.Struct({
      threadId: TargetThreadId,
      action: ManageThreadAction,
      discardChanges: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "For `archive`: discard uncommitted worktree changes when archiving. Defaults to false.",
        }),
      ),
      until: Schema.optionalKey(
        Schema.String.annotate({ description: "For `snooze`: ISO-8601 timestamp in the future to snooze until." }),
      ),
      title: Schema.optionalKey(Schema.String.annotate({ description: "For `rename`: new thread title." })),
      enabled: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "For `resume_at_reset`: true to auto-resume when quota resets, false to cancel. Defaults to true.",
        }),
      ),
      accountId: Schema.optionalKey(
        Schema.NullOr(Schema.String).annotate({
          description: "For `switch_account`: target account id from `list_accounts`, or null for the default account.",
        }),
      ),
      resend: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "For `switch_account`: resend the last user message immediately after switching. Defaults to true when the thread is quota-limited, false otherwise.",
        }),
      ),
      provider: Schema.optionalKey(ProviderId),
      model: Schema.optionalKey(Schema.String.annotate({ description: "For `switch_model`: target model id." })),
      effort: Schema.optionalKey(
        Schema.NullOr(Schema.String).annotate({
          description: "For `switch_model`: reasoning effort, or null for the model default.",
        }),
      ),
      accessMode: Schema.optionalKey(AccessMode),
      scheduledId: Schema.optionalKey(
        Schema.String.annotate({
          description: "For `cancel_scheduled`: id of the scheduled message from `read_thread`.",
        }),
      ),
      userAsked: Schema.optionalKey(UserAsked),
    }),
  }),
  McpTool.make("respond_to_thread", {
    description:
      "Answer a pending approval or question on another thread. Call `read_thread` first to inspect the exact `request_id`, approval details, or question `question_id` and options. Cannot answer secret requests, or approvals marked `user_only`: escalate those to the user instead.",
    parameters: Schema.Struct({
      threadId: TargetThreadId,
      kind: RespondKind,
      requestId: Schema.String.annotate({ description: "The pending `request_id` reported by `read_thread`." }),
      decision: Schema.optionalKey(
        ApprovalDecision.annotate({
          description: "Required when `kind` is `approval`: `allow`, `allow_for_session`, or `deny`.",
        }),
      ),
      note: Schema.optionalKey(
        Schema.String.annotate({ description: "Optional note passed with an approval decision (especially on deny)." }),
      ),
      answers: Schema.optionalKey(
        QuestionAnswers.annotate({
          description:
            "Required when `kind` is `question`: map from each `question_id` (from `read_thread`) to an array of selected option labels or free-text answers. Pass `{}` to skip.",
        }),
      ),
    }),
  }),
  McpTool.make("list_accounts", {
    description:
      "List configured agent accounts and live provider quota/rate limits on this machine. Use this before `manage_thread` with `action: 'switch_account'` when a thread hits a usage limit.",
  }),
  McpTool.make("open_thread", {
    description:
      "Navigate the user's HinaCode desktop window directly to a thread and focus it. Use only when the user asks to jump to a thread or must act in that thread directly (such as entering a secret or reviewing a diff). For ordinary references, write `@thread:<id>` in your reply instead.",
    parameters: Schema.Struct({
      threadId: AnyThreadId,
    }),
  }),
  McpTool.make("settle_thread", {
    description:
      "Settle this thread when your current turn ends, to move it out of the user's active threads once the work is finished and nothing waits on the user, such as when its pull request merged or the question is answered. Settling stops this thread's terminals, dev servers, background tasks and sub-agents. A new message from the user reopens it. Fails in a side chat or if the user pinned this thread. Nothing settles if another message starts a turn first.",
  }),
)

const noCloudThread = (message: string, runOn: typeof RunOn.Type | undefined) =>
  `No thread was started. ${message}${runOn === undefined ? ' The user\'s setting sends new threads to the cloud now, all of them or because this machine is short on memory. Ask the user before you pass `runOn: "here"`.' : ""}`

const failMessage = (error: { readonly message: string }) => ({ message: error.message })

export const threadToolsLayer = ThreadTools.toLayer(
  Effect.gen(function* () {
    const runner = yield* AgentRunner
    const accounts = yield* AgentAccounts
    const threads = yield* Threads
    const messages = yield* Messages
    const events = yield* Events
    const worktrees = yield* Worktrees
    const pullRequests = yield* PullRequests
    const projects = yield* Projects
    const search = yield* Search
    const settle = yield* Settle
    const peers = yield* Peers
    const sandboxes = yield* Sandboxes
    const placement = yield* Placement
    const startServices = yield* Effect.context<Placement | Threads>()
    const fs = yield* FileSystem.FileSystem
    const { identity } = yield* RemoteAccess

    const { startedBy, repositoryOf, elsewhere } = yield* threadReach

    const BRIEF_MAX_CHARS = 16_000
    const capText = (value: string | null) =>
      value === null || value.length <= BRIEF_MAX_CHARS ? value : `${value.slice(0, BRIEF_MAX_CHARS)}\n[truncated]`

    const readBrief = (project: Pick<Project, "name" | "rootPath">): Effect.Effect<ProjectBrief> =>
      Effect.all(
        {
          name: Effect.succeed(project.name),
          instructions: fs.readFileString(join(project.rootPath, INSTRUCTIONS_FILE)).pipe(
            Effect.map(capText),
            Effect.orElseSucceed(() => null),
          ),
          memory: fs.readFileString(join(project.rootPath, MEMORY_FILE)).pipe(
            Effect.map(capText),
            Effect.orElseSucceed(() => null),
          ),
        },
        { concurrency: "unbounded" },
      )

    const fallbackBriefPrefix = (brief: ProjectBrief) => {
      const parts = [brief.instructions?.trim(), brief.memory?.trim()].filter(
        (part): part is string => part !== undefined && part !== "",
      )
      return parts.length === 0
        ? ""
        : `<project-brief name="${brief.name.replace(/"/g, "'")}">\n${parts.join("\n\n")}\n</project-brief>\n\n`
    }

    const resolveOwnership = (caller: Thread) =>
      Effect.gen(function* () {
        const own = yield* projects.get(caller.projectId)
        if (own.kind === "bot") {
          return { ownerProjectId: own.id, projectBrief: yield* readBrief(own) }
        }
        const explicitOwner = caller.ownerProjectId ?? null
        if (explicitOwner !== null) {
          const owner = yield* projects
            .get(explicitOwner)
            .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
          if (owner !== null && owner.kind === "bot") {
            return { ownerProjectId: owner.id, projectBrief: yield* readBrief(owner) }
          }
          return { ownerProjectId: explicitOwner, projectBrief: caller.projectBrief ?? null }
        }
        return { ownerProjectId: null, projectBrief: caller.projectBrief ?? null }
      })

    const publishThread = (thread: Thread) => events.publish({ type: "thread.updated", thread })

    const manageableThread = (targetId: string) =>
      Effect.gen(function* () {
        const caller = yield* threads.get(yield* McpTool.CallingThread)
        const target = yield* threads
          .get(targetId)
          .pipe(
            Effect.catchTag("NotFoundError", () => Effect.fail({ message: `Thread ${targetId} no longer exists.` })),
          )
        if (target.projectId === caller.projectId) return target
        const callerProject = yield* projects.get(caller.projectId)
        const isBot = callerProject.kind === "bot"
        if ((yield* startedBy(caller, isBot))(target)) return target
        if (isBot) {
          if (worksIn(callerProject, target.projectId)) return target
          return yield* Effect.fail({ message: `Thread ${targetId} is not in a folder of this project.` })
        }
        return yield* Effect.fail({ message: `Thread ${targetId} is not in this project.` })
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
        const own = yield* projects.get(caller.projectId)
        if (own.kind !== "bot") {
          return yield* Effect.fail({
            message:
              "Only a project's conversation can start a thread in another folder. Leave out `project` to start it in this one.",
          })
        }
        if (!own.folderIds.includes(projectId)) {
          return yield* Effect.fail({
            message: `This project has no folder ${projectId}. Use an id from the folders listed in your <project> instructions, or add the folder with add_project_folders.`,
          })
        }
        return projectId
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

    const locate = (targetId: string, scope: "manageable" | "anyProject") =>
      Effect.gen(function* () {
        const here = yield* threads
          .get(targetId)
          .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined)))
        if (here !== undefined) {
          return scope === "anyProject"
            ? yield* anyLocalThread(targetId)
            : { thread: yield* manageableThread(targetId), place: HERE }
        }
        const caller = yield* threads.get(yield* McpTool.CallingThread)
        const gone = { message: `Thread ${targetId} no longer exists.` }
        const found = (yield* elsewhere(caller).pipe(
          Effect.mapError((error) => ({
            message: `Thread ${targetId} is not on this machine, and the other machines are out of reach: ${error.message}`,
          })),
        )).find(({ thread }) => thread.id === targetId)
        if (found === undefined) return yield* Effect.fail(gone)
        const place: Place = { here: false, machine: found.machine, power: found.power }
        return { thread: found.thread, place }
      })

    const peerThread = (targetId: string) =>
      Effect.flatMap(McpTool.CallingThread, (callerId) =>
        targetId === callerId
          ? Effect.fail({ message: "That is this thread. Use your own turn instead." })
          : locate(targetId, "manageable"),
      )

    const speaksForProject = Effect.gen(function* () {
      const caller = yield* threads.get(yield* McpTool.CallingThread)
      return (yield* projects.get(caller.projectId)).kind === "bot"
    })

    const mayRestart = (target: Thread, here: boolean, userAsked: boolean) =>
      Effect.gen(function* () {
        const caller = yield* threads.get(yield* McpTool.CallingThread)
        const by = `thread:${caller.id}`
        const wroteAt = userAsked ? yield* messages.userWroteAt(caller.id) : null
        if (wroteAt !== null && userWroteAfterStop(target, wroteAt)) {
          if (here) {
            yield* pullRequests.resetCi(target.id)
            yield* threads.forgetFailures(target.id)
          }
          return { by: askedBy(caller.id, wroteAt) }
        }
        const refusal = whyNotRestart(target)
        const isForeign = target.status === "interrupted" && target.ownerProjectId !== caller.projectId
        const isHeld = refusal !== null || (isForeign && (yield* projects.get(caller.projectId)).kind === "bot")
        if (!isHeld) return { by }
        if (userAsked && isStopping(target)) {
          return yield* Effect.fail({
            message: `Thread ${target.id} is still stopping. Try again when it has stopped.`,
          })
        }
        return yield* Effect.fail({
          message: userAsked
            ? `The user has not written in this conversation since thread ${target.id} stopped. Ask them whether to start it again.`
            : (refusal ??
              `Thread ${target.id} was interrupted and is not one of this project's threads. Pass \`userAsked: true\` only when the user asked you to continue it.`),
        })
      })

    const readThread = (targetId: string, limit: number | undefined) =>
      Effect.gen(function* () {
        const { thread: target, place } = yield* locate(targetId, "anyProject")
        if (!place.here) return yield* readRemoteThread(peers, target, place, limit)
        const { worktreeId } = target
        const [transcript, worktree, project, links] = yield* Effect.all([
          runner.transcript(targetId),
          worktreeId === null
            ? Effect.succeed(null)
            : worktrees.get(worktreeId).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null))),
          projects.get(target.projectId),
          pullRequests.list(targetId),
        ])
        return renderThread({
          thread: target,
          place,
          transcript,
          worktree,
          project,
          pullRequestUrls: links.map((link) => link.url),
          limit,
        })
      })

    return ThreadTools.of({
      create_thread: ({ title, prompt, provider, model, effort, worktree, machine, project, runOn, nested = true }) =>
        Effect.gen(function* () {
          const threadId = yield* McpTool.CallingThread
          const caller = yield* threads.get(threadId)
          const callerProject = yield* projects.get(caller.projectId)
          const chosen = callerProject.kind === "bot" ? (callerProject.threadModel ?? null) : null
          const base = chosen ?? { provider: caller.provider, model: caller.model, effort: undefined }
          const sameProvider = provider === undefined || provider === base.provider
          if (model === undefined && !sameProvider) {
            return yield* Effect.fail({
              message: "Pass `model` when `provider` differs from the default for new threads.",
            })
          }
          const { ownerProjectId, projectBrief } = yield* resolveOwnership(caller)
          const fromProject = callerProject.kind === "bot"
          const options = {
            title,
            provider: provider ?? base.provider,
            model: model ?? base.model,
            effort:
              effort ?? (sameProvider && (model ?? base.model) === base.model ? (base.effort ?? undefined) : undefined),
            accessMode: caller.accessMode,
            worktree,
            createdBy: threadAuthor(threadId),
            ownerProjectId,
            projectBrief,
          }
          if (machine !== undefined && runOn !== undefined) {
            return yield* Effect.fail({ message: "Pass either `machine` or `runOn`, not both." })
          }
          if (project === undefined && callerProject.kind === "bot") {
            return yield* Effect.fail({
              message: "Pass `project` with the id of the folder this work is for, from your <project> instructions.",
            })
          }
          const projectId = project === undefined ? caller.projectId : yield* workerProject(caller, project)
          if (machine !== undefined && machine !== identity.id) {
            const repository = yield* repositoryOf(projectId)
            if (repository === undefined) {
              return yield* Effect.fail({ message: NO_GITHUB_ORIGIN })
            }
            const target = (yield* otherMachines(repository).pipe(
              Effect.mapError((error) => ({ message: `The other machines are out of reach: ${error.message}` })),
            )).find(({ id }) => id === machine)
            if (target === undefined) {
              return yield* Effect.fail({ message: `No machine has id ${machine}. Call list_machines for the ids.` })
            }
            const targetProjectId = target.projectIds[0]
            if (targetProjectId === undefined) {
              return yield* Effect.fail({
                message: `${target.name} has no project for ${repository}. Ask the user to add ${repository} as a project on ${target.name}, then try again.`,
              })
            }
            const thread = yield* peers.ask("threads.create", { projectId: targetProjectId, ...options })
            if (worktree !== undefined && thread.worktreeId === null) {
              return yield* Effect.fail({
                message: `${target.name} runs an older HinaCode that ignores \`worktree\`, so thread ${thread.id} was created there without one and not started. Ask the user to update HinaCode on ${target.name}.`,
              })
            }
            const deliveredPrompt =
              options.projectBrief !== null && (thread.ownerProjectId ?? null) === null
                ? `${fallbackBriefPrefix(options.projectBrief)}${prompt}`
                : prompt
            yield* peers
              .ask("threads.steer", {
                threadId: thread.id,
                text: deliveredPrompt,
                by: `thread:${threadId}`,
                fromProject,
              })
              .pipe(
                Effect.mapError((error) => ({
                  message: `Created thread ${thread.id} on ${target.name} but could not start its first turn: ${error.message}`,
                })),
              )
            return `Created thread ${thread.id} "${thread.title}" on ${target.name} and sent it the prompt.`
          }
          const place = yield* placement.decide(projectId, machine === undefined ? runOn : "here", ownerProjectId)
          if (place.on === "cloud") {
            const { thread, machine: sandbox } = yield* sandboxes
              .startThread({ projectId, options, prompt, fromProject })
              .pipe(
                Effect.mapError((error) => ({
                  message:
                    "threadId" in error && error.threadId !== undefined
                      ? error.message
                      : noCloudThread(error.message, runOn),
                })),
              )
            return `Created thread ${thread.id} "${thread.title}" on the cloud sandbox ${sandbox.name} and sent it the prompt.`
          }
          const thread = yield* threads.create({
            projectId,
            ...options,
            projectBrief: null,
            parentId: nested ? threadId : undefined,
          })
          yield* events.publish({ type: "thread.updated", thread })
          const messageId = yield* messageIdFromProject(fromProject)
          yield* runner.send(thread.id, prompt, [], { lowMemory: Effect.succeed(place.lowMemory), messageId }).pipe(
            Effect.mapError((error) => ({
              message: `Created thread ${thread.id} but could not start its first turn: ${error.message}`,
            })),
          )
          return `Created thread ${thread.id} "${thread.title}" and sent it the prompt.`
        }),
      list_machines: ({ project }) =>
        Effect.gen(function* () {
          const caller = yield* threads.get(yield* McpTool.CallingThread)
          const targetProjectId = project === undefined ? caller.projectId : yield* workerProject(caller, project)
          const repository = yield* repositoryOf(targetProjectId)
          const others = yield* otherMachines(repository).pipe(Effect.catch(() => Effect.succeed([])))
          return JSON.stringify([
            { id: identity.id, name: identity.name, self: true, hasProject: true },
            ...others.map(({ id, name, projectIds }) => ({ id, name, hasProject: projectIds.length > 0 })),
          ])
        }),
      list_threads: ({ scope, project, status, includeSettled, includeArchived = false, limit, summary = false }) =>
        Effect.gen(function* () {
          const threadId = yield* McpTool.CallingThread
          const caller = yield* threads.get(threadId)
          const allProjects = yield* projects.list
          const projectsById = new Map<string, Project>(allProjects.map((entry) => [entry.id, entry]))
          const callerProject = projectsById.get(caller.projectId)
          const isBot = callerProject?.kind === "bot"

          if ((scope === "all" || project !== undefined) && (callerProject === undefined || !isBot)) {
            return yield* Effect.fail({
              message: "Only a project's conversation can list threads of other folders. Omit `scope` and `project`.",
            })
          }
          if (project !== undefined && callerProject !== undefined && !worksIn(callerProject, project)) {
            return yield* Effect.fail({ message: `This project has no folder ${project}.` })
          }

          const nowMs = yield* Clock.currentTimeMillis
          const all = yield* threads.list
          const branches = new Map(
            (yield* worktrees.list)
              .filter((worktree) => worktree.status !== "removed")
              .map((worktree) => [worktree.id, worktree.branch]),
          )
          const startedHere = yield* startedBy(caller, isBot)
          const effectiveScope = scope ?? (project !== undefined ? "all" : "mine")

          const local =
            effectiveScope === "all"
              ? all.filter((thread) => {
                  if (project !== undefined) return thread.projectId === project
                  return (
                    startedHere(thread) || (callerProject !== undefined && worksIn(callerProject, thread.projectId))
                  )
                })
              : all.filter((thread) => thread.projectId === caller.projectId || startedHere(thread))

          const reachable = yield* elsewhere(caller).pipe(Effect.catch(() => Effect.succeed([])))
          const scopedRepository = project === undefined ? undefined : yield* repositoryOf(project)
          const isListed = (entry: (typeof reachable)[number]) => {
            if (project !== undefined)
              return scopedRepository !== undefined && entry.project.repository === scopedRepository
            return effectiveScope === "all" || !isBot || startedHere(entry.thread)
          }
          const others = reachable.filter(isListed)
          const otherProjects = new Map(others.map((entry) => [entry.project.id, entry]))
          const describeProject = (projectId: string) => {
            const own = projectsById.get(projectId)
            if (own !== undefined) return { id: projectId, name: own.name, path: own.rootPath }
            const other = otherProjects.get(projectId)
            return {
              id: projectId,
              name: other?.project.name,
              machine: other?.machine ?? "another machine",
              power: other?.power,
            }
          }
          const projectTable = (projectIds: ReadonlyArray<string>) => {
            const keys = new Map([...new Set(projectIds)].map((id, index) => [id, `p${index + 1}`]))
            const table = Object.fromEntries([...keys].map(([id, key]) => [key, describeProject(id)]))
            return { keys, table }
          }
          const otherBranches = new Map(
            others.length === 0
              ? []
              : (yield* peers.ask("worktrees.list", undefined).pipe(Effect.catch(() => Effect.succeed([])))).map(
                  (worktree) => [worktree.id, worktree.branch],
                ),
          )
          const localIds = new Set(all.map((thread) => thread.id))

          const combined = [
            ...local.map((thread) => ({ thread, branches })),
            ...others
              .filter(({ thread }) => !localIds.has(thread.id))
              .map(({ thread }) => ({ thread, branches: otherBranches })),
          ].filter(({ thread }) => thread.status !== "draft")

          const formatEntry = (entry: (typeof combined)[number], keys: ReadonlyMap<string, string>) => {
            const { thread } = entry
            const { branch, createdBy, ...listed } = listedThread(
              thread,
              thread.worktreeId && entry.branches.get(thread.worktreeId),
              nowMs,
            )
            return {
              ...listed,
              ...(thread.projectId === caller.projectId ? {} : { project: keys.get(thread.projectId) }),
              ...(thread.worktreeId === null ? {} : { branch }),
              ...(createdBy === "user" ? {} : { createdBy }),
              ...(thread.id === threadId ? { self: true } : {}),
            }
          }

          if (summary) {
            const counts = {
              running: 0,
              awaiting_approval: 0,
              limited: 0,
              interrupted: 0,
              idle: 0,
              settled: 0,
              snoozed: 0,
              archived: 0,
            }
            const byProjectMap = new Map<
              string,
              { projectId: string; active: number; running: number; attention: number }
            >()
            for (const { thread } of combined) {
              if (thread.status === "archived") {
                counts.archived += 1
                continue
              }
              if (thread.settledAt !== null) counts.settled += 1
              if (isThreadSnoozed(thread, nowMs)) counts.snoozed += 1
              if (thread.status === "running") counts.running += 1
              else if (thread.status === "awaiting_approval") counts.awaiting_approval += 1
              else if (thread.status === "limited") counts.limited += 1
              else if (thread.status === "interrupted") counts.interrupted += 1
              else if (thread.status === "idle") counts.idle += 1

              if (thread.settledAt === null) {
                const entry = byProjectMap.get(thread.projectId) ?? {
                  projectId: thread.projectId,
                  active: 0,
                  running: 0,
                  attention: 0,
                }
                entry.active += 1
                if (thread.status === "running") entry.running += 1
                if (isThreadAttention(thread)) entry.attention += 1
                byProjectMap.set(thread.projectId, entry)
              }
            }
            const attentionEntries = sortConductorThreads(
              combined.filter(({ thread }) => isThreadAttention(thread) && thread.id !== threadId),
            )
            const cap = limit ?? DEFAULT_LIST_LIMIT
            const attention = attentionEntries.slice(0, cap)
            const { keys, table } = projectTable([
              ...byProjectMap.keys(),
              ...attention.map(({ thread }) => thread.projectId),
            ])
            return JSON.stringify({
              projects: table,
              total: combined.filter(({ thread }) => thread.status !== "archived").length,
              counts,
              byProject: [...byProjectMap.values()]
                .toSorted((a, b) => b.attention - a.attention || b.running - a.running || b.active - a.active)
                .map(({ projectId, ...counted }) => ({ project: keys.get(projectId), ...counted })),
              attentionTotal: attentionEntries.length,
              attention: attention.map((entry) => formatEntry(entry, keys)),
            })
          }

          const showArchived = includeArchived || status === "archived"
          const showSettled = includeSettled ?? status !== "active"
          const filtered = combined.filter(({ thread }) => {
            if (!showArchived && thread.status === "archived") return false
            if (status !== undefined) return matchesListStatus(thread, status, nowMs)
            if (!showSettled && thread.settledAt !== null) return false
            return true
          })

          const ordered =
            effectiveScope === "all" || status !== undefined || limit !== undefined
              ? sortConductorThreads(filtered)
              : filtered
          const capped =
            limit !== undefined
              ? ordered.slice(0, limit)
              : effectiveScope === "all"
                ? ordered.slice(0, DEFAULT_LIST_LIMIT)
                : ordered

          const { keys, table } = projectTable(
            capped.flatMap(({ thread }) => (thread.projectId === caller.projectId ? [] : [thread.projectId])),
          )
          return JSON.stringify({ projects: table, threads: capped.map((entry) => formatEntry(entry, keys)) })
        }),
      search_threads: ({ query, limit }) =>
        Effect.gen(function* () {
          const self = yield* McpTool.CallingThread
          const [caller, all, labels, everyProject] = yield* Effect.all([
            threads.get(self),
            threads.list,
            projectLabels(projects),
            projects.list,
          ])
          const coordinators = new Map(
            everyProject.flatMap((project) =>
              project.kind === "bot" ? [[project.id, project.peerMessages === true]] : [],
            ),
          )
          const ownId = coordinators.has(caller.projectId) ? caller.projectId : (caller.ownerProjectId ?? null)
          const visible = all.filter(({ projectId, ownerProjectId = null }) => {
            const isConversation = coordinators.has(projectId)
            const belongsTo = isConversation ? projectId : ownerProjectId
            if (belongsTo === null || belongsTo === ownId) return true
            return coordinators.get(belongsTo) === true && !(isConversation && ownId !== null)
          })
          return yield* searchThreads({ threads: visible, labels, search }, query, { limit, self })
        }).pipe(Effect.mapError(failMessage)),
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
      send_to_thread: ({ threadId: targetId, prompt, mode = "steer", sendAt, model, effort, userAsked = false }) =>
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
          const sender = yield* mayRestart(target, here, userAsked)
          const fromProject = yield* speaksForProject
          const messageId = yield* messageIdFromProject(fromProject)
          if (sendAt !== undefined) {
            if (!here) {
              return yield* Effect.fail({
                message: "Scheduling a message is only supported for threads on this machine.",
              })
            }
            const parsed = Date.parse(sendAt)
            if (!Number.isFinite(parsed)) {
              return yield* Effect.fail({
                message: `"${sendAt}" is not a valid ISO-8601 timestamp for \`sendAt\`.`,
              })
            }
            yield* runner.schedule({ threadId: targetId, text: prompt, attachments: [], sendAt, messageId, ...sender })
            return `Scheduled message on thread ${targetId} for ${sendAt}.`
          }
          if (model !== undefined || effort !== undefined) {
            const patch = { id: targetId, model, effort }
            yield* here
              ? threads.update(patch).pipe(Effect.tap((thread) => events.publish({ type: "thread.updated", thread })))
              : peers.ask("threads.update", patch)
          }
          const lowMemory = yield* Effect.provide(lowMemoryAtFirstTurn(targetId), startServices)
          if (mode === "queue") {
            yield* here
              ? runner.queue(targetId, prompt, [], { fromUser: true, lowMemory, messageId })
              : peers.ask("threads.queue", {
                  threadId: targetId,
                  text: prompt,
                  fromProject,
                  ...sender,
                })
            return `Queued message on thread ${targetId}.`
          }
          yield* here
            ? runner.steer(targetId, prompt, [], { lowMemory, messageId })
            : peers.ask("threads.steer", {
                threadId: targetId,
                text: prompt,
                fromProject,
                ...sender,
              })
          return isThreadBusy(target.status)
            ? `Steered the running turn of thread ${targetId}.`
            : `Started a new turn on thread ${targetId}.`
        }).pipe(Effect.mapError(failMessage)),
      stop_thread: ({ threadId: targetId }) =>
        Effect.gen(function* () {
          const {
            place: { here },
          } = yield* peerThread(targetId)
          const by = `thread:${yield* McpTool.CallingThread}`
          yield* here ? runner.interrupt(targetId, by) : peers.ask("threads.interrupt", { threadId: targetId, by })
          return `Interrupted thread ${targetId}.`
        }),
      manage_thread: ({
        threadId: targetId,
        action,
        discardChanges,
        until,
        title,
        enabled = true,
        accountId,
        resend,
        provider,
        model,
        effort,
        accessMode,
        scheduledId,
        userAsked = false,
      }) =>
        Effect.gen(function* () {
          const {
            thread: target,
            place: { here },
          } = yield* peerThread(targetId)

          const requireLocal = (label: string) =>
            here
              ? Effect.void
              : Effect.fail({ message: `Action \`${label}\` is only supported for threads on this machine.` })

          switch (action) {
            case "settle": {
              const updated = yield* here
                ? settle.settle(targetId).pipe(Effect.tap(publishThread))
                : peers.ask("threads.settle", { threadId: targetId })
              return `Settled thread ${updated.id} "${updated.title}".`
            }
            case "reopen": {
              const isArchived = target.status === "archived"
              const updated = yield* here
                ? (isArchived ? threads.unarchive(targetId) : threads.unsettle(targetId)).pipe(
                    Effect.tap(publishThread),
                  )
                : peers.ask(isArchived ? "threads.unarchive" : "threads.unsettle", { threadId: targetId })
              return `Reopened thread ${updated.id} "${updated.title}".`
            }
            case "archive": {
              const updated = yield* here
                ? threads.archive(targetId, { discardChanges }).pipe(Effect.tap(publishThread))
                : peers.ask("threads.archive", { threadId: targetId, discardChanges })
              return `Archived thread ${updated.id} "${updated.title}".`
            }
            case "snooze": {
              if (until === undefined || !Number.isFinite(Date.parse(until))) {
                return yield* Effect.fail({
                  message: "Pass a valid ISO-8601 timestamp in `until` to snooze a thread.",
                })
              }
              if (Date.parse(until) <= (yield* Clock.currentTimeMillis)) {
                return yield* Effect.fail({ message: "`until` must be in the future." })
              }
              const patch = { id: targetId, snoozedUntil: until }
              const updated = yield* here
                ? threads.update(patch).pipe(Effect.tap(publishThread))
                : peers.ask("threads.update", patch)
              return `Snoozed thread ${updated.id} "${updated.title}" until ${until}.`
            }
            case "unsnooze": {
              const patch = { id: targetId, snoozedUntil: null }
              const updated = yield* here
                ? threads.update(patch).pipe(Effect.tap(publishThread))
                : peers.ask("threads.update", patch)
              return `Unsnoozed thread ${updated.id} "${updated.title}".`
            }
            case "pin":
            case "unpin": {
              const pinned = action === "pin"
              const patch = { id: targetId, pinned }
              const updated = yield* here
                ? threads.update(patch).pipe(Effect.tap(publishThread))
                : peers.ask("threads.update", patch)
              return `${pinned ? "Pinned" : "Unpinned"} thread ${updated.id} "${updated.title}".`
            }
            case "rename": {
              const nextTitle = title?.trim() ?? ""
              if (nextTitle === "") {
                return yield* Effect.fail({ message: "Pass a non-empty `title` for `rename`." })
              }
              const patch = { id: targetId, title: nextTitle }
              const updated = yield* here
                ? threads.update(patch).pipe(Effect.tap(publishThread))
                : peers.ask("threads.update", patch)
              return `Renamed thread ${updated.id} to "${updated.title}".`
            }
            case "continue": {
              if (target.status !== "interrupted") {
                return yield* Effect.fail({
                  message: `Thread ${targetId} is ${target.status}, not interrupted. Use send_to_thread to send a prompt instead.`,
                })
              }
              const sender = yield* mayRestart(target, here, userAsked)
              yield* here
                ? runner.continueInterrupted(targetId)
                : peers.ask("threads.continue", { threadId: targetId, ...sender })
              return `Continued interrupted thread ${targetId}.`
            }
            case "resume_at_reset": {
              yield* requireLocal("resume_at_reset")
              if (enabled) yield* mayRestart(target, here, userAsked)
              const updated = yield* runner.resumeAtReset(targetId, enabled)
              const at = updated.usageLimit?.reset?.at
              return enabled
                ? `Scheduled thread ${targetId} to auto-resume when its quota resets${at === undefined ? "" : ` (${at})`}.`
                : `Cancelled auto-resume at quota reset for thread ${targetId}.`
            }
            case "switch_account": {
              yield* requireLocal("switch_account")
              if (accountId === undefined) {
                return yield* Effect.fail({
                  message: "Pass `accountId` (from `list_accounts`, or null for the default account).",
                })
              }
              const shouldResend = resend ?? target.status === "limited"
              if (shouldResend) yield* mayRestart(target, here, userAsked)
              const updated = yield* runner.switchAccount(targetId, accountId, { resend: shouldResend })
              return `Switched thread ${updated.id} to account ${accountId ?? "default"}${shouldResend ? " and resent the last prompt" : ""}.`
            }
            case "switch_model": {
              if (provider === undefined && model === undefined && effort === undefined && accessMode === undefined) {
                return yield* Effect.fail({
                  message: "Pass at least one of `provider`, `model`, `effort`, or `accessMode` for `switch_model`.",
                })
              }
              const switchingProvider = provider !== undefined && provider !== target.provider
              if (switchingProvider && model === undefined) {
                return yield* Effect.fail({
                  message: "Pass `model` when switching `provider`.",
                })
              }
              if (
                !switchingProvider &&
                model !== undefined &&
                model !== target.model &&
                target.providerSessionId !== null
              ) {
                return yield* Effect.fail({
                  message: `Thread ${targetId} has started, so its model stays ${target.model} on ${target.provider}. Pass \`provider\` and \`model\` to switch agents, or pass \`effort\` / \`accessMode\`.`,
                })
              }
              const patch = {
                id: targetId,
                ...(provider === undefined ? {} : { provider }),
                ...(model === undefined ? {} : { model }),
                ...(effort === undefined ? {} : { effort }),
                ...(accessMode === undefined ? {} : { accessMode }),
              }
              const updated = yield* here
                ? (switchingProvider ? runner.switchAgent({ ...patch, provider }) : threads.update(patch)).pipe(
                    Effect.tap((next) =>
                      accessMode === undefined ? Effect.void : runner.setAccessMode(next.id, next.accessMode),
                    ),
                    Effect.tap(publishThread),
                  )
                : peers.ask("threads.update", patch)
              return `Updated thread ${updated.id}: ${updated.provider} / ${updated.model} (effort: ${updated.effort ?? "default"}, access: ${updated.accessMode}).`
            }
            case "cancel_scheduled": {
              yield* requireLocal("cancel_scheduled")
              if (scheduledId === undefined || scheduledId.trim() === "") {
                return yield* Effect.fail({
                  message: "Pass `scheduledId` (from `read_thread`) for `cancel_scheduled`.",
                })
              }
              const removed = yield* runner.unschedule(targetId, scheduledId)
              if (removed === null) {
                return yield* Effect.fail({
                  message: `No scheduled message ${scheduledId} on thread ${targetId}.`,
                })
              }
              return `Cancelled scheduled message ${scheduledId} on thread ${targetId}.`
            }
          }
        }).pipe(Effect.mapError(failMessage)),
      respond_to_thread: ({ threadId: targetId, kind, requestId, decision, note, answers }) =>
        Effect.gen(function* () {
          const {
            place: { here },
          } = yield* peerThread(targetId)
          const transcript = yield* here
            ? runner.transcript(targetId)
            : peers.ask("threads.transcript", { threadId: targetId, compact: true })

          if (kind === "approval") {
            if (decision === undefined) {
              return yield* Effect.fail({
                message: "Pass `decision` (`allow`, `allow_for_session`, or `deny`) when `kind` is `approval`.",
              })
            }
            const pending = transcript.approvals.find((request) => request.id === requestId)
            if (pending === undefined) {
              return yield* Effect.fail({
                message: `No pending approval ${requestId} on thread ${targetId}. Call read_thread to inspect current pending requests.`,
              })
            }
            if (pending.userOnly) {
              return yield* Effect.fail({
                message: `Only the user can answer "${pending.title}". Tell them it is waiting in ${threadMention(targetId)}.`,
              })
            }
            yield* here
              ? runner.respondApproval(requestId, decision, note)
              : peers.ask("approvals.respond", { requestId, decision, ...(note !== undefined && { note }) })
            return `Responded to approval ${requestId} ("${pending.title}") on thread ${targetId} with ${decision}.`
          }

          if (answers === undefined) {
            return yield* Effect.fail({
              message:
                "Pass `answers` (mapping each `question_id` to an array of strings, or `{}` to skip) when `kind` is `question`.",
            })
          }
          const stale = Effect.fail({
            message: `No pending question request ${requestId} on thread ${targetId}. Call read_thread to inspect current pending requests.`,
          })
          if (!transcript.questions.some((request) => request.id === requestId)) return yield* stale
          const delivered = yield* here
            ? runner.respondQuestion(requestId, answers)
            : peers
                .ask("questions.respond", { requestId, answers, by: `thread:${yield* McpTool.CallingThread}` })
                .pipe(Effect.map((answer) => answer !== "stale"))
          if (!delivered) return yield* stale
          return `Answered question request ${requestId} on thread ${targetId}.`
        }).pipe(Effect.mapError(failMessage)),
      list_accounts: () =>
        Effect.gen(function* () {
          const [configured, limits] = yield* Effect.all([accounts.list, runner.limits], {
            concurrency: "unbounded",
          })
          return JSON.stringify({
            accounts: configured.map(({ id, provider, name }) => ({ id, provider, name })),
            limits,
          })
        }).pipe(Effect.mapError(failMessage)),
      open_thread: ({ threadId: targetId }) =>
        Effect.gen(function* () {
          const { thread } = yield* locate(targetId, "anyProject")
          yield* events.publish({ type: "thread.reveal", threadId: thread.id })
          return `Opened ${threadMention(thread.id)} ("${thread.title}") in HinaCode.`
        }).pipe(Effect.mapError(failMessage)),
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
