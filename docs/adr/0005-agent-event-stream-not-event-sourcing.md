# 0005. One AgentEvent stream, folded into messages, not event-sourced

## Context

Claude, Codex, Muse, ACP, and pi speak incompatible session protocols. We need every provider in one durable transcript without coupling storage to one vendor or maintaining an append-only event log across millions of streamed deltas. Changing transcript storage means migrating every user's message database and rewriting every provider adapter and client store.

## Decision

- Each backend implements `AgentProvider` and translates its protocol into one `AgentEvent` union.
- A pure `foldEvent` in `src/shared` folds events into message parts in both main and the clients.
- `AgentRunner` flushes changed messages during a turn at intervals of at least 500 ms, scaled up by the last write's byte size at 256 KiB/s, and writes once more when a turn ends. Thread status is a column, not a projection, and turns left running at boot are marked over.
- `threads.transcript` overlays the in-memory turn under a per-thread lock and returns a `seq`. Clients buffer pushes during the load and apply only pushes with a higher `seq`.

## Consequences

- Adding an agent backend is one `AgentProvider` implementation. Storage, remote sync, and UI rendering stay unchanged.
- No event table and no projections. We give up time-travel replay and rebuilding new views from historical raw events.
- A hard crash mid-turn can lose the last unwritten batch of streamed text.
