# 0030. Projects own their threads

Supersedes [0029](0029-bots-are-projects.md).

## Context

A bot could reach every folder on the machine and owned none of the threads it started. That works for one assistant. It does not work for several workstreams side by side, which is how the feature is used: nothing separates two bots working in the same repository.

## Decision

- What the user calls a project is one conversation with a goal, a set of folders, instructions, memory, tasks and the threads it starts. What the app used to call a project is a folder.
- Both stay rows of the `project` table. A project keeps `kind = 'bot'`, and the `bots.*` calls keep their names. Phones and paired machines validate `kind` against a fixed list, so a new value would stop an older app from loading any project.
- `project_folder` holds which folders a project works in. No rows means no folders.
- A thread belongs to the project whose conversation started it, read from `thread.created_by`. Lists show it under that project and not under its folder.

## Consequences

- In code, `kind === "bot"` means a project and `kind === "folder"` means a folder. The names can change once no supported phone app checks the old list.
- A project started for one workstream can be deleted without touching the folders it worked in. Its threads then show under their folder.
- A thread started by a project's thread, rather than by its conversation, belongs to the folder.
