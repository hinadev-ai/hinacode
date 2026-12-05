# Worked for

Status: Shipped
Date: 2026-10-12

## Problem

Developers returning to a finished response cannot see how long it took. Its tool activity also crowds out the answer. A long run of reads, searches, and commands pushes the agent's progress text and reply apart. Tool output is supporting information, so it should be one step away rather than in the reading path.

## User flow

While the agent runs, its reasoning, tool calls, file changes and progress notes fold behind a `Working for 0:42` row that ticks every second, with the latest of them named on the line under it, such as `Bash pnpm test`. Text the agent is writing after its last tool call stays outside the fold, so the answer arrives in the reading path. A long turn costs the same to open as a short one, because folded parts do not mount until the row opens. When the response completes, the row reads `Worked for 8:05` and keeps whatever state the reader gave it. The fold covers the response's reasoning, tool calls, and file changes. So do the progress notes the agent wrote before its last tool call, which narrate the work rather than answer. Questions, attachments, and the answer stay visible in their original order. A response the user steered or stopped mid-work keeps its last text, because that is what the user's next message answers. Selecting the row, or pressing Enter or Space on it, opens the folded activity under it, indented behind a rule, in its original order. The visible parts stay below the fold. The layout follows assistant-ui's Run activity element: one disclosure for all the work, with the answer and anything that needs the user outside it.

Back-to-back tool calls of any kind fold into one line that names what they did, such as `Ran 2 commands, read 2 files, and searched once`. The line opens into a list capped at 24rem that scrolls, and each row opens into its input and output. Sub-agent calls never fold, because their row opens the sub-agent's own view.

Text-only responses show the elapsed time with no disclosure, and skip the row when they took under a second. Find in thread searches the hidden activity too. A match there opens the Working for or Worked for row, and the tool group that holds it. Closing Find leaves them open until the reader closes them.

## Design

`Message.createdAt` and `Message.completedAt` already persist in SQLite. Their difference supplies elapsed wall time, including approval waits. Each steer ends one assistant response and begins another, so each response segment has its own duration. This does not claim to time a whole provider turn across steers.

The renderer derives an `AssistantPresentation` union. Every variant holds indexed `parts`. `running` adds `startedAt`, `completed` adds `durationMs`, and `inline` has no elapsed-time row. `RunActivity` renders the row for the first two. Original part indices preserve React keys, tool grouping, and find targets. `isActivity` marks reasoning, tool calls, and file changes. `collapsedParts` in `src/shared/activityFold.ts` drops those and the progress notes before the last of them; desktop and mobile both use it. A running or completed response shows only those parts below its row, and the rest inside the row's panel. The expanded state lives in the message's component, like every other disclosure in the transcript, and resets when the list virtualizes the message away. Nested subagent calls remain in the subagent view. Synthetic subagent transcripts keep their existing rendering.

No migration, RPC method, provider event, or new trust boundary is needed. Invalid or reversed timestamps retain the existing inline rendering. Empty closed messages stay hidden. Duration reads `4s` under a minute (`<1s` under a second), then `m:ss`, or `h:mm:ss` above an hour. Theme tokens support both themes. The row's chevron turns with the disclosure and holds still under reduced motion.

## Out of scope

Provider CPU time, timing a whole run across steers, and a separate Stopped or Failed label for a response the user interrupted or that errored. Those still read Worked for. A response recovered after an unclean shutdown uses the existing completion timestamp, which can include time the app was closed.

## Verification

Pure tests cover original part order, which parts count as activity, tool-call folding, per-kind counts, completion timing, and duration formatting. Electron acceptance scenarios exercise the hidden-by-default activity, keyboard toggling, tool output, Find revealing a hidden tool call, restart, and both themes. The streaming scenarios check that finished text, tool output, and errors survive the completion boundary.

A Linux Xvfb run of isolated Electron profiles seeded one completed response with eleven tool calls, built once from the parent commit and once from this change. Its screenshots showed the before transcript, the hidden default, the expanded activity with two folded groups, the capped list scrolling a 120-line output, and the light theme.

Checkpoints are the presentation tests, renderer typecheck and lint, the Electron acceptance suite, then the screenshots. Required final checks are `pnpm typecheck`, `pnpm lint`, and `pnpm test`.
