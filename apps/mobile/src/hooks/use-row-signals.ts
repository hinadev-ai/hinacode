import type { PullRequestLink } from "@shared/domain.ts"
import { type PullRequestAttention, pullRequestAttention } from "@shared/threadStatus.ts"
import { useActiveSignal, useMessagesActive, usePullRequestsActive, useUnseenActive } from "@/hooks/use-active"
import { firstRequestKinds, type RequestKind } from "@/lib/home-summary"
import type { RowSignals } from "@/lib/row-reason"
import { packThreadTags, unpackThreadTags } from "@/lib/thread-tags"
import type { PullRequestSummary, Remote } from "@/stores/pull-requests"

const attentionTags = (
  linksByThread: Readonly<Record<string, readonly PullRequestLink[]>>,
  summaries: Readonly<Record<string, Remote<PullRequestSummary>>>,
) =>
  packThreadTags(
    Object.entries(linksByThread).map(([threadId, links]) => {
      const known = links.map(({ url }) => {
        const summary = summaries[url]
        return summary?.status === "ready" ? summary.value : undefined
      })
      return [threadId, pullRequestAttention(known)] as const
    }),
  )

export function useRowSignals(): RowSignals {
  const signal = useActiveSignal()
  const requests = useMessagesActive((state) => firstRequestKinds(state.byThread), signal)
  const attentions = usePullRequestsActive((state) => attentionTags(state.linksByThread, state.summaries), signal)
  const unseen = useUnseenActive((state) => state.byThreadId, signal)
  return {
    requests: unpackThreadTags<RequestKind>(requests),
    attentions: unpackThreadTags<PullRequestAttention>(attentions),
    unseen,
  }
}
