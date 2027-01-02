import type { useNavigate } from "@tanstack/react-router"
import type { RpcRequest } from "../../shared/contract.ts"
import type { Project, Thread } from "../../shared/domain.ts"
import { type Draft, emptyDraft, useDrafts } from "../stores/drafts.ts"
import { hostOf, useProjectPanels } from "../stores/projectPanels.ts"
import { selectBotChat, useThreads } from "../stores/threads.ts"
import { threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { useUi } from "../stores/ui.ts"
import { environmentOf } from "./environments.ts"
import { errorMessage } from "./errorMessage.ts"
import { callPromise } from "./rpc.ts"
import type { FollowDraft } from "./useFollowDraft.ts"

async function pickRememberedWorkspace(thread: Thread, project: Project) {
  if (project.kind !== "folder" || useDrafts.getState().byThreadId[thread.id]?.workspace) return
  const settings = await callPromise("settings.get", undefined, { environment: environmentOf(project) })
  if (settings.defaultWorkspaceMode !== "worktree") return
  const ref = await callPromise("projects.defaultBranch", { id: project.id })
  useDrafts.getState().setWorkspace(thread.id, { mode: "worktree", ref })
}

async function openDraft(project: Project, ownerProjectId: string | undefined) {
  const chat = project.kind === "bot" ? selectBotChat(project.id)(useThreads.getState()) : undefined
  if (chat !== undefined) return chat
  const draft = await callPromise("threads.draft", {
    projectId: project.id,
    ...(ownerProjectId === undefined ? {} : { ownerProjectId }),
  })
  useThreads.getState().upsert(draft)
  return draft
}

export async function startThread(
  project: Project,
  navigate: ReturnType<typeof useNavigate>,
  target?: NonNullable<Draft["workspace"]> | "new-tab",
  ownerProjectId?: string,
) {
  try {
    const draft = await openDraft(project, ownerProjectId)
    if (target && target !== "new-tab") useDrafts.getState().setWorkspace(draft.id, target)
    else await pickRememberedWorkspace(draft, project)
    if (target === "new-tab") useWorkspaceTabs.getState().open(threadTab(draft.id))
    await navigate({ to: "/thread/$threadId", params: { threadId: draft.id } })
    useUi.getState().requestComposerFocus()
  } catch (cause) {
    console.error(`Could not open a new thread: ${errorMessage(cause)}`)
  }
}

export async function moveDraft(thread: Thread, projectId: string, follow: FollowDraft) {
  await moveDraftTo(thread, await callPromise("threads.draft", { projectId }), follow)
}

const followThread = async (from: string, to: string, { isShown, navigate }: FollowDraft) => {
  const panels = useProjectPanels.getState()
  const inPanel = hostOf(from, panels) !== null
  panels.replaceThread(from, to)
  if (inPanel) return true
  const onPage = isShown()
  if (onPage) await navigate({ to: "/thread/$threadId", params: { threadId: to }, replace: true })
  return onPage
}

export async function placeDraft(
  thread: Thread,
  draft: Omit<RpcRequest<"threads.place">, "threadId">,
  follow: FollowDraft,
) {
  const placed = await callPromise("threads.place", { threadId: thread.id, ...draft })
  if (placed.thread.id !== thread.id) {
    useThreads.getState().upsert(placed.thread)
    const { byThreadId, setText } = useDrafts.getState()
    setText(placed.thread.id, byThreadId[thread.id]?.text ?? "")
    setText(thread.id, "")
    await followThread(thread.id, placed.thread.id, follow)
  }
  return placed
}

export async function moveDraftTo(thread: Thread, target: Thread, follow: FollowDraft) {
  useThreads.getState().upsert(target)
  const { text, comments } = useDrafts.getState().take(thread.id)
  useDrafts.getState().restore(target.id, { ...emptyDraft, text, comments })
  if (await followThread(thread.id, target.id, follow)) useUi.getState().requestComposerFocus()
  if (thread.status !== "draft" && thread.scheduled.length === 0)
    await callPromise("threads.delete", { id: thread.id, removeWorktree: false })
}
