import type { PullRequestComment, PullRequestCommit } from "./domain.ts"

export type TimelineFilter = "all" | "humans" | "commits"

export type TimelineGroup =
  | { readonly kind: "commit"; readonly commit: PullRequestCommit }
  | { readonly kind: "comment"; readonly comment: PullRequestComment }
  | { readonly kind: "bots"; readonly id: string; readonly comments: ReadonlyArray<PullRequestComment> }

type TimelineEvent =
  | { readonly kind: "commit"; readonly at: string; readonly commit: PullRequestCommit }
  | { readonly kind: "comment"; readonly at: string; readonly comment: PullRequestComment }

const BOT_LOGINS = new Set(["github-actions", "cloudflare-workers-and-pages"])

export const isBotComment = (comment: PullRequestComment) =>
  comment.authorKind === "bot" || comment.author.endsWith("[bot]") || BOT_LOGINS.has(comment.author)

export const cleanExcerpt = (text: string) =>
  text
    .replaceAll(/<!--[\s\S]*?-->/g, "")
    .replaceAll(/^\[[^\]]+\]:\s*#\S+.*$/gm, "")
    .split("\n")
    .map((line) =>
      line
        .replace(/^#+\s*/, "")
        .replaceAll(/!?\[([^\]]*)\]\([^)]*\)?/g, "$1")
        .replaceAll(/(?<![\w*])(\*\*|__|\*|_)(\S(?:.*?\S)?)\1(?![\w*])/g, "$2")
        .replaceAll(/`([^`]+)`/g, "$1")
        .trim(),
    )
    .find((line) => line !== "") ?? ""

const keeps = (event: TimelineEvent, filter: TimelineFilter) => {
  if (filter === "commits") return event.kind === "commit"
  if (filter === "humans") return event.kind === "comment" && !isBotComment(event.comment)
  return true
}

export const timelineGroups = (
  commits: ReadonlyArray<PullRequestCommit>,
  comments: ReadonlyArray<PullRequestComment>,
  filter: TimelineFilter,
): ReadonlyArray<TimelineGroup> => {
  const events = [
    ...commits.map((commit): TimelineEvent => ({ kind: "commit", at: commit.committedAt, commit })),
    ...comments.map((comment): TimelineEvent => ({ kind: "comment", at: comment.createdAt, comment })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter((event) => keeps(event, filter))
  const groups: Array<TimelineGroup> = []
  for (const event of events) {
    if (event.kind === "commit") {
      groups.push({ kind: "commit", commit: event.commit })
    } else if (!isBotComment(event.comment)) {
      groups.push({ kind: "comment", comment: event.comment })
    } else {
      const previous = groups.at(-1)
      if (previous?.kind === "bots")
        groups[groups.length - 1] = { ...previous, comments: [...previous.comments, event.comment] }
      else groups.push({ kind: "bots", id: event.comment.id, comments: [event.comment] })
    }
  }
  return groups
}
