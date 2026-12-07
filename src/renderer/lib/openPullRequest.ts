import { setDetailTab } from "../stores/pullRequestViews.ts"
import { useUi } from "../stores/ui.ts"
import type { PullRequestDetailTab } from "./pullRequestSurface.ts"

export function openPullRequest(
  threadId: string,
  url: string,
  options: { readonly detailTab?: PullRequestDetailTab } = {},
): void {
  if (options.detailTab) setDetailTab(url, options.detailTab)
  const ui = useUi.getState()
  ui.pickPullRequest(threadId, url)
  ui.setLinkedPullRequestsOpen(false)
  ui.showView(threadId, "pullRequests")
}
