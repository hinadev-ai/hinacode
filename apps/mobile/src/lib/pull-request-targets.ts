import { parseGitLabMergeRequestUrl } from "@shared/codeHost.ts"
import { parseGitHubRepository } from "@shared/github.ts"

export interface PullRequestTarget {
  readonly name: string
  readonly pullRequestUrl: string | null
}

const repositoryNameOf = (url: string) =>
  (parseGitHubRepository(url)?.name ?? parseGitLabMergeRequestUrl(url)?.path.split("/").at(-1))?.toLowerCase()

export const pullRequestTargets = (
  repositories: ReadonlyArray<{ readonly name: string }>,
  linkedUrls: ReadonlyArray<string>,
  branchPullRequests: ReadonlyArray<{ readonly name: string; readonly pullRequest: { readonly url: string } }>,
): ReadonlyArray<PullRequestTarget> =>
  repositories.map(({ name }) => ({
    name,
    pullRequestUrl:
      branchPullRequests.find((found) => found.name === name)?.pullRequest.url ??
      linkedUrls.find((url) => repositoryNameOf(url) === name.toLowerCase()) ??
      null,
  }))
