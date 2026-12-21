import { Effect, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { ProviderId } from "../../../shared/agent.ts"
import { isCronExpression, type Routine, type RoutineSchedule, RoutineWorkspace } from "../../../shared/domain.ts"
import { threadMention } from "../../../shared/mentions.ts"
import { Routines } from "../../services/routines/Routines.ts"
import { Threads } from "../../services/Threads.ts"
import * as McpTool from "./tool.ts"

const RoutineId = Schema.String.annotate({ description: "The routine's id, as `list_routines` returns it." })

const SaveRoutineParameters = Schema.Struct({
  id: Schema.optionalKey(RoutineId.annotate({ description: "The routine to update. Leave out to create." })),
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
})
type SaveInput = typeof SaveRoutineParameters.Type

export const RoutineTools = Toolkit.make(
  McpTool.make("list_routines", {
    description:
      "List this project's routines: each one's id, name, prompt, schedule, model, whether it is enabled, its next run and how its last run went.",
  }),
  McpTool.make("save_routine", {
    description:
      "Create or update a routine of this project. A routine sends its prompt to a new thread of this project on a cron schedule, while HinaCode runs, long after this thread ends. Use it whenever the user wants something done on a schedule instead of cron, a loop, or your own scheduling tools. Leave out `id` to create one, which needs `name` and `prompt` and takes this thread's provider, model and effort unless you pass others. Pass `id` to change only the fields you pass. The user sees and edits routines in Settings, Routines.",
    parameters: SaveRoutineParameters,
  }),
  McpTool.make("run_routine", {
    description: "Run a routine once now, whether or not it is enabled, to try it. Returns the thread the run started.",
    parameters: Schema.Struct({ id: RoutineId }),
  }),
  McpTool.make("delete_routine", {
    description: "Delete a routine of this project. Only when the user asks. Threads it already started stay.",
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

const listed = ({ projectId: _project, createdAt: _created, updatedAt: _updated, lastRun, ...routine }: Routine) => ({
  ...routine,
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

    const callingThread = McpTool.CallingThread.use(threads.get)

    const ownRoutine = (id: string) =>
      Effect.gen(function* () {
        const { projectId } = yield* callingThread
        const routine = yield* routines.get(id).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined)))
        if (routine?.projectId !== projectId) {
          return yield* Effect.fail({ message: `No routine ${id} in this project. Call list_routines for the ids.` })
        }
        return routine
      })

    return RoutineTools.of({
      list_routines: () =>
        Effect.gen(function* () {
          const { projectId } = yield* callingThread
          const all = yield* routines.list
          return JSON.stringify(all.filter((routine) => routine.projectId === projectId).map(listed))
        }).pipe(Effect.mapError(message)),
      save_routine: (input) =>
        Effect.gen(function* () {
          if (input.id === undefined) {
            if (input.name === undefined || input.prompt === undefined) {
              return yield* Effect.fail({ message: "Pass `name` and `prompt` to create a routine." })
            }
            const thread = yield* callingThread
            const created = yield* routines.create({
              projectId: thread.projectId,
              name: input.name,
              prompt: input.prompt,
              enabled: input.enabled ?? true,
              workspace: input.workspace ?? "local",
              schedule: (yield* scheduleFrom(input, null)) ?? null,
              ...modelFor(input, thread),
            })
            return `Created routine "${created.name}" with id ${created.id}. ${whenItRuns(created)}`
          }
          const current = yield* ownRoutine(input.id)
          const updated = yield* routines.update({
            id: current.id,
            name: input.name,
            prompt: input.prompt,
            enabled: input.enabled,
            workspace: input.workspace,
            schedule: yield* scheduleFrom(input, current.schedule),
            ...modelFor(input, current),
          })
          return `Updated routine "${updated.name}". ${whenItRuns(updated)}`
        }).pipe(Effect.mapError(message)),
      run_routine: ({ id }) =>
        Effect.gen(function* () {
          yield* ownRoutine(id)
          const run = yield* routines.run(id, "manual", null)
          if (run.status === "failed") return yield* Effect.fail({ message: `The run failed: ${run.error}` })
          if (run.threadId === null) return `The run was ${run.status}: ${run.error}`
          return `Started the run in ${threadMention(run.threadId)}.`
        }).pipe(Effect.mapError(message)),
      delete_routine: ({ id }) =>
        Effect.gen(function* () {
          const routine = yield* ownRoutine(id)
          yield* routines.remove(id)
          return `Deleted routine "${routine.name}".`
        }).pipe(Effect.mapError(message)),
    })
  }),
)
