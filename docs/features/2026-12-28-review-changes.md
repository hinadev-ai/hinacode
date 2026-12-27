# Review an agent's changes

Date: 2026-12-28

## Problem

The Changes panel shows one file at a time. Opening a second file closes the first, so a developer who reviews a change that spans a function and its callers keeps reopening the same files. The open file is also shared by every thread, and a wide panel still shows one column. To tell the agent what is wrong with a line, the developer has to find the same line again in Files, and a removed line is not there at all.

## User flow

1. Open Changes. A small diff, at most 5 files and 300 changed lines, opens every file. A larger one starts with every file closed.
2. Open as many files as needed. The button beside the summary opens every file, or closes them all once every file is open.
3. Switch to another thread, or between Worktree and Latest turn, and come back. The same files are open. A file the developer closed stays closed when the diff refreshes.
4. When the panel is at least 40rem wide, Unified and Split appear beside the summary. The choice is remembered. A narrower panel shows the unified diff and brings Split back when it is wide enough again.
5. **Show changes** in Files switches the panel to Worktree, opens that file, scrolls to it and focuses its row.
6. Hovering a line shows a + in the gutter. Clicking it, or dragging it over several lines, opens the comment box from Files. `mod+Enter` adds the comment, Escape cancels, and focus returns to the file's row. The box names the lines it covers. Dragging the + again while a new comment is open changes its lines and keeps the text. Opening a different comment in the same file while the box has unsaved text keeps that box and focuses it.
7. The comment stays under its line and appears as a chip in the composer. Send delivers it with its path, lines and code. Removed lines are marked as removed, and a range that also covers unchanged lines as lines from before the change. Send includes the text of an edit that was not saved with Update, unless the comment was saved elsewhere after that box opened. If Worktree and Latest turn both hold an unsaved edit of one comment, the text typed last is sent. An unfinished new comment stays open.
8. When the file changes while a box is open, the file keeps the diff the developer is commenting on and says that it changed. The new diff appears once the comment is added or cancelled.
9. A comment whose code, or the code around it, no longer matches the diff moves under the file's header.

From the keyboard, Tab reaches each file row, and Enter or Space opens and closes it. Picking a line by keyboard stays in Files, with `mod+alt+c`.

## Design

- `stores/changes.ts` keeps, per thread and scope, a map from path to open or closed. A path is in the map once the developer toggled it or a small diff opened it. Everything else is undecided and follows the size rule. So a file that opened by itself stays open when the diff grows past the limit, and a closed file never opens by itself.
- The map lives in memory only. The layout choice is in `localStorage`.
- `ChangesView` scrolls inside the `Virtualizer` of `@pierre/diffs`, as the file viewer does. The 1,000-line limit is per file, so opening 41 files of a 38,000-line diff at once still rendered 32,000 lines in one frame of 2.7 s. With the virtualizer the longest frame was 83 ms.
- Comments are the `LineComment`s of the composer draft, so they send, fail and restore with the text. `side: "LEFT"` marks removed lines. A selection on the old side that holds only unchanged lines is stored with its current line numbers, so Files can show it too.
- A comment shows inline only while the diff still has its code at its lines, with the same lines around it. A comment stores up to three lines before and after its code for this. The code alone is not enough, because a `}` matches any other `}`. Lines outside the hunk are not compared, and comments stored without them compare only their code.
- A drag from one side to the other keeps the side and line where it ended. The box shows that line, so the shorter range is visible before typing.
- `stores/changes.ts` holds the open box of each file with the patch it was opened on, and the typed text. The panel draws a file with an open box from that patch, even after the file left the diff. Switching threads or views therefore keeps the text too.
- Opening and closing has no height animation. Only the chevron turns, and not under reduced motion.

## Out of scope

- Keeping open files across restarts. A diff rarely survives one.
- A new shortcut for picking lines in the diff.
- Moving a comment along with its code. It quotes the code, so the agent can find it.
- Diffs of older turns. Only the latest turn has a stored base tree.

## Verification

- `stores/changes.test.ts` covers the open files per thread and scope, a closed file across a refresh, and which text Send takes when a comment is edited in both scopes. `ThreadDiff.component.test.tsx` types a comment while refreshes change its file and then drop it. It also opens boxes through the + and checks that unsaved text is kept and focused. `ChangesView.component.test.tsx` reveals a file before its language loads. `patchLines.test.ts` covers a comment whose code moved, `Composer.component.test.tsx` covers Send with open boxes, and `lineComments.test.ts` covers the prompt for removed lines.
- In the app: open three files, switch threads and return. Drag the panel across 40rem with Split chosen. Expand all files of a diff with thousands of lines, scroll, then use Show changes on a file in the middle. Comment on added and removed lines, change the file from a shell while a box is open, refresh, send, and read the prompt.
