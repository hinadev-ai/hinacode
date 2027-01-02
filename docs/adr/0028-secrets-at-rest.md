# 0028. Secrets at rest

## Context

HinaCode stores API keys, relay credentials, host keys, and `request_secret` values while running coding agents as the same OS user. Only macOS Keychain gates access by signed application identity. Windows DPAPI and unlocked Linux Secret Service or KWallet items are readable by any process running as that user, and headless `hinacode serve` machines usually have no keyring. Adding a custom vault file or passphrase wrapper on headless machines leaves the key beside the database for same-UID agents to read or blocks unattended daemon restarts.

## Decision

- Desktop seals secrets only when a real OS keyring such as `keychain`, `dpapi`, `libsecret`, or `kwallet` is active, treating Linux `basic_text` and missing keyrings as `none` with a persistent warning in Settings, and sets POSIX database files to `0600`.
- `hinacode serve` stores plaintext in `hinacode.sqlite` without a sidecar key file, prints a warning on startup, and shows the warning in Settings.
- `request_secret` values stay in `Secrets` and are never written to a file. A command gets them as environment variables through a launcher whose token works only while a turn of that thread runs. A value that starts with `op://` is stored as the reference and read with the 1Password CLI for each command. See [secrets as a command](../features/2026-12-25-secret-command.md). Providers receive `unreadablePaths` rules for the database, browser profiles, and other threads' scratch folders where supported. See [secret storage hardening](../features/2026-11-25-secret-storage-hardening.md).

- The sign-in of a [remote MCP service](../features/2026-12-27-remote-mcp-services.md) is one `Secrets` entry named `service.<id>`. Only the gateway in the main process reads it. It never reaches an agent, the renderer or another machine.

### Invariants

- **No unbounded plaintext secret cache.** Read secrets from `Secrets` on use and drop them. The only exceptions are transport credentials verified on every request, namely remote keys, per-thread MCP tokens, and the app OAuth signing key, which stay in memory only.
- **No diagnostic dumps in shipped builds.** Never write V8 heap snapshots or enable `crashReporter` against user data directories.
- **No secret values in telemetry or state.** A secret value never enters an event, message, log line, RPC response, or tool result. `request_secret` returns only a command line. The one response that carries a value is `GET /secret/<name>` on the loopback server, to the launcher.

## Consequences

- A headless `hinacode serve` host, or a Linux or Windows user session, is only as isolated from a rogue shell command as the OS user and the agent's own sandbox. Codex enforces the deny list in its sandbox profile, while unsandboxed shell commands remain advisory.
- The launcher prevents accidental leaks. An agent that sets out to read a value still can.
- Revisit when agents run as a separate OS user, or when Settings keys such as the Linear key should also accept `op://` references.
