# 0008. Importing a project trusts it

## Context

A repository's `.claude/settings.json`, hooks, `CLAUDE.md`, `AGENTS.md`, and `.pi/` files can load instructions or run commands before HinaCode's approval card appears. PR #28 gated project configuration behind an off-by-default trust checkbox, which silently stopped `CLAUDE.md`, skills, and hooks from loading on users' own repositories and broke parity with the terminal CLIs. Changing this trust boundary affects every provider adapter and every imported repository.

## Decision

There is no per-project trust setting. Importing a project is the trust decision, matching running `claude`, `codex`, `muse`, or `pi` directly in that directory. Every provider loads the project's local configuration and hooks.

## Consequences

- A project behaves the same in HinaCode as in the CLI, including its `CLAUDE.md`, `AGENTS.md`, skills, and hooks.
- Importing an unreviewed repository can run its hooks on the first prompt, just as the CLI does. Do not add a trust gate back unless HinaCode starts cloning repositories the user did not explicitly choose.
- Databases that ran the removed migration keep an unused `project.trusted` column, and migration id `3` stays reserved.
