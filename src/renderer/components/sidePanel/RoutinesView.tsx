import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { ArrowLeftIcon, BoltIcon, PencilIcon, PlayIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { startTransition, useState, useTransition } from "react"
import { toast } from "sonner"
import type { Project, Routine, Thread } from "../../../shared/domain.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, projectsAtom, routinesAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { useRoutines } from "../../stores/routines.ts"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { RecentRuns } from "../settings/routines/RoutineDetails.tsx"
import { RoutineDialog } from "../settings/routines/RoutineForm.tsx"
import { formatTime, routineTiming, runRoutineNow } from "../settings/routines/shared.tsx"
import { Button } from "../ui/button.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { Switch } from "../ui/switch.tsx"
import { Section, ViewBody } from "./Section.tsx"

const noProjects: ReadonlyArray<Project> = []
const noRoutines: ReadonlyArray<Routine> = []

function useSelectedRoutine(threadId: string) {
  const id = useRoutines((state) => state.selected[threadId])
  return AsyncResult.getOrElse(useAtomValue(routinesAtom), () => noRoutines).find((routine) => routine.id === id)
}

export function RoutinesHeader({ thread }: { thread: Thread }) {
  const routine = useSelectedRoutine(thread.id)
  const select = useRoutines((state) => state.select)
  if (routine === undefined) return <h2 className="truncate pl-2 text-sm font-medium">{m.settings_routines()}</h2>
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.routines_back()}
        title={m.routines_back()}
        action={() => select(thread.id, null)}
      >
        <ArrowLeftIcon aria-hidden />
      </Button>
      <h2 dir="auto" className="min-w-0 flex-1 truncate text-sm font-medium" title={routine.name}>
        {routine.name}
      </h2>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.routines_run_now_for({ name: routine.name })}
        title={m.routines_run_now()}
        action={() => runRoutineNow(routine)}
      >
        <PlayIcon aria-hidden />
      </Button>
      <EditRoutine routine={routine} />
    </div>
  )
}

function EditRoutine({ routine }: { routine: Routine }) {
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)
  const [editing, setEditing] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.routines_edit()}
        title={m.routines_edit()}
        action={() => setEditing(true)}
      >
        <PencilIcon aria-hidden />
      </Button>
      {editing && (
        <RoutineDialog
          state={{ mode: "edit", routine }}
          projects={projects}
          onClose={() => startTransition(() => setEditing(false))}
        />
      )}
    </>
  )
}

export function RoutinesView({ thread }: { thread: Thread }) {
  const routine = useSelectedRoutine(thread.id)
  return (
    <ViewBody>
      {routine === undefined ? <RoutineList thread={thread} /> : <SelectedRoutine key={routine.id} routine={routine} />}
    </ViewBody>
  )
}

function SelectedRoutine({ routine }: { routine: Routine }) {
  return (
    <>
      <RoutineSchedule routine={routine} />
      <Section title={m.routines_prompt_label()}>
        <p dir="auto" className="text-sm wrap-anywhere whitespace-pre-wrap select-text">
          {routine.prompt}
        </p>
      </Section>
      <Section title={m.routines_runs_title()}>
        <RecentRuns routineId={routine.id} />
      </Section>
    </>
  )
}

function RoutineSchedule({ routine }: { routine: Routine }) {
  const [pending, startUpdate] = useTransition()
  const setEnabled = (enabled: boolean) =>
    startUpdate(async () => {
      try {
        await callPromise("routines.update", { id: routine.id, enabled })
      } catch (cause) {
        toast.error(errorMessage(cause))
      }
    })

  return (
    <div className="flex items-center gap-3 tabular-nums">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{routineTiming(routine)}</span>
        {routine.nextRunAt !== null && (
          <span className="text-xs text-muted-foreground">
            {m.routines_next_run({ time: formatTime(routine.nextRunAt) })}
          </span>
        )}
      </div>
      <Switch
        aria-label={m.routines_enable_for({ name: routine.name })}
        checked={routine.enabled}
        disabled={pending}
        onCheckedChange={setEnabled}
      />
    </div>
  )
}

function RoutineList({ thread }: { thread: Thread }) {
  const routines = useAtomValue(routinesAtom)
  const refresh = useAtomRefresh(routinesAtom)
  const select = useRoutines((state) => state.select)

  return AsyncResult.builder(routines)
    .onInitial(() => <SkeletonList label={m.routines_loading()} rows={2} rowClassName="h-12 rounded-lg" />)
    .onSuccess((all) => {
      const list = all.filter((routine) => routine.projectId === thread.projectId)
      if (list.length === 0) return <p className="text-xs text-muted-foreground">{m.routines_empty()}</p>
      return (
        <ul className="flex flex-col gap-1.5">
          {list.map((routine) => (
            <li key={routine.id}>
              <button
                type="button"
                onClick={() => startTransition(() => select(thread.id, routine.id))}
                className="flex w-full items-center gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <BoltIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span dir="auto" className="truncate text-sm font-medium" title={routine.name}>
                    {routine.name}
                  </span>
                  <span className="truncate text-xs text-muted-foreground tabular-nums">{routineTiming(routine)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )
    })
    .onError((cause) => (
      <div className="flex items-start gap-2">
        <ErrorNotice cause={cause} describe={(message) => m.routines_load_failed({ message })} className="flex-1" />
        <Button variant="outline" size="xs" onClick={refresh}>
          {m.common_retry()}
        </Button>
      </div>
    ))
    .orElse(() => null)
}
