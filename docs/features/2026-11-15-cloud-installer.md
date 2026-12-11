# One command for an always-on cloud

Date: 2026-11-15

## Problem

A developer who wants a cloud on a home server wants it running all the time without installing Node 24 first or running two commands in sequence. Before this change, setting up the standalone release meant picking the right archive by hand, unpacking it, linking it onto `PATH`, starting `hinacode serve` once in a terminal to pair, stopping it, and running `hinacode service install`.

## User flow

1. On the server: `curl -fsSL https://hinacode.app/install.sh | bash`.
2. The script downloads and verifies the release archive for this machine, installs it into `~/.local/share/hinacode/app/`, links `~/.local/bin/hinacode`, and runs `hinacode service install`.
3. `hinacode service install` starts the user service, waits until the cloud listens, and prints the service path, log command, and pairing block. The developer scans the QR code or pastes the desktop URL.
4. Running the same `curl` command again updates the binary in place and restarts the service. `hinacode service uninstall` removes the service and keeps the data.

## Design

- `.github/workflows/build.yml` publishes `hinacode-<target>.tar.gz.sha256` alongside each executable archive.
- `site/public/install.sh` is served at `https://hinacode.app/install.sh`. It refuses to run under `sudo` for a non-root user, picks the archive from `uname` (and `darwin-arm64` under Rosetta), verifies the SHA-256 checksum before unpacking, checks `--version`, swaps `~/.local/share/hinacode/app/` in place so the service unit's `ExecStart` path never embeds a version string, symlinks `~/.local/bin/hinacode`, and delegates to `hinacode service install`. `HINACODE_RELEASE_URL` overrides the release base URL.
- `hinacode service install` (`src/cli/service.ts`) waits up to 30 seconds for `daemon.pid` and a ready `remote.status` over the local CLI socket (`cli.sock`), then reads `remote.pairing` from the running daemon and prints the pairing block. `hinacode pair` uses the same socket check when a cloud is running and falls back to the database when stopped.
- `hinacode serve` prints the pairing block only when `stdout` is a terminal and points at `hinacode pair` otherwise, so the one-time pairing secret never lands in `serve.log` or the systemd journal. On macOS, `service install` also creates `~/Library/Logs/hinacode` as `0700` and `serve.log` as `0600`.

## Out of scope

- Self-update for the standalone executable. Running the install command again updates it in one step.
- Linking the relay from `service install`. `hinacode serve --relay` waits for a browser approval, which needs an interactive terminal run once.
- Windows. The standalone cloud executable targets macOS and Linux.

## Verification

- `src/cli/service.test.ts` tests `install.sh` against a local `file://` release (initial install, in-place upgrade, `PATH` hint, tampered checksum rejection), `prepareLog` permissions, and `waitForCloud` polling and timeout diagnostics.
- `src/main/pairingText.test.ts` checks that `serveOutput` omits the pairing secret outside a terminal.
