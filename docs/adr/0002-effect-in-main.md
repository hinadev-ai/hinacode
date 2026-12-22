# 0002. Effect v4 services in the main process

## Context

The main process coordinates agent child processes, streams, timeouts, cancellation, per-thread locks, and shutdown cleanup. Every backend service and shared schema builds directly on this runtime, so replacing it means rewriting `src/main` and `src/shared`.

## Decision

The main process is one Effect 4 `ManagedRuntime` built from a `Context.Service` layer graph. Effect v3 satellite packages are excluded. The desktop renderer and the phone app stay plain React and read RPC and store state through `@effect/atom-react`.

## Consequences

- Interruption, scoped cleanup, and typed errors work uniformly across services. Stop cancels an in-flight provider startup, and quit disposes running turns within 5 s.
- Contributors editing `src/main` need to read Effect, while UI components stay ordinary React without `useEffect` fetch state.
- Sharing `Effect.Schema` with the clients adds about 4 MB to the renderer bundle.
