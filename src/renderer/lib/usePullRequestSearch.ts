import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { useState } from "react"
import { matchPullRequests } from "../../shared/composerSyntax.ts"
import type { PullRequestMatch } from "../../shared/domain.ts"
import { pullRequestSearchAtom } from "./rpc.ts"
import { useDebouncedValue } from "./useDebouncedValue.ts"

const DEBOUNCE_MS = 250

const none: ReadonlyArray<PullRequestMatch> = []

export function usePullRequestSearch(projectId: string, query: string | null): ReadonlyArray<PullRequestMatch> {
  const settled = useDebouncedValue(query, DEBOUNCE_MS)
  const result = useAtomValue(pullRequestSearchAtom(projectId, settled))
  const answer = AsyncResult.isSuccess(result) ? result.value : null
  const [last, setLast] = useState(none)
  // oxlint-disable-next-line hinacode/no-render-set-state -- caches previous search response while debounced query resolves
  if (answer !== null && answer !== last) setLast(answer)
  if (query === null) return none
  if (settled === query) {
    if (AsyncResult.isFailure(result)) return none
    if (answer !== null) return answer
  }
  return matchPullRequests(last, query)
}
