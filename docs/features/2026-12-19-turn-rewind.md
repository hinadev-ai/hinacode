# Turn checkpoints and rewind

Date: 2026-12-19

## Problem

Previously, HinaCode stored only the latest turn's `turn_base_tree` and `turn_end_tree` on the `thread` row. Starting the next turn overwrote both columns. When an agent went down the wrong path over two or three turns, the developer had to reset git by hand or fork and retype prompts to recover an earlier turn.

## User flow

1. Each user turn started in a git workspace records its pre-turn working-tree snapshot in `turn_checkpoint` and records its post-turn tree when the turn finishes.
2. Hovering or focusing any user message shows a **Rewind and edit from here** action next to Copy.
3. Opening it lets the developer choose:
   - **Rewind chat and files** (shown when the turn has a recorded checkpoint) restores the working tree to that turn's pre-turn snapshot, removes that turn and later messages from the transcript, resets the provider session cleanly, and loads the user message text back into the composer.
   - **Rewind chat only** keeps the current working tree untouched, removes that turn and later messages, resets the provider session cleanly, and loads the user message text back into the composer.
4. Rewind works across every supported agent provider and across mid-thread provider switches.

## Design

- **Storage (`0062_turn_checkpoints.ts`).** Table `turn_checkpoint(message_id PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE, thread_id NOT NULL REFERENCES thread(id) ON DELETE CASCADE, base_tree NOT NULL, end_tree, created_at NOT NULL)`. Deleting messages from a turn onward cascades cleanly to their checkpoints, and `Messages.list` joins `EXISTS(SELECT 1 FROM turn_checkpoint ...)` into `Message.hasCheckpoint`.
- **Provider session rewind (`Threads.rewind` and `AgentRunner.rewind`).** `AgentRunner.rewind` refuses while the thread is busy, closes the live provider session (`closeProviderSession`) so background processes from discarded turns stop, and rejects file restoration (`WorkspaceSharedError`) if another busy thread shares the exact same working directory, or another open thread shares the worktree. A conversation archived by a reset keeps no file checkpoints, so it can only rewind chat. When the remaining transcript ends on a compatible `forkPoint` for the thread's current provider and valid account, `Threads.rewind` sets `forkedFrom` to that checkpoint so the next turn forks natively. Otherwise it leaves `providerSessionId` and `forkedFrom` null so `promptForSession` starts fresh on turn one or hands off the remaining transcript via `handoffPrompt`.
- **Working-tree restore (`workingTree.restoreWorkingTree`).** Before mutating SQLite, checks `git cat-file -t <tree>` so an expired loose tree fails safely with `CheckpointExpiredError`. Computes the diff between `baseTree` and the current working tree, removes files added since `baseTree` without touching gitignored files, and restores modified or deleted files with `git restore --source=<baseTree> --worktree` (running a second pass for case-insensitive rename collisions).
- **Live sync (`transcript.truncated`).** `AgentRunner.rewind` publishes `transcript.truncated` with `beforeMessageId` alongside `thread.updated`. Desktop, web, and mobile message stores truncate in place without a reload flash.

## Out of scope

- Resetting git `HEAD` when an agent created commits during discarded turns. Restoring files brings the working tree back to `base_tree` while leaving git commit history intact.
- Pinning checkpoint trees under hidden git refs to survive `git gc` beyond git's default expiry window.

## Verification

- Migration test verifies clean upgrade to migration 62 (`src/main/db/migrator.integration.test.ts`).
- Integration tests cover multi-turn checkpoint capture, rewinding across multiple turns with file restore vs file keep, native `forkPoint` rewind, provider-without-fork `handoffPrompt` fallback, rewind to turn one, shared-workspace busy guard, and expired tree handling.
- Renderer store unit test covers `transcript.truncated` handling in `src/renderer/stores/messages.test.ts`.
- Component test verifies the Rewind popover and draft restoration in `src/renderer/components/MessageList.component.test.tsx`.
