# 0001. Everything runs in the Electron main process

## Context

Splitting a desktop app into an Electron UI shell and a separate local daemon adds a local port, authentication, and child-process lifecycle management on every machine. Every service, including `safeStorage`, IPC, SQLite, terminals, and git, must pick a side, and undoing that process split later rewrites packaging, startup, keyring access, and IPC handlers.

## Decision

Agents, git, SQLite, the MCP server, and background watchers run directly in the Electron main process. Electron-specific bindings stay isolated to the desktop entry, preload, and updater, so `hinacode serve` boots the same service graph headless in plain Node.

## Consequences

- Desktop launches one process with one data directory and no local port or auth between the window and its own services.
- Remote clients such as `hinacode serve`, the phone app, and paired desktops connect to an encrypted WebSocket listener served by that same runtime. See [ADR 0016](0016-cloud-daemon-and-dumb-relay.md) and [ADR 0027](0027-end-to-end-encryption-with-a-pinned-host-key.md).
- Services share one Node event loop, so blocking work such as port scans and git commands runs in child processes rather than in-process sync calls. Starting a process blocks the loop for a few milliseconds too, so commands started through Effect's `ChildProcessSpawner`, such as git and gh, start one per turn (`src/main/processStarts.ts`). Agent CLIs use `node:child_process` and are not limited. Long reads, such as a thread's history, yield between steps. Freezes of 100 ms or more are appended to `stalls.ndjson` in the data directory.
