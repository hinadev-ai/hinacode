# Relay sign-in admits a device

Date: 2026-12-03

## Problem

Since [end-to-end encryption](2026-11-25-relay-e2ee.md), a device that learns machines from the relay has to be approved on each machine separately. A phone that signs in to the relay and sees four machines shows four codes. Each code has to be typed on its own machine, in Settings, Connections, and the phone then asks "Did studio-mac accept the code?" four times. A `hinacode serve` machine only takes the code over SSH (`hinacode devices approve`).

So the relay lists every machine, but signing in gets the developer nothing until they have visited each one, and approving from the road does not work at all.

## User flow

1. The phone signs in to the relay. Every shown machine appears and connects. No code, no **Yes**.
2. The same holds for a desktop signed in to the relay and for the web app.
3. **Sign out** on the device, or **Sign out all devices** on the relay page, takes the device off the relay. Each machine drops it at its next device sync, within ten minutes, and ends its live sessions.
4. **Remove** on a machine, in Settings, Connections, Devices, removes a device that came from the relay and also signs it out of the relay, so it cannot come back by connecting again.
5. A device the relay does not list, such as one signed in to another account, or any device reaching a machine on a self-hosted relay, still pairs by QR code or by the approval code, as before.

## Design

[ADR 0027](../adr/0027-end-to-end-encryption-with-a-pinned-host-key.md) records the key trust model and what relay admission gives up.

### Data shape

Relay D1, `relay/migrations/0010_device_key.sql`:

```sql
ALTER TABLE device ADD COLUMN key TEXT; -- the device's X25519 public key, base64url, null until it registers one
CREATE UNIQUE INDEX device_key ON device (key) WHERE key IS NOT NULL;
```

Machine SQLite, a new migration: `remote_device.source TEXT NOT NULL DEFAULT 'pairing' CHECK (source IN ('pairing', 'relay'))`. `pairing` rows came from a QR secret or an approval code and stay until removed. `relay` rows came from the relay's device list and follow it.

Clients: an entry with `source: "relay"` is stored `verified: true` and takes the relay's current host key at every sync. An entry with `source: "pairing"` keeps its pinned key, as before.

### Relay service

| Method and path                | Caller         | Does                                                                                        |
| ------------------------------ | -------------- | ------------------------------------------------------------------------------------------- |
| `PUT /v1/device/key`           | device bearer  | `{ key }`, sets this device's public key. A key another device row holds moves to this one. |
| `GET /v1/host/devices`         | machine bearer | `{ devices: [{ key, name }] }`, the owner's signed-in devices that registered a key         |
| `DELETE /v1/host/devices/:key` | machine bearer | Signs the owner's device with that key out of the relay                                     |

### Machine

On `hello`, a key that is neither trusted nor carrying the secret is looked up in the relay's device list before it waits for a code. A listed key is trusted with `source = 'relay'` and gets `ready`. The lookup fetches `GET /v1/host/devices` at most once every few seconds, and a failed fetch falls through to the approval code, so a machine whose relay is down still admits every device it already trusts.

Every ten minutes, with the pairing publish, the machine fetches the list and removes the `relay` rows whose key is no longer on it, which ends their sessions. When the fetch fails it removes nothing.

**Remove** on a `relay` row also calls `DELETE /v1/host/devices/:key`.

### Clients

The phone, the desktop and the web app call `PUT /v1/device/key` with their device key right after signing in and at every relay sync, so devices signed in before this change register at their next sync. Relay sync stores new entries verified, refreshes the host key of `relay` entries, and no longer needs **Pair again**.

## Out of scope

- Approving a device from another device. The approval code stays on the machine's window and the CLI.
- A self-hosted relay's device list. relayd has no accounts.
- Hiding one machine from one device.

## Verification

- `relay/test/app.test.ts`: a device registers its key, a machine lists only its owner's devices that have keys, a machine signs one of them out, and a device bearer cannot list.
- `src/main/remote/devices.integration.test.ts`: a listed key gets `ready` without a code and is stored as `relay`, an unlisted key still waits for a code, a failed lookup falls back to the code, the device sync removes a dropped key and ends its session, and removing a `relay` row signs it out of the relay.
- `src/shared/relaySync.test.ts` and `apps/mobile/src/lib/connection.test.ts`: relay entries are stored verified and take the relay's key.
- In the real app with `verify-hinacode`: a machine linked to a local relay, a second instance signed in to the same account, connects with no code.
