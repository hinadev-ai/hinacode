# Repo-tracked config and retry setup

Date: 2026-12-19

## Problem

Worktree setup scripts and runnable actions previously lived only in each user's local SQLite database, so every teammate had to re-enter them per machine. Projects had no cleanup hook on settle, and a worktree whose setup script failed or was stopped could not be retried in place.

## User flow

1. A repository can commit a `hinacode.json` file at its root with optional `setupScript`, `settleScript`, and `actions` (`{ name, command }[]`).
2. When HinaCode creates a worktree for that project, it runs the local `setupScript` if configured, otherwise `hinacode.json`'s `setupScript`.
3. When a worktree's setup fails or is stopped, the Details panel shows a **Retry setup** button that clears the old log and re-runs setup in the same checkout.
4. When a thread settles, HinaCode runs `settleScript` inside its worktree (bounded to 30 seconds, warning on failure so settle never wedges).
5. The thread overview shows repo actions from `hinacode.json` alongside local project and global actions, letting local actions override by name.

## Design

- **Config loader (`src/main/services/projectConfig.ts`).** Parses and validates `hinacode.json` via `RepoConfig` Effect Schema. Invalid JSON or schema mismatches log a warning and return `null` so bad config never blocks worktree creation.
- **RPCs (`projects.repoConfig`, `worktrees.retrySetup`).** `projects.repoConfig` reads `hinacode.json` lazily for the open thread's project via `projectRepoConfigAtom` without adding disk I/O to startup or mixing repo actions into SQLite writes. `worktrees.retrySetup` resets status to `preparing`, clears `setup_log`, publishes `worktree.updated`, and forks setup under the worktree lock.
- **Settle hook (`Worktrees.runSettleScript`, `Settle.ts`).** Runs `settleScript` inside the worktree during manual and idle settle before marking the thread settled.

## Verification

- Unit tests in `src/main/services/projectConfig.test.ts` cover valid configs, malformed files, fallback to project root, and action override merging.
- Integration test in `src/main/services/Worktrees.integration.test.ts` verifies `hinacode.json` `setupScript`, failing setup followed by `retrySetup`, and `runSettleScript`.
