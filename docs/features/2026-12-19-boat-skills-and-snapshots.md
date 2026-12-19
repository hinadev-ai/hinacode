# Skills and saved snapshots for boat sandboxes

Date: 2026-12-19

## Problem

A thread on a new boat sandbox starts without the developer's personal skills. Their agents at home read `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills`. The sandbox has only boat's own `boat` skill, so the same prompt behaves differently there.

A developer who sets up a sandbox the way they like, with tools installed and logins done, has no way to keep that setup from HinaCode. Boat can save a sandbox disk as a saved snapshot and start new sandboxes from it, and HinaCode already lists saved snapshots under **From**. Making one still means the boat CLI or dashboard, and picking it again in every new sandbox dialog.

## User flow

1. Create a sandbox, from **New sandbox…** in a thread or from Settings > Sandboxes. HinaCode copies the desktop's skills into it before HinaCode starts there.
2. Set the sandbox up. Install tools, sign in, change dotfiles.
3. Settings > Sandboxes, **Save snapshot** on the sandbox's row. Name the snapshot and save. The button reads `Saving…` until boat reports the snapshot ready.
4. The next boat sandbox, in a thread or in Settings, starts **From** that snapshot. Picking another snapshot, or a fresh sandbox, when creating one makes that the new default.

Settling or archiving a thread already stops its sandbox once every thread on it is settled or archived (see `2026-11-07-boat-machines.md`). This change keeps that.

## Design

### Skills

`boat/skills.ts` reads every folder under the three skill roots of the desktop's home that holds a `SKILL.md`. Most entries in a developer's skill roots are symlinks into another folder, and some point at system folders that do not exist on the sandbox. So each top-level skill is resolved and copied as a plain folder under its own name. A broken link or a folder without `SKILL.md` is skipped. The skills go into the sandbox as one tar, extracted under its home with the same relative paths. On boat that is `/home/user`, next to boat's `boat` skill. InstaBox gets the same copy through `writeFile` and `tar`.

The copy runs once, when HinaCode creates the sandbox, for thread sandboxes and Settings machines on either provider. Connecting an existing sandbox leaves its skills alone. A failed copy logs a warning and the sandbox setup goes on, because a thread without the extra skills is better than no thread. The copy is capped at 64 MiB.

### Saved snapshots

| rpc                      | Does                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `sandboxes.saveSnapshot` | `{ sandbox, name }`. On boat, `POST /saved-snapshots`, then polls `GET /saved-snapshots` until the name is `ready` |

The action sits on every boat row of Settings > Sandboxes, which lists the whole account, so it also saves sandboxes HinaCode did not create. InstaBox rows have no such action, and the host answers an error if asked.

Saving needs boat's $100 plan. Boat answers `403 plan_required` with `requiredPlanDollars` below it, and the client turns that into a message naming the plan. The message is built from the number, not from boat's text, like every other boat error.

The default **From** is the renderer's `localStorage` key `boat.startFrom`, written after a save and after creating a thread sandbox. It applies only while boat still lists it as a ready saved snapshot, so a deleted snapshot falls back to a fresh sandbox.

## Out of scope

- Copying `~/.claude/CLAUDE.md`, `AGENTS.md`, MCP servers or settings. Boat environments carry secrets and setup scripts, and a saved snapshot carries everything else.
- Copying skills into a sandbox that was connected rather than created, or again after the desktop's skills change.
- Deleting or renaming saved snapshots from HinaCode.

## Verification

- `Boat.test.ts`: a save posts the sandbox and name and answers only once the snapshot is ready. A refused save names the $100 plan.
- `Sandboxes.test.ts`: a new thread sandbox receives the skills under each root, a linked skill as a folder, without the broken link or the folder lacking `SKILL.md`.
- The built app, headless, against the fake boat server: saving from Settings shows `Saved my-setup`, the **From** select starts on `my-setup` after a reload, and a refusing account shows the plan message.
