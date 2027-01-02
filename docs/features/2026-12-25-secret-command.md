# Secrets as a command, not a file

Date: 2026-12-25

## Problem

A thread's secrets were sealed in SQLite, then written as plaintext to `<scratch>/secrets/<NAME>` for the length of every turn. One `cat`, a broad `rg` or a Read call on the scratch folder put the value in the transcript and sent it to the model provider. Developers who keep keys in 1Password also had to copy the raw value into HinaCode.

## User flow

1. An agent calls `request_secret`. The developer types the value, or a 1Password reference such as `op://vault/item/field`.
2. HinaCode reads a reference once before saving it. A wrong or locked reference shows its error on the card, which stays open.
3. The agent gets a command line instead of a path, and runs the program that needs the key through it:

   ```sh
   '<scratch>/.hinacode/secret' --env STRIPE_API_KEY -- ./deploy.sh
   ```

4. The program finds the value in its environment. If it prints the value, the agent sees `[redacted]`.

## Design

- `ThreadSecrets` owns a thread's secrets: it saves them, resolves references, and grants one random token per turn. The token lives in memory and answers for one thread only.
- When a turn starts, `Scratch` writes the launcher and its script to `<scratch>/.hinacode/`. When the turn ends, the runner revokes the token and removes the folder.
- The launcher runs on HinaCode's own runtime (`process.execPath`), because desktop builds do not ship the CLI and an agent's machine may have no Node. The single executable cannot run a script file, so there the launcher calls a `secret-command` subcommand.
- The script asks `GET /secret/<name>` on the loopback server that also serves MCP. The route takes the turn token, not the thread's MCP credential, so the launcher never holds a key to the other tools.
- Output goes through a stream filter that replaces each value, also when a value is split between two chunks. The exit code and signals pass through.
- `op://` references are stored as they are. Each command resolves its references with `op read` on the thread's machine, so the value is never stored.
- The launcher is written synchronously. An asynchronous write at the start of a turn delays the provider and reorders it against sends and interrupts.

## What it does not stop

This prevents leaks by accident. An agent that wants the value can still get it, for example by encoding it before printing it. Any process of the same OS user can read the environment of the running program.

## Out of scope

- Codex's sandbox without network access blocks loopback connections, so the command has to run outside it. The launcher says so. A program that needs an API key needs the network anyway.
- `op://` references in cloud sandboxes, which have no 1Password sign-in. A draft that holds one is refused before a machine is created, because resolving it here would store the key there.
- Secrets inside the tiny VM, which cannot reach the host.
- `hinacode serve` still stores typed values as plaintext, because it has no keyring. A 1Password reference avoids that.
- Choosing a 1Password account. `op` uses its default account, or `OP_ACCOUNT` and `OP_SERVICE_ACCOUNT_TOKEN` from HinaCode's environment.

## Verification

- `command.test.ts` runs the real launcher against a local server: redaction at every chunk size, exit codes, signals, and a reader that closes early.
- `server.integration.test.ts` runs the launcher during a turn and checks that no file, push or transcript holds the value, that another thread cannot read it, and that the token stops working when the turn ends.
- In the app, a Claude turn asks for a key, calls a local service that checks it, and gets the echoed key back as `[redacted]`.
