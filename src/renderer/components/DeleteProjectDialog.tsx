import { useAtomRefresh } from "@effect/atom-react"
import { useNavigate, useParams } from "@tanstack/react-router"
import { type RefObject, useActionState, useId, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import type { Project } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise, projectsAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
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
  const worktrees = useWorktrees(
    useShallow((state) =>
      Object.values(state.byId).filter(
        (worktree) => worktree.projectId === project.id && worktree.status !== "removed",
      ),
    ),
  )
  const refreshProjects = useAtomRefresh(projectsAtom)
  const navigate = useNavigate()
  const { threadId: openThreadId } = useParams({ strict: false })
  const [removeWorktrees, setRemoveWorktrees] = useState(true)
  const removeWorktreesId = useId()

  const [state, remove, isPending] = useActionState<DeleteState>(
    async () => {
      const leaveThread =
        openThreadId !== undefined &&
        selectOpenableThread(openThreadId)(useThreads.getState())?.projectId === project.id
      try {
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
            {threads.length === 0 ? m.project_delete_body_empty() : m.project_delete_body({ count: threads.length })}
          </AlertDialogDescription>
          {worktrees.length > 0 && (
            <AlertDialogDescription>{m.project_delete_worktrees({ count: worktrees.length })}</AlertDialogDescription>
          )}
        </AlertDialogHeader>
        {worktrees.length > 0 && (
          <Field orientation="horizontal">
            <Checkbox id={removeWorktreesId} checked={removeWorktrees} onCheckedChange={setRemoveWorktrees} />
            <FieldLabel htmlFor={removeWorktreesId}>{m.project_delete_remove_worktrees()}</FieldLabel>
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
