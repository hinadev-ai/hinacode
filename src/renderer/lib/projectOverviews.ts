import { useShallow } from "zustand/react/shallow"
import type { Project, Thread } from "../../shared/domain.ts"
import { needsAttention, rowEmphasis, type RowState } from "../../shared/threadStatus.ts"
import { selectProjectChat, selectThreadsStartedByBot, startedByProjectId, useThreads } from "../stores/threads.ts"
import { useThreadGroups } from "./projectThreads.ts"
import { useNow } from "./useNow.ts"
import { useThreadRowStates } from "./threadRowStates.ts"

export interface ProjectStatus {
  readonly state: RowState
  readonly threads: number
}

export interface ProjectOverview {
  readonly project: Project
  readonly chat: Thread | undefined
  readonly status: ProjectStatus
  readonly activity: string
}

export const projectStatus = (
  chat: RowState,
  started: { readonly waiting: number; readonly working: number },
): ProjectStatus => {
  if (needsAttention(chat) && chat !== "unseen_completed") return { state: chat, threads: 0 }
  if (started.waiting > 0) return { state: "awaiting_approval", threads: started.waiting }
  if (needsAttention(chat) || rowEmphasis[chat] === "working") return { state: chat, threads: 0 }
  if (started.working > 0) return { state: "running", threads: started.working }
  return { state: chat, threads: 0 }
}

export const projectNeedsYou = ({ status }: Pick<ProjectOverview, "status">) => needsAttention(status.state)

const isThread = (thread: Thread | undefined): thread is Thread => thread !== undefined

const isQuiet = (thread: Thread, now: number) =>
  thread.settledAt !== null || (thread.snoozedUntil !== null && Date.parse(thread.snoozedUntil) > now)

export function useProjectOverviews(projects: ReadonlyArray<Project>): ReadonlyArray<ProjectOverview> {
  const now = useNow()
  const ids = projects.map(({ id }) => id)
  const chats = useThreads(useShallow((state) => ids.map((id) => selectProjectChat(id)(state))))
  const started = useThreads(useShallow(selectThreadsStartedByBot(...ids)))
  const owners = useThreads(useShallow((state) => started.map((thread) => startedByProjectId(state, thread))))
  const chatStates = new Map(
    useThreadRowStates(chats.filter(isThread)).map(({ thread, state }) => [
      thread.id,
      needsAttention(state) && isQuiet(thread, now) ? "idle" : state,
    ]),
  )
  const rows = useThreadGroups(started)
  return projects.map((project, index) => {
    const chat = chats[index]
    const own = rows.filter((_, row) => owners[row] === project.id)
    const listed = chat === undefined || chat.status === "draft" ? [] : [chat]
    return {
      project,
      chat,
      status: projectStatus((chat && chatStates.get(chat.id)) ?? "idle", {
        waiting: own.filter(({ group, thread }) => group === "needsYou" && !isQuiet(thread, now)).length,
        working: own.filter(({ group }) => group === "working").length,
      }),
      activity: [...listed, ...own.map(({ thread }) => thread)]
        .map(({ updatedAt }) => updatedAt)
        .reduce((latest, at) => (at > latest ? at : latest), project.createdAt),
    }
  })
}
