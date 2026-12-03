# Diff and PR tabs

Status: Shipped
Date: 2026-10-12

## Problem

A developer who finishes reviewing a thread still has to leave hinacode for two things: reading what the agent changed, and getting the pull request merged. The Details tab listed changed files in a 24rem column next to the workspace, setup log and ports, and showed only the whole worktree diff. You could not see what the last turn alone touched. For a pull request it showed a one-line status. Failing CI, merge conflicts and merging all meant opening GitHub, and then coming back to type a prompt.

## User flow

1. Open a thread and the side panel (mod+.). The tabs are Details, Diff, PR and Agents.
2. Diff shows the worktree diff by default: everything the branch changed against its base ref, committed or not, new files included. A segmented control switches to Latest turn, which shows what changed since the most recent turn started. Root-workspace threads start on Latest turn, since they have no worktree diff. Each file row shows +/- counts and expands to the patch. The list refreshes when a turn starts or ends, when the window regains focus, and from the refresh button.
3. PR lists every pull request the thread has: the ones agents linked, plus the one GitHub has for the worktree branch. With more than one, a compact list sits on top and the picked one shows below. The worktree branch's PR is picked by default.
4. The detail shows title, state, review, `head → base`, checks, and the description rendered as markdown.
5. If checks fail, a red callout offers **Ask the agent to fix**. If the branch conflicts with its base, an amber callout offers **Ask the agent to resolve**. Each one sends a prompt into the thread, steering a running turn or starting one, and names the failing checks or the base branch.
6. **Squash and merge** is a split button, and its menu switches to a merge commit or a rebase. **Close pull request** sits next to it. Both confirm in a dialog first. Merging is disabled for drafts and conflicting branches, with the reason shown.
7. Comments lists the conversation comments, review summaries and unresolved inline comments, oldest first. An inline comment shows its `path:line`. A long comment starts folded behind **Show more**. Each comment has **Send to agent**, which steers the thread with the comment quoted, its author, its location and its link. A box below the list posts a new comment to GitHub (mod+Enter or **Comment**). On an open GitHub PR that someone else wrote, **Approve** and **Request changes** sit next to **Comment** and submit a review with the box's text as its body. Request changes needs text, as on GitHub. While you have pending line comments, the box shows how many with **Discard**, and **Comment** becomes **Submit review**. Every verdict sends the pending comments with it.
8. In the PR's Changes tab and in its own window, hovering a diff line shows a **+** in the gutter. Dragging across line numbers first picks a range. The form under the line has **Add to thread**, which adds a line comment to the thread's composer (mod+Enter), and **Add to review**, which adds it to your pending review on GitHub. Review threads show under the line they belong to, with a **Pending** badge and a delete button on your drafts, **Reply**, and **Resolve** or **Unresolve** when GitHub lets you. A resolved thread folds into one row.

## Design

- Changes are computed by snapshotting the working tree into a tree object (`services/workingTree.ts`). The real index is copied to a temp file, then `git add -A` and `git write-tree` run against the copy. The diff is `git diff <base> <snapshot>`. One path serves both scopes and covers untracked files, which removed the old `ls-files` plus `--no-index` special case and the `untracked` file status.
  - Worktree scope: base is `merge-base(baseRef, HEAD)`.
  - Turn scope: `AgentRunner.startTurn` snapshots the cwd before the agent runs and stores the tree in `thread.turn_base_tree` (migration 0007). Steering does not take a new snapshot. A cwd that is not a git checkout stores null.
- rpc: `threads.changes({ threadId, scope })` returns `Changes | null`, where null means the scope has no base. It replaces `worktrees.changes`.
- rpc: `github.pullRequestDetail`, `github.merge` and `github.close` run `gh` from the home directory, so gh never touches a local checkout. Merge never passes `--delete-branch`, because the branch is checked out in a worktree.
- Trust boundary: those URLs come from the renderer and become `gh` argv. `requirePullRequestUrl` canonicalizes every one to `https://github.com/<owner>/<repo>/pull/<n>` first, so a value like `--admin` never reaches gh as a flag.
- Comments ride on the same GraphQL read as the rest of the detail (last 50 of each kind, 20 per review thread), so they share its cache and rate limit pacing. Resolved threads and empty reviews are dropped in main. `github.comment` runs `gh pr comment <url> --body <text>`. GitLab gets no review buttons, like the rest of in-app review.
- Main owns PR state. Its cache answers every window, and it publishes `github.pullRequest { url }` whenever a read comes back different, so every view of that PR rereads the cache at once instead of on its own timer. Main reads again right after it merges, closes or comments, even when `gh` fails, because a refused merge usually means our state was stale. A merge also rereads the other open PRs of that repository it has cached, in the same GraphQL query. GitHub answers `mergeable: UNKNOWN` for about a second after a base branch moves, so main asks again every 2 s, up to 5 times, until it knows. Returning to the window asks for a fresh read of the PR on screen, and fresh reads of one PR within 10 s share one `gh` run.
- Reviews: drafts live in GitHub's own pending review, not in HinaCode. GitHub keeps one pending review per user per PR, and only its author can see it. HinaCode reads it with the rest of the PR, so every window and the phone show the same drafts, they survive a restart, and a review started on github.com can be finished here. All review writes are GraphQL mutations through `gh api graphql`, followed by a reread.
  - `github.reviewComment` runs `addPullRequestReviewThread` with the PR's node id. GitHub starts the pending review on the first draft and reuses it after that.
  - `github.review` rereads the PR first. With a pending review it runs `submitPullRequestReview` on it. Without one it runs `addPullRequestReview` with the verdict. `gh pr review` cannot do the first case: it fails with "User can only have one pending review per pull request". `ReviewSubmission` rejects a change request without a body.
  - `github.replyToReviewThread` runs `addPullRequestReviewThreadReply`. GitHub posts the reply at once, or adds it to the pending review when there is one, as on github.com.
  - `github.resolveReviewThread` runs `resolveReviewThread` or `unresolveReviewThread`. The thread's `viewerCanResolve` or `viewerCanUnresolve` decides whether the button shows.
  - `github.deleteReviewComment` and `github.discardReview` run `deletePullRequestReviewComment` and `deletePullRequestReview`. For a second or two after a discard, GitHub still returns the deleted drafts in `reviewThreads`, so main rereads every second, up to 5 times, until they are gone.
  - A review thread's `diffSide` places it on the old or new side. Drafts live in each window's memory, so the PR window sends **Add to thread** through `windows.addLineComment`, and main publishes `thread.lineComment` to every window. The main window's composer picks it up.
- The fix, resolve and comment prompts are built in the renderer from the detail it already has, and sent with the existing `threads.steer`. No new rpc.

## Out of scope

- A resizable or wider side panel for long diffs.
- Editing a submitted comment, suggestion blocks, and rendering the raw HTML that bots put in comments.
- Replying to or resolving from the Comments list. Threads live in the diff, next to their code.
- Auto-merge, merge queues, and deleting the remote branch on merge. Archiving the thread can already remove the worktree and branch.
- Turn history beyond the latest turn.
- An unreferenced snapshot tree can be pruned by `git gc` after the prune window (two weeks by default). The Latest turn diff then shows an error until the next turn.

## Verification

- `workingTree.integration.test.ts` and `Worktrees.integration.test.ts` run real temp repos. They cover a modified, deleted, untracked and ignored file after a snapshot, and check that snapshotting leaves the real index alone.
- e2e `worktrees.feature` and `mcp.feature` drive the Diff and PR tabs.
- `GitHub.test.ts` covers `toPullRequestDetail` on a realistic `gh` payload, and checks that detail, merge and close reject a non-PR URL without spawning `gh`. It also covers reading review threads and drafts, submitting with and without a pending review, and rereading after a discard until the drafts are gone.
- In the real app (`verify-hinacode`), open a worktree thread, edit files, and switch the Diff scopes. Open the PR tab on a thread with a linked PR. On a sandbox PR, add two line comments to a review, reply to and resolve a thread, submit the review, then add drafts and discard them, and check each step on github.com.
