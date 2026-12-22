# 0020. The relay is a Cloudflare tunnel per machine, handed out by a HinaCode service

## Context

[ADR 0016](0016-cloud-daemon-and-dumb-relay.md) requires a dumb relay so clients reach machines behind NAT without port forwarding. Running our own frame-forwarding servers requires multi-region hosts, uptime, and bandwidth for every byte of every session, while asking each developer to bring a Cloudflare domain and API token blocks one-click setup. Replacing hosted relay infrastructure later breaks linked machines, tunnel hostnames, and account sign-ins.

## Decision

HinaCode runs a control service in `relay/`, a Cloudflare Worker with D1 and Clerk accounts, that links machines via a device-code flow and creates one Cloudflare named tunnel per linked machine. Each machine runs `cloudflared` from `PATH` or a pinned, checksummed download with its connector token. Clients dial direct LAN and Tailscale addresses first and dial `wss://<relay>/remote` 500 ms later via `dialPlan` in `src/shared/remote.ts`. The Worker never carries session frames. Developers who cannot use Cloudflare or Clerk can run `hinacode-relayd`, an optional self-hosted byte-splicing relay described in [self-hosted relay](../features/2026-11-26-self-hosted-relay.md).

## Consequences

- Linking a machine takes one sign-in and requires no Cloudflare account, domain, or manual `cloudflared` install.
- HinaCode operates a small Worker, D1 database, Clerk app, and tunnel zone whose load scales with machine boots and syncs rather than session traffic. Leaving Clerk later requires migrating user accounts.
- Cloudflare terminates outer TLS on the tunnel hostname, while end-to-end Noise encryption in [ADR 0027](0027-end-to-end-encryption-with-a-pinned-host-key.md) keeps session frames unreadable to Cloudflare.
- Revisit if linked machines approach Cloudflare's per-account named-tunnel quota.
