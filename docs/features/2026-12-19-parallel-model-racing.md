# Parallel model racing

Date: 2026-12-19

## Problem

When a task has multiple plausible approaches, comparing two or three models requires creating separate threads, pasting the same prompt repeatedly, hunting across the sidebar to check progress, and manually archiving the unused checkouts afterwards.

## User flow

1. On an unstarted repository thread, open the model picker and click the `+` compare toggle on up to three extra models (from the same provider or different providers).
2. Selected contenders appear as removable chips above the composer input.
3. Sending the prompt creates one isolated worktree per contender from the same base branch, links all contenders with a shared `raceId`, and starts all runs in parallel.
4. Every contender thread displays a compact **RaceBar** below its header showing every model's live status and letting the developer switch between contenders in one click.
5. Clicking **Pick winner** lists the runs that will be archived. Confirming with **Keep this run** stops any still-running losing contenders, archives them with worktree cleanup, and clears `raceId` on the chosen thread.

## Design

- **Storage (`0063_thread_race.ts`).** Adds a nullable `race_id TEXT` column with a partial index on `thread`.
- **RPCs (`threads.race`, `threads.pickRaceWinner`).** `AgentRunner.race` validates 1 to 3 extra contenders on an unstarted folder thread, forces worktree mode so parallel models never edit the same checkout, assigns a shared `raceId`, creates sibling threads, and starts all contenders concurrently. `AgentRunner.pickRaceWinner` stops and archives every non-archived sibling (`discardChanges: true`) and clears `raceId` on the winner.
- **UI (`ComposerControls.tsx`, `Composer.tsx`, `RaceBar.tsx`).** `useDrafts` stores `raceContenders` alongside draft text so failed sends restore cleanly. `RaceBar` subscribes to `useThreads` for siblings sharing `thread.raceId` and reuses `StatusIndicator` for live status.

## Verification

- Migration test verifies clean upgrade to migration 63 (`src/main/db/migrator.integration.test.ts`).
- Integration test in `src/main/services/AgentRunner.integration.test.ts` runs `threads.race` across two providers in separate worktrees, then verifies `pickRaceWinner` clears `raceId` and archives the loser.
- Chromium component test in `src/renderer/components/RaceBar.component.test.tsx` renders contenders and verifies cancelling leaves the race intact and confirming updates the store.
