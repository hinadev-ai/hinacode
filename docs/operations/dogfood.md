# Dogfood

Use this to try unreleased HinaCode on your own computer, beside the installed app.

## Steps

1. Run one of these from any checkout. You need `git`, `pnpm`, and a signed-in `gh` for pull requests.

   ```sh
   pnpm dogfood         # the latest origin/main
   pnpm dogfood 1463    # a pull request from this repository
   pnpm dogfood local   # this checkout, with its uncommitted and untracked files
   ```

   Each commit builds once, in its own worktree under `~/.hinacode-dogfood/builds`. Your checkout does not change. Without a network, `main` and pull requests open the last build they used.

2. Look for the orange label at the top of the window. It shows the branch or pull request and the commit, and the window title starts with the same text. On Linux the window class is `hinacode-dogfood`, for window rules.

3. Delete old builds when you need the space. Profiles stay.

   ```sh
   pnpm dogfood list
   pnpm dogfood clean   # every build that is not running
   ```

   Neither command deletes thread worktrees. Delete the thread together with its worktree in the dogfood app, or remove one that `list` shows. Git refuses if it has uncommitted files.

   ```sh
   git -C <path> worktree remove <path>
   ```

   `list` counts files that a build shares with pnpm's store. On Btrfs and APFS, `clean` frees less than it says.

## What it shares with the installed app

`main`, each pull request and each local branch have their own profile in `~/.hinacode-dogfood/profiles`. A profile holds the threads, settings, routines, paired machines and saved secrets, and it uses its own ports. It never updates itself or your agent CLIs.

These live outside the profile, so both apps use them:

- Agent CLIs, their logins and their session history, such as `~/.claude` and `~/.codex`. Turns count against your real plan.
- `gh`, `glab`, git and SSH settings, and the `sbx` login.
- Your repositories, with their branches. Thread worktrees stay apart. The installed app keeps its own folder, and dogfood uses `~/.hinacode-dogfood/worktrees/<profile>`.
- `~/Downloads`, and a compile cache in the system's app data folder.

If a branch is already checked out in another worktree, a new worktree thread leaves that one alone. HinaCode makes a branch such as `feat/x-1a2b3` from it, in the dogfood folder. Picking that branch for a thread without its own worktree is different. The thread may then work directly in the existing worktree, as in the installed app, but archiving it does not delete the worktree.

**Add a separate clone to dogfood when the installed app uses the same repository.** Neither app knows about the other's threads. In a shared folder, or an existing worktree you pick by its branch:

- Settling a thread, or its automatic archiving, stops every server that runs in its folder, including one that an agent of the other app started. For a thread in a worktree, it also runs the repository's settle script there.
- Picking a branch for a thread without a worktree switches the folder under the other app's agent.
- A fetch can move the default branch, and the files with it, to the newest commit when the folder is on that branch and has no changes.

`pnpm dogfood` prints this reminder when it opens. It cannot prevent it, because the rule is part of HinaCode and applies to every version you open.

`pnpm dogfood` sets the worktree folder when it makes a profile. Do not change it in dogfood's settings. HinaCode treats an unknown worktree in that folder as its own and can delete it with its thread, so `pnpm dogfood` refuses a profile with another folder until you reset it.

Save only test secrets. Dogfood does not use the login keyring, so anyone who can read your files can read them.

## If it goes wrong

- **HinaCode cannot start, or its data looks wrong.** A database migration runs once, so a rebased branch may not open the data an earlier commit left. Quit that window, then delete its profile with `pnpm dogfood reset 1463`. `main`, `local` and any profile name from `pnpm dogfood list` work too. Reset deletes only profiles that `pnpm dogfood` made, and keeps their thread worktrees. A new profile with the same name takes over a kept worktree when you start a thread on its branch, so move work you need out first.
- **It says `dogfood.json` is empty or damaged.** A full disk or a crash can cause this. Quit that window, then run the `reset` command it prints. `pnpm dogfood list` marks the profile and still shows the others.
- **It says a folder has no `dogfood.json`.** Dogfood cannot tell whether it made that folder, so it does not open or delete it. Check what is in it, then move it away yourself.
- **The pull request comes from a fork.** Opening it would run its code, so the command refuses. Read the changes first, then run `gh pr checkout <number>` and `pnpm dogfood local`.
- **It says a version is still open.** One profile runs one version at a time. Quit the window and run the command again.
- **A build fails.** Nothing opens, and the last lines of the log appear. The full log is `~/.hinacode-dogfood/build.log`.
