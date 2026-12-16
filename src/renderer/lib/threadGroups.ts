import type { ThreadGroup, ThreadGroupColor, ThreadGroups } from "../../shared/domain.ts"

export const threadGroupColorVar = {
  default: "var(--muted-foreground)",
  blue: "var(--graph-lane-1)",
  green: "var(--success)",
  amber: "var(--attention)",
  rose: "var(--graph-lane-4)",
  purple: "var(--callout-important)",
} as const satisfies Record<ThreadGroupColor, string>

export const createThreadGroup = (
  state: ThreadGroups,
  group: ThreadGroup,
  threadIds: ReadonlyArray<string> = [],
): ThreadGroups => {
  const assignments = Object.fromEntries(threadIds.map((threadId) => [threadId, group.id]))
  return {
    groups: [...state.groups, group],
    groupOf: { ...state.groupOf, ...assignments },
  }
}

const updateThreadGroup = (state: ThreadGroups, id: string, patch: Partial<Omit<ThreadGroup, "id">>): ThreadGroups => ({
  ...state,
  groups: state.groups.map((group) => (group.id === id ? { ...group, ...patch } : group)),
})

export const renameThreadGroup = (state: ThreadGroups, id: string, name: string) =>
  updateThreadGroup(state, id, { name })

export const setThreadGroupColor = (state: ThreadGroups, id: string, color: ThreadGroupColor) =>
  updateThreadGroup(state, id, { color })

export const setThreadGroupCollapsed = (state: ThreadGroups, id: string, collapsed: boolean) =>
  updateThreadGroup(state, id, { collapsed })

export const moveThreadGroup = (state: ThreadGroups, id: string, offset: -1 | 1): ThreadGroups => {
  const from = state.groups.findIndex((group) => group.id === id)
  const to = from + offset
  if (from === -1 || to < 0 || to >= state.groups.length) return state
  const groups = [...state.groups]
  groups.splice(to, 0, ...groups.splice(from, 1))
  return { ...state, groups }
}

export const deleteThreadGroup = (state: ThreadGroups, id: string): ThreadGroups => ({
  groups: state.groups.filter((group) => group.id !== id),
  groupOf: Object.fromEntries(Object.entries(state.groupOf).filter(([, groupId]) => groupId !== id)),
})

export const assignThreadGroup = (state: ThreadGroups, threadId: string, groupId: string | null): ThreadGroups => {
  const { [threadId]: _previous, ...rest } = state.groupOf
  return { ...state, groupOf: groupId === null ? rest : { ...rest, [threadId]: groupId } }
}

export interface PartitionedThreads<T> {
  readonly grouped: ReadonlyArray<{ readonly group: ThreadGroup; readonly threads: ReadonlyArray<T> }>
  readonly ungrouped: ReadonlyArray<T>
}

export function partitionByThreadGroups<T extends { readonly id: string }>(
  threads: ReadonlyArray<T>,
  state: ThreadGroups,
): PartitionedThreads<T> {
  const ids = new Set(state.groups.map((group) => group.id))
  const groupIdOf = (thread: T) => {
    const id = state.groupOf[thread.id]
    return id !== undefined && ids.has(id) ? id : undefined
  }
  return {
    grouped: state.groups.map((group) => ({
      group,
      threads: threads.filter((thread) => groupIdOf(thread) === group.id),
    })),
    ungrouped: threads.filter((thread) => groupIdOf(thread) === undefined),
  }
}
