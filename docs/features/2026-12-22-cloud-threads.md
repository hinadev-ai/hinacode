# Cloud threads

Date: 2026-12-22

## Problem

A developer runs up to hundreds of agent threads at once, mostly through a bot. Every thread's agent and its tools live on one machine, and a machine with 30 GiB of memory runs out. `2026-11-07-boat-machines.md` can put a thread on its own boat.dev sandbox, but only by hand from the composer. A bot cannot, nothing chooses a sandbox when memory is short, and a finished thread's sandbox is stopped but never deleted.

## User flow

1. Settings > Sandboxes, **Cloud threads**. Pick the snapshot, size, boat environment and auto-stop hours that every cloud thread starts from.
2. A bot or agent calls `create_thread` with `runOn: "cloud"`. The thread runs on a new sandbox with a clone of the project's repository. The bot lists, reads, waits for, messages, settles and stops it like a local worker.
3. **Run new threads** chooses this machine, the cloud, or the cloud when memory is low. The machine menu in the composer overrides it for one thread.
4. A cloud thread that has been idle for 10 minutes stops its sandbox. It stays readable, and the next message resumes it. HinaCode shows the sandbox as **Stopped**, not as a lost connection.
5. When the thread is settled or archived, or its pull request merges, HinaCode copies the thread to this machine and deletes the sandbox. If the sandbox holds uncommitted, untracked or unpushed work, HinaCode stops it, keeps it, and says so in Settings > Sandboxes.

## Design

### Data shape

`Settings.sandboxes`, on the machine that owns the sandboxes:

```ts
SandboxSettings = {
  snapshot: string | null, // null is boat's own image
  size: BoatVmSize,
  environment: string | null, // null is the account's default
  autoStopHours: number,
  placement: "local" | "cloud" | "auto",
  maxRunning: number,
  stopAfterIdleMinutes: number,
  sendGitHubLogin: boolean,
}
```

`sandbox_machine` is rebuilt. Before, a row existed only once the sandbox was paired and vanished with its environment, so a crash in between left nothing to find the sandbox by.

```sql
CREATE TABLE sandbox_machine (
  id TEXT PRIMARY KEY,             -- also the sandbox's hinacode-link label
  provider TEXT NOT NULL,
  sandbox_id TEXT,                 -- null until the provider answered
  environment_id TEXT,             -- null until paired
  use TEXT NOT NULL,
  project_id TEXT,                 -- the local project the thread was started from
  phase TEXT NOT NULL,             -- starting, ready, deleting
  baseline TEXT,                   -- JSON: what the template's repositories already held
  kept TEXT,                       -- JSON: why a finished thread's sandbox was not deleted
  created_at TEXT NOT NULL,
  github_login_sent INTEGER NOT NULL DEFAULT 0  -- 1 once this machine's gh login was sent
)
```

### States

| Phase      | Means                                                          | May HinaCode delete the sandbox? |
| ---------- | -------------------------------------------------------------- | -------------------------------- |
| `starting` | Written before the provider is asked for a sandbox             | Yes, no prompt has reached it    |
| `ready`    | Paired. The sandbox runs or is stopped                         | No                               |
| `deleting` | The work check passed and the thread is stored on this machine | Yes                              |

The phase is the only permission to delete. A sweep at startup and every minute finishes what a crash or a failed request interrupted: a `starting` row this process is not working on, and every `deleting` row. The row id is the sandbox's `hinacode-link` label, so a sandbox whose create request succeeded just before a crash is still found. A sandbox without both the label and a row is never touched: Settings machines, Tiny VMs, and sandboxes of another HinaCode on the same account.

### The transcript

Deleting the sandbox deletes the HinaCode that holds the thread. Three options:

1. Keep a read-only cache of the sandbox's answers forever. The thread stays readable, but a deleted machine stays in every list, and search does not find the thread.
2. Export a file. Nothing in HinaCode can open it.
3. **Move the thread to this machine.** Chosen. The thread, its messages, pull request links, attachments and artifacts are stored here under the same ids, in the local project it was started from. Search, `read_thread`, bot items and mentions keep working with no special case.

`hinacode export` on the sandbox prints every thread with its full messages, side chats included. It refuses to run beside a running HinaCode, so what it prints cannot change afterwards. The files come as a tar through the provider. The provider session does not move, so a later message starts a new session on this machine with HinaCode's existing conversation handoff. The branch is recorded as a removed worktree at its pushed commit, and the next message checks it out again.

A sandbox whose thread cannot be stored here, for example because its last commit cannot be fetched, is stopped and kept.

A stopped sandbox needs its thread readable too. Before HinaCode stops one, it stores that machine's answers for the thread lists, transcripts, commands and artifacts in `environment_answer` and marks the environment `asleep`. `Environments` serves those answers, also after a restart, and drops them when the machine connects. It does not dial a machine that is asleep. A change that is on its way to the machine cancels the stop.

An artifact is often the result of the whole thread, so its files, document or whiteboard, page data, comments and previews are stored too, up to 64 MiB for each sandbox with the newest first. Reading one starts nothing. Editing it, commenting on it, or a page that saves data starts the sandbox. An artifact or a command list that cannot be read does not keep the sandbox running.

The thread that started a cloud thread usually needs that result. `read_artifact`, `read_artifact_data` and `list_artifacts` with `all` therefore look on the other machines too, for the threads `read_thread` can read there. They get the stored answers when the sandbox is stopped, so they do not start it. The artifact calls are not in `AskableMethod`, so a sandbox cannot make them on the machine that started it.

### What a stopped sandbox looks like

A sandbox is made for one thread, usually by another thread, and it stops when the work is done. That is how it normally ends, so it must not look like a machine that dropped its connection.

`EnvironmentStatus` has `stopped` and `starting` for this. `Environments` keeps the sandbox's power next to the state of the link, and the power is what clients see while the link is down. `SandboxKeeper` sets it when it stops or resumes a sandbox, and when a sweep finds one that boat stopped by itself. A sandbox that runs but does not connect for a minute shows as offline again, because then something is wrong.

- A stopped sandbox's thread is not dimmed, and **Hide offline environments** does not hide it.
- The thread offers **Start** instead of **Reconnect**. Both resume the sandbox, and a refused start shows why.
- A stopped sandbox is not offered as a machine to set up, to edit settings for, to add a project to, or to run devices on.

### The order of a delete

1. Check for work. A worktree that is still being removed gets 15 seconds to settle.
2. Put the machine to sleep here, only if its threads did not change meanwhile.
3. Stop HinaCode on the sandbox, so no other device and no leftover process can change anything.
4. Check for work again.
5. Export the threads and copy their files. If another device sent a message just before the stop, a thread is no longer finished, and the sandbox starts again.
6. Store the threads here and set the phase to `deleting` in one transaction, unless a message is waiting for the machine. Then the message wins and the sandbox starts again.
7. Delete the machine and the sandbox.

Everything is read after the stop. A copy of a running machine can miss an edit or a message that arrives a second later, and no comparison afterwards finds all of them.

A crash after step 2 leaves a sleeping sandbox with a finished thread. The sweep wakes it and starts over.

### What counts as work that would be lost

One script checks every repository under the home folder and every worktree of those repositories, wherever it is. The project's repository and worktrees must be among them. It counts uncommitted or untracked files, stashes, and commits on no remote branch, including those in submodules, in worktrees of a bare repository, and under a tag made on the sandbox. A template can bring repositories with work of their own, so a repository in the same state as when the sandbox started does not count. A check that fails counts as work, so the sandbox is kept.

Not counted, and deleted with the sandbox: files that git ignores, the plugin list Codex clones into `~/.codex/.tmp`, files outside a repository, commits that only the reflog still names, and scratch files that are not images or are larger than 9 MiB. Attachments, artifacts and smaller scratch images move with the thread.

### Where a new thread runs

`Placement` decides once for the composer, for `create_thread` and for bots. A caller that names a place gets it. Otherwise the setting decides, and only for a project folder with a GitHub origin. Bots, chats and other folders stay on this machine.

Automatic uses the cloud while less than 4 GiB of memory is available. Until 2026-12-26 it kept a reserve and 2.5 GiB for every thread started in the last 2 minutes, which sent threads away from a 30 GiB machine at 6.3 GiB and refused those that could not move. The user preferred to fill the machine and leave a shortage to the memory guard.

Available memory is physical memory without swap. On Linux it is the smaller of what the machine has free and what the memory limit of HinaCode's own cgroup leaves, with file cache counted as free.

Nothing falls back to this machine when the cloud fails. The composer keeps the text and shows the error, and `create_thread` answers with it. A client that cannot place a draft, such as the phone or `hinacode run`, and a routine always start here, and so does a thread of a project that cannot go to the cloud. Memory never refuses a start. Below 4 GiB, a thread that starts here without the user having chosen this machine opens with a warning in its transcript. The warning is a `text` part with a `lowMemory` key, so an older client that does not know the key shows it as text. Each start reads the memory itself and carries the result, so a start that fails or is stopped leaves no warning behind. A project's conversation gets one warning per shortage, however many routines run in it. A shortage ends when a later start finds enough memory. Choosing this machine silences the warning for that thread, also after `/reset`, until HinaCode restarts. Scheduled first messages and bot connectors do not check memory.

A draft moves with its agent, model, access mode, attachments, saved secrets and the branch that is checked out here. Uncommitted changes stay here. A branch that is not on GitHub, or that has commits GitHub lacks, is refused before a sandbox starts. The text stays stored with the draft until the sandbox answers, so a reload during a start does not lose it.

### Limits on running sandboxes

**Sandbox limit** counts the thread sandboxes that run, start or resume. At the cap HinaCode stops the one that has been idle longest, if any has been idle for a minute, and otherwise fails the start or the resume and says so. It stops nothing when that would still not make room.

boat has two limits of its own. One is how many sandboxes run at once. The other is how many starts an account gets per minute, hour and day, and a resume counts unless it is within 10 minutes of the stop. HinaCode does not ask for the numbers before a start, because the refusal names the limit and the wait, and that is what the error shows.

### A start from a snapshot

A snapshot saved from a machine that ran HinaCode brings that machine's identity and an old version. A thread's sandbox therefore begins with the stored state removed and the current HinaCode installed. A snapshot saved from a sandbox without the account's logins gives sandboxes without them. boat reports that, and the start fails instead of leaving an agent signed out.

### GitHub access

boat puts its own GitHub login into a sandbox when the boat account has GitHub connected and the environment passes it. An account that signs in with Google or email has none, and then the clone of a private repository used to fail inside the sandbox with git's own error.

HinaCode therefore asks boat before it creates a sandbox (`GET /me?include=githubAccess` and the environment's `passGithub`). "No env" and an environment marked safe for third parties count as no access, and a `GH_TOKEN` in the environment counts as access. Without access, a private repository fails right away with the one thing to change. A public repository still starts, and so does a sandbox from a snapshot, because the snapshot can hold a `gh` login of its own. A sandbox with a setup script starts too, because the script can sign in to GitHub. boat runs that script in the background once the sandbox is ready, so HinaCode waits up to ten minutes for it before it clones. When boat does not answer the question, the start goes on, and a clone that is refused names the fix instead of git's output.

**Send this machine's GitHub login** is the way around connecting GitHub to boat. It is off by default, because a `gh` login reaches every repository of the user and cannot be narrowed. It applies only when the boat account has no GitHub connected. HinaCode checks that when it creates the sandbox, and a sandbox from an environment that withholds GitHub access does not get it. HinaCode reads the setting again right before it sends the login, for a start and for a resume. A login that is already on its way stays in that sandbox. A `gh` login that the setup script made is kept, and this one is not sent. In a sandbox from a snapshot, it takes the place of the `gh` login the snapshot holds.

boat records commands and snapshots the disk, so the login goes in neither. The sandbox makes a one-time key pair in `/dev/shm`, HinaCode encrypts the login to it, and the sandbox opens it into a file in `/dev/shm` that `~/.config/gh/hosts.yml` links to. Snapshots do not hold `/dev/shm`, so a fork or a saved snapshot has only the link. The login goes in only after the HinaCode that a snapshot may bring along is stopped and forgotten.

A sandbox that lost the file with its memory gets the login again when HinaCode resumes it, if the setting is still on. `sandbox_machine.github_login_sent` decides which sandboxes those are, because anything on the sandbox itself could be made up there.

### Pull requests while a sandbox is stopped

The sandbox's own HinaCode watches its pull requests, and it does not run while stopped. This machine checks the linked pull requests of stopped sandboxes every three minutes instead, and resumes the sandbox when one merges, closes, or changes in a way the thread watches. The same news resumes a sandbox once, and changes on a pull request that a waiting or interrupted thread watches resume nothing, because its own HinaCode would not deliver them.

### How long a stopped sandbox lasts

boat keeps a stopped sandbox's disk for at least 14 days, then may refuse to resume it. The thread stays readable here from the stored answers, but work that only existed on that disk is gone. The kept reason in Settings > Sandboxes is there so that the developer pushes it before then.

### Taken from Orca

Orca's ephemeral VMs record a VM before it exists, retry a failed cleanup from that record, share one cleanup between concurrent callers, and do not reconnect to a VM that sleeps on purpose. Those ideas are here. Its recipes, SSH targets and per-provider scripts are not, because HinaCode has two provider clients already.

### Limits

- An agent only reads the artifacts of a thread on another machine. To change one, it asks that thread. A sandbox cannot read the artifacts on this machine.
- A phone reaches a cloud thread through the sandbox itself, so it cannot read or wake one that is stopped, and still shows it as offline. Open it on the desktop.
- A phone starts threads on the machine it is connected to. It does not start a sandbox.
- A reload while a sandbox starts keeps the text on this machine. The sandbox that was starting then holds an empty draft, and HinaCode stops it when idle but does not delete it.
- A draft whose first message is scheduled starts on this machine, without the memory check.
- boat does not keep `/tmp` when a sandbox stops, so files there are gone after a resume.
- **Start** on a kept sandbox holds it open for the idle time, so the developer can push the work. After that the check runs again.
- HinaCode on a sandbox that does not give usable answers for 30 minutes is taken for broken. The sandbox is stopped and Settings > Sandboxes says why. One that still answers and reports a running thread is left alone. One that cannot be reached at all is stopped even if its agent was working, because nothing here can tell. Its disk stays, and **Start** resumes it.

## Defaults

| Setting                          | Default      | Why                                                                                                                     |
| -------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Run new threads                  | This machine | boat bills per second, so the developer turns the cloud on                                                              |
| Snapshot                         | boat's image | Only the developer knows the name of their snapshot                                                                     |
| Size                             | `small`      | What the dialog used                                                                                                    |
| Always stop after                | 8 hours      | The backstop for a desktop that is closed, as before                                                                    |
| Stop when idle for               | 10 minutes   | Long enough to read an answer and reply without waiting for a resume                                                    |
| Send this machine's GitHub login | Off          | A `gh` login is broader than what the developer connected to boat                                                       |
| Sandbox limit                    | 10           | Bounds the bill, about $0.18 an hour on `small`. At the cap HinaCode first stops the sandbox that has been idle longest |

A missing snapshot fails the start and names the snapshot. HinaCode does not start from another image instead.

## Rollout

A sandbox installs the latest published HinaCode, and this machine relies on answers that older versions do not give. A sandbox with an older version is taken for broken after 30 minutes, stopped and kept, and its transcript is not stored here. **Publish the npm package before the desktop app that contains this.**

Thread sandboxes that exist at the update are included. They stop when idle and are deleted when finished, under the same work check.

## Out of scope

- InstaBox as a target for automatic placement. The dialog still offers it.
- Continuing a moved thread on a new sandbox. It continues on this machine.
- Building the snapshot. That lives in the developer's own repository.

## Verification

- Service tests against the fake boat server: the settings a start uses, a missing snapshot, the cap, idle stop, a safe delete, a sandbox kept because of unpushed work, and orphan cleanup.
- By hand against real boat: see the pull requests.
