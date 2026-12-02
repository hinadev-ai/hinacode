# 0030. TCP streams over the remote session

Status: Proposed
Date: 2026-12-01

## Context

A simulator on a device hub needs the laptop's dev server, and an agent on a paired machine needs hosts behind the desktop's VPN ([remote tunnels](../features/2026-12-01-remote-tunnels.md)). Both are TCP connections that start on the paired machine and must leave through the desktop. The remote session carries rpc, events and a closed set of asks, never raw bytes ([ADR 0024](0024-device-screens-as-newest-frame-snapshots.md) notes the gap).

The options:

- **Tailscale or SSH reverse forwards.** No code, but they need network setup on each machine and do not work over the relay. Corporate VPN clients often block subnet routing.
- **A second WebSocket per stream.** It keeps bulk bytes off the rpc socket, but every stream then needs its own authentication and its own Noise handshake ([ADR 0027](0027-end-to-end-encryption-with-a-pinned-host-key.md)). The relay would carry it as one more `/remote` connection, so the cost is the extra handshakes, not relay changes.
- **Stream frames on the existing session.** One connection, one authentication, one encryption, and it works wherever the session works.

## Decision

TCP connections travel as `stream.*` frames on the existing encrypted session, with per-stream credit of 1 MiB and data chunks of at most 64 KiB. Only the paired machine opens a stream, and only the desktop dials, to a target it granted.

## Consequences

- Dev server forwarding and the desktop's network need no setup outside HinaCode, and work over the relay and direct addresses alike.
- The desktop is the only side that decides what can be reached. A compromised paired machine cannot widen the grant, because the grant is checked where the connection is made.
- Streams share one WebSocket with rpc. The chunk size and credit bound how long an rpc frame waits behind stream data, but a bulk download still slows the panel on a slow link.
- Frames are JSON, so stream data is base64 and costs a third more bytes. Revisit with binary frames if a measured link cannot keep up.
- A stream ends when the session drops. Long downloads through the desktop's network restart from zero after a reconnect.
- Revisit if desktop-to-machine forwarding is needed. The frames allow it, but this decision keeps the dialing side fixed to the desktop.
