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
2. The page lists open pull requests, grouped by project. A multi-repository project shows one group per child repository. Groups load one by one, so a slow host never blocks the rest.
3. The toolbar holds a search field and four filters: involvement (All, Reviewing, Authored), drafts (All, Only drafts, Hide drafts), review (Any, Approved, Changes requested, Review required, No review) and checks (Any, Passing, Failing, Pending, No checks). A Views menu lists saved views and offers "Save current view". Views and the current filters live in `localStorage`, so they survive a restart and reopening the page.
4. A row shows the status icon, number, title, author, branch, checks, review state, line counts, and the linked thread when one exists.
5. Selecting a row (click, or arrow keys and Enter) opens the pull request beside the list in the same detail panel the thread uses. The row menu offers "Work on PR", which starts a worktree thread on the pull request branch through the existing `checkoutPullRequest` path, "Open linked thread" and "Open on GitHub". Refresh rereads every group from the host.

### A pull request as a tab

1. Opening a pull request from a linked pull request row, a pull request link in chat (a plain click, while Cmd/Ctrl+Click keeps opening the browser), the thread overview, or the page's "Open in thread" opens it in the thread's side panel.
2. The detail panel has four sub-tabs: Summary (description, checks, attention callouts, comments, composer), Guide, Timeline and Code. Each open pull request remembers its own sub-tab, and the Summary tab keeps its scroll position, folded sections and the unsent comment across tab and thread switches. The unsent comment also survives a reload.
3. Timeline lists commits and conversation events, newest first.
4. When the head moves while the panel is open, a banner reads "New commits were pushed" with "Load new commits". Until the developer loads them, Merge and the review buttons stay disabled. The merge itself also passes the head the developer saw, so the host refuses it if the head moved in the meantime.
5. While checks run, the merge menu offers "Merge when checks pass" on GitHub and GitLab. An armed auto-merge shows a "Cancel auto-merge" action.
6. Review threads on the Summary tab can be resolved and reopened. A resolved thread is folded, and unfolding one keeps it open across tab switches.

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

`filterPullRequests(items, filters)` is a pure function, so the page and its tests share one rule.

### The pull request surface

```ts
// src/renderer/lib/pullRequestSurface.ts
PullRequestDetailTab = "summary" | "guide" | "timeline" | "code"
PullRequestSurface = { id: `pull-request:${url}`; kind: "pull-request"; url: string; detailTab: PullRequestDetailTab }
```

The detail panel is `PullRequestPanel({ url, environment, threadId })`. Its sub-tab goes through `useDetailTab(url)`. The rest of its view state lives in `stores/pullRequestViews.ts`, keyed by URL: the Summary scroll offset, unfolded resolved threads, the head the developer last loaded, and the unsent comment, which is persisted. `threadId` is null on the Pull requests page, which hides thread-only actions: watch, unlink and "Ask agent".

The old sub-tabs map as `info` to `summary`, `files` to `code` and `guide` to `guide`. The global `pullRequestTab` setting goes away, because a per-pull-request choice replaces it.

### Dependency on the shared panel tab model

The file preview tabs change (`feat/file-preview-tabs`, section "Panel tab model" of `docs/features/2026-12-07-file-preview-tabs.md`) owns the per-thread tab model. This feature builds no tab strip. Every caller opens a pull request through one function:

```ts
// src/renderer/lib/openPullRequest.ts
openPullRequest(threadId: string, url: string): void
```

Until this branch is rebased onto the tab model, it picks the pull request in the Source control view and shows that view, so one pull request shows at a time. The sub-tab is read and written through one hook, `useDetailTab(url)`, so the rebase swaps one function.

After the rebase, this feature consumes exactly this API from `src/renderer/stores/panelTabs.ts` and `src/renderer/components/sidePanel/surfaces.ts`:

- `PullRequestSurface = { kind: "pull-request"; id: "pull-request:<url>"; mode: "kept"; url: string; detailTab: PullRequestDetailTab }`, added to the `PanelSurface` union and its schema, with `"pull-request": "pullRequests"` in `surfaceHosts` and rows in the `reopened` and `forgetReveal` tables.
- A `surfaceKinds` entry: the label is the number (`#12` or `!12`), the title is the pull request title, and `dirty` is true while the unsent comment is non-empty.
- `openSurface(threadId, surface)` in `openPullRequest`. `open` replaces a surface whose id is already open, so `openPullRequest` first reads the open surface and keeps its `detailTab`.
- `usePanelTabs.getState().update(threadId, id, (surface) => ({ ...surface, detailTab }))` in `useDetailTab`.
- `useShownSurface(thread.id, "pullRequests")` and `<PanelTabStrip thread={thread} host="pullRequests" />` in the Source control view. With no pull request tab, the view shows the linked pull request list as today.

Close, middle-click, reorder, reopen closed and persistence come with the tab model. Scroll position, unfolded review threads, the loaded head and the unsent comment stay in this feature's `stores/pullRequestViews.ts`, keyed by URL, so they survive a tab being closed and reopened.

### Reading the list cheaply

`projects.repositoryPullRequests({ id, fresh? })` returns `ReadonlyArray<RepositoryPullRequests>`. `projects.pullRequests`, which the composer's picker and the phone app call, keeps its shape, because phone builds already installed decode it. It now flattens the same cached read, so both share one read, and it lists GitLab merge requests too.

- **GitHub.** One GraphQL query reads a repository's 50 most recently updated open pull requests with the list fields above and the check rollup state. Repository reads go through the same `RequestResolver` batching as pull request detail reads, so a page with ten GitHub projects costs one GraphQL request. Every read reports its rate limit to the existing budget tracker, and on a 403 it serves the last good read.
- **GitLab.** `glab api projects/:path/merge_requests?state=opened&per_page=50`, read at most four projects at a time. The list response carries draft, author, branches and the merge status, but no pipeline, approvals or line counts. GitLab rows therefore show no checks or line counts, and their review state is read from `detailed_merge_status`, which tells changes requested and review required but not approved. One GitLab GraphQL query could add them later.
- **Cache.** One cache entry per repository. It keeps a repository with open pull requests for a minute, and a repository with none for ten minutes. A low GraphQL budget stretches both to the low-budget TTL. `fresh` skips the cache, which the Refresh button and nothing else uses.
- **Multi-repository projects.** The service reads each repository the project lists in `project.repositories`, which the multi-repository thread adds. Until that lands, it reads the root alone.
- The renderer reads each project in its own atom, so a project that fails or stalls shows an inline error in its own group.

### Timeline

`github.pullRequestTimeline({ url })` reads the last 100 commits, through GraphQL on GitHub and `glab api .../merge_requests/:iid/commits` on GitLab. The panel reads it only when the Timeline tab opens, and the watcher never does. The renderer caches it per head, so the service keeps no cache that could answer a new head with old commits. Conversation events come from `PullRequestDetail.comments`, which the panel already has. The tab merges the two by date.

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

- The phone app. `apps/mobile` reads its own atoms and has no side panel. A pull request page there is its own feature. The narrow web layout is in scope. The page stacks the list and the detail, and the detail has a back button.
- Stack actions, such as merging or rebasing a whole stack. The linked pull request list already shows stacks.
- Marking files viewed on GitHub. `stores/viewedFiles.ts` keeps viewed files locally, and syncing them needs a write per file.
- Closed and merged pull requests on the page. The page answers "what needs me now".
- GitLab review threads, line comments and the Guide and Code tabs. The detail panel hides them for GitLab today.
- A setting to always open pull request links in the browser. Cmd/Ctrl+Click covers it.

## Open questions

- Should `open` keep a surface's own fields when the same id is opened again? Today it replaces them, and `openPullRequest` works around it by reading the open surface first. A file reveal wants replacement, and a pull request's `detailTab` wants to be kept.
- Where do pull requests open from the Pull requests page when no thread is involved? This slice shows them beside the list. A tab strip outside threads would need surfaces that belong to no thread.
- `PanelTabStrip` is still being built. This branch rebases onto `feat/file-preview-tabs` once it lands.

## Verification

- `src/renderer/lib/pullRequestFilters.test.ts` covers each filter and their combination.
- `GitHub.test.ts` covers the repository list read: one batched query for several repositories, the decoded list item, the cache serving a second read, and `fresh` rereading. It also covers merge with a head and with auto, and resolving a review thread.
- `GitLab.test.ts` covers the merge request list decoder against `GitLab.fixtures.ts`.
- `PullRequestsPage.component.test.tsx` covers grouping, filtering, saved views and the per-group error.
- `e2e/features/pull-requests.feature` opens the page from the palette, sets filters, saves a view, and reopens the page with the view intact.
- In the real app, on an isolated instance signed in to gh, open the page, filter to Reviewing, open a pull request, switch sub-tabs, open another one and come back to find the first one's sub-tab and scroll unchanged.
