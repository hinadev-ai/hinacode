# 0029. Bots are projects

## Context

A bot is a standing agent that keeps a memory across conversations and hands code work to worker threads in other projects. It needs threads, scheduled and webhook runs, search, a sidebar entry and a place on the phone. HinaCode already gives every project all of these. A separate bot model would rebuild each one beside the project it imitates, and every later project feature would need a bot twin.

## Decision

- A bot is a project with `kind = 'bot'`. Its `root_path` is its home folder under `<data dir>/bots/`, and it has one conversation, its newest thread that is not archived. Resetting a bot archives that thread and starts another. Routines on the bot's project are its automations.
- The home folder's `SOUL.md` and `MEMORY.md` are the source of truth for who the bot is and what it remembers. Every turn in a bot thread reads them into a `<bot>` section of the agent instructions, so edits from the user or the bot reach running chats through the existing per-section instruction updates.
- A bot reaches other projects only through MCP thread tools: `create_thread` with `project` starts a worker there, and a thread can steer the threads whose `createdBy` names it. Nothing else crosses a project boundary.

## Consequences

- Project-wide code must decide where a bot belongs. Code that branches on `kind` should test `kind === 'folder'` when it needs a git checkout, rather than `kind !== 'chats'`.
- Memory lives in files, so the user can read and edit it with any editor, and nothing in SQLite has to migrate when its format changes. HinaCode never parses memory, so it cannot enforce line formats or caps beyond what it loads.
- Workers live in their own project's group, next to their worktree and pull requests, not under the bot. Showing them under the bot would need cross-project nesting in the sidebar.
- Revisit when bots take requests from chat services such as Slack, which need an inbound transport and a per-bot sender allow-list that projects do not have.
