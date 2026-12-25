import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { useNavigate, useParams } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { type RefObject, useActionState, useId, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import type { Project } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { environmentOf, useClouds } from "../lib/environments.ts"
import { callPromise, projectsAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { isStartedByBot, selectOpenableThread, useThreads } from "../stores/threads.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog.tsx"
import { Checkbox } from "./ui/checkbox.tsx"
import { Field, FieldLabel } from "./ui/field.tsx"

interface DeleteProjectDialogProps {
  readonly project: Project
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly focusAfterDelete: RefObject<HTMLElement | null>
}

interface DeleteState {
  readonly error: string | null
  readonly deleted: boolean
  readonly leaveThread: boolean
}

export function DeleteProjectDialog({ project, open, onOpenChange, focusAfterDelete }: DeleteProjectDialogProps) {
  const threads = useThreads(
    useShallow((state) => Object.values(state.byId).filter((thread) => thread.projectId === project.id)),
  )
  const isBot = project.kind === "bot"
  const started = useThreads(
    useShallow((state) =>
      isBot ? Object.values(state.byId).filter((thread) => isStartedByBot(state, new Set([project.id]), thread)) : [],
    ),
  )
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), (): ReadonlyArray<Project> => [])
  const connected = new Map(useClouds().map((cloud) => [cloud.id, cloud.status === "connected"]))
  const owned = started.filter((thread) => {
    const environment = environmentOf(projects.find(({ id }) => id === thread.projectId))
    return environment === null || connected.get(environment) === true
  })
  const unreachable = started.length - owned.length
  const ownedIds = new Set(owned.map(({ id }) => id))
  const keptWorktreeIds = useThreads(
    useShallow((state) =>
      Object.values(state.byId).flatMap(({ id, worktreeId }) =>
        worktreeId === null || ownedIds.has(id) ? [] : [worktreeId],
      ),
    ),
  )
  const worktrees = useWorktrees(
    useShallow((state) =>
      Object.values(state.byId).filter(
        (worktree) =>
          worktree.status !== "removed" &&
          (isBot
            ? owned.some(({ worktreeId }) => worktreeId === worktree.id) && !keptWorktreeIds.includes(worktree.id)
            : worktree.projectId === project.id),
      ),
    ),
  )
  const count = threads.length + owned.length
  const refreshProjects = useAtomRefresh(projectsAtom)
  const navigate = useNavigate()
  const { threadId: openThreadId } = useParams({ strict: false })
  const [removeWorktrees, setRemoveWorktrees] = useState(!isBot)
  const removeWorktreesId = useId()

  const [state, remove, isPending] = useActionState<DeleteState>(
    async () => {
      const leaveThread =
        openThreadId !== undefined &&
        (ownedIds.has(openThreadId) ||
          selectOpenableThread(openThreadId)(useThreads.getState())?.projectId === project.id)
      try {
        if (isBot && leaveThread) await navigate({ to: "/" })
        for (const { id } of owned) {
          await callPromise("threads.delete", { id })
          useThreads.getState().remove(id)
        }
        if (removeWorktrees) {
          for (const worktree of worktrees) {
            useWorktrees
              .getState()
              .upsert(await callPromise("worktrees.remove", { id: worktree.id, deleteBranch: "ifMerged" }))
          }
        }
        await callPromise("projects.delete", { id: project.id })
      } catch (cause) {
        return { error: errorMessage(cause), deleted: false, leaveThread: false }
      }
      onOpenChange(false)
      return { error: null, deleted: true, leaveThread }
    },
    { error: null, deleted: false, leaveThread: false },
  )

  const dropProject = async () => {
    if (state.leaveThread) await navigate({ to: "/" })
    const { byId, drafts, remove: removeThread } = useThreads.getState()
    Object.values({ ...byId, ...drafts })
      .filter((thread) => thread.projectId === project.id)
      .forEach((thread) => removeThread(thread.id))
    refreshProjects()
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(dialogOpen) => {
        if (!dialogOpen && state.deleted) void dropProject()
      }}
    >
      <AlertDialogContent finalFocus={() => (state.deleted ? focusAfterDelete.current : true)}>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.project_delete_title({ project: project.name })}</AlertDialogTitle>
          <AlertDialogDescription>
            {isBot
              ? m.bot_delete_body({ count })
              : count === 0
                ? m.project_delete_body_empty()
                : m.project_delete_body({ count })}
          </AlertDialogDescription>
          {unreachable > 0 && (
            <AlertDialogDescription>{m.bot_delete_unreachable({ count: unreachable })}</AlertDialogDescription>
          )}
          {worktrees.length > 0 && (
            <AlertDialogDescription>{m.project_delete_worktrees({ count: worktrees.length })}</AlertDialogDescription>
          )}
        </AlertDialogHeader>
        {worktrees.length > 0 && (
          <Field orientation="horizontal">
            <Checkbox id={removeWorktreesId} checked={removeWorktrees} onCheckedChange={setRemoveWorktrees} />
            <FieldLabel htmlFor={removeWorktreesId}>
              {isBot ? m.bot_delete_remove_worktrees() : m.project_delete_remove_worktrees()}
            </FieldLabel>
          </Field>
        )}
        {state.error && (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={isPending} action={remove}>
            {m.project_delete_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
