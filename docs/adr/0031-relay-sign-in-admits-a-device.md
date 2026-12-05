# 0031. Relay sign-in admits a device

Status: Accepted
Date: 2026-12-03

## Context

[ADR 0027](0027-end-to-end-encryption-with-a-pinned-host-key.md) made a device learned through the relay wait for an approval code typed on each machine, then a **Yes** on the device. A developer with four machines who signs a phone in to the relay goes through that four times, and a `hinacode serve` machine takes the code only over SSH. Developers sign in to the relay precisely so they do not have to visit each machine, so the flow defeats the reason they signed in.

## Decision

A device signed in to the relay registers its public key there. A machine admits a key its relay lists among the owner's signed-in devices, without a code, and drops it when the relay stops listing it. Clients trust the host keys the relay hands out for its machines. Sessions stay end-to-end encrypted. QR pairing and the approval code remain for devices the relay does not list.

## Consequences

- Signing in to the relay once connects a device to every shown machine.
- This reverses ADR 0027's "the relay cannot enroll a device". Whoever controls the relay service or can write its D1 can add their own device key to an account, or hand out a host key of their own, and then reach or impersonate every machine linked to that account. The relay becomes as trusted as the developer's account on it. Encryption still keeps Cloudflare, the LAN and anyone who only reads D1 or its backups out of the sessions.
- A stolen relay device credential is now worth a shell on every machine, until the device is signed out. Signing out takes effect on each machine at its next device sync, within ten minutes.
- A self-hosted relay has no accounts, so its machines keep QR pairing and approval codes.
- Revisit this if HinaCode's relay is ever operated by someone other than the developers who use it, or once a second-factor approval from an already trusted device is cheap to add.
