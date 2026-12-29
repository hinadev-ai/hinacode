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

   `list` counts files that a build shares with pnpm's store. On Btrfs and APFS, `clean` frees less than it says.

## What it shares with the installed app

`main`, each pull request and each local branch have their own profile in `~/.hinacode-dogfood/profiles`. A profile holds the threads, settings, routines, paired machines and saved secrets, and it uses its own ports. It never updates itself or your agent CLIs.

These live outside the profile, so both apps use them:

- Agent CLIs, their logins and their session history, such as `~/.claude` and `~/.codex`. Turns count against your real plan.
- `gh`, `glab`, git and SSH settings, and the `sbx` login.
- Your repositories. If you add the same folder to both apps, worktrees from both go in the same `.hinacode-worktrees` folder.
- `~/Downloads`, and a compile cache in the system's app data folder.

Save only test secrets. Dogfood does not use the login keyring, so anyone who can read your files can read them.

## If it goes wrong

- **HinaCode cannot start, or its data looks wrong.** A database migration runs once, so a rebased branch may not open the data an earlier commit left. Quit that window, then delete its profile with `pnpm dogfood reset 1463`. `main`, `local` and any profile name from `pnpm dogfood list` work too. Reset deletes only profiles that `pnpm dogfood` made.
- **The pull request comes from a fork.** Opening it would run its code, so the command refuses. Read the changes first, then run `gh pr checkout <number>` and `pnpm dogfood local`.
- **It says a version is still open.** One profile runs one version at a time. Quit the window and run the command again.
- **A build fails.** Nothing opens, and the last lines of the log appear. The full log is `~/.hinacode-dogfood/build.log`.
