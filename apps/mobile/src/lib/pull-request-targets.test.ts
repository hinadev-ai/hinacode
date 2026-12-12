import { describe, expect, it } from "vitest"
import { pullRequestTargets } from "./pull-request-targets"

const repositories = [{ name: "web" }, { name: "api" }]
const webPullRequest = "https://github.com/acme/web/pull/1"
const apiPullRequest = "https://github.com/acme/api/pull/2"

describe("pullRequestTargets", () => {
  it("lists every repository without a pull request when there is none", () => {
    expect(pullRequestTargets(repositories, [], [])).toEqual([
      { name: "web", pullRequestUrl: null },
      { name: "api", pullRequestUrl: null },
    ])
  })

  it("gives a repository the pull request its branch has", () => {
    expect(pullRequestTargets(repositories, [], [{ name: "api", pullRequest: { url: apiPullRequest } }])).toEqual([
      { name: "web", pullRequestUrl: null },
      { name: "api", pullRequestUrl: apiPullRequest },
    ])
  })

  it("gives a repository a linked pull request opened in the repository of the same name", () => {
    expect(pullRequestTargets(repositories, ["https://github.com/acme/Web/pull/7"], [])).toEqual([
      { name: "web", pullRequestUrl: "https://github.com/acme/Web/pull/7" },
      { name: "api", pullRequestUrl: null },
    ])
  })

  it("matches a linked GitLab merge request by the last segment of its project path", () => {
    const url = "https://gitlab.com/acme/platform/api/-/merge_requests/3"
    expect(pullRequestTargets(repositories, [url], [])).toEqual([
      { name: "web", pullRequestUrl: null },
      { name: "api", pullRequestUrl: url },
    ])
  })

  it("prefers the branch pull request over a linked one", () => {
    const linked = "https://github.com/acme/web/pull/9"
    expect(
      pullRequestTargets(repositories, [linked, webPullRequest], [{ name: "web", pullRequest: { url: webPullRequest } }]),
    ).toEqual([
      { name: "web", pullRequestUrl: webPullRequest },
      { name: "api", pullRequestUrl: null },
    ])
  })

  it("leaves a repository open when a linked pull request belongs to another repository", () => {
    expect(pullRequestTargets(repositories, ["https://github.com/acme/docs/pull/4"], [])).toEqual([
      { name: "web", pullRequestUrl: null },
      { name: "api", pullRequestUrl: null },
    ])
  })
})
