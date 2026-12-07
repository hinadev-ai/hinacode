# Relay machines: sign in once, see every machine

Date: 2026-10-24

## Problem

A developer with a home server, an agent VM and two workstations links each one to the relay, then pairs the phone, the iPad and the laptop with each of them: up to twelve QR scans, repeated after every token rotation. The relay already knows every machine the developer linked, but no device can ask it.

## User flow

1. Each machine is linked to the relay once, as in `2026-10-24-relay.md`. A desktop links itself when it signs in, approving its own link with its device credential, and any other machine, such as one running `hinacode serve --relay`, is approved on the web page it opens. From then on each machine publishes its own pairing (direct addresses, port, token) to the relay, and again whenever one of them changes.
2. Settings > Environments on a signed-in desktop lists every linked machine with **Show on my devices**, on by default, and **Remove**, which deletes its tunnel. This desktop's own row has no Remove; signing out unlinks it. The web page keeps only link approval and **Sign out all devices**.
3. On a device, sign in to the relay once: the account button in the title bar or Settings > Connections on the desktop; on the phone, the connect screen or Settings > Relay. Either opens the relay's sign-in page in the browser, which redirects back to the app once the person signs in (`2026-11-06-sign-in-redirect.md`). Every machine shown appears, named, and connects through its relay hostname or its direct addresses.
4. Turning **Show on my devices** off, or removing the machine, drops it from every signed-in device at its next sync. A machine paired by QR code stays, whatever the relay says.
5. A machine that rotates its token publishes the new one, and signed-in devices pick it up at their next sync.

Devices sync when they sign in, when they start, every five minutes on the desktop, and on **Sync now**.

## Design

This is T3 Code's T3 Connect shape (an account that lists the machines, devices that sign in to it) without per-machine credential minting. In the first version D1 stored the machine's pairing token; since [end-to-end encryption](2026-11-25-relay-e2ee.md) ([ADR 0027](../adr/0027-end-to-end-encryption-with-a-pinned-host-key.md)) it stores only direct addresses, port and the machine's X25519 public key, never a token.

### Data shape

What a device receives is the pairing a QR code carries, plus the machine's identity, so both clients reuse the path a scanned pairing takes.

```ts
// src/shared/relayMachines.ts
RelayMachine = {
  environmentId: string // the machine's own id, the key both clients already store
  name: string
  pairing: { hosts: NonEmpty<string>; port: number; token: string; relay: string } // a PairingTarget
}

// Where a client's entry came from. A sync adds, refreshes and drops "relay" entries only.
EntrySource = "pairing" | "relay"
```

Relay D1 (`relay/migrations/0003_machines.sql`):

```sql
ALTER TABLE host ADD COLUMN pairing TEXT; -- JSON { hosts, port, token } the machine last published, null until then
ALTER TABLE host ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1; -- Show on my devices
```

Desktop SQLite (migration `0023_environment_source`): `environment.source TEXT NOT NULL DEFAULT 'pairing'`. The device's credential is the secret `relay.deviceCredential`; the service URL is the machine's relay service, `HINACODE_RELAY_URL` or `https://relay.hinacode.app`.

Phone: `StoredServer.source`, absent in older entries and read as `pairing`. The account is `{ serviceUrl, credential }` in SecureStore under `hinacode.relayAccount`.

### Relay service

| Method and path        | Caller         | Does                                                                                |
| ---------------------- | -------------- | ----------------------------------------------------------------------------------- |
| `PUT /v1/host/pairing` | machine bearer | `{ hosts, port, token }`, stored on the machine's row                               |
| `GET /v1/machines`     | owner          | `{ machines: RelayMachine[] }`, shown machines that published a pairing, `no-store` |
| `GET /v1/hosts`        | owner          | Adds `environmentId`, `enabled` and `published` to each machine, for the desktop    |
| `PATCH /v1/hosts/:id`  | owner          | `{ enabled }`                                                                       |

A hidden machine's pairing never leaves the relay. Its tunnel keeps running, so a device that paired with it by QR code still reaches it.

### Machine

`Relay` publishes `{ hosts, port, token }` from `RemoteAccess.pairing` after linking, when the connector starts, after a token rotation, and every ten minutes, but calls the service only when the pairing differs from the last one it published. The setting row `relay.tunnel` keeps a SHA-256 of that pairing as `published`. A failed publish is logged and retried at the next trigger; it never holds up `cloudflared`.

### Clients

`planRelaySync(entries, machines, selfId)` in `src/shared/relaySync.ts` decides for both clients: every listed machine except this one, with a usable pairing, is added or refreshed, and a `relay` entry the list no longer has is dropped. A `pairing` entry for a listed machine gets the fresher address, port, relay and token, and keeps its name and its source.

- **Desktop.** `RelayAccount` service (`src/main/services/RelayAccount.ts`) with `relayAccount.status`, `relayAccount.signIn`, `relayAccount.signOut` and `relayAccount.sync`, all routed to the client and desktop-only, each answering `RelayAccountStatus`. It hands the list to `Environments.syncRelay`, which writes rows without probing, since the relay already named the machine. Signing out drops the `relay` rows. `relayAccount.machines`, `setShown` and `removeMachine` manage the linked machines, and `relayAccount.signIn` links this desktop afterwards, approving its own link with its device credential before it falls back to opening the browser. `relayAccount.signOut` unlinks it first, so a failed unlink leaves the account signed in rather than a tunnel the person believes is gone.
- **Phone.** `apps/mobile/src/lib/relay-account.ts` fetches the list and applies the plan to the stored servers. The Relay section (`components/relay-account.tsx`) shows on the connect screen and in Settings, because a phone that never paired cannot open Settings, and one whose relay lists no machines is back on the connect screen.

A 401 from `GET /v1/machines` (this device was signed out) keeps every entry and asks the developer to sign in again.

## Out of scope

- Revoking one lost device. Each device holds its own credential, but the relay page only offers **Sign out all devices**.
- Minting short-lived credentials on each machine, as T3 Code does. [End-to-end encryption](2026-11-25-relay-e2ee.md) later removed pairing tokens from D1 in favor of host and device public keys.
- Hiding a machine from one device only.
- Turning a hidden machine's tunnel off.

## Verification

- `relay/test/app.test.ts`: a published pairing appears in `GET /v1/machines` with its hostname as `relay`; a hidden or unpublished machine does not; only the owner can list or toggle, and only the machine can publish.
- `src/main/remote/relay.integration.test.ts`: the host publishes after linking, again after `rotateToken`, and not again when nothing changed.
- `src/shared/relaySync.test.ts`: the plan skips this machine and unusable pairings, never drops a `pairing` entry, and drops a `relay` entry the list lost.
- `src/main/services/Environments.integration.test.ts`: `syncRelay` adds rows without a probe, refreshes a hand-paired row's token, and drops a hidden machine's row.
- By hand, with `wrangler dev` holding the real Cloudflare token: link a throwaway `hinacode serve`, sign a desktop instance in, see it connect through the tunnel, hide it on the relay page, sync, and see it gone. A fresh phone on the emulator signs in from the connect screen, connects through the tunnel, loses the machine when it is hidden and gets it back on Sync now.
