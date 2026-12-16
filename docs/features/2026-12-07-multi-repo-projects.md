# Multi-repository projects

Status: Building
Date: 2026-12-07

## Problem

Some products live in several repositories, such as a `web` repository and an `api` repository. One task often changes both: a new API field and the screen that shows it. HinaCode gives a thread its own worktree only when the project root is itself a git repository. Adding the parent folder, `~/work/acme`, as a project fails in quiet ways:

- The composer hides the workspace picker, because `projects.currentBranch` fails on a folder that is not a repository. The agent always runs in the shared checkouts, so two threads in the project edit the same files.
- The agent's `<environment>` block says `is a git repository: false` and names no repository, so it has to discover the layout itself.
- The Changes panel stays empty, because both diff scopes run git in a folder that is not a repository.

The workaround is one project and one thread per repository, with the developer carrying the plan between them by hand.

## User flow

1. Add project, and pick `~/work/acme`, which holds `web/`, `api/` and `packages/ui/`, each a git repository. The dialog is unchanged.
2. Edit the project. A Repositories section lists the repositories HinaCode found, with each one's folder and `origin`. Add folder adds a repository from anywhere on this machine, such as `~/oss/sdk`. Each row has Ignore, or Remove for an added folder. Removing never touches files. A repository with no commits shows as `No commits yet` and cannot be picked.
3. Start a new thread. Next to the workspace picker, a Repositories control reads `3 repositories`. Its menu has a checkbox per repository. It starts from the last selection made in this project. A project with no earlier selection starts with all checked when it has 8 or fewer, and none when it has more. The branch field reads `Each repository's default branch` until the user types a base branch.
4. Send the first message in Worktree mode. HinaCode creates one folder for the thread, `<worktree root>/acme/<branch>-<id>/`. It holds a git worktree for each checked repository at the same relative path, all on one new branch, `hinacode/<title>`. Each repository forks from the typed base branch when it has that branch, otherwise from its own default branch. Everything else in `~/work/acme` that is not a repository is linked into the folder. The setup script runs once in the folder, with the project's environment variables. When the thread is named, the branch is renamed in every repository.
5. The agent's `<environment>` block lists each repository with its folder, branch and `origin`, and says that each folder is its own repository.
6. Later in the thread, Details, Repositories, Add repository adds another checkout to the running thread on the same branch. The next turn's `<environment>` block includes it.
7. The Changes panel shows one diff across the repositories. Paths carry the repository folder, such as `web/src/App.tsx`. A repository filter above the diff narrows it to one repository.
8. The agent opens a pull request in each repository it changed and links each one. The thread's pull request list groups them by repository. The thread row in the sidebar and the composer status line show one combined badge: the least finished pull request status, and failing checks if any repository's checks fail. Create pull request, on the phone today, gains a repository choice.
9. When every linked pull request on the thread's branch has merged, Settle settles the thread. Archiving removes each repository's worktree, deletes each merged branch, then deletes the folder. A repository HinaCode could not remove is named in a notice, and the folder stays.
10. Undo turn restores every repository to its state before the turn.

Local mode runs the agent in `~/work/acme` itself. The `<environment>` block lists the repositories there too.

## Design

### Data

```ts
// src/shared/domain.ts
ProjectRepository = {
  name: string // relative path inside the thread folder: "web", "packages/ui", or an added folder's name
  path: string // absolute repository root on this machine
  source: "discovered" | "added"
  ignored: boolean
  hasCommits: boolean
  remote: string | null // "owner/name" of origin, lower-cased, as Project.repository
}

Project = {
  ...today,
  repositories?: ReadonlyArray<string> // usable names (not ignored, has commits); derived per call, never stored
  repositoryFolders: ReadonlyArray<{ name: string; path: string }> // added folders, this machine only
  ignoredRepositories: ReadonlyArray<string> // names
  lastRepositories?: ReadonlyArray<string> // names picked on the last first send in Worktree mode, migration 0065
}

WorktreeRepository = { name: string; path: string; baseRef: string } // name, source repository root, and the ref this checkout forked from
Worktree = {
  ...today,
  repositories: ReadonlyArray<WorktreeRepository> // empty for a single-repository worktree
  links: ReadonlyArray<string> // relative paths of the links HinaCode made in the thread folder
  setupEntries: ReadonlyArray<string> // top-level entries the setup script created
}

WorkspaceChoice = { ...today, repositories?: ReadonlyArray<string> } // names picked in the composer
```

- `name` is the repository's identity everywhere: worktree rows, the composer selection, the diff filter, pull request grouping, and the file tab id the file preview tabs thread builds (`root` plus relative path, where the relative path starts with `name/`). It is a relative path, so it is stable across threads and safe to join under the thread folder.
- An empty `Worktree.repositories` is a single-repository worktree. Every existing row decodes to it, and every code path for it is unchanged.
- On a multi-repository worktree, `path` is a plain folder HinaCode created. The top-level `baseRef` is the base that was typed, or an empty string for each repository's default branch. Code that runs git reads the per-repository `baseRef`.
- `WorktreeRepository.path` records the source repository at creation. Removal, rename, diff and branch cleanup run git there, never in a path rebuilt from the current settings, so removing an added folder or ignoring a repository later cannot strand or misdirect a thread's checkout.
- One worktree row per thread, because `Thread.worktreeId` stays single. Terminals, search, the file explorer and archive keep working on one folder.

### Where repository settings live

They live in the project row: two JSON columns, `repository_folders` and `ignored_repositories`, in migration 0062. A settings file in the project folder would travel with the folder. That buys nothing here:

- The root of a multi-repository project is, by definition, not a repository. A file in it is not versioned, so it does not reach other machines or teammates.
- Every other project setting HinaCode has, the setup script, actions and Linear review, is in the project row. Each machine has its own rows, and the environment settings picker already edits a cloud's projects.
- A file in the user's folder needs a watcher, a parse error path, and write access to a folder HinaCode otherwise only reads.

Added folders are absolute paths, which only make sense on one machine, so the project row is right for them too.

### Discovery

`Projects.repositories(projectId)` returns `ReadonlyArray<ProjectRepository>`, read fresh on each call. It is cheap: two directory levels, plus `rev-parse --verify HEAD` and `remote get-url origin` per repository, run concurrently. There is no watcher. The project dialog and the composer control read it each time they open, so a repository cloned or deleted since then shows up.

- When `rootPath` is the top of a git repository, discovery does not scan. With no added folders it returns nothing, so the project stays a single-repository project exactly as today. With added folders, the root repository is listed first, named after its folder (`hinacode`), followed by the added folders. Each thread folder then holds the root repository's checkout at `<folder>/hinacode`, as a sibling of the added repositories, and nothing is linked, because the root has no files outside a repository.
- When `rootPath` is inside a work tree but not its top, a subfolder of a monorepo, discovery returns nothing and Add folder is refused. The thread folder would need the whole repository with the agent started in a subfolder of it, which no other part of this design handles.
- It scans each direct, non-hidden child. A child holding `.git` is a repository. A child that is not a repository is scanned once more, one level down, for layouts such as `packages/ui`. `node_modules` is skipped.
- A `.git` file whose `gitdir` points into another repository's `worktrees/` is a linked worktree of another repository, and is skipped. That keeps `.hinacode-worktrees` and other tools' worktrees out.
- Added folders follow. An added folder that is no longer a repository is listed as missing and cannot be picked. When an added folder's name matches a discovered repository, the added folder wins and the discovered one is listed as hidden by it.

The rpc `projects.repositories { id }` exposes this list. The Pull requests page thread uses it to list pull requests per repository, with `projects.pullRequests { id, repository? }`, which runs in that repository instead of the root.

### Worktree lifecycle

All of it is in `Worktrees.ts`, under the existing `exclusive` lock.

- **Create.** With a selection, `create` makes the folder, then runs `git worktree add` in each selected repository, into `<folder>/<name>`. The branch is shared. When it is checked out in any repository, or another live thread of the project uses it, one suffix applies to all of them. Each repository forks from the typed base when `rev-parse --verify` finds it there, otherwise from its default branch: the local branch `origin/HEAD` names, or `origin/<default>` when there is no local one, or the current branch when there is no `origin`. If any repository fails, or the row cannot be saved, the checkouts and branches already added are removed, along with the folder, and the call fails.
- **Files outside repositories are linked.** For each entry of `rootPath` that is not a repository and holds no repository, the folder gets a symlink to it. A folder that holds any repository, such as `packages/`, is created for real, and its own other entries are linked. That rule counts unselected repositories too, so an unselected `packages/ui` is never reachable through a link to `packages/`. No repository is ever linked, selected or not, and neither is any entry holding `.git`, such as another tool's worktree, so an agent cannot edit a shared checkout. Linking, not copying, because the root is not versioned. A copy that an agent edits has no way back to the real file, and archive deletes it with the work in it. A link puts the edit where the developer expects it. The cost is that threads share those files.
- **Setup.** `runSetupScript` runs once in the folder, with `HINACODE_ROOT_PATH`, `HINACODE_WORKTREE_PATH`, `HINACODE_BRANCH`, `HINACODE_REPOSITORIES` (names, one per line), and the project's environment variables.
- **Add a repository.** `worktrees.addRepositories { id, names }` adds checkouts to a live multi-repository worktree on its branch, with the same base rule, and appends them to the row. The setup script does not run again. Linked entries that a new checkout replaces are unlinked first, but only while each is still the link HinaCode made and no folder above it is a link. Otherwise the call fails and leaves the entry alone.
- **State.** `missing` when the folder is gone. `dirty` when any repository has porcelain output, or when the folder holds an entry that is not a checkout, a link HinaCode made, or an entry the setup script left at the top (`setupEntries`, recorded when setup ends). Otherwise `clean`. Setup output such as a copied `.env` is therefore not mistaken for work, while a note the agent writes at the top later still is, so archive keeps it. A link HinaCode made that is no longer a link, because the agent replaced it with a file or folder, also counts as `dirty`.
- **Restore.** When the folder is gone at send time, each recorded repository prunes its stale checkout and adds it back on the thread's branch, the recorded links are made again, and the setup script reruns. Archive records each repository's branch commit in `archived_head` as a JSON object keyed by repository name, so Undo recreates a deleted branch at that commit in its own repository.
- **Remove.** For each recorded repository, `git worktree remove --force --force` runs only on a path that repository has registered, then `git worktree prune`. Branches are deleted per repository under the same `DeleteBranch` rule, with that repository's `baseRef`. The folder is deleted last, with one recursive delete that removes links without following them, and only when every recorded checkout is gone. Otherwise a `worktree.removalSkipped { id, branch, repositories: [{ name, reason }] }` event names each repository left behind, the renderer shows it as a notice, and the folder stays.
- **Rename.** `renameBranch` runs `git branch -m` in each repository. When one fails, the repositories already renamed are renamed back, and the call fails.
- **Recorded sources are checked.** Before any git command in a recorded `WorktreeRepository.path`, HinaCode checks that it is still a repository root, since git would otherwise walk up to a repository around it. Removal names a source that is not as `<path> is no longer a repository` in `worktree.removalSkipped`, branch cleanup and pull request lookup skip it, and rename and add repository fail.
- **Refused.** Starting a multi-repository thread from a pull request, forking one, and switching branches in local mode fail with `MultiRepositoryUnsupportedError`.

### Turn checkpoints and undo

`thread.turn_base_tree` and `turn_end_tree` hold one tree. For a multi-repository folder they hold a JSON object from name to tree, written and read through one codec, `TurnTrees`, which decodes a bare tree as today's single-repository value. `captureWorkingTree` snapshots each checkout. The turn diff concatenates per-repository diffs as the worktree diff does. Undo restores each repository that has a tree in both snapshots. A repository added during the turn keeps its contents, and the result's `kept` list names it. Once the thread's worktree is removed there is no turn diff and undo does nothing, so the trees are never applied to the source repositories. Single-repository threads follow the same rule: before this change, undo after removal fell back to the project root.

### Diff and Source Control

`Worktrees.changes` diffs each repository against the merge base of its `baseRef`, with `--src-prefix=a/<name>/` and `--dst-prefix=b/<name>/`, and prefixes each file path with `<name>/`. The result is the existing `Changes` shape, so `threads.changes`, line comments and the large diff guard need no change.

`ThreadDiff` shows a repository filter when the worktree has more than one repository. It filters parsed files by the `name/` prefix in the renderer. Choosing a repository does not refetch.

Commit and push stay with the agent, as in single-repository threads. HinaCode has no commit or push button today, and adding one only for multi-repository threads would make the two kinds of thread behave differently.

### Pull requests

- A pull request belongs to one repository. The agent links each one it opens with `link_pull_request`. A link's repository is derived from its URL's `owner/name`, matched against each checkout's `remote`. It is not stored, so a link made before the repository list changed still groups correctly.
- `ThreadPullRequests` groups linked pull requests under repository headings when the worktree has repositories.
- `Projects.repositoryRoots` gives the Pull requests page each usable repository, with its name as `folder`, and falls back to the project root for a single repository.
- `worktrees.pullRequests { id }` returns `[{ name, pullRequest }]`, one per repository whose branch has a pull request, for threads that have not linked one yet. `worktrees.pullRequest` stays for single-repository worktrees.
- The combined badge is `combinedStatus(pullRequests)` in `src/shared`. It returns the least finished status (open before merged before closed) and the worst checks (failing before pending before passing). The sidebar thread row and `ComposerStatusLine` use it instead of the single pull request's status.
- `pullRequests.create { threadId, repository? }` pushes and opens a pull request in that repository. Without `repository`, a thread with one repository uses it, and a thread with several fails with `RepositoryChoiceRequiredError`. With several repositories, the phone shows `Create pull request in <name>` for each repository that has no pull request yet, in the empty state and below the list. A branch pull request that is not linked yet shows as a card, so a repository with one stays visible.
- Settle compares each pull request's `headRefName` with the thread's branch. The shared branch name makes every repository's pull request count as the thread's own, so Settle needs no change.

### What the agent is told

`AgentEnvironment` gains `repositories: ReadonlyArray<{ name, path, branch, remote }>`. `readEnvironment` lists the checkouts of the thread's worktree, or the project's usable repositories in local mode, and reads each one's branch and `origin`. In local mode on a project whose root is a repository, that list holds the root itself and the added folders, which sit outside the working folder, so each entry carries its path. The `<environment>` block lists them, with credentials stripped from remotes, and tells the agent that each folder is its own repository: commit, push and open a pull request in each one it changes. Because `instructionsUpdate` resends a changed section, a repository added mid-thread reaches the agent on its next turn.

### Project environment variables

- The edit project dialog gets an Environment variables section: rows of name and value. Values are write-only in the renderer, like the Linear key. A saved row shows its name and `Set`, with Replace and Remove.
- Values are secrets: `Secrets` stores them as `project.<id>.env.<NAME>`, sealed by the OS keyring where there is one. `secrets.storage` already tells the user when a machine has none. The names come from `Secrets.namesUnder`, so the project row stores nothing. Deleting the project clears them.
- Names must match `^[A-Za-z_][A-Za-z0-9_]*$` and must not start with `HINACODE_`. The rpc validates both.
- They reach the setup script, the thread's terminals, and every agent process's environment. A loaded Codex thread is reloaded when they change, as a Claude session is restarted.
- The setup log, stored and streamed, shows `***` in place of any value of 6 or more characters. A value split across two output chunks can still slip through. Values the user sets win over the inherited environment, and the variables HinaCode sets win over them. The agent is not told the values; its `<environment>` block lists the names only. Muse runs one host for every thread and takes no per-session environment, so its threads do not get them.
- They apply to every project, not only multi-repository ones. `request_secret` stays the way to give one thread one value.

### Remote machines

- **Environments (`hinacode serve`).** Projects, worktrees and secrets are rows on the machine that runs them, and all of the above runs there. Added folders are paths on that machine. The project dialog's Add folder takes a typed path for a cloud, as Add project does, because Browse would open a folder on this machine.
- **Boat.** `BoatMachines.forThread` clones the single `project.repository`, which would drop every other repository. The picker hides Boat, and the offer to clone the project onto another machine, for any project with a repository list. That includes a repository-root project with added folders, which still has a `repository`.
- **Grouping across machines** keys on `repository`. Multi-repository projects do not merge with the same folder on another machine.

### Trust boundary

- Discovered names come from reading the project's own root. Added folder names are chosen by main from the folder's basename, made unique, and checked to have no path separator or `..`. Every name is joined only under `rootPath`, the added folder's path, or the thread folder.
- `projects.addRepositoryFolder` checks that the path is absolute, is a repository root, and is not inside the project root.
- Environment variable names are validated in the rpc handler. Values never travel to the renderer.

## Delivery order

Each unit ends with its check.

1. Worktree lifecycle for a folder of repositories, combined diff, agent environment, composer and diff label. Checked by `Worktrees.integration.test.ts`, `Projects.integration.test.ts` and `instructions.test.ts`.
2. Discovery v2, repository settings in the project row, selection, base branch rule, links, add repository, removal report, `projects.repositories` and the per-repository pull request calls. Checked by integration tests on real repositories.
3. Renderer: the Repositories section, the composer control, Add repository, the diff filter, grouped pull requests and the combined badge. Checked by component tests and the real app.
4. Project environment variables. Checked by an integration test that a setup script and a terminal see a value, and that the value is sealed in `Secrets`.
5. Per-repository turn checkpoints and undo. Checked by an integration test that undoes a turn across two repositories.

## Out of scope

- A per-repository base branch. One typed base with a per-repository fallback covers the common case.
- Starting a multi-repository thread from a pull request, forking one, the git graph, and file explorer status at the folder root.
- Commit and push buttons, as explained above.
- Repositories deeper than two levels, and submodules inside a checkout.
- Boat and cross-machine grouping for multi-repository projects.

## Decisions

Kalan decided these on 2026-12-07.

- A project whose root is a repository accepts added folders. See Discovery.
- The composer remembers the last repository selection per project.
- Root-level files are shared between threads through links.
- Muse threads do not get project environment variables.
- The phone gets a repository picker for Create pull request.
- Undo refuses after a single-repository worktree is removed too.

## Open questions

- When `worktrees.list` fails, the renderer stays blank instead of showing an error. This showed up while testing a migration, and it predates this work.

## Verification

- `Worktrees.integration.test.ts` covers create, the combined diff, state, rename, removal and rollback for a folder of real repositories, plus selection, the base branch fallback, links, add repository and the removal report.
- `Projects.integration.test.ts` covers discovery at both levels, linked worktrees skipped, repositories with no commits, added and ignored folders.
- The instructions test checks the `<environment>` block.
- In the real app, on an isolated instance, add a folder holding two repositories, start a Worktree thread with the mock agent, change a file in each, and see both in the Changes panel with the filter. Archive it and see the folder gone.
