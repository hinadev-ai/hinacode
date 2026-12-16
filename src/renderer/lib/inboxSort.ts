import type { Thread } from "../../shared/domain.ts"
import { type RowState, rowEmphasis } from "../../shared/threadStatus.ts"
import { lastActivity } from "../stores/threads.ts"
import type { InboxSortMode } from "../stores/ui.ts"

const urgencyRank = {
  awaiting_approval: 12,
  needs_you: 12,
  interrupted: 11,
  limited: 10,
  unseen_failed: 9,
  unseen_completed: 8,
  pr_conflicting: 7,
  pr_checksFailing: 6,
  pr_changesRequested: 5,
  running: 4,
  background: 3,
  idle: 2,
  draft: 1,
  archived: 0,
} as const satisfies Record<RowState, number>

const tierRank = {
  attention: 2,
  working: 1,
  resting: 0,
} as const satisfies Record<(typeof rowEmphasis)[RowState], number>

export const rowUrgencyRank = (state: RowState): number => urgencyRank[state]

export function mostUrgentRowState(states: ReadonlyArray<RowState>): RowState {
  let best: RowState = "idle"
  let bestRank = -1
  for (const state of states) {
    const rank = rowUrgencyRank(state)
    if (rank > bestRank) {
      best = state
      bestRank = rank
    }
  }
  return best
}

export function sortInboxThreads(
  threads: ReadonlyArray<Thread>,
  stateOf: (thread: Thread) => RowState,
  sortMode: InboxSortMode,
): ReadonlyArray<Thread> {
  if (sortMode === "activity") {
    return threads.toSorted((a, b) => lastActivity(b).localeCompare(lastActivity(a)))
  }
  if (sortMode === "created") {
    return threads.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
  return threads.toSorted((a, b) => {
    const stateA = stateOf(a)
    const stateB = stateOf(b)
    const tierDiff = tierRank[rowEmphasis[stateB]] - tierRank[rowEmphasis[stateA]]
    if (tierDiff !== 0) return tierDiff
    if (rowEmphasis[stateA] === "attention") {
      const rankDiff = rowUrgencyRank(stateB) - rowUrgencyRank(stateA)
      if (rankDiff !== 0) return rankDiff
    }
    return lastActivity(b).localeCompare(lastActivity(a))
  })
}

export interface InboxStatusBuckets {
  readonly attention: ReadonlyArray<Thread>
  readonly working: ReadonlyArray<Thread>
  readonly ready: ReadonlyArray<Thread>
}

export function partitionInboxByStatus(
  threads: ReadonlyArray<Thread>,
  stateOf: (thread: Thread) => RowState,
): InboxStatusBuckets {
  const attention: Array<Thread> = []
  const working: Array<Thread> = []
  const ready: Array<Thread> = []
  for (const thread of threads) {
    const emphasis = rowEmphasis[stateOf(thread)]
    if (emphasis === "attention") attention.push(thread)
    else if (emphasis === "working") working.push(thread)
    else ready.push(thread)
  }
  return { attention, working, ready }
}

export interface InboxProjectBucket {
  readonly id: string
  readonly label: string
  readonly threads: ReadonlyArray<Thread>
}

export function groupInboxByProject(
  threads: ReadonlyArray<Thread>,
  projectNameOf: (projectId: string) => string,
): ReadonlyArray<InboxProjectBucket> {
  const groups: Array<{ id: string; label: string; threads: Array<Thread> }> = []
  const byProject = new Map<string, { id: string; label: string; threads: Array<Thread> }>()
  for (const thread of threads) {
    const existing = byProject.get(thread.projectId)
    if (existing !== undefined) {
      existing.threads.push(thread)
    } else {
      const bucket = {
        id: thread.projectId,
        label: projectNameOf(thread.projectId),
        threads: [thread],
      }
      byProject.set(thread.projectId, bucket)
      groups.push(bucket)
    }
  }
  return groups
}
