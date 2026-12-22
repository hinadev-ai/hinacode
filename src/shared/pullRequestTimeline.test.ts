import { describe, expect, test } from "vitest"
import type { PullRequestComment, PullRequestCommit } from "./domain.ts"
import { cleanExcerpt, timelineGroups } from "./pullRequestTimeline.ts"

const comment = (id: string, author: string, createdAt: string, body = "Looks good"): PullRequestComment => ({
  id,
  author,
  authorKind: author.endsWith("[bot]") ? "bot" : "human",
  body,
  createdAt,
  url: `https://github.com/o/r/pull/1#${id}`,
  location: null,
  pending: false,
})

const commit = (oid: string, committedAt: string): PullRequestCommit => ({
  oid,
  headline: `Commit ${oid}`,
  author: "dev",
  committedAt,
  url: `https://github.com/o/r/commit/${oid}`,
})

const shape = (groups: ReturnType<typeof timelineGroups>) =>
  groups.map((group) =>
    group.kind === "bots"
      ? `bots:${group.comments.map((entry) => entry.id).join("+")}`
      : group.kind === "commit"
        ? `commit:${group.commit.oid}`
        : `comment:${group.comment.id}`,
  )

const commits = [commit("a1", "2026-12-01T10:00:00Z")]
const comments = [
  comment("c1", "alice", "2026-12-01T09:00:00Z"),
  comment("b1", "vercel[bot]", "2026-12-01T11:00:00Z"),
  comment("b2", "github-actions", "2026-12-01T12:00:00Z"),
  comment("c2", "bob", "2026-12-01T13:00:00Z"),
]

describe("timelineGroups", () => {
  test("sorts newest first and folds consecutive bot comments", () => {
    expect(shape(timelineGroups(commits, comments, "all"))).toStrictEqual([
      "comment:c2",
      "bots:b2+b1",
      "commit:a1",
      "comment:c1",
    ])
  })

  test("keeps only human comments in the discussion filter", () => {
    expect(shape(timelineGroups(commits, comments, "humans"))).toStrictEqual(["comment:c2", "comment:c1"])
  })

  test("keeps only commits in the commits filter", () => {
    expect(shape(timelineGroups(commits, comments, "commits"))).toStrictEqual(["commit:a1"])
  })
})

describe("cleanExcerpt", () => {
  test("skips hidden markup and returns the first readable line", () => {
    expect(cleanExcerpt("<!-- cloudflare-bot-data -->\n[//]: #hidden\n## **Deploying** `web`\nMore")).toBe(
      "Deploying web",
    )
  })

  test("unwraps links and emphasis", () => {
    expect(cleanExcerpt("Previews deploy here. [Learn more](https://example.com/docs)")).toBe(
      "Previews deploy here. Learn more",
    )
    expect(cleanExcerpt("React Doctor · no-flush-sync _(warning)_ and *one* more")).toBe(
      "React Doctor · no-flush-sync (warning) and one more",
    )
    expect(cleanExcerpt("keeps snake_case_names intact")).toBe("keeps snake_case_names intact")
  })

  test("returns an empty string when nothing is readable", () => {
    expect(cleanExcerpt("<!-- only a marker -->")).toBe("")
  })
})
