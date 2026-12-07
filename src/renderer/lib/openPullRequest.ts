import { openSurface } from "../components/sidePanel/surfaces.ts"
import { pullRequestSurface } from "../stores/panelTabs.ts"
import { setDetailTab } from "../stores/pullRequestViews.ts"
import { useUi } from "../stores/ui.ts"
import type { PullRequestDetailTab } from "./pullRequestSurface.ts"

export function openPullRequest(
  threadId: string,
  url: string,
  options: { readonly detailTab?: PullRequestDetailTab } = {},
): void {
  if (options.detailTab) setDetailTab(url, options.detailTab)
  useUi.getState().setLinkedPullRequestsOpen(false)
  openSurface(threadId, pullRequestSurface(url))
}
