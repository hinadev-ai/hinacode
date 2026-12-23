import { useAtomValue } from "@effect/atom-react"
import { BoltIcon, SpinnerIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { lazy, startTransition, Suspense, useState } from "react"
import { createdRoutineId, outputText, toolArgument } from "../../shared/agent.ts"
import type { MessagePart, Project, Routine } from "../../shared/domain.ts"
import { projectsAtom, routinesAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { Highlighted } from "./FindHighlight.tsx"
import { localTimeZone, routineTiming, scheduleLabel } from "./settings/routines/shared.tsx"

const RoutineDialog = lazy(() =>
  import("./settings/routines/RoutineForm.tsx").then((module) => ({ default: module.RoutineDialog })),
)

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const noProjects: ReadonlyArray<Project> = []
const noRoutines: ReadonlyArray<Routine> = []

const savedRoutine = ({ input, output }: ToolCall) => {
  // FIXME: Codex wraps the arguments in an item with an id of its own, which must not pass for the routine's
  const parameters = toolArgument(input, "arguments") ?? input
  const argument = (key: string) => {
    const value = toolArgument(parameters, key)
    return typeof value === "string" ? value : null
  }
  const cron = argument("cron")
  return {
    id: argument("id") ?? (output === undefined ? null : createdRoutineId(outputText(output))),
    name: argument("name") ?? "",
    timing: cron === null ? null : scheduleLabel({ cron, timezone: argument("timezone") ?? localTimeZone() }),
  }
}

export function RoutineCard({ call }: { call: ToolCall }) {
  const saved = savedRoutine(call)
  const routine = AsyncResult.getOrElse(useAtomValue(routinesAtom), () => noRoutines).find(({ id }) => id === saved.id)
  const title = m.routine_card_title({ name: routine?.name ?? saved.name })
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)
  const [open, setOpen] = useState(false)
  const timing = routine === undefined ? saved.timing : routineTiming(routine)

  return (
    <>
      <button
        type="button"
        disabled={routine === undefined}
        onClick={() => startTransition(() => setOpen(true))}
        className="my-2 flex w-full max-w-md min-w-0 items-center gap-3.5 rounded-xl bg-muted/50 p-2.5 pe-4 text-start pressable outline-none focus-visible:ring-2 focus-visible:ring-ring hover:enabled:bg-muted"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-background text-muted-foreground ring-1 ring-foreground/10 dark:bg-foreground/8">
          <BoltIcon aria-hidden className="size-5" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span dir="auto" className="truncate text-sm font-medium" title={title}>
            <Highlighted text={title} />
          </span>
          {timing !== null && <span className="truncate text-xs text-muted-foreground tabular-nums">{timing}</span>}
        </span>
        {call.status === "running" && (
          <SpinnerIcon
            aria-hidden
            className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
        )}
      </button>
      {open && routine !== undefined && (
        <Suspense>
          <RoutineDialog
            state={{ mode: "edit", routine }}
            projects={projects}
            onClose={() => startTransition(() => setOpen(false))}
          />
        </Suspense>
      )}
    </>
  )
}
