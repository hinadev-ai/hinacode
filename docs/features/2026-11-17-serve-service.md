# Run a cloud as a service

Date: 2026-11-17

## Problem

`docs/operations/cloud.md` used to tell people to write their own launchd plist or systemd unit for `hinacode serve`. Each one was different, so HinaCode could not know where its output went, and the log grew forever. A hand-written plist on a Mac mini reached a week of output with nothing bounding it. Getting `PATH`, the restart policy and the log path right took several tries.

## User flow

1. Run `curl -fsSL https://hinacode.app/install.sh | bash`, or install with `npm install -g --allow-scripts=node-pty hinacode` and run `hinacode service install`.
2. `hinacode service install` writes the user service, starts it, waits until the cloud listens, and prints where its log is along with the pairing URLs and QR code. Running it again rewrites the service and restarts it.
3. `hinacode service uninstall` stops the service and removes it. The data directory stays.

## Design

- `src/cli/service.ts` renders the service for the `hinacode` the command runs from: the executable itself, or the npm bin script, which `#!/usr/bin/env node` starts from the `PATH` the service carries. It refuses an `npx` cache path, which npm can delete at any time.
- The service sets `PATH` from the shell that installs it and `HINACODE_USER_DATA` to the data directory, so `--data` carries over.
- macOS: `~/Library/LaunchAgents/ai.hinacode.serve.plist`, `KeepAlive`, output to `~/Library/Logs/hinacode/serve.log` (`0700` folder, `0600` file), loaded with `launchctl bootout` and `bootstrap` in the `gui/<uid>` domain. The plist sets `HINACODE_SERVE_LOG` to the log path.
- Linux: `~/.config/systemd/user/hinacode.service`, `Restart=on-failure`, output to the journal, which bounds itself. Enabled and started with `systemctl --user`. Install runs `loginctl --no-ask-password enable-linger` so the service starts at boot without a login; when polkit requires root, it prints the `sudo loginctl enable-linger` command.
- After starting the unit, install polls `cli.sock` for up to 30 seconds until `remote.status` is listening (or waiting on an interface address), reads `remote.pairing` from the live daemon, and prints the pairing block. On timeout it fails with the last 10 lines of `serve.log` or the systemd journal.
- `hinacode serve` prints the pairing block only to a terminal, so `serve.log` and the journal never hold a pairing secret. With `HINACODE_SERVE_LOG` set, `serve` checks the file at boot and every 10 minutes; past 10 MB, it copies the file to `serve.log.1` and truncates it in place so launchd's open append descriptor lands at the start.
- Install stops the existing service first, then refuses when another `hinacode serve` still holds the data directory, so a foreground cloud and the service never fight over it.

## Out of scope

- Windows services.
- A system-wide service. The cloud runs agents with the user's logins, so it is a user service.
- Several services on one machine. Two clouds need two data directories and two labels; nobody has asked for that.

## Verification

- `src/cli/service.test.ts` renders the plist and the unit with paths that need escaping, refuses an `npx` path, checks `prepareLog` permissions, and exercises `waitForCloud`.
- `src/main/serve.test.ts` bounds a log that a writer holds open for appending, and leaves a small one alone.
- `src/main/pairingText.test.ts` checks that non-terminal output omits the pairing secret.
