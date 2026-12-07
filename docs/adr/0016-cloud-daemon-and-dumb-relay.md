# 0016. A cloud owns its threads, the server only relays

## Context

Running agents on an always-on machine alongside desktop and phone clients introduces three roles: host machines running `hinacode serve` or desktop, a relay, and clients. Putting one central database on the relay makes a global thread list trivial, but splits threads, worktrees, git, and watchers across a network boundary, stores transcripts centrally, and breaks every machine when the relay is unreachable. Moving between central state and per-machine state later rewrites persistence, routing, offline behavior, and encryption.

## Decision

Each machine keeps its own SQLite file, projects, worktrees, and agent processes under its own `HINACODE_USER_DATA`. A thread stays pinned to the machine whose project created it and never moves. Any relay in the middle only forwards opaque frames between a client and one machine without decoding session traffic. See [remote clouds](../features/2026-10-14-remote-clouds.md).

## Consequences

- `hinacode serve` runs the existing main-process layer graph headless over the remote WebSocket, and keeps working over LAN or Tailscale when no relay exists or the relay is down.
- No transcripts, code, or secrets live centrally, and remote sessions run end-to-end encrypted under [ADR 0027](0027-end-to-end-encryption-with-a-pinned-host-key.md).
- Clients build a global view by merging per-machine subscriptions, so an offline machine shows its last known state honestly.
- The same repository on two machines is two project rows synced through git, with no automatic sync of settings or CLI logins.
- Revisit if threads ever need to move across machines mid-flight, or if several people share one daemon and need per-user access control.
