# Review an agent's changes

Date: 2026-12-28

## Problem

The Changes panel shows one file at a time. Opening a second file closes the first, so a developer who reviews a change that spans a function and its callers keeps reopening the same files. The open file is also shared by every thread, and a wide panel still shows one column.

## User flow

1. Open Changes. A small diff, at most 5 files and 300 changed lines, opens every file. A larger one starts with every file closed.
2. Open as many files as needed. The button beside the summary opens every file, or closes them all once every file is open.
3. Switch to another thread, or between Worktree and Latest turn, and come back. The same files are open. A file the developer closed stays closed when the diff refreshes.
4. When the panel is at least 40rem wide, Unified and Split appear beside the summary. The choice is remembered. A narrower panel shows the unified diff and brings Split back when it is wide enough again.
5. **Show changes** in Files switches the panel to Worktree, opens that file, scrolls to it and focuses its row.

From the keyboard, Tab reaches each file row, and Enter or Space opens and closes it.

## Design

- `stores/changes.ts` keeps, per thread and scope, a map from path to open or closed. A path is in the map once the developer toggled it or a small diff opened it. Everything else is undecided and follows the size rule. So a file that opened by itself stays open when the diff grows past the limit, and a closed file never opens by itself.
- The map lives in memory only. The layout choice is in `localStorage`.
- `ChangesView` scrolls inside the `Virtualizer` of `@pierre/diffs`, as the file viewer does. The 1,000-line limit is per file, so opening 41 files of a 38,000-line diff at once still rendered 32,000 lines in one frame of 2.7 s. With the virtualizer the longest frame was 83 ms.
- Opening and closing has no height animation. Only the chevron turns, and not under reduced motion.

## Out of scope

- Keeping open files across restarts. A diff rarely survives one.
- Diffs of older turns. Only the latest turn has a stored base tree.

## Verification

- `stores/changes.test.ts` covers the open files per thread and scope, and a closed file across a refresh.
- In the app: open three files, switch threads and return. Drag the panel across 40rem with Split chosen. Expand all files of a diff with thousands of lines, scroll, then use Show changes on a file in the middle.
