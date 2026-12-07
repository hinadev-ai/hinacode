export const pullRequestDetailTabs = ["summary", "guide", "timeline", "code"] as const
export type PullRequestDetailTab = (typeof pullRequestDetailTabs)[number]

