# 0027. Remote sessions are end-to-end encrypted to a pinned host key

## Context

A remote session can start agents and execute commands as the developer. Without end-to-end encryption, Cloudflare terminates TLS on the relay path, plain `ws://` exposes frames on the LAN, and any bearer token stored in relay D1 turns a database read into shell access on every machine. At the same time, forcing a manual approval code on every machine after signing a phone into the relay defeats single sign-on across workstations and headless servers. Changing the wire handshake or key-trust rules breaks protocol compatibility across every installed desktop, daemon, phone, and web client.

## Decision

- Every remote session runs `Noise_IK_25519_ChaChaPoly_SHA256` from client to machine on relay and direct addresses alike, with no plaintext fallback. We maintain a `@noble/*` implementation tested against published vectors so Node, browsers, and React Native Hermes share one cipher stack. Frames over Noise's 64 KiB message limit are encrypted whole under the session cipher states.
- Each machine holds an X25519 host key and each client holds an X25519 device key. The relay stores addresses and public keys, never secrets. The server acts only after the first encrypted frame to prevent handshake message 1 replay.
- QR and URL pairings pin the machine's public key and carry a one-time secret that enrolls one device key. Other unlisted devices wait for a nonce-committed approval code typed on the machine.
- Devices signed in to the relay register their public key there. A machine linked to the same relay account admits its owner's listed device keys without a code and drops them when signed out, while clients trust the host keys their relay account hands out. See [relay sign-in admits a device](../features/2026-12-03-relay-sign-in-admits-a-device.md). Self-hosted `hinacode-relayd` has no accounts and keeps QR pairing and approval codes.

## Consequences

- Cloudflare, the LAN, and read-only D1 backups see ciphertext plus connection metadata: which machine is reached, timing, and frame sizes. `perMessageDeflate` stays off because ciphertext does not compress.
- Relay sign-in trades zero-trust in the relay operator for zero-code device enrollment. Whoever controls the relay Worker or can write its D1 could inject a device key or swap a host key on an account, and a stolen relay device credential grants access until signed out. Sign-out propagates within 10 minutes, or immediately via **Remove** on the machine.
- Two non-Noise operator paths remain documented in [end-to-end encryption](../features/2026-11-25-relay-e2ee.md): the hosted web app's JavaScript origin and outside OAuth apps in [app connections](../features/2026-11-10-app-connections.md).
