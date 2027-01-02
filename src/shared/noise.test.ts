import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import { describe, expect, test, vi } from "vitest"
import {
  approvalCode,
  type Channel,
  commitment,
  createNoise,
  decodeKey,
  defaultBackend,
  encodeKey,
  generateKeyPair,
  initiate,
  keyPairFromSecret,
  nativeBackend,
  newNonce,
  nobleBackend,
  REMOTE_PROLOGUE,
  respond,
  sameBytes,
} from "./noise.ts"
import vectors from "./noise.vectors.json" with { type: "json" }
import { REMOTE_MAX_FRAME_BYTES } from "./remote.ts"

type Vector = (typeof vectors)[number]

const runVector = (vector: Vector) => {
  const prologue = hexToBytes(vector.prologue)
  const initiatorStatic = keyPairFromSecret(hexToBytes(vector.initiatorStatic))
  const responderStatic = keyPairFromSecret(hexToBytes(vector.responderStatic))
  const [first, second, ...transport] = vector.messages
  if (!first || !second) throw new Error(`The ${vector.source} vector has no handshake`)
  const initiator = initiate({
    prologue,
    local: initiatorStatic,
    remoteStatic: responderStatic.publicKey,
    payload: hexToBytes(first.payload),
    ephemeral: keyPairFromSecret(hexToBytes(vector.initiatorEphemeral)),
  })
  const responder = respond({
    prologue,
    local: responderStatic,
    message: initiator.message,
    ephemeral: keyPairFromSecret(hexToBytes(vector.responderEphemeral)),
  })
  const reply = responder.reply(hexToBytes(second.payload))
  const finished = initiator.finish(reply.message)
  return { first, second, transport, initiatorStatic, responderStatic, initiator, responder, reply, finished }
}

const connect = () => {
  const host = generateKeyPair()
  const device = generateKeyPair()
  const initiator = initiate({
    prologue: REMOTE_PROLOGUE,
    local: device,
    remoteStatic: host.publicKey,
    payload: utf8ToBytes('{"name":"phone"}'),
  })
  const responder = respond({ prologue: REMOTE_PROLOGUE, local: host, message: initiator.message })
  const reply = responder.reply(utf8ToBytes('{"type":"ready"}'))
  const finished = initiator.finish(reply.message)
  return { host, device, responder, reply, finished, client: finished.channel, server: reply.channel }
}

const frame = (text: string) => utf8ToBytes(text)

const flipBit = (bytes: Uint8Array, target: number) => bytes.map((byte, index) => (index === target ? byte ^ 1 : byte))

const decryptsTo = (channel: Channel, ciphertext: Uint8Array, text: string) =>
  expect(new TextDecoder().decode(channel.decrypt(ciphertext))).toBe(text)

describe("Noise_IK_25519_ChaChaPoly_SHA256 test vectors", () => {
  test.each(vectors)("matches every message of the $source vector", (vector) => {
    const { first, second, transport, initiatorStatic, responderStatic, initiator, responder, reply, finished } =
      runVector(vector)

    expect(bytesToHex(responderStatic.publicKey)).toBe(vector.responderStaticPublic)
    expect(bytesToHex(initiator.message)).toBe(first.ciphertext)
    expect(bytesToHex(responder.payload)).toBe(first.payload)
    expect(responder.remoteStatic).toEqual(initiatorStatic.publicKey)
    expect(bytesToHex(reply.message)).toBe(second.ciphertext)
    expect(bytesToHex(finished.payload)).toBe(second.payload)

    transport.forEach((message, index) => {
      const [sender, receiver] = index % 2 === 0 ? [finished.channel, reply.channel] : [reply.channel, finished.channel]
      const ciphertext = sender.encrypt(hexToBytes(message.payload))
      expect(bytesToHex(ciphertext)).toBe(message.ciphertext)
      expect(bytesToHex(receiver.decrypt(ciphertext))).toBe(message.payload)
    })
  })

  test.each(vectors.filter((vector) => "handshakeHash" in vector))(
    "matches the handshake hash of the $source vector",
    (vector) => {
      const { reply, finished } = runVector(vector)
      expect(bytesToHex(finished.channel.handshakeHash)).toBe(vector.handshakeHash)
      expect(bytesToHex(reply.channel.handshakeHash)).toBe(vector.handshakeHash)
    },
  )
})

describe("handshake", () => {
  test("delivers both payloads and the device key, and both sides derive the same hash and code", () => {
    const { device, responder, finished, client, server } = connect()

    expect(new TextDecoder().decode(responder.payload)).toBe('{"name":"phone"}')
    expect(new TextDecoder().decode(finished.payload)).toBe('{"type":"ready"}')
    expect(responder.remoteStatic).toEqual(device.publicKey)
    expect(client.handshakeHash).toEqual(server.handshakeHash)
    const [clientNonce, serverNonce] = [newNonce(), newNonce()]
    expect(approvalCode(client.handshakeHash, clientNonce, serverNonce)).toBe(
      approvalCode(server.handshakeHash, clientNonce, serverNonce),
    )

    decryptsTo(server, client.encrypt(frame("call")), "call")
    decryptsTo(client, server.encrypt(frame("result")), "result")
    decryptsTo(server, client.encrypt(frame("second call")), "second call")
  })

  test("a client that pinned the wrong host key cannot reach the host", () => {
    const host = generateKeyPair()
    const initiator = initiate({
      prologue: REMOTE_PROLOGUE,
      local: generateKeyPair(),
      remoteStatic: generateKeyPair().publicKey,
      payload: frame("{}"),
    })
    expect(() => respond({ prologue: REMOTE_PROLOGUE, local: host, message: initiator.message })).toThrow()
  })

  test("a different prologue fails the handshake", () => {
    const host = generateKeyPair()
    const initiator = initiate({
      prologue: utf8ToBytes("hinacode remote 1"),
      local: generateKeyPair(),
      remoteStatic: host.publicKey,
      payload: frame("{}"),
    })
    expect(() => respond({ prologue: REMOTE_PROLOGUE, local: host, message: initiator.message })).toThrow()
  })

  test("a low-order ephemeral key is rejected", () => {
    const host = generateKeyPair()
    const { message } = initiate({
      prologue: REMOTE_PROLOGUE,
      local: generateKeyPair(),
      remoteStatic: host.publicKey,
      payload: frame("{}"),
    })
    message.fill(0, 0, 32)
    expect(() => respond({ prologue: REMOTE_PROLOGUE, local: host, message })).toThrow()
  })

  test("a host key that is not 32 bytes is refused", () => {
    expect(() =>
      initiate({
        prologue: REMOTE_PROLOGUE,
        local: generateKeyPair(),
        remoteStatic: new Uint8Array(31),
        payload: frame("{}"),
      }),
    ).toThrow()
  })

  test("a flipped bit in message 2 makes the client refuse it", () => {
    const host = generateKeyPair()
    const initiator = initiate({
      prologue: REMOTE_PROLOGUE,
      local: generateKeyPair(),
      remoteStatic: host.publicKey,
      payload: frame("{}"),
    })
    const { message } = respond({ prologue: REMOTE_PROLOGUE, local: host, message: initiator.message }).reply(
      frame("{}"),
    )
    expect(() => initiator.finish(flipBit(message, message.length - 1))).toThrow()
  })

  test("a handshake message over 65535 bytes is refused", () => {
    expect(() =>
      initiate({
        prologue: REMOTE_PROLOGUE,
        local: generateKeyPair(),
        remoteStatic: generateKeyPair().publicKey,
        payload: new Uint8Array(65535),
      }),
    ).toThrow()
  })

  test("each handshake step runs once", () => {
    const host = generateKeyPair()
    const initiator = initiate({
      prologue: REMOTE_PROLOGUE,
      local: generateKeyPair(),
      remoteStatic: host.publicKey,
      payload: frame("{}"),
    })
    const responder = respond({ prologue: REMOTE_PROLOGUE, local: host, message: initiator.message })
    const { message } = responder.reply(frame("{}"))
    expect(() => responder.reply(frame("{}"))).toThrow()
    initiator.finish(message)
    expect(() => initiator.finish(message)).toThrow()
  })
})

describe("channel", () => {
  test("a tampered frame is refused, and the channel stays closed after it", () => {
    const { client, server } = connect()
    const ciphertext = client.encrypt(frame("call"))
    expect(() => server.decrypt(flipBit(ciphertext, 0))).toThrow()
    expect(() => server.decrypt(ciphertext)).toThrow()
  })

  test("a replayed frame is refused", () => {
    const { client, server } = connect()
    const ciphertext = client.encrypt(frame("call"))
    decryptsTo(server, ciphertext, "call")
    expect(() => server.decrypt(ciphertext)).toThrow()
  })

  test("a reordered frame is refused", () => {
    const { client, server } = connect()
    client.encrypt(frame("first"))
    const second = client.encrypt(frame("second"))
    expect(() => server.decrypt(second)).toThrow()
  })

  test("a frame from the other direction is refused", () => {
    const { client, server } = connect()
    const ciphertext = client.encrypt(frame("call"))
    expect(() => client.decrypt(ciphertext)).toThrow()
    decryptsTo(server, ciphertext, "call")
  })

  test("a 16 MiB frame round-trips", () => {
    const { client, server } = connect()
    const plaintext = new Uint8Array(REMOTE_MAX_FRAME_BYTES).map((_, index) => index % 251)
    expect(bytesToHex(sha256(server.decrypt(client.encrypt(plaintext))))).toBe(bytesToHex(sha256(plaintext)))
  })
})

describe("approvalCode", () => {
  test("is six Crockford base32 characters, the same for the same inputs", () => {
    const { client } = connect()
    const [clientNonce, serverNonce] = [newNonce(), newNonce()]
    const code = approvalCode(client.handshakeHash, clientNonce, serverNonce)
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{3}-[0-9A-HJKMNP-TV-Z]{3}$/)
    expect(approvalCode(client.handshakeHash.slice(), clientNonce.slice(), serverNonce.slice())).toBe(code)
  })

  test("changes when either nonce changes", () => {
    const handshakeHash = new Uint8Array(32)
    const code = approvalCode(handshakeHash, new Uint8Array(32).fill(1), new Uint8Array(32).fill(2))
    expect(approvalCode(handshakeHash, new Uint8Array(32).fill(3), new Uint8Array(32).fill(2))).not.toBe(code)
    expect(approvalCode(handshakeHash, new Uint8Array(32).fill(1), new Uint8Array(32).fill(3))).not.toBe(code)
  })

  test("encodes the first 30 bits of SHA-256 of the hash and both nonces", () => {
    expect(approvalCode(new Uint8Array(32), new Uint8Array(32).fill(1), new Uint8Array(32).fill(2))).toBe("JD6-HVF")
  })
})

describe("commitment", () => {
  test("binds the server to its nonce before the client reveals one", () => {
    const nonce = newNonce()
    expect(nonce).toHaveLength(32)
    expect(sameBytes(commitment(nonce), commitment(nonce.slice()))).toBe(true)
    expect(sameBytes(commitment(newNonce()), commitment(nonce))).toBe(false)
  })
})

describe("encodeKey and decodeKey", () => {
  test("round-trip a 32-byte key as unpadded base64url", () => {
    const { publicKey } = generateKeyPair()
    const text = encodeKey(publicKey)
    expect(text).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(decodeKey(text)).toEqual(publicKey)
  })

  test.each([
    ["a short key", encodeKey(new Uint8Array(31))],
    ["a long key", encodeKey(new Uint8Array(33))],
    ["padding", `${encodeKey(new Uint8Array(32))}=`],
    ["standard base64 characters", `+${encodeKey(new Uint8Array(32)).slice(1)}`],
    ["unused trailing bits", `${encodeKey(new Uint8Array(32)).slice(0, 42)}B`],
    ["a line break", `${encodeKey(new Uint8Array(32)).slice(0, 20)}\n${encodeKey(new Uint8Array(32)).slice(20)}`],
    ["an empty string", ""],
  ])("refuses %s", (_, text) => {
    expect(decodeKey(text)).toBeNull()
  })
})

describe("default backend", () => {
  test.skipIf(process.versions["electron"])("selects native OpenSSL backend on Node", () => {
    expect(nativeBackend).not.toBeNull()
    expect(defaultBackend.name).toBe("native")
  })

  test("falls back to noble when the runtime lacks ChaCha20-Poly1305, as Electron does", async () => {
    const nodeCrypto = process.getBuiltinModule("node:crypto")
    const lookup = vi
      .spyOn(process, "getBuiltinModule")
      .mockReturnValue({ ...nodeCrypto, getCiphers: () => ["aes-256-gcm"] })
    vi.resetModules()
    try {
      const electron = await import("./noise.ts")
      expect(electron.nativeBackend).toBeNull()
      expect(electron.defaultBackend.name).toBe("noble")
    } finally {
      lookup.mockRestore()
      vi.resetModules()
    }
  })
})

describe.skipIf(nativeBackend === null)("native node:crypto and @noble wire interoperability", () => {
  test.each([
    ["native initiator -> noble responder", nativeBackend!, nobleBackend],
    ["noble initiator -> native responder", nobleBackend, nativeBackend!],
  ] as const)(
    "completes handshake and bidirectional transport across backends (%s)",
    (_label, clientBackend, serverBackend) => {
      const clientNoise = createNoise(clientBackend)
      const serverNoise = createNoise(serverBackend)
      const host = serverNoise.generateKeyPair()
      const device = clientNoise.generateKeyPair()

      const initiator = clientNoise.initiate({
        prologue: REMOTE_PROLOGUE,
        local: device,
        remoteStatic: host.publicKey,
        payload: frame('{"hello":"cross-backend"}'),
      })
      const responder = serverNoise.respond({
        prologue: REMOTE_PROLOGUE,
        local: host,
        message: initiator.message,
      })
      const reply = responder.reply(frame('{"ready":true}'))
      const finished = initiator.finish(reply.message)

      expect(responder.remoteStatic).toEqual(device.publicKey)
      expect(new TextDecoder().decode(responder.payload)).toBe('{"hello":"cross-backend"}')
      expect(new TextDecoder().decode(finished.payload)).toBe('{"ready":true}')
      expect(finished.channel.handshakeHash).toEqual(reply.channel.handshakeHash)

      for (const payload of [
        new Uint8Array(0),
        frame("short frame"),
        new Uint8Array(64 * 1024).map((_, i) => i % 251),
        new Uint8Array(2 * 1024 * 1024).map((_, i) => (i * 7) % 251),
      ]) {
        const c2s = finished.channel.encrypt(payload)
        expect(sameBytes(reply.channel.decrypt(c2s), payload)).toBe(true)
        const s2c = reply.channel.encrypt(payload)
        expect(sameBytes(finished.channel.decrypt(s2c), payload)).toBe(true)
      }
    },
  )

  test("produces byte-for-byte identical AEAD ciphertexts, keys, and DH secrets with and without AAD", () => {
    const native = nativeBackend!
    const secretA = new Uint8Array(32).map((_, i) => i + 1)
    const secretB = new Uint8Array(32).map((_, i) => 255 - i)
    const pubA = native.publicKeyFromSecret(secretA)
    const pubB = nobleBackend.publicKeyFromSecret(secretB)

    expect(pubA).toEqual(nobleBackend.publicKeyFromSecret(secretA))
    expect(native.publicKeyFromSecret(secretB)).toEqual(pubB)
    expect(native.dh(secretA, pubB)).toEqual(nobleBackend.dh(secretA, pubB))
    expect(native.dh(secretB, pubA)).toEqual(nobleBackend.dh(secretB, pubA))
    expect(() => native.dh(secretA, new Uint8Array(32))).toThrow()
    expect(() => nobleBackend.dh(secretA, new Uint8Array(32))).toThrow()

    const key = new Uint8Array(32).map((_, i) => (i * 13) % 256)
    const nonce = new Uint8Array([0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0x01, 0x00, 0x00, 0x00])
    const plaintext = new Uint8Array(128 * 1024).map((_, i) => (i * 31) % 256)
    const aadCases: ReadonlyArray<Uint8Array | undefined> = [undefined, new Uint8Array(0), frame("noise-aad-header")]

    for (const aad of aadCases) {
      const nativeCt = native.encrypt(key, nonce, plaintext, aad)
      const nobleCt = nobleBackend.encrypt(key, nonce, plaintext, aad)
      expect(sameBytes(nativeCt, nobleCt)).toBe(true)
      expect(sameBytes(nobleBackend.decrypt(key, nonce, nativeCt, aad), plaintext)).toBe(true)
      expect(sameBytes(native.decrypt(key, nonce, nobleCt, aad), plaintext)).toBe(true)
      expect(() => native.decrypt(key, nonce, flipBit(nobleCt, nobleCt.length - 1), aad)).toThrow()
      expect(() => nobleBackend.decrypt(key, nonce, flipBit(nativeCt, 0), aad)).toThrow()
      if (aad !== undefined && aad.length > 0) {
        expect(() => native.decrypt(key, nonce, nobleCt, frame("wrong-aad"))).toThrow()
        expect(() => nobleBackend.decrypt(key, nonce, nativeCt, frame("wrong-aad"))).toThrow()
      }
    }
  })

  test.each(vectors)("matches vector $source with @noble initiator and native responder", (vector) => {
    const nobleNoise = createNoise(nobleBackend)
    const nativeNoise = createNoise(nativeBackend!)
    const prologue = hexToBytes(vector.prologue)
    const initiatorStatic = nobleNoise.keyPairFromSecret(hexToBytes(vector.initiatorStatic))
    const responderStatic = nativeNoise.keyPairFromSecret(hexToBytes(vector.responderStatic))
    const [first, second, ...transport] = vector.messages
    if (!first || !second) throw new Error(`The ${vector.source} vector has no handshake`)
    const initiator = nobleNoise.initiate({
      prologue,
      local: initiatorStatic,
      remoteStatic: responderStatic.publicKey,
      payload: hexToBytes(first.payload),
      ephemeral: nobleNoise.keyPairFromSecret(hexToBytes(vector.initiatorEphemeral)),
    })
    const responder = nativeNoise.respond({
      prologue,
      local: responderStatic,
      message: initiator.message,
      ephemeral: nativeNoise.keyPairFromSecret(hexToBytes(vector.responderEphemeral)),
    })
    const reply = responder.reply(hexToBytes(second.payload))
    const finished = initiator.finish(reply.message)

    expect(bytesToHex(initiator.message)).toBe(first.ciphertext)
    expect(bytesToHex(reply.message)).toBe(second.ciphertext)
    transport.forEach((message, index) => {
      const [sender, receiver] = index % 2 === 0 ? [finished.channel, reply.channel] : [reply.channel, finished.channel]
      const ciphertext = sender.encrypt(hexToBytes(message.payload))
      expect(bytesToHex(ciphertext)).toBe(message.ciphertext)
      expect(bytesToHex(receiver.decrypt(ciphertext))).toBe(message.payload)
    })
  })
})
