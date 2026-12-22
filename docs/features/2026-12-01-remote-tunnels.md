# Remote tunnels

Date: 2026-12-01

## Problem

Two setups break because a paired machine cannot reach the desktop's network.

- **Dev servers on the device hub.** A thread on the laptop runs its simulators on a [device hub](2026-11-13-device-hub.md). The app on the hub's simulator asks `localhost:8081` for its JavaScript and reaches the hub, not the laptop where Metro or Vite runs. Today the developer either clones the code onto the hub or edits the app to use the laptop's Tailscale address. Neither works over the relay.
- **VPN-only hosts from a remote thread.** The developer's VPN runs on their own computer. An agent on a home server or a cloud VM cannot reach `jira.corp`, an internal npm registry or a staging API, so it fails or asks the developer to run the command by hand.

Both need the same thing: a TCP connection that starts on the paired machine and leaves through the desktop. The remote session carries only rpc today.

## User flow

### Dev servers on the hub

1. The developer picks a device hub in Settings > Experimental > Run devices on, as today. There is no new setting.
2. The thread starts Metro on the laptop. Within a few seconds the Ports panel marks 8081 with "Also on studio".
3. The app on the hub's simulator or emulator loads from `localhost:8081`. A JS edit on the laptop reloads on the hub.
4. When the hub already has something on 8081, the Ports panel says "8081 is taken on studio" and the port is not forwarded.

### The desktop's network on a paired machine

1. In Settings > Machines, a paired machine gets **Use this desktop's network**, off by default. Its copy says the machine can then reach the hosts listed below through this computer, and that some company VPN policies forbid this.
2. Turning it on shows **Hosts**, a list of domain suffixes and address ranges, such as `corp.example.com` and `10.20.0.0/16`.
3. Agents and terminals started on that machine afterwards reach the listed hosts as if they ran on the desktop. Everything else leaves from the machine itself.
4. When the desktop is asleep or disconnected, a request to a listed host fails at once with "The desktop that shares this network is offline". Other traffic is unaffected.

## Design

### Streams

Tailscale or SSH reverse forwards need per-machine network setup, fail over the relay, and are often blocked by corporate VPN clients. Opening a second WebSocket per stream would keep bulk bytes off the rpc socket, but every stream would repeat authentication and the Noise handshake ([ADR 0027](../adr/0027-end-to-end-encryption-with-a-pinned-host-key.md)). Carrying stream frames on the existing session reuses one connection, authentication and encryption wherever the session works. Frames stay JSON, so stream data is base64 (a third more bytes) until a measured link needs binary frames, and streams end when the session drops.

The remote protocol gains the `streams` feature and four frames, inside the existing session encryption and decoded by schema like every other frame:

| Frame          | Sent by        | Fields                                                                     |
| -------------- | -------------- | -------------------------------------------------------------------------- |
| `stream.open`  | paired machine | `id`, `target`: `{ kind: "port", port }` or `{ kind: "host", host, port }` |
| `stream.data`  | both           | `id`, `data` (base64, at most 64 KiB raw)                                  |
| `stream.ack`   | both           | `id`, `bytes`                                                              |
| `stream.close` | both           | `id`, `error?`                                                             |

Only the paired machine opens a stream, and only the desktop dials. Each side may have 1 MiB unacknowledged per stream, so a Metro bundle cannot hold up rpc frames behind it. A session that closes ends all its streams. `src/main/remote/streams.ts` holds both ends: a `Socket` to frames pump on the paired machine and a dialer on the desktop.

The desktop dials only what it granted:

- A `port` target must be in the set it last sent to that machine through `devices.forwards`, and is dialed on `127.0.0.1`.
- A `host` target must match the machine's Hosts list. The desktop resolves the name itself and refuses loopback, link-local and its own addresses after resolution, so a listed name cannot point back into the desktop.

Anything else closes with an error. A compromised paired machine therefore reaches nothing the desktop did not list.

### Dev server forwarding

- While any local thread has a device attached on a hub, the desktop reads `Ports.list` for each such thread every 2 seconds and sends the hub `devices.forwards { client, ports }` with the union of their ports. A port leaves the set only when no attached thread still serves it. The hub keeps one loopback listener per port for that client and closes listeners for ports that left the set.
- Each accepted socket becomes a `stream.open { kind: "port" }` on the session that sent `devices.forwards`. The listeners belong to that session and close with it, and the desktop sends the set again after it reconnects.
- On Android, attaching an emulator runs `adb reverse tcp:<port> tcp:<port>` for each forwarded port. iOS simulators share the Mac's network and need nothing.
- `deviceInstructions` drops the sentence that `localhost` on a device means the hub, and says forwarded ports reach this machine instead.

### The desktop's network

- The desktop stores the switch and the Hosts list per machine with its other machine settings, and sends `network.share { hosts }` to the machine after each connect and each change. Turning it off sends an empty list.
- The machine persists the list, so agents started while the desktop is away still get the proxy and fail fast for listed hosts instead of leaking to the public internet.
- The machine runs one HTTP proxy on `127.0.0.1`, handling `CONNECT` and absolute-form requests. A listed host goes through a `stream.open { kind: "host" }`. Any other host is dialed directly.
- `AgentRunner` and `Terminals` add `HTTP_PROXY`, `HTTPS_PROXY`, their lowercase forms and `NODE_USE_ENV_PROXY=1` while the list is non-empty. Already running processes keep their environment.
- Both listeners accept only sockets owned by HinaCode's OS user, read from `/proc/net/tcp` on Linux and `lsof` on macOS, so other users on a shared VM cannot use them.

## Out of scope

- **Databases, SSH and other raw TCP behind the VPN.** They ignore proxy variables. A fixed forward per host, such as `localhost:5432` on the machine to `db.corp:5432`, is the follow-up, on the same streams.
- **Filling the Hosts list from the VPN.** Reading search domains and routes from `resolvectl` or `scutil --dns` comes after the manual list proves useful.
- **SOCKS.** The variables above cover git over HTTPS, curl, npm, pip and Node `fetch`, which all speak HTTP proxies.
- **Desktop to machine forwarding** for previews. The [remote browser](2026-10-26-remote-browser.md) already runs beside the agent.
- **A remote thread on a third machine's hub.** A remote thread still uses its own machine's devices.
- **One machine sharing several desktops' networks.** The last desktop to send `network.share` wins.

## Verification

- `src/main/remote/streams.integration.test.ts` runs a real session over loopback. It covers an echo through a stream, backpressure holding a slow reader at 1 MiB, refusal of an ungranted port, a listed name resolving to loopback, an unlisted host, the session closing every stream, and the owner check refusing another user's socket.
- With `verify-hinacode`, pair an isolated desktop with an isolated `hinacode serve` as the hub, over loopback and over the relay. Build `apps/mobile` once on the desktop, install it with `device_install`, start Metro, edit a screen and screenshot the change on the hub's simulator. Repeat on an Android emulator.
- On a machine with a real VPN, turn on **Use this desktop's network** for a cloud and run `curl https://<internal host>` and `npm install` against an internal registry from that cloud's terminal. Put the desktop to sleep and check the fast failure.
