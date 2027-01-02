import { Effect, Option, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { ProviderId } from "../../../shared/agent.ts"
import {
  isCronExpression,
  type Project,
  type Routine,
  type RoutineSchedule,
  RoutineWebhookFilter,
  RoutineWorkspace,
  worksIn,
} from "../../../shared/domain.ts"
import { threadMention } from "../../../shared/mentions.ts"
import { Projects } from "../../services/Projects.ts"
import { Routines } from "../../services/routines/Routines.ts"
import { Threads } from "../../services/Threads.ts"
import { agentMayNotStart } from "../../../shared/threadLifecycle.ts"
import * as McpTool from "./tool.ts"

const RoutineId = Schema.String.annotate({ description: "The routine's id, as `list_routines` returns it." })

const SaveRoutineParameters = Schema.Struct({
  id: Schema.optionalKey(RoutineId.annotate({ description: "The routine to update. Leave out to create." })),
  project: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Only in a project's conversation when creating a routine: id of one of its folders, where each run starts a thread. Leave out to send the runs to the conversation.",
    }),
  ),
  name: Schema.optionalKey(Schema.String.annotate({ description: "Short name shown in Settings and run titles." })),
  prompt: Schema.optionalKey(
    Schema.String.annotate({
      description: "The first message of every run. The run sees nothing of this thread, so make it self-contained.",
    }),
  ),
  cron: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description:
        "Five cron fields, minute hour day-of-month month day-of-week, in `timezone`. For example `0 9 * * 1-5` is weekdays at 9:00. Pass null for no schedule, so it runs only when started by hand or by its webhook.",
    }),
  ),
  timezone: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "IANA time zone for `cron`, such as Asia/Tokyo. Defaults to the routine's current one, or this machine's.",
    }),
  ),
  enabled: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Pass false to pause the schedule. A new routine is enabled." }),
  ),
  provider: Schema.optionalKey(ProviderId),
  model: Schema.optionalKey(
    Schema.String.annotate({
      description: "Model id, as listed in `<agents>`. Defaults to the provider's default model.",
    }),
  ),
  effort: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({ description: "Reasoning effort the model lists in `<agents>`." }),
  ),
  workspace: Schema.optionalKey(
    RoutineWorkspace.annotate({
      description:
        "local runs in the project folder. worktree gives each run its own git worktree, so runs that change files do not collide. A new routine runs local.",
    }),
  ),
  webhookFilter: Schema.optionalKey(
    Schema.NullOr(RoutineWebhookFilter).annotate({
      description:
        "Optional inbound webhook filter. Pass `{ kind: 'github', events: ['workflow_run'], actions: ['completed'], conclusions: ['failure'], branches: ['main'] }` to trigger only on matching GitHub events. GitHub deliveries whose content comes from a fork, or that do not show where it comes from, never start a run, with or without a filter. So use workflow_run for CI: check_run and check_suite rarely show it, and workflow_job, merge_group and less common events never do. Comments on pull requests never start one either, because GitHub does not say which repository the pull request comes from. `actions`, `conclusions` and `workflows` apply only to events that carry one, so a push passes them. Every GitHub event reaches the prompt as a short summary with the ids, state, branch, commit, logins, commit messages and link that the event has. Titles, descriptions, comments and job names stay out, so tell the prompt to read those with `gh` when it needs them. `inputs` and `client_payload` stay out too, and `gh` cannot read them. `workflows` cannot be combined with check_suite, which carries no workflow name. Pass null to accept every authenticated webhook.",
    }),
  ),
})
type SaveInput = typeof SaveRoutineParameters.Type

export const RoutineTools = Toolkit.make(
  McpTool.make("list_routines", {
    description:
      "List routines: each one's id, name, prompt, schedule, model, whether it is enabled, its next run and how its last run went. Defaults to this project's routines. A project's conversation can pass `all: true` or `project` to list the routines of its folders.",
    parameters: Schema.Struct({
      project: Schema.optionalKey(
        Schema.String.annotate({
          description: "Only in a project's conversation: list the routines of this folder id.",
        }),
      ),
      all: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Only in a project's conversation: include the routines of all its folders.",
        }),
      ),
    }),
  }),
  McpTool.make("save_routine", {
    description:
      "Create or update a routine. A routine sends its prompt to a new thread (or to a project's conversation) on a cron schedule, while HinaCode runs, long after this thread ends. Use it whenever the user wants something done on a schedule instead of cron, a loop, or your own scheduling tools. Leave out `id` to create one, which needs `name` and `prompt` and takes this thread's provider, model and effort unless you pass others. A project's conversation can pass `project` when creating to schedule a routine in one of its folders. Pass `id` to change only the fields you pass. The user sees and edits routines in Settings, Routines.",
    parameters: SaveRoutineParameters,
  }),
  McpTool.make("run_routine", {
    description:
      "Run a routine once now, whether or not it is enabled, to try it. Returns the thread the run started. Refuses when the run would restart a conversation the user stopped.",
    parameters: Schema.Struct({ id: RoutineId }),
  }),
  McpTool.make("delete_routine", {
    description: "Delete a routine. Only when the user asks. Threads it already started stay.",
    parameters: Schema.Struct({ id: RoutineId }),
  }),
)

const machineTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

const scheduleFrom = (
  { cron: cronInput, timezone: timezoneInput }: SaveInput,
  current: RoutineSchedule | null,
): Effect.Effect<RoutineSchedule | null | undefined, { readonly message: string }> => {
  if (cronInput === undefined && timezoneInput === undefined) return Effect.succeed(undefined)
  const cron = cronInput === undefined ? current?.cron : cronInput
  if (cron === null) return Effect.succeed(null)
  if (cron === undefined) return Effect.fail({ message: "Pass `cron` with `timezone` to schedule this routine." })
  const timezone = timezoneInput ?? current?.timezone ?? machineTimeZone()
  return isCronExpression(cron, timezone)
    ? Effect.succeed({ cron, timezone })
    : Effect.fail({
        message: `"${cron}" in ${timezone} is not a schedule that ever runs. Pass five cron fields and an IANA time zone.`,
      })
}

const modelFor = (input: SaveInput, base: Pick<Routine, "provider" | "model" | "effort">) => {
  const provider = input.provider ?? base.provider
  const sameProvider = provider === base.provider
  return {
    provider,
    model: input.model ?? (sameProvider ? base.model : ""),
    effort: input.effort !== undefined ? input.effort : sameProvider ? base.effort : null,
  }
}

const listed = (
  { projectId, ownerProjectId: _owner, createdAt: _created, updatedAt: _updated, lastRun, ...routine }: Routine,
  projectName?: string,
) => ({
  ...routine,
  ...(projectName === undefined ? {} : { projectId, project: projectName }),
  lastRun: lastRun && {
    status: lastRun.status,
    error: lastRun.error,
    threadId: lastRun.threadId,
    at: lastRun.createdAt,
  },
})

const whenItRuns = ({ enabled, schedule, nextRunAt }: Routine) => {
  if (!enabled) return "It is paused."
  if (schedule === null) return "It has no schedule, so it runs only when started by hand or by its webhook."
  return `Next run at ${nextRunAt}.`
}

const message = (error: { readonly message: string }) => ({ message: error.message })

export const routineToolsLayer = RoutineTools.toLayer(
  Effect.gen(function* () {
    const routines = yield* Routines
    const threads = yield* Threads
    const projects = yield* Projects

    const callingThread = McpTool.CallingThread.use(threads.get)

    const projectsMap = Effect.map(
      projects.list,
      (all) => new Map<string, Project>(all.map((project) => [project.id, project])),
    )

    const manageableRoutine = (id: string) =>
      Effect.gen(function* () {
        const caller = yield* callingThread
        const byId = yield* projectsMap
        const own = byId.get(caller.projectId)
        const routine = yield* routines.get(id).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined)))
        if (routine === undefined) {
          return yield* Effect.fail({ message: `No routine ${id} in this project. Call list_routines for the ids.` })
        }
        if (own !== undefined && worksIn(own, routine.projectId)) return routine
        return yield* Effect.fail({ message: `No routine ${id} in this project. Call list_routines for the ids.` })
      })

    const changeableRoutine = (id: string) =>
      Effect.gen(function* () {
        const routine = yield* manageableRoutine(id)
        const caller = yield* callingThread
        const own = yield* projects.get(caller.projectId)
        const ownId = own.kind === "bot" ? own.id : (caller.ownerProjectId ?? null)
        const owner = routine.ownerProjectId ?? null
        if (owner !== null && owner !== ownId) {
          return yield* Effect.fail({
            message: `Routine ${id} belongs to another project, so only that project or the user can change, run or delete it.`,
          })
        }
        return { routine, workerOf: own.kind === "bot" ? null : ownId }
      })

    const targetProjectForCreate = (callerProjectId: string, project: string | undefined) =>
      Effect.gen(function* () {
        if (project === undefined) return callerProjectId
        const own = (yield* projectsMap).get(callerProjectId)
        if (own?.kind !== "bot") {
          return yield* Effect.fail({
            message: "Only a project's conversation can create a routine in another folder. Leave out `project`.",
          })
        }
        if (!worksIn(own, project)) {
          return yield* Effect.fail({ message: `This project has no folder ${project}.` })
        }
        return project
      })

    return RoutineTools.of({
      list_routines: ({ project, all = false }) =>
        Effect.gen(function* () {
          const { projectId } = yield* callingThread
          const byId = yield* projectsMap
          const own = yield* projects.get(projectId)
          if ((project !== undefined || all) && own.kind !== "bot") {
            return yield* Effect.fail({
              message: "Only a project's conversation can list routines of other folders. Omit `project` and `all`.",
            })
          }
          if (project !== undefined && !worksIn(own, project)) {
            return yield* Effect.fail({ message: `This project has no folder ${project}.` })
          }
          const allRoutines = yield* routines.list
          const filtered =
            project !== undefined
              ? allRoutines.filter((routine) => routine.projectId === project)
              : all
                ? allRoutines.filter((routine) => worksIn(own, routine.projectId))
                : allRoutines.filter((routine) => routine.projectId === projectId)
          const annotateProject = project !== undefined || all
          return JSON.stringify(
            filtered.map((routine) =>
              listed(routine, annotateProject ? (byId.get(routine.projectId)?.name ?? routine.projectId) : undefined),
            ),
          )
        }).pipe(Effect.mapError(message)),
      save_routine: (input) =>
        Effect.gen(function* () {
          if (input.id === undefined) {
            if (input.name === undefined || input.prompt === undefined) {
              return yield* Effect.fail({ message: "Pass `name` and `prompt` to create a routine." })
            }
            const thread = yield* callingThread
            const targetProjectId = yield* targetProjectForCreate(thread.projectId, input.project)
            const own = yield* projects.get(thread.projectId)
            const base = targetProjectId === thread.projectId ? thread : (own.threadModel ?? thread)
            const created = yield* routines.create({
              projectId: targetProjectId,
              ownerProjectId: targetProjectId === thread.projectId ? (thread.ownerProjectId ?? null) : thread.projectId,
              name: input.name,
              prompt: input.prompt,
              enabled: input.enabled ?? true,
              workspace: input.workspace ?? "local",
              schedule: (yield* scheduleFrom(input, null)) ?? null,
              webhookFilter: input.webhookFilter ?? null,
              ...modelFor(input, base),
            })
            return `Created routine "${created.name}" with id ${created.id}. ${whenItRuns(created)}`
          }
          const { routine: current, workerOf } = yield* changeableRoutine(input.id)
          const updated = yield* routines.update({
            id: current.id,
            ownerProjectId: workerOf ?? undefined,
            name: input.name,
            prompt: input.prompt,
            enabled: input.enabled,
            workspace: input.workspace,
            schedule: yield* scheduleFrom(input, current.schedule),
            webhookFilter: input.webhookFilter,
            ...modelFor(input, current),
          })
          return `Updated routine "${updated.name}". ${whenItRuns(updated)}`
        }).pipe(Effect.mapError(message)),
      run_routine: ({ id }) =>
        Effect.gen(function* () {
          const { projectId } = (yield* changeableRoutine(id)).routine
          const project = yield* projects.get(projectId)
          const chat = project.kind === "bot" ? Option.getOrNull(yield* threads.latestActive(projectId)) : null
          const held = chat === null ? null : agentMayNotStart(chat)
          if (held !== null) {
            const why = held === "stopped" ? "The user stopped this conversation" : "This conversation keeps failing"
            return yield* Effect.fail({
              message: `${why}. Ask the user to press Run on the routine or to write there.`,
            })
          }
          const run = yield* routines.run(id, "manual", null)
          if (run.status === "failed") return yield* Effect.fail({ message: `The run failed: ${run.error}` })
          if (run.threadId === null) return `The run was ${run.status}: ${run.error}`
          return `Started the run in ${threadMention(run.threadId)}.`
        }).pipe(Effect.mapError(message)),
      delete_routine: ({ id }) =>
        Effect.gen(function* () {
          const { routine } = yield* changeableRoutine(id)
          yield* routines.remove(id)
          return `Deleted routine "${routine.name}".`
        }).pipe(Effect.mapError(message)),
    })
  }),
)
