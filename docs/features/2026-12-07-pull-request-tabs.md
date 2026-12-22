# Pull request tabs and the Pull requests page

Status: Building
Date: 2026-12-07

## Problem

A developer who reviews pull requests in HinaCode can only reach the ones linked to the open thread. The Source control view shows one of them at a time, and every pull request shares a single sub-tab choice, so switching from a review in Changes to another pull request lands on Changes there too. Three gaps follow:

- There is no place to see open pull requests across projects. Finding the one a colleague asked you to review means leaving for the browser.
- A pull request that is not linked to a thread cannot be opened in the app at all. A pull request link in chat opens the browser.
- The detail view has no history. The developer cannot see which commits arrived since the last look, and nothing stops a merge or a review after the head moved under them.

## User flow

### Pull requests page

1. Open it from the sidebar entry under Routines, from the command palette ("Open pull requests"), or with its keybinding when the user assigns one.
2. The page lists open pull requests, grouped by project. A multi-repository project shows one group per child repository. Groups load one by one, so a slow host never blocks the rest. Grouping by Triage sorts every project's pull requests into Needs attention (failing checks, changes requested, or a review requested from the viewer), Ready to merge, In progress and Drafts, and labels each row with its repository when more than one is listed. Within a repository, a pull request based on another one nests under it.
3. The toolbar holds a search field, a Filter menu and a Group by menu. The Filter menu starts with three quick filters, Needs attention, Ready and In threads, each with its count, followed by one submenu per filter: involvement (All, Reviewing, Authored), drafts (All, Only drafts, Hide drafts), review (Any, Approved, Changes requested, Review required, No review) and checks (Any, Passing, Failing, Pending, No checks). Every filter that differs from its default shows as a chip under the search field, and the chip removes it. A Views menu lists saved views and offers "Save current view". Views and the current filters live in `localStorage`, so they survive a restart and reopening the page.
4. A row shows the status icon, number, title, author, branch (`base ← head` when the base is not the default branch), checks, review state or a Ready badge, line counts, and the linked thread with a dot while its agent runs or waits. Hovering a row without a linked thread shows "Work on PR".
5. Selecting a row (click, arrow keys and Enter, or `j` and `k` from anywhere on the page) opens the pull request beside the list in the same detail panel the thread uses. The row menu offers "Work on PR", which starts a worktree thread on the pull request branch through the existing `checkoutPullRequest` path, "Open linked thread" and "Open on GitHub". Refresh rereads every group from the host. With nothing selected, the detail side offers the top pull request that needs attention and the top one ready to merge.

### A pull request as a tab

1. Opening a pull request from a linked pull request row, a pull request link in chat (a plain click, while Cmd/Ctrl+Click keeps opening the browser), the thread overview, or the page's "Open in thread" opens it in the thread's side panel.
2. The detail panel has four sub-tabs: Summary (description, checks, attention callouts, comments, composer), Guide, Timeline and Code. Each open pull request remembers its own sub-tab, and the Summary tab keeps its scroll position, folded sections and the unsent comment across tab and thread switches. The unsent comment also survives a reload.
3. Timeline lists commits and conversation events, newest first, filtered to All, Discussion (comments from people) or Commits. Consecutive bot comments fold into one "N automated updates" row, and excerpts skip the hidden markup bots leave in their bodies.
4. The Checks section on Summary stays folded when every check passed, with a summary such as "20 passed", and opens by itself while one fails or runs.
5. A pull request tab shows its status icon, number and title, plus the checks icon while checks fail or run.
6. When the head moves while the panel is open, a banner reads "New commits were pushed" with "Load new commits". Until the developer loads them, Merge and the review buttons stay disabled. The merge itself also passes the head the developer saw, so the host refuses it if the head moved in the meantime.
7. While checks run, the merge menu offers "Merge when checks pass" on GitHub and GitLab. An armed auto-merge shows a "Cancel auto-merge" action.
8. Review threads on the Summary tab can be resolved and reopened. A resolved thread is folded, and unfolding one keeps it open across tab switches.

Keyboard path: the page's search field takes focus on open, Tab reaches the filters and the list, arrow keys move between rows, Enter opens the selection, and Escape returns focus to the list from the detail panel.

## Design

### Data

```ts
// src/shared/domain.ts
PullRequestListItem = {
  url, number, title, status, checks, review, author,
  headRefName, baseRefName, additions, deletions, updatedAt,
  viewerIsAuthor: boolean,      // involvement "authored"
  viewerReviewRequested: boolean // involvement "reviewing"
}
RepositoryPullRequests = {
  repository: string            // "owner/name" or the GitLab project path
  folder: string | null         // child folder in a multi-repository project, null otherwise
  host: CodeHost
  pullRequests: ReadonlyArray<PullRequestListItem>
}
PullRequestTimeline = { commits: ReadonlyArray<{ oid, headline, author, committedAt, url }> }
PullRequestDetail = { ...today, autoMerge: boolean }
PullRequestComment = { ...today, reviewThread?: { id: string; resolved: boolean } } // set on every comment of a review thread
```

```ts
// src/renderer/lib/pullRequestFilters.ts, persisted in localStorage
PullRequestInvolvement = "all" | "reviewing" | "authored"
PullRequestFilters = {
  involvement: PullRequestInvolvement
  drafts: "all" | "only" | "hide"
  review: "any" | ReviewStatus | "none"
  checks: "any" | ChecksStatus | "none"
  query: string
}
SavedPullRequestView = { id: string; name: string; filters: PullRequestFilters }
```

```ts
PullRequestGroupMode = "repository" | "triage" // persisted
PullRequestLens = "none" | "attention" | "ready" | "threads"
```

`filterPullRequests(items, filters, { lens, linkedThreads })` and `triageBucketOf(item)` are pure functions, so the page and its tests share one rule.

### The pull request surface

```ts
// src/renderer/lib/pullRequestSurface.ts
PullRequestDetailTab = "summary" | "guide" | "timeline" | "code"
PullRequestSurface = { id: `pull-request:${url}`; kind: "pull-request"; url: string; detailTab: PullRequestDetailTab }
```

The detail panel is `PullRequestPanel({ url, environment, threadId })`. Its sub-tab goes through `useDetailTab(url)`. The rest of its view state lives in `stores/pullRequestViews.ts`, keyed by URL: the Summary scroll offset, unfolded resolved threads, the head the developer last loaded, and the unsent comment, which is persisted. `threadId` is null on the Pull requests page, which hides thread-only actions: watch, unlink and "Ask agent".

The old sub-tabs map as `info` to `summary`, `files` to `code` and `guide` to `guide`. The global `pullRequestTab` setting goes away, because a per-pull-request choice replaces it.

### Pull request tabs on the shared panel tab model

The file preview tabs change (`feat/file-preview-tabs`, section "Panel tab model" of `docs/features/2026-12-07-file-preview-tabs.md`) owns the per-thread tab model. This feature builds no tab strip. Every caller opens a pull request through one function, `openPullRequest(threadId, url)` in `src/renderer/lib/openPullRequest.ts`.

It consumes exactly this API from `src/renderer/stores/panelTabs.ts` and `src/renderer/components/sidePanel/surfaces.ts`:

- `PullRequestSurface = { kind: "pull-request"; id: "pull-request:<url>"; mode: "kept"; url: string }`, in the `PanelSurface` union and its schema, with `"pull-request": "pullRequests"` in `surfaceHosts`. Its `reopened` row keeps the open tab as it is, and its `forgetReveal` row has nothing to forget.
- A `surfaceKinds` entry. The label is the number (`#12` or `!12`), the title and detail name the repository, and the icon is the pull request icon. `dirty` is always false, because the unsent comment is kept by URL and survives closing the tab.
- `openSurface(threadId, pullRequestSurface(url))` in `openPullRequest`.
- `useShownSurface(thread.id, "pullRequests")` and `<PanelTabStrip thread={thread} host="pullRequests" />` in the Source control view. With no pull request tab open, the view shows the branch's pull request or the last linked one, as it did before tabs.

The surface carries no `detailTab`. The sub-tab lives in `stores/pullRequestViews.ts`, keyed by URL, with the scroll position, unfolded review threads, the loaded head and the unsent comment. One store serves the Pull requests page, which has no tabs, and every thread, so a pull request shows the same sub-tab wherever it opens, and closing and reopening its tab loses nothing.

Close, middle-click, reorder, reopen closed and persistence come with the tab model.

### Reading the list cheaply

`projects.repositoryPullRequests({ id, fresh? })` returns `ReadonlyArray<RepositoryPullRequests>`. `projects.pullRequests`, which the composer's picker and the phone app call, keeps its shape, because phone builds already installed decode it. It now flattens the same cached read, so both share one read, and it lists GitLab merge requests too.

- **GitHub.** One GraphQL query reads a repository's 50 most recently updated open pull requests with the list fields above and the check rollup state. Repository reads go through the same `RequestResolver` batching as pull request detail reads, so a page with ten GitHub projects costs one GraphQL request. Every read reports its rate limit to the existing budget tracker, and on a 403 it serves the last good read.
- **GitLab.** `glab api projects/:path/merge_requests?state=opened&per_page=50`, read at most four projects at a time. The list response carries draft, author, branches and the merge status, but no pipeline, approvals or line counts. GitLab rows therefore show no checks or line counts, and their review state is read from `detailed_merge_status`, which tells changes requested and review required but not approved. One GitLab GraphQL query could add them later.
- **Cache.** One cache entry per repository. It keeps a repository with open pull requests for a minute, and a repository with none for ten minutes. A low GraphQL budget stretches both to the low-budget TTL. `fresh` skips the cache, which the Refresh button and nothing else uses.
- **Multi-repository projects.** `repositoryRoots(project)` in `src/main/rpc.ts` is the one place that decides which repositories to read. `feat/multi-repo-projects` adds `Project.repositories`, the usable repository names, which are relative paths such as `web` or `packages/ui`. Each name becomes `{ path: join(rootPath, name), folder: name }`, so the page shows one group per repository, labelled by its folder. An absent list keeps today's single root, `{ path: rootPath, folder: null }`. That branch also gives `projects.pullRequests` an optional `repository` for the composer's picker. Its handler should call the same `sourceControl.pullRequests` with that one root, so both rpcs share one cached read. Until it merges, this branch reads the root alone.
- The renderer reads each project in its own atom, so a project that fails or stalls shows an inline error in its own group.

### Timeline

`github.pullRequestTimeline({ url })` reads the last 100 commits, through GraphQL on GitHub and `glab api .../merge_requests/:iid/commits` on GitLab. The panel reads it only when the Timeline tab opens, and the watcher never does. The renderer caches it per head, so the service keeps no cache that could answer a new head with old commits. Conversation events come from `PullRequestDetail.comments`, which the panel already has. `timelineGroups(commits, comments, filter)` in `src/shared/pullRequestTimeline.ts` merges the two by date and folds bot comments, and the desktop panel and the phone app both render its output.

### Actions

- **Head guard.** `github.merge` takes the head the developer loaded and passes `--match-head-commit` to `gh pr merge`, or `sha` to GitLab's merge API. `github.review` takes it too and posts the review through the reviews API with `commit_id`, so an approval never lands on a commit the developer did not load. The panel compares the live `head` with the loaded head, shows the banner described above, and hides the Code and Guide tabs until the new commits are loaded, because the diff read always returns the current head.
- **Auto-merge.** `github.merge` takes `auto: true`, which adds `--auto` for gh and `--auto-merge` for glab. `github.disableAutoMerge({ url })` runs `gh pr merge --disable-auto` on GitHub. glab has no flag to cancel it, so GitLab cancels through `glab api -X POST .../cancel_merge_when_pipeline_succeeds`.
- **Review threads.** The detail query reads each review thread's id, and `github.resolveReviewThread({ url, threadId, resolved })` runs the `resolveReviewThread` or `unresolveReviewThread` mutation. GitLab discussions are out of scope for this slice.
- **Reviewers.** The existing labels, assignees and reviewers editor stays as it is.

### The separate review window

`PullRequestWindow` stays. It shows a pull request's files side by side with more room than the side panel, and the Code tab opens it with the existing button. Once tabs exist, an expanded side panel holding the Code tab covers the same need, and a later change can measure whether the window still earns its code.

### Trust boundary

No new input crosses into a shell. Owner, repository and number reach gh as `-f` and `-F` GraphQL variables, never interpolated into the query. GitLab project paths are URL-encoded into the API path. The new rpc methods validate pull request URLs with `requirePullRequestUrl` as the existing ones do.

## Out of scope

- A pull request page on the phone. `apps/mobile` has no side panel, and its overview lists linked pull requests only. This change gives the phone's pull request screen a Timeline tab, a Review sheet (Approve, Comment, Request changes, posted with the loaded head) and the merge head guard, and adds search to its overview. The narrow web layout is in scope. The page stacks the list and the detail, and the detail has a back button.
- Stack actions, such as merging or rebasing a whole stack. The linked pull request list already shows stacks.
- Marking files viewed on GitHub. `stores/viewedFiles.ts` keeps viewed files locally, and syncing them needs a write per file.
- Closed and merged pull requests on the page. The page answers "what needs me now".
- GitLab review threads, line comments and the Guide and Code tabs. The detail panel hides them for GitLab today.
- A setting to always open pull request links in the browser. Cmd/Ctrl+Click covers it.

## Open questions

- Where do pull requests open from the Pull requests page when no thread is involved? This slice shows them beside the list. A tab strip outside threads would need surfaces that belong to no thread.

## Verification

- `src/renderer/lib/pullRequestFilters.test.ts` covers each filter, their combination, the lenses and the triage buckets.
- `src/shared/pullRequestTimeline.test.ts` covers ordering, bot folding, the three filters and excerpt cleanup.
- `apps/mobile/src/lib/overview.test.ts` covers the overview search.
- `GitHub.test.ts` covers the repository list read: one batched query for several repositories, the decoded list item, the cache serving a second read, and `fresh` rereading. It also covers merge with a head and with auto, and resolving a review thread.
- `GitLab.test.ts` covers the merge request list decoder against `GitLab.fixtures.ts`.
- `PullRequestsPage.component.test.tsx` covers grouping, triage grouping, filtering, saved views and the per-group error. `PullRequestPanel.component.test.tsx` covers the folded checks summary and the folded bot updates.
- `e2e/features/pull-requests.feature` opens the page from the palette, sets filters, saves a view, and reopens the page with the view intact.
- In the real app, on an isolated instance signed in to gh, open the page, filter to Reviewing, open a pull request, switch sub-tabs, open another one and come back to find the first one's sub-tab and scroll unchanged. On the iOS simulator, open a linked pull request, switch to Timeline, and open the Review sheet.
