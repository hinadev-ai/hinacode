import type { useNavigate } from "@tanstack/react-router"
import type { RpcRequest } from "../../shared/contract.ts"
import type { Project, Thread } from "../../shared/domain.ts"
import { type Draft, emptyDraft, useDrafts } from "../stores/drafts.ts"
import { hostOf, useProjectPanels } from "../stores/projectPanels.ts"
import { useThreads } from "../stores/threads.ts"
import { threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { useUi } from "../stores/ui.ts"
import { environmentOf } from "./environments.ts"
import { errorMessage } from "./errorMessage.ts"
import { callPromise } from "./rpc.ts"

async function pickRememberedWorkspace(thread: Thread, project: Project) {
  if (project.kind !== "folder" || useDrafts.getState().byThreadId[thread.id]?.workspace) return
  const settings = await callPromise("settings.get", undefined, { environment: environmentOf(project) })
  if (settings.defaultWorkspaceMode !== "worktree") return
  const ref = await callPromise("projects.defaultBranch", { id: project.id })
  useDrafts.getState().setWorkspace(thread.id, { mode: "worktree", ref })
}

export async function startThread(
  project: Project,
  navigate: ReturnType<typeof useNavigate>,
  target?: NonNullable<Draft["workspace"]> | "new-tab",
  ownerProjectId?: string,
) {
  try {
    const draft = await callPromise("threads.draft", {
      projectId: project.id,
      ...(ownerProjectId === undefined ? {} : { ownerProjectId }),
    })
    useThreads.getState().upsert(draft)
    if (target && target !== "new-tab") useDrafts.getState().setWorkspace(draft.id, target)
    else await pickRememberedWorkspace(draft, project)
    if (target === "new-tab") useWorkspaceTabs.getState().open(threadTab(draft.id))
    await navigate({ to: "/thread/$threadId", params: { threadId: draft.id } })
    useUi.getState().requestComposerFocus()
  } catch (cause) {
    console.error(`Could not open a new thread: ${errorMessage(cause)}`)
  }
}

export async function moveDraft(thread: Thread, projectId: string, navigate: ReturnType<typeof useNavigate>) {
  await moveDraftTo(thread, await callPromise("threads.draft", { projectId }), navigate)
}

const followThread = async (from: string, to: string, navigate: ReturnType<typeof useNavigate>) => {
  const panels = useProjectPanels.getState()
  const hostId = hostOf(from, panels)
  if (hostId === null) await navigate({ to: "/thread/$threadId", params: { threadId: to }, replace: true })
  else panels.openThread(hostId, to)
}

export async function placeDraft(
  thread: Thread,
  draft: Omit<RpcRequest<"threads.place">, "threadId">,
  follow: { readonly isShown: () => boolean; readonly navigate: ReturnType<typeof useNavigate> },
) {
  const placed = await callPromise("threads.place", { threadId: thread.id, ...draft })
  if (placed.thread.id !== thread.id) {
    useThreads.getState().upsert(placed.thread)
    const { byThreadId, setText } = useDrafts.getState()
    setText(placed.thread.id, byThreadId[thread.id]?.text ?? "")
    setText(thread.id, "")
    if (follow.isShown()) await followThread(thread.id, placed.thread.id, follow.navigate)
  }
  return placed
}

export async function moveDraftTo(thread: Thread, target: Thread, navigate: ReturnType<typeof useNavigate>) {
  useThreads.getState().upsert(target)
  const { text, comments } = useDrafts.getState().take(thread.id)
  useDrafts.getState().restore(target.id, { ...emptyDraft, text, comments })
  await followThread(thread.id, target.id, navigate)
  useUi.getState().requestComposerFocus()
  if (thread.status !== "draft" && thread.scheduled.length === 0)
    await callPromise("threads.delete", { id: thread.id, removeWorktree: false })
}
