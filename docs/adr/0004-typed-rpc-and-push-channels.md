# 0004. One schema-typed rpc channel and one push channel

## Context

Desktop windows, the phone app, the web app, paired desktops, and the CLI all drive the same backend services. Separate IPC channels per feature or separate client APIs scatter validation and drift across transports.

## Decision

`src/shared/contract.ts` maps every method name in `RpcMethods` to a request and response schema, and `PushEvent` defines one schema union for server pushes. Clients call `rpc` over `ipcRenderer.invoke` on desktop, an encrypted WebSocket remotely, or a local Unix socket from the CLI. Main decodes the request, runs the handler as an Effect, and returns either the encoded result or `{ error: { tag, message } }`. Channel names live in `src/shared/channels.ts` so the CJS preload does not import Effect.

## Consequences

- Every client speaks one validated contract. Adding an operation takes one contract entry, one route entry in [ADR 0017](0017-route-desktop-calls-by-owner.md), and one handler.
- Only the top-level app frame may call `rpc` over Electron IPC.
- Pushes are fire-and-forget. Views that need consistency load a snapshot with a sequence number and apply only pushes after it, as described in [ADR 0005](0005-agent-event-stream-not-event-sourcing.md).
